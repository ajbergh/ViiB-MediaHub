/**
 * ViiB MediaHub - Audio Engine
 * 
 * Web Audio API abstraction for audio processing and effects.
 * Manages the audio graph including EQ, volume, and visualization.
 * 
 * Audio Graph Architecture:
 * [Audio Elements] -> [Input Gains] -> [10-Band EQ] -> [Analyser] -> [Master Gain] -> [Destination]
 * 
 * Features:
 * - 10-band parametric equalizer (32Hz - 16kHz)
 * - Smooth crossfade transitions between tracks
 * - Real-time frequency analysis for visualizer
 * - Volume control with scheduled value changes
 * - Multiple audio source registration (for dual-player crossfade)
 * 
 * Note: Requires user interaction before AudioContext can be resumed
 * due to browser autoplay policies.
 * 
 * @module audio
 */

import { EQ_FREQUENCIES } from "../utils";

class AudioEngine {
  private context: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private normalizationGain: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private eqNodes: BiquadFilterNode[] = [];
  
  // Track connected sources and their individual gain nodes (for crossfading)
  private sources: Map<HTMLAudioElement, { source: MediaElementAudioSourceNode, inputGain: GainNode }> = new Map();
  // A media element can only ever have one MediaElementAudioSourceNode. Keep it
  // cached so StrictMode unmount/remount can reconnect instead of recreating.
  private knownSources = new WeakMap<HTMLAudioElement, { source: MediaElementAudioSourceNode, inputGain: GainNode }>();

  private cleanupTimers = new Map<HTMLAudioElement, ReturnType<typeof setTimeout>>();
  private pendingVolume: number | null = null;
  private pendingNormalizationGain: number | null = null;
  private pendingEqBands: number[] | null = null;
  private pendingOutputDevice: string | null = null;

  cancelCleanup(element: HTMLAudioElement) {
    const timer = this.cleanupTimers.get(element);
    if (timer !== undefined) clearTimeout(timer);
    this.cleanupTimers.delete(element);
  }

  constructor() {}

  init() {
    if (this.context) return;

    const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
    this.context = new AudioContextClass();

    this.masterGain = this.context.createGain();
    this.masterGain.gain.value = 1;
    this.normalizationGain = this.context.createGain();
    this.normalizationGain.gain.value = 1;

    this.analyser = this.context.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0.8;

    // Create EQ Bands
    this.eqNodes = EQ_FREQUENCIES.map((freq) => {
      const filter = this.context!.createBiquadFilter();
      filter.type = 'peaking';
      filter.frequency.value = freq;
      filter.Q.value = 1.0;
      filter.gain.value = 0;
      return filter;
    });

    // Connect Chain: InputNodes -> EQ -> Analyser -> Master -> Dest
    
    // 1. Link EQ Nodes
    for (let i = 0; i < this.eqNodes.length - 1; i++) {
        this.eqNodes[i].connect(this.eqNodes[i + 1]);
    }

    // 2. Link EQ to Analyser
    const lastEq = this.eqNodes[this.eqNodes.length - 1];
    if (lastEq) {
        lastEq.connect(this.analyser);
    } else {
        // Fallback if no EQ (shouldn't happen given constant)
    }

    // 3. Link Analyser through track normalization to Master
    this.analyser.connect(this.normalizationGain);
    this.normalizationGain.connect(this.masterGain);

    // 4. Link Master to Dest
    this.masterGain.connect(this.context.destination);

    // Apply any settings that were supplied before the graph existed.
    if (this.pendingVolume !== null) this.setVolume(this.pendingVolume);
    if (this.pendingNormalizationGain !== null) this.setNormalizationGain(this.pendingNormalizationGain);
    if (this.pendingEqBands !== null) this.setEqBands(this.pendingEqBands);
    if (this.pendingOutputDevice !== null) void this.setOutputDevice(this.pendingOutputDevice);
  }

  // Register audio element to the graph
  register(element: HTMLAudioElement) {
      if (!this.context) this.init();
      if (this.sources.has(element)) return;

      let entry = this.knownSources.get(element);
      if (!entry) {
          const source = this.context!.createMediaElementSource(element);
          const inputGain = this.context!.createGain();
          entry = { source, inputGain };
          this.knownSources.set(element, entry);
      }

      entry.source.connect(entry.inputGain);
      if (this.eqNodes.length > 0) {
          entry.inputGain.connect(this.eqNodes[0]);
      } else {
          entry.inputGain.connect(this.analyser!);
      }

      this.sources.set(element, entry);
  }

  unregister(element: HTMLAudioElement) {
    this.cancelCleanup(element);
    const entry = this.sources.get(element);
    if (!entry) return;
    try { entry.source.disconnect(); } catch { /* already disconnected */ }
    try { entry.inputGain.disconnect(); } catch { /* already disconnected */ }
    this.sources.delete(element);
  }

  setVolume(vol: number) {
      this.pendingVolume = vol;
      if (this.masterGain && this.context) {
          try {
            this.masterGain.gain.cancelScheduledValues(this.context.currentTime);
            this.masterGain.gain.setValueAtTime(vol, this.context.currentTime);
          } catch(e) {
            this.masterGain.gain.value = vol;
          }
      }
  }

  setNormalizationGain(linearGain: number) {
    this.pendingNormalizationGain = linearGain;
    if (!this.normalizationGain || !this.context) return;
    const safeGain = Number.isFinite(linearGain) ? Math.max(0.05, Math.min(4, linearGain)) : 1;
    this.normalizationGain.gain.cancelScheduledValues(this.context.currentTime);
    this.normalizationGain.gain.setTargetAtTime(safeGain, this.context.currentTime, 0.05);
  }

  setEqBands(gains: number[]) {
    this.pendingEqBands = gains.slice();
    if (!this.context || this.eqNodes.length === 0) return;
    const now = this.context.currentTime;

    this.eqNodes.forEach((node, index) => {
      const gainValue = gains[index];
      if (typeof gainValue === 'number' && isFinite(gainValue)) {
        // Use setTargetAtTime for smoother EQ transitions
        node.gain.setTargetAtTime(gainValue, now, 0.1);
      }
    });
  }

  async setOutputDevice(deviceId: string): Promise<boolean> {
    this.pendingOutputDevice = deviceId;
    const ctx = this.context as (AudioContext & { setSinkId?: (id: string) => Promise<void> }) | null;
    if (!ctx || typeof ctx.setSinkId !== 'function') return false;
    try {
      await ctx.setSinkId(deviceId || '');
      return true;
    } catch (error) {
      console.warn('[AudioEngine] Failed to route output device', error);
      return false;
    }
  }

  resume() {
      if (this.context && this.context.state === 'suspended') {
          this.context.resume();
      }
  }

  // Crossfade Transition
  async transition(from: HTMLAudioElement | null, to: HTMLAudioElement, duration: number) {
      if (!this.context) this.init();
      this.resume();
      this.register(to);
      if (from) this.register(from);

      this.cancelCleanup(to);
      if (from) this.cancelCleanup(from);
      const now = this.context!.currentTime;
      const toNode = this.sources.get(to);
      const fromNode = from ? this.sources.get(from) : null;

      // 1. Fade In New Track
      if (toNode) {
          // Reset gain to 0 instantly
          toNode.inputGain.gain.cancelScheduledValues(now);
          toNode.inputGain.gain.setValueAtTime(0, now);
          
          try {
             const playPromise = to.play();
             if (playPromise) {
                 playPromise.catch(e => console.warn("AudioEngine: Play blocked", e));
             }
          } catch(e) {
              console.warn("AudioEngine: Sync play failed", e);
          }

          // Ramp to 1
          toNode.inputGain.gain.linearRampToValueAtTime(1, now + duration);
      }

      // 2. Fade Out Old Track
      if (fromNode && from) {
          fromNode.inputGain.gain.cancelScheduledValues(now);
          fromNode.inputGain.gain.setValueAtTime(1, now); 
          fromNode.inputGain.gain.linearRampToValueAtTime(0, now + duration);
          
          // Cleanup after fade
          const timer = setTimeout(() => {
              if (this.cleanupTimers.get(from) !== timer) return;
              this.cleanupTimers.delete(from);
              from.pause();
              from.currentTime = 0;
          }, duration * 1000 + 100);
          this.cleanupTimers.set(from, timer);
      }
  }
  
  // Method to check frequency data for visualizer
  getAnalyser() {
      return this.analyser;
  }

  /**
   * Get the master gain node for external audio connections.
   * Used by Butterchurn/Milkdrop to receive audio for analysis.
   * 
   * @returns {GainNode | null} The master gain node, or null if not initialized
   */
  getMasterGainNode(): GainNode | null {
      return this.masterGain;
  }

  /**
   * Get the audio context for external use.
   * Required by Butterchurn visualizer initialization.
   * 
   * @returns {AudioContext | null} The audio context, or null if not initialized
   */
  getAudioContext(): AudioContext | null {
      return this.context;
  }
}

export const audioEngine = new AudioEngine();