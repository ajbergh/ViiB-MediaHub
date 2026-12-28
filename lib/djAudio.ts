/** Manages DJ deck sources, transport, routing, effects, and synchronized previews. */

import { createReverbImpulse, getBeatFXDelayTime } from './djAudioEffects';
import { canSyncBeatGrid } from './beatGridConfidence';
import { crossfaderGains, beatPhaseCorrection } from './djMixerControls';
import type { DeckSource } from './deckSource';
import { StemDeckSource, type StemBus, type StemDeckState, type StemDeckStatus } from './stemDeckSource';
import { SingleTrackDeckSource } from './singleTrackDeckSource';
import { connectFourChannelOutput, type DJOutputMode } from './djOutputRouting';
import { getDJSamplerEngine } from './djSampler';
import { isMacOSWails } from './webglSafety';
/**
 * ViiB MediaHub - DJ Audio Engine
 * 
 * Web Audio API-based dual-deck audio engine for DJ mixing.
 * Provides real-time audio processing including:
 * - Dual independent audio playback
 * - 3-band EQ per deck
 * - Crossfader mixing
 * - Master volume and limiter
 * - VU metering
 * 
 * @module lib/djAudio
 */

import { useStore } from '../store';
import type { BeatFXTarget, BeatFXType, BeatFraction, DeckId, DeckState } from '../slices/djMixerSlice';
import type { Song } from '../types';

// Debug flag - set to false for production to reduce console overhead
const DJ_DEBUG = false;

// ============================================================================
// Types
// ============================================================================

export interface DJAudioEngineConfig {
  /** Sample rate (default: 44100) */
  sampleRate?: number;
  /** Master limiter threshold in dB (default: -0.5) */
  limiterThreshold?: number;
  /** EQ frequency bands */
  eqFrequencies?: {
    low: number;   // Default: 200 Hz
    mid: number;   // Default: 1000 Hz
    high: number;  // Default: 3000 Hz
  };
}

export interface DeckAudioState {
  isLoaded: boolean;
  isPlaying: boolean;
  duration: number;
  currentTime: number;
  volume: number;
  tempo: number;
  eq: {
    low: number;
    mid: number;
    high: number;
  };
}

export interface PreparedDeckTrack {
  readonly deck: DeckId;
  readonly track: Song;
  readonly source: StemDeckSource;
  readonly expectedSource: DeckSource;
  readonly expectedLoadGeneration: number;
  readonly audioURL: string;
  state: 'prepared' | 'committed' | 'discarded';
}

export interface RetainedDeckSource {
  readonly deck: DeckId;
  readonly source: DeckSource;
  readonly trackId: string | null;
  readonly audioURL: string | undefined;
  readonly autoGainFactor: number;
  readonly position: number;
  readonly wasPlaying: boolean;
  readonly committedSource: DeckSource;
  readonly committedLoadGeneration: number;
  state: 'retained' | 'restored' | 'discarded';
}

/** Two detached sources connected only to the dedicated headphone cue bus. */
export interface SynchronizedPreviewSources {
  readonly reference: DeckSource;
  readonly candidate: DeckSource;
  dispose(): void;
}

export interface VULevels {
  deckA: { left: number; right: number };
  deckB: { left: number; right: number };
  master: { left: number; right: number };
}

// ============================================================================
// DJ Audio Engine Class
// ============================================================================

export class DJAudioEngine {
  private audioContext: AudioContext | null = null;
  private isInitialized = false;

  // Deck transport sources; mixer processing remains independent of transport.
  private deckSourceA: DeckSource | null = null;
  private deckSourceB: DeckSource | null = null;
  private loadedTrackIdA: string | null = null;
  private loadedTrackIdB: string | null = null;
  private stemControlGenerationA = 0;
  private stemControlGenerationB = 0;
  private transportControlGenerationA = 0;
  private transportControlGenerationB = 0;
  private createPreparedSource: (context: AudioContext) => StemDeckSource = context => new StemDeckSource(context);
  private createSynchronizedPreviewSource: (context: AudioContext) => DeckSource = context => SingleTrackDeckSource.create(context);

  // Gain nodes for volume control
  private gainNodeA: GainNode | null = null;
  private gainNodeB: GainNode | null = null;

  // EQ filter nodes (3-band per deck)
  private eqLowA: BiquadFilterNode | null = null;
  private eqMidA: BiquadFilterNode | null = null;
  private eqHighA: BiquadFilterNode | null = null;
  private eqLowB: BiquadFilterNode | null = null;
  private eqMidB: BiquadFilterNode | null = null;
  private eqHighB: BiquadFilterNode | null = null;

  // FX nodes per deck (Phase 3)
  // Filter FX
  private filterFXA: BiquadFilterNode | null = null;
  private filterFXB: BiquadFilterNode | null = null;
  private filterFXGainA: GainNode | null = null;  // Wet gain (filtered signal)
  private filterFXGainB: GainNode | null = null;
  private filterDryGainA: GainNode | null = null;  // Dry gain (unfiltered signal)
  private filterDryGainB: GainNode | null = null;
  
  // Delay FX
  private delayNodeA: DelayNode | null = null;
  private delayNodeB: DelayNode | null = null;
  private delayFeedbackA: GainNode | null = null;
  private delayFeedbackB: GainNode | null = null;
  private delayWetGainA: GainNode | null = null;
  private delayWetGainB: GainNode | null = null;
  private delayDryGainA: GainNode | null = null;
  private delayDryGainB: GainNode | null = null;
  
  // Flanger FX (LFO-modulated delay)
  private flangerDelayA: DelayNode | null = null;
  private flangerDelayB: DelayNode | null = null;
  private flangerLfoA: OscillatorNode | null = null;
  private flangerLfoB: OscillatorNode | null = null;
  private flangerLfoGainA: GainNode | null = null;
  private flangerLfoGainB: GainNode | null = null;
  private flangerFeedbackA: GainNode | null = null;
  private flangerFeedbackB: GainNode | null = null;
  private flangerWetGainA: GainNode | null = null;
  private flangerWetGainB: GainNode | null = null;
  
  // Reverb FX (convolver-based)
  private reverbConvolverA: ConvolverNode | null = null;
  private reverbConvolverB: ConvolverNode | null = null;
  private reverbWetGainA: GainNode | null = null;
  private reverbWetGainB: GainNode | null = null;
  private reverbDryGainA: GainNode | null = null;
  private reverbDryGainB: GainNode | null = null;
  
  // Reverb parameter cache (to avoid regenerating impulse response unnecessarily)
  private reverbParamsA: { roomSize: number; damping: number } = { roomSize: -1, damping: -1 };
  private reverbParamsB: { roomSize: number; damping: number } = { roomSize: -1, damping: -1 };
  
  // FX bypass nodes (connect dry signal around FX)
  private fxSendA: GainNode | null = null;  // Input to FX chain
  private fxSendB: GainNode | null = null;
  private fxReturnA: GainNode | null = null;  // Output from FX chain
  private fxReturnB: GainNode | null = null;

  // Crossfader gain nodes
  private crossfaderGainA: GainNode | null = null;
  private crossfaderGainB: GainNode | null = null;

  // Master section
  private masterGain: GainNode | null = null;
  private limiter: DynamicsCompressorNode | null = null;

  // Central Beat FX chain for master-targeted effects (Phase 6)
  private masterBeatFXInput: GainNode | null = null;
  private masterBeatFXDryGain: GainNode | null = null;
  private masterBeatFXOutput: GainNode | null = null;
  private masterBeatFXDelay: DelayNode | null = null;
  private masterBeatFXDelayFeedback: GainNode | null = null;
  private masterBeatFXDelayWetGain: GainNode | null = null;
  private masterBeatFXFilter: BiquadFilterNode | null = null;
  private masterBeatFXFilterWetGain: GainNode | null = null;
  private masterBeatFXFlangerDelay: DelayNode | null = null;
  private masterBeatFXFlangerLfo: OscillatorNode | null = null;
  private masterBeatFXFlangerLfoGain: GainNode | null = null;
  private masterBeatFXFlangerFeedback: GainNode | null = null;
  private masterBeatFXFlangerWetGain: GainNode | null = null;
  private masterBeatFXReverb: ConvolverNode | null = null;
  private masterBeatFXReverbWetGain: GainNode | null = null;
  private lastBeatFXTarget: BeatFXTarget | null = null;
  private lastBeatFXType: BeatFXType | null = null;

  // Analysers for VU meters
  private analyserA: AnalyserNode | null = null;
  private analyserB: AnalyserNode | null = null;
  private analyserMaster: AnalyserNode | null = null;

  // Headphone cue nodes (Phase 4)
  private headphoneCueGainA: GainNode | null = null;  // Deck A cue send
  private headphoneCueGainB: GainNode | null = null;  // Deck B cue send
  private headphoneCueMix: GainNode | null = null;    // Mixed cue signal
  private headphoneMasterMix: GainNode | null = null; // Master signal to headphones
  private headphoneMixer: GainNode | null = null;     // Final headphone output
  private cueEnabledA = false;
  private cueEnabledB = false;
  private masterCueEnabled = false;
  private headphoneMixValue = 0.5;  // 0 = cue only, 1 = master only

  // Output device routing (Phase 4)
  private mainOutputDeviceId: string = '';       // Empty = default
  private headphoneOutputDeviceId: string = '';  // Empty = default
  private headphoneOutputActive = false;         // Whether headphone stream is currently playing
  private mainOutputStreamDestination: MediaStreamAudioDestinationNode | null = null;
  private mainOutputAudioElement: HTMLAudioElement | null = null;
  private mainOutputElementRoutingEnabled = false;
  private masterDirectOutputConnected = false;
  private headphoneStreamDestination: MediaStreamAudioDestinationNode | null = null;
  private headphoneContext: AudioContext | null = null;
  private outputMode: DJOutputMode = 'separate';
  private outputConfigured = false;
  private changingOutput = false;
  private initializing: Promise<void> | null = null;
  private fourChannelOutput: ReturnType<typeof connectFourChannelOutput> | null = null;
  private headphoneStreamSource: MediaStreamAudioSourceNode | null = null;
  private headphoneAudioElement: HTMLAudioElement | null = null;  // Fallback for routing
  private masterStreamDestinations: MediaStreamAudioDestinationNode[] = [];

  // Configuration
  private config: Required<DJAudioEngineConfig>;

  // Animation frame for position updates
  private animationFrameId: number | null = null;
  
  private trackLoadGenerationA = 0;
  private trackLoadGenerationB = 0;
  private activeTrackLoadGenerationA: number | null = null;
  private activeTrackLoadGenerationB: number | null = null;

  // Callbacks
  private onTrackEnd: ((deck: DeckId) => void) | null = null;
  private onPositionUpdate: ((deck: DeckId, position: number) => void) | null = null;
  private onVUUpdate: ((levels: VULevels) => void) | null = null;

  // Position tracking state
  private readonly POSITION_UPDATE_INTERVAL = 50; // ms between position callbacks
  private lastPositionUpdateA = 0;
  private lastPositionUpdateB = 0;
  private positionIdleTimer: ReturnType<typeof setTimeout> | null = null;
  private loopWorker: Worker | null = null;
  private loopCheckTimer: ReturnType<typeof setInterval> | null = null;
  private loopTrackingActive = false;
  private loopWorkerFailed = false;
  private loopStoreUnsubscribe: (() => void) | null = null;
  private sourceListeners: Partial<Record<DeckId, {
    source: DeckSource;
    ended: () => void;
    loadedmetadata: () => void;
    timeupdate: () => void;
  }>> = {};

  // VU metering state
  private readonly VU_SAMPLE_INTERVAL_MS = 40; // ~25 Hz shared sample cadence
  private vuLevels: VULevels = { deckA: { left: 0, right: 0 }, deckB: { left: 0, right: 0 }, master: { left: 0, right: 0 } };
  private vuTimerId: ReturnType<typeof setTimeout> | null = null;
  private vuDataA: Uint8Array<ArrayBuffer> | null = null;
  private vuDataB: Uint8Array<ArrayBuffer> | null = null;
  private vuDataMaster: Uint8Array<ArrayBuffer> | null = null;
  private lastVUSampleTime = -Infinity;

  constructor(config?: DJAudioEngineConfig) {
    this.config = {
      sampleRate: config?.sampleRate ?? 44100,
      limiterThreshold: config?.limiterThreshold ?? -0.5,
      eqFrequencies: config?.eqFrequencies ?? {
        low: 200,
        mid: 1000,
        high: 3000,
      },
    };
  }

  // ============================================================================
  // Initialization
  // ============================================================================

  /**
   * Initialize the audio engine. Must be called after user interaction.
   */
  async initialize(): Promise<void> {
    if (this.isInitialized) return;
    if (this.initializing) return this.initializing;
    this.initializing = this.initializeAudio();
    try { await this.initializing; } finally { this.initializing = null; }
  }

  private async initializeAudio(): Promise<void> {

    try {
      // WebKit historically exposed this as webkitAudioContext. Modern
      // WKWebView uses AudioContext, but keep the native desktop fallback.
      const AudioContextCtor = window.AudioContext
        || (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioContextCtor) {
        throw new Error('Web Audio is not supported by this browser or WebView.');
      }
      this.audioContext = new AudioContextCtor({
        sampleRate: this.config.sampleRate,
        latencyHint: 'interactive',
      });

      // Resume context if suspended (browser autoplay policy)
      if (this.audioContext.state === 'suspended') {
        await this.audioContext.resume();
      }

      // Create transport sources; their graph outputs connect to the existing mixer.
      this.deckSourceA = new StemDeckSource(this.audioContext);
      this.deckSourceB = new StemDeckSource(this.audioContext);

      // Create the audio graph
      this.createAudioGraph();

      const settings = useStore.getState().audioSettings;
      this.headphoneOutputDeviceId = settings?.headphoneOutputDevice ?? this.headphoneOutputDeviceId;
      if (!this.outputConfigured) {
        this.mainOutputDeviceId = settings?.mainOutputDevice ?? this.mainOutputDeviceId;
        this.outputMode = settings?.djOutputMode === 'four-channel' ? 'four-channel' : 'separate';
      }
      await this.applyOutputConfiguration(this.outputMode, this.mainOutputDeviceId);

      // Set up event listeners
      this.setupEventListeners();

      // Start animation loops
      this.startPositionTracking();
      this.startVUMetering();

      this.isInitialized = true;
      console.log('🎧 DJ Audio Engine initialized');
    } catch (error) {
      this.dispose();
      console.error('Failed to initialize DJ Audio Engine:', error);
      throw error;
    }
  }

  /**
   * Create the Web Audio API graph for mixing
   */
  private createAudioGraph(): void {
    if (!this.audioContext || !this.deckSourceA || !this.deckSourceB) return;

    const ctx = this.audioContext;

    // ========== Deck A Chain ==========
    // Gain (volume)
    this.gainNodeA = ctx.createGain();
    this.gainNodeA.gain.value = 1.0;

    // 3-Band EQ
    this.eqLowA = ctx.createBiquadFilter();
    this.eqLowA.type = 'lowshelf';
    this.eqLowA.frequency.value = this.config.eqFrequencies.low;
    this.eqLowA.gain.value = 0;

    this.eqMidA = ctx.createBiquadFilter();
    this.eqMidA.type = 'peaking';
    this.eqMidA.frequency.value = this.config.eqFrequencies.mid;
    this.eqMidA.Q.value = 1.0;
    this.eqMidA.gain.value = 0;

    this.eqHighA = ctx.createBiquadFilter();
    this.eqHighA.type = 'highshelf';
    this.eqHighA.frequency.value = this.config.eqFrequencies.high;
    this.eqHighA.gain.value = 0;

    // Crossfader gain for deck A
    this.crossfaderGainA = ctx.createGain();
    this.crossfaderGainA.gain.value = 1.0;

    // Analyser for VU meter
    this.analyserA = ctx.createAnalyser();
    this.analyserA.fftSize = 256;

    // FX Chain for Deck A
    this.createDeckFXChain('A', ctx);

    // Connect deck A chain: Source → Volume → EQ → FX → Crossfader → Analyser
    this.deckSourceA.outputNode
      .connect(this.gainNodeA)
      .connect(this.eqLowA)
      .connect(this.eqMidA)
      .connect(this.eqHighA);
    
    // Connect EQ to FX send, FX return to crossfader
    this.eqHighA.connect(this.fxSendA!);
    this.fxReturnA!.connect(this.crossfaderGainA).connect(this.analyserA);

    // ========== Deck B Chain ==========
    this.gainNodeB = ctx.createGain();
    this.gainNodeB.gain.value = 1.0;

    this.eqLowB = ctx.createBiquadFilter();
    this.eqLowB.type = 'lowshelf';
    this.eqLowB.frequency.value = this.config.eqFrequencies.low;
    this.eqLowB.gain.value = 0;

    this.eqMidB = ctx.createBiquadFilter();
    this.eqMidB.type = 'peaking';
    this.eqMidB.frequency.value = this.config.eqFrequencies.mid;
    this.eqMidB.Q.value = 1.0;
    this.eqMidB.gain.value = 0;

    this.eqHighB = ctx.createBiquadFilter();
    this.eqHighB.type = 'highshelf';
    this.eqHighB.frequency.value = this.config.eqFrequencies.high;
    this.eqHighB.gain.value = 0;

    this.crossfaderGainB = ctx.createGain();
    this.crossfaderGainB.gain.value = 1.0;

    this.analyserB = ctx.createAnalyser();
    this.analyserB.fftSize = 256;

    // FX Chain for Deck B
    this.createDeckFXChain('B', ctx);

    // Connect deck B chain: Source → Volume → EQ → FX → Crossfader → Analyser
    this.deckSourceB.outputNode
      .connect(this.gainNodeB)
      .connect(this.eqLowB)
      .connect(this.eqMidB)
      .connect(this.eqHighB);
    
    // Connect EQ to FX send, FX return to crossfader
    this.eqHighB.connect(this.fxSendB!);
    this.fxReturnB!.connect(this.crossfaderGainB).connect(this.analyserB);

    // ========== Master Section ==========
    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = 1.0;
    getDJSamplerEngine().attachOutput(ctx, this.masterGain);

    // Limiter (dynamics compressor with extreme settings)
    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.threshold.value = this.config.limiterThreshold;
    this.limiter.knee.value = 0;
    this.limiter.ratio.value = 20;
    this.limiter.attack.value = 0.003;
    this.limiter.release.value = 0.25;

    this.analyserMaster = ctx.createAnalyser();
    this.analyserMaster.fftSize = 256;

    // Connect to master. Keep the live master bus direct; master Beat FX is
    // mapped to both decks until the dedicated post-mix chain is verified.
    this.analyserA.connect(this.masterGain);
    this.analyserB.connect(this.masterGain);
    this.masterGain
      .connect(this.limiter)
      .connect(this.analyserMaster);

    // ========== Headphone Cue Section (Phase 4) ==========
    // Create cue send gains for each deck (taps signal after EQ, before crossfader)
    this.headphoneCueGainA = ctx.createGain();
    this.headphoneCueGainA.gain.value = 0;  // CUE disabled by default
    
    this.headphoneCueGainB = ctx.createGain();
    this.headphoneCueGainB.gain.value = 0;  // CUE disabled by default
    
    // Mix node for cue signals
    this.headphoneCueMix = ctx.createGain();
    this.headphoneCueMix.gain.value = 1.0;
    
    // Master signal to headphones. Gated by masterCueEnabled.
    this.headphoneMasterMix = ctx.createGain();
    this.headphoneMasterMix.gain.value = 0;
    
    // Final headphone output
    this.headphoneMixer = ctx.createGain();
    this.headphoneMixer.gain.value = 1.0;  // Headphone volume
    
    // Connect deck signals to cue sends (tap from after FX return, before crossfader)
    this.fxReturnA!.connect(this.headphoneCueGainA);
    this.fxReturnB!.connect(this.headphoneCueGainB);
    
    // Mix cue signals
    this.headphoneCueGainA.connect(this.headphoneCueMix);
    this.headphoneCueGainB.connect(this.headphoneCueMix);
    
    // Connect master to headphone master mix
    this.analyserMaster.connect(this.headphoneMasterMix);
    
    // Mix cue and master into headphone output
    this.headphoneCueMix.connect(this.headphoneMixer);
    this.headphoneMasterMix.connect(this.headphoneMixer);
    
    this.updateHeadphoneMix(0);
    console.log('🎧 Audio graph created');
  }

  private createSeparateHeadphoneOutput(): void {
    const ctx = this.audioContext!;
    // ========== Headphone Output Device Routing ==========
    // Create a MediaStreamDestination to capture headphone audio
    // This allows routing to a separate audio device via HTMLAudioElement.setSinkId()
    this.headphoneStreamDestination = ctx.createMediaStreamDestination();
    this.headphoneMixer!.connect(this.headphoneStreamDestination);
    
    // We use a secondary AudioContext to route the headphone stream.
    // This bypasses HTMLMediaElement quirks with setSinkId on MediaStreams,
    // especially when the primary AudioContext is routed to a different device.
    if (typeof (ctx as AudioContext & { setSinkId?: unknown }).setSinkId === 'function') {
      this.headphoneContext = new AudioContext({
        sampleRate: this.config.sampleRate,
        latencyHint: 'interactive',
      });
      // Context will be suspended initially; we resume it in ensureHeadphoneOutputPlaying
      this.headphoneStreamSource = this.headphoneContext.createMediaStreamSource(this.headphoneStreamDestination.stream);
      this.headphoneStreamSource.connect(this.headphoneContext.destination);
    } else {
      // Fallback to HTMLAudioElement if AudioContext.setSinkId is not available
      this.headphoneAudioElement = new Audio();
      this.headphoneAudioElement.style.display = 'none';
      this.headphoneAudioElement.id = 'dj-headphone-audio';
      if (!document.getElementById('dj-headphone-audio')) {
        document.body.appendChild(this.headphoneAudioElement);
      }
      this.headphoneAudioElement.srcObject = this.headphoneStreamDestination.stream;
      this.headphoneAudioElement.volume = 1.0;
      this.headphoneAudioElement.autoplay = true;
    }
    
  }

  /**
   * Create FX chain for a deck
   * FX are connected in parallel with dry signal for mix control
   */
  private createDeckFXChain(deck: DeckId, ctx: AudioContext): void {
    // FX Send (input to FX chain)
    const fxSend = ctx.createGain();
    fxSend.gain.value = 1.0;
    
    // FX Return (output from FX chain)
    const fxReturn = ctx.createGain();
    fxReturn.gain.value = 1.0;
    
    // ========== Filter FX ==========
    // Filter replaces the dry signal when enabled (not additive)
    const filterFX = ctx.createBiquadFilter();
    filterFX.type = 'lowpass';
    filterFX.frequency.value = 1000; // Start at midpoint
    filterFX.Q.value = 1;
    
    // Wet path (filtered signal)
    const filterGain = ctx.createGain();
    filterGain.gain.value = 0; // Disabled by default (wet = 0)
    
    // Dry path (unfiltered signal) - this IS the main signal path
    const filterDryGain = ctx.createGain();
    filterDryGain.gain.value = 1.0; // Enabled by default (dry = 1)
    
    // Both filter wet and dry go to fxReturn
    fxSend.connect(filterFX).connect(filterGain).connect(fxReturn);
    fxSend.connect(filterDryGain).connect(fxReturn);
    
    // ========== Delay FX ==========
    // Delay is additive (adds echoes to the signal)
    const delayNode = ctx.createDelay(2.0); // Max 2 second delay
    delayNode.delayTime.value = 0.375; // Default ~3/8 note at 120 BPM
    
    const delayFeedback = ctx.createGain();
    delayFeedback.gain.value = 0; // No feedback by default
    
    const delayWetGain = ctx.createGain();
    delayWetGain.gain.value = 0; // Disabled by default
    
    const delayDryGain = ctx.createGain();
    delayDryGain.gain.value = 1.0;
    
    // Delay with feedback loop - signal goes from fxSend, wet output added to fxReturn
    fxSend.connect(delayNode).connect(delayWetGain).connect(fxReturn);
    delayNode.connect(delayFeedback).connect(delayNode); // Feedback loop
    // Note: delayDryGain controls the original signal level, managed in setDelayFX
    
    // ========== Flanger FX ==========
    const flangerDelay = ctx.createDelay(0.02); // Max 20ms for flanger
    flangerDelay.delayTime.value = 0.003; // 3ms base delay
    
    const flangerLfo = ctx.createOscillator();
    flangerLfo.type = 'sine';
    flangerLfo.frequency.value = 0.5; // 0.5 Hz rate
    
    const flangerLfoGain = ctx.createGain();
    flangerLfoGain.gain.value = 0; // Disabled by default (modulation depth)
    
    const flangerFeedback = ctx.createGain();
    flangerFeedback.gain.value = 0;
    
    const flangerWetGain = ctx.createGain();
    flangerWetGain.gain.value = 0; // Disabled by default
    
    // Connect flanger
    flangerLfo.connect(flangerLfoGain).connect(flangerDelay.delayTime);
    fxSend.connect(flangerDelay).connect(flangerWetGain).connect(fxReturn);
    flangerDelay.connect(flangerFeedback).connect(flangerDelay);
    
    // Start LFO
    flangerLfo.start();
    
    // ========== Reverb FX (simplified - convolver) ==========
    // We'll create an impulse response programmatically for simplicity
    // Reverb is additive (only adds wet signal)
    const reverbConvolver = ctx.createConvolver();
    createReverbImpulse(ctx, reverbConvolver, 0.5, 0.5);
    
    const reverbWetGain = ctx.createGain();
    reverbWetGain.gain.value = 0; // Disabled by default
    
    const reverbDryGain = ctx.createGain();
    reverbDryGain.gain.value = 1.0; // Kept for compatibility but not used
    
    // Reverb wet goes to fxReturn (additive)
    fxSend.connect(reverbConvolver).connect(reverbWetGain).connect(fxReturn);
    // Note: no separate dry path for reverb - filter handles the main signal path
    
    // Store references based on deck
    if (deck === 'A') {
      this.fxSendA = fxSend;
      this.fxReturnA = fxReturn;
      this.filterFXA = filterFX;
      this.filterFXGainA = filterGain;
      this.filterDryGainA = filterDryGain;
      this.delayNodeA = delayNode;
      this.delayFeedbackA = delayFeedback;
      this.delayWetGainA = delayWetGain;
      this.delayDryGainA = delayDryGain;
      this.flangerDelayA = flangerDelay;
      this.flangerLfoA = flangerLfo;
      this.flangerLfoGainA = flangerLfoGain;
      this.flangerFeedbackA = flangerFeedback;
      this.flangerWetGainA = flangerWetGain;
      this.reverbConvolverA = reverbConvolver;
      this.reverbWetGainA = reverbWetGain;
      this.reverbDryGainA = reverbDryGain;
    } else {
      this.fxSendB = fxSend;
      this.fxReturnB = fxReturn;
      this.filterFXB = filterFX;
      this.filterFXGainB = filterGain;
      this.filterDryGainB = filterDryGain;
      this.delayNodeB = delayNode;
      this.delayFeedbackB = delayFeedback;
      this.delayWetGainB = delayWetGain;
      this.delayDryGainB = delayDryGain;
      this.flangerDelayB = flangerDelay;
      this.flangerLfoB = flangerLfo;
      this.flangerLfoGainB = flangerLfoGain;
      this.flangerFeedbackB = flangerFeedback;
      this.flangerWetGainB = flangerWetGain;
      this.reverbConvolverB = reverbConvolver;
      this.reverbWetGainB = reverbWetGain;
      this.reverbDryGainB = reverbDryGain;
    }
    
    console.log(`🎧 FX chain created for Deck ${deck}`);
  }

  /**
   * Create the centralized Beat FX chain for master-targeted effects.
   * Deck A/B Beat FX can reuse deck FX nodes, but master needs its own
   * post-mix, pre-limiter processing path.
   */
  private createMasterBeatFXChain(ctx: AudioContext): void {
    this.masterBeatFXInput = ctx.createGain();
    this.masterBeatFXDryGain = ctx.createGain();
    this.masterBeatFXOutput = ctx.createGain();
    this.masterBeatFXDryGain.gain.value = 1;

    this.masterBeatFXInput.connect(this.masterBeatFXDryGain).connect(this.masterBeatFXOutput);

    this.masterBeatFXDelay = ctx.createDelay(2.0);
    this.masterBeatFXDelay.delayTime.value = 0.5;
    this.masterBeatFXDelayFeedback = ctx.createGain();
    this.masterBeatFXDelayFeedback.gain.value = 0;
    this.masterBeatFXDelayWetGain = ctx.createGain();
    this.masterBeatFXDelayWetGain.gain.value = 0;
    this.masterBeatFXInput
      .connect(this.masterBeatFXDelay)
      .connect(this.masterBeatFXDelayWetGain)
      .connect(this.masterBeatFXOutput);
    this.masterBeatFXDelay
      .connect(this.masterBeatFXDelayFeedback)
      .connect(this.masterBeatFXDelay);

    this.masterBeatFXFilter = ctx.createBiquadFilter();
    this.masterBeatFXFilter.type = 'lowpass';
    this.masterBeatFXFilter.frequency.value = 20000;
    this.masterBeatFXFilter.Q.value = 1;
    this.masterBeatFXFilterWetGain = ctx.createGain();
    this.masterBeatFXFilterWetGain.gain.value = 0;
    this.masterBeatFXInput
      .connect(this.masterBeatFXFilter)
      .connect(this.masterBeatFXFilterWetGain)
      .connect(this.masterBeatFXOutput);

    this.masterBeatFXFlangerDelay = ctx.createDelay(0.02);
    this.masterBeatFXFlangerDelay.delayTime.value = 0.003;
    this.masterBeatFXFlangerLfo = ctx.createOscillator();
    this.masterBeatFXFlangerLfo.type = 'sine';
    this.masterBeatFXFlangerLfo.frequency.value = 0.5;
    this.masterBeatFXFlangerLfoGain = ctx.createGain();
    this.masterBeatFXFlangerLfoGain.gain.value = 0;
    this.masterBeatFXFlangerFeedback = ctx.createGain();
    this.masterBeatFXFlangerFeedback.gain.value = 0;
    this.masterBeatFXFlangerWetGain = ctx.createGain();
    this.masterBeatFXFlangerWetGain.gain.value = 0;
    this.masterBeatFXFlangerLfo
      .connect(this.masterBeatFXFlangerLfoGain)
      .connect(this.masterBeatFXFlangerDelay.delayTime);
    this.masterBeatFXInput
      .connect(this.masterBeatFXFlangerDelay)
      .connect(this.masterBeatFXFlangerWetGain)
      .connect(this.masterBeatFXOutput);
    this.masterBeatFXFlangerDelay
      .connect(this.masterBeatFXFlangerFeedback)
      .connect(this.masterBeatFXFlangerDelay);
    this.masterBeatFXFlangerLfo.start();

    this.masterBeatFXReverb = ctx.createConvolver();
    createReverbImpulse(ctx, this.masterBeatFXReverb, 0.5, 0.5);
    this.masterBeatFXReverbWetGain = ctx.createGain();
    this.masterBeatFXReverbWetGain.gain.value = 0;
    this.masterBeatFXInput
      .connect(this.masterBeatFXReverb)
      .connect(this.masterBeatFXReverbWetGain)
      .connect(this.masterBeatFXOutput);
  }

  /**
   * Create a simple algorithmic reverb impulse response
   */

  /**
   * Set up event listeners for audio elements
   */
  private setupEventListeners(): void {
    this.bindDeckSourceListeners('A', this.deckSourceA);
    this.bindDeckSourceListeners('B', this.deckSourceB);
  }

  private bindDeckSourceListeners(deck: DeckId, source: DeckSource | null): void {
    const prior = this.sourceListeners[deck];
    if (prior) {
      if (prior.source instanceof StemDeckSource) prior.source.onScratchEvent = null;
      prior.source.removeEventListener('ended', prior.ended);
      prior.source.removeEventListener('loadedmetadata', prior.loadedmetadata);
      prior.source.removeEventListener('timeupdate', prior.timeupdate);
      delete this.sourceListeners[deck];
    }
    if (!source) return;
    const isCurrent = () => this.getDeckSource(deck) === source;
    const listeners = {
      source,
      ended: () => { if (isCurrent()) { this.onTrackEnd?.(deck); useStore.getState().setDeckPlaying(deck, false); } },
      loadedmetadata: () => { if (isCurrent()) useStore.getState().setDeckDuration(deck, source.getDuration() || 0); },
      timeupdate: () => { if (isCurrent()) this.wrapActiveLoops(); },
    };
    source.addEventListener('ended', listeners.ended);
    source.addEventListener('loadedmetadata', listeners.loadedmetadata);
    source.addEventListener('timeupdate', listeners.timeupdate);
    if (source instanceof StemDeckSource) source.onScratchEvent = event => { if (isCurrent()) this.handleScratchMessage(deck, event); };
    this.sourceListeners[deck] = listeners;
  }

  private getDeckSource(deck: DeckId): DeckSource | null {
    return deck === 'A' ? this.deckSourceA : this.deckSourceB;
  }

  private getStemDeckSource(deck: DeckId): StemDeckSource | null {
    const source = this.getDeckSource(deck);
    return source instanceof StemDeckSource ? source : null;
  }

  async setStemMode(deck: DeckId, mode: 'full' | 'stems'): Promise<void> {
    if (deck === 'A') ++this.stemControlGenerationA; else ++this.stemControlGenerationB;
    const source = this.getStemDeckSource(deck);
    if (!source) return;
    this.endScratch(deck, 0, false);
    if (mode === 'stems') {
      this.clearScratchAudio(deck);
      this.setDeckLoopOnSource(deck);
    }
    const generation = this.getDeckLoadGeneration(deck);
    await source.setStemMode(mode);
    const stemStatus = source.getStemStatus();
    if (stemStatus.mode !== 'stems') {
      const url = this.deckAudioUrls[deck];
      if (url && generation === this.getDeckLoadGeneration(deck) && !source.bufferedScratchPort
        && !this.scratchNodes[deck] && !this.scratchLoads[deck] && !this.scratchQueue[deck]) {
        this.queueScratchAudio(deck, url, generation);
      }
      return;
    }
    this.setDeckLoopOnSource(deck);
    if (this.audioContext?.state === 'suspended' && this.isPlaying(deck)) await this.audioContext.resume();
  }

  setStemGain(deck: DeckId, bus: StemBus, gain: number): void { if (deck === 'A') ++this.stemControlGenerationA; else ++this.stemControlGenerationB; this.getStemDeckSource(deck)?.setStemGain(bus, gain); }
  setStemMuted(deck: DeckId, bus: StemBus, muted: boolean): void { if (deck === 'A') ++this.stemControlGenerationA; else ++this.stemControlGenerationB; this.getStemDeckSource(deck)?.setStemMuted(bus, muted); }
  setStemSolo(deck: DeckId, bus: StemBus, solo: boolean): void { if (deck === 'A') ++this.stemControlGenerationA; else ++this.stemControlGenerationB; this.getStemDeckSource(deck)?.setStemSolo(bus, solo); }
  getStemControlGeneration(deck: DeckId): number { return deck === 'A' ? this.stemControlGenerationA : this.stemControlGenerationB; }
  getStemState(deck: DeckId): StemDeckState {
    return this.getStemDeckSource(deck)?.getStemState() ?? {
      vocals: { gain: 1, muted: false, solo: false }, drums: { gain: 1, muted: false, solo: false },
      bass: { gain: 1, muted: false, solo: false }, music: { gain: 1, muted: false, solo: false },
    };
  }
  getStemStatus(deck: DeckId): StemDeckStatus {
    return this.getStemDeckSource(deck)?.getStemStatus() ?? {
      mode: 'fallback', available: false, bufferedSeconds: 0, underruns: 0,
      supportsKeyLock: true, supportsScratch: true, supportsSampleAccurateLoop: false,
    };
  }

  /** Track identity belonging to the currently loaded source, independent of Zustand. */
  getDeckLoadedTrackId(deck: DeckId): string | null {
    return deck === 'A' ? this.loadedTrackIdA : this.loadedTrackIdB;
  }

  /** Restore non-transport engine controls after a guarded source reload. */
  async restoreDeckMixState(
    deck: DeckId,
    deckState: DeckState,
    keyLock: boolean,
    stemMode: StemDeckStatus['mode'],
    stemState: StemDeckState,
    expectedStemControlGeneration: number,
    stillOwned: () => boolean,
  ): Promise<void> {
    const source = this.getDeckSource(deck);
    if (!source?.isLoaded()) throw new Error(`Deck ${deck} source is not loaded`);
    if (this.getStemControlGeneration(deck) !== expectedStemControlGeneration || !stillOwned()) throw new Error('Deck restore ownership changed');

    const stemSource = this.getStemDeckSource(deck);
    const currentStemStatus = stemSource?.getStemStatus();
    if (stemMode === 'stems' || stemMode === 'full') {
      if (!stemSource || !currentStemStatus?.available) throw new Error(`Deck ${deck} stem source is unavailable`);
      await stemSource.setStemMode(stemMode);
      if (this.getStemControlGeneration(deck) !== expectedStemControlGeneration || !stillOwned()) throw new Error('Deck restore ownership changed');
      if (stemSource.getStemStatus().mode !== stemMode) throw new Error(`Deck ${deck} could not restore ${stemMode} mode`);
    } else if (currentStemStatus?.mode !== 'fallback') {
      throw new Error(`Deck ${deck} fallback source mode was not restored`);
    }

    // The async stem transition is the last yield point. Recheck ownership
    // before touching any synchronous mixer or transport controls.
    if (this.getStemControlGeneration(deck) !== expectedStemControlGeneration || !stillOwned()) throw new Error('Deck restore ownership changed');

    this.setVolume(deck, deckState.volume);
    this.setEQ(deck, 'low', deckState.eq.low);
    this.setEQ(deck, 'mid', deckState.eq.mid);
    this.setEQ(deck, 'high', deckState.eq.high);
    this.setTempo(deck, deckState.tempo);

    this.setFilterFX(deck, deckState.fx.filter.enabled, deckState.fx.filter.type, deckState.fx.filter.frequency, deckState.fx.filter.resonance);
    this.setDelayFX(deck, deckState.fx.delay.enabled, deckState.fx.delay.time, deckState.fx.delay.feedback, deckState.fx.delay.mix);
    this.setFlangerFX(deck, deckState.fx.flanger.enabled, deckState.fx.flanger.rate, deckState.fx.flanger.depth, deckState.fx.flanger.feedback);
    this.setReverbFX(deck, deckState.fx.reverb.enabled, deckState.fx.reverb.roomSize, deckState.fx.reverb.damping, deckState.fx.reverb.mix);
    source.setLoop(deckState.loop.start, deckState.loop.end, deckState.loop.enabled);
    source.setKeyLock(keyLock);
    this.setCueEnabled(deck, deckState.cueEnabled);
    for (const bus of ['vocals', 'drums', 'bass', 'music'] as const) {
      stemSource?.setStemGain(bus, stemState[bus].gain);
      stemSource?.setStemMuted(bus, stemState[bus].muted);
      stemSource?.setStemSolo(bus, stemState[bus].solo);
    }
  }

  private setDeckLoopOnSource(deck: DeckId): void {
    const source = this.getDeckSource(deck);
    if (!source) return;
    const deckState = deck === 'A' ? useStore.getState().djDeckA : useStore.getState().djDeckB;
    source.setLoop(deckState.loop.start, deckState.loop.end, deckState.loop.enabled);
    this.reconcileLoopTicker();
  }

  // ============================================================================
  // Deck Operations
  // ============================================================================

  /**
   * Load a track to a deck
   */
  async loadTrack(deck: DeckId, track: Song): Promise<void> {
    const source = this.getDeckSource(deck);
    if (!source) {
      console.error(`🎧 DJ Audio: Deck source for Deck ${deck} not available`);
      throw new Error('Audio engine not initialized');
    }

    const generation = deck === 'A' ? ++this.trackLoadGenerationA : ++this.trackLoadGenerationB;
    if (deck === 'A') this.activeTrackLoadGenerationA = generation; else this.activeTrackLoadGenerationB = generation;
    if (deck === 'A') this.loadedTrackIdA = null; else this.loadedTrackIdB = null;
    delete this.deckTracks[deck];

    this.clearScratchAudio(deck);
    this.resetAutoGain(deck);
    delete this.deckAudioUrls[deck];
    console.log(`🎧 DJ Audio: Loading track to Deck ${deck}: ${track.title}`);
    let audioUrl: string;
    try { audioUrl = await source.load(track); }
    catch (error) {
      if (deck === 'A' && this.activeTrackLoadGenerationA === generation) this.activeTrackLoadGenerationA = null;
      if (deck === 'B' && this.activeTrackLoadGenerationB === generation) this.activeTrackLoadGenerationB = null;
      if ((error as Error).name === 'AbortError') throw error;
      if (String((error as Error).message).startsWith('Timeout loading track:')) {
        console.error(`🎧 DJ Audio: Timeout loading track to Deck ${deck}`);
      } else {
        console.error(`🎧 DJ Audio: Error loading track to Deck ${deck}: ${(error as Error).message}`, error);
      }
      throw error;
    }

    if (deck === 'A' && this.activeTrackLoadGenerationA === generation) this.activeTrackLoadGenerationA = null;
    if (deck === 'B' && this.activeTrackLoadGenerationB === generation) this.activeTrackLoadGenerationB = null;

    console.log(`🎧 Loaded track to Deck ${deck}: ${track.title}`);

    if (generation !== (deck === 'A' ? this.trackLoadGenerationA : this.trackLoadGenerationB)) return;
    if (deck === 'A') this.loadedTrackIdA = track.id; else this.loadedTrackIdB = track.id;
    this.deckTracks[deck] = track;
    this.deckAudioUrls[deck] = audioUrl;
    if (!(source instanceof StemDeckSource && source.getStemStatus().mode === 'stems')) this.queueScratchAudio(deck, audioUrl, generation);

    this.prepareAutoGain(deck, track, audioUrl, generation);
  }

  private autoGainLoads: Partial<Record<DeckId, AbortController>> = {};
  private deckTracks: Partial<Record<DeckId, Song>> = {};

  private resetAutoGain(deck: DeckId): void {
    this.autoGainLoads[deck]?.abort();
    delete this.autoGainLoads[deck];
    this.setAutoGainFactor(deck, 1);
  }

  private prepareAutoGain(deck: DeckId, track: Song, audioUrl: string, generation: number): void {
    const mixer = useStore.getState().djMixer;
    if (!(deck === "A" ? mixer.autoGainA : mixer.autoGainB)) return;
    if (typeof track.replayGainDb === "number" && Number.isFinite(track.replayGainDb)) {
      const peakLimit = track.replayPeak && track.replayPeak > 0 ? 0.707 / track.replayPeak : 3;
      this.setAutoGainFactor(deck, Math.min(3, peakLimit, 10 ** (track.replayGainDb / 20)));
      return;
    }
    void this.analyzeAutoGain(deck, audioUrl, generation);
  }

  private setAutoGainFactor(deck: DeckId, factor: number): void {
    if (this.getAutoGainFactor(deck) === factor) return;
    if (deck === "A") this.autoGainFactorA = factor;
    else this.autoGainFactorB = factor;
    this.applyAutoGain(deck);
  }

  private async analyzeAutoGain(deck: DeckId, audioUrl: string, generation: number): Promise<void> {
    const context = this.audioContext;
    if (!context) return;
    this.autoGainLoads[deck]?.abort();
    const controller = new AbortController();
    this.autoGainLoads[deck] = controller;
    const current = () => !controller.signal.aborted && context === this.audioContext && generation === this.getDeckLoadGeneration(deck);
    try {
      const response = await fetch(audioUrl, { signal: controller.signal });
      if (!response.ok) throw new Error("Unable to read audio for auto-gain");
      const bytes = await response.arrayBuffer();
      if (!current()) return;
      const buffer = await context.decodeAudioData(bytes);
      if (!current()) return;
      let peak = 0;
      for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
        for (const sample of buffer.getChannelData(channel)) peak = Math.max(peak, Math.abs(sample));
      }
      this.setAutoGainFactor(deck, peak > 0.01 ? Math.min(3, 0.707 / peak) : 1);
    } catch (error) {
      if (current()) console.warn("DJ auto-gain unavailable", error);
    } finally {
      if (this.autoGainLoads[deck] === controller) delete this.autoGainLoads[deck];
    }
  }

  /**
   * Apply the auto-gain factor to the deck's gain node.
   * Multiplies auto-gain factor with the user's volume setting.
   */
  private applyAutoGain(deck: DeckId): void {
    const gainNode = deck === 'A' ? this.gainNodeA : this.gainNodeB;
    if (!gainNode || !this.audioContext) return;
    
    const storeState = useStore.getState();
    const deckState = deck === 'A' ? storeState.djDeckA : storeState.djDeckB;
    const enabled = deck === "A" ? storeState.djMixer.autoGainA : storeState.djMixer.autoGainB;
    const autoGainFactor = enabled ? (deck === "A" ? this.autoGainFactorA : this.autoGainFactorB) : 1;
    
    const effectiveGain = deckState.volume * autoGainFactor;
    gainNode.gain.setValueAtTime(
      Math.max(0, Math.min(3, effectiveGain)),
      this.audioContext.currentTime
    );
  }

  /**
   * Get the current auto-gain factor for a deck
   */
  getAutoGainFactor(deck: DeckId): number {
    return deck === 'A' ? this.autoGainFactorA : this.autoGainFactorB;
  }

  /**
   * Unload a deck
   */
  unloadDeck(deck: DeckId): void {
    if (deck === 'A') { ++this.trackLoadGenerationA; this.activeTrackLoadGenerationA = null; }
    else { ++this.trackLoadGenerationB; this.activeTrackLoadGenerationB = null; }
    if (deck === 'A') this.loadedTrackIdA = null; else this.loadedTrackIdB = null;
    delete this.deckTracks[deck];
    this.clearScratchAudio(deck);
    this.resetAutoGain(deck);
    delete this.deckAudioUrls[deck];
    this.getDeckSource(deck)?.unload();
    this.reconcileLoopTicker();
  }

  /** Monotonic operation epoch used by reversible off-air preview sessions. */
  getDeckLoadGeneration(deck: DeckId): number {
    return deck === 'A' ? this.trackLoadGenerationA : this.trackLoadGenerationB;
  }

  /** True while the current generation is still awaiting its source load. */
  isDeckLoading(deck: DeckId): boolean {
    return deck === 'A'
      ? this.activeTrackLoadGenerationA === this.trackLoadGenerationA
      : this.activeTrackLoadGenerationB === this.trackLoadGenerationB;
  }

  /**
   * Audition two independent sources directly through the headphone cue bus.
   * The live deck sources and master graph are never sought, paused, or swapped.
   */
  async startSynchronizedPreview(
    referenceTrack: Song,
    candidateTrack: Song,
    options: {
      referencePosition: number;
      candidatePosition: number;
      referenceTempo: number;
      candidateTempo: number;
      stillOwned: () => boolean;
      signal?: AbortSignal;
    },
  ): Promise<SynchronizedPreviewSources> {
    const context = this.audioContext;
    const cueBus = this.headphoneCueMix;
    if (!context || !cueBus) throw new Error('Headphone preview audio is unavailable');

    let reference: DeckSource | null = null;
    let candidate: DeckSource | null = null;
    let referenceGain: GainNode | null = null;
    let candidateGain: GainNode | null = null;
    let referenceConnected = false;
    let candidateConnected = false;
    let disposed = false;
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      reference?.pause();
      candidate?.pause();
      if (referenceConnected && reference && referenceGain) {
        try { reference.outputNode.disconnect(referenceGain); } catch { /* already disconnected */ }
        try { referenceGain.disconnect(cueBus); } catch { /* already disconnected */ }
      }
      if (candidateConnected && candidate && candidateGain) {
        try { candidate.outputNode.disconnect(candidateGain); } catch { /* already disconnected */ }
        try { candidateGain.disconnect(cueBus); } catch { /* already disconnected */ }
      }
      referenceConnected = false;
      candidateConnected = false;
      reference?.dispose();
      candidate?.dispose();
      options.signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => dispose();
    const ensureOwned = () => {
      if (options.signal?.aborted) {
        const error = new Error('Test Mix preview was cancelled');
        error.name = 'AbortError';
        throw error;
      }
      if (!options.stillOwned()) throw new Error('Test Mix ownership changed during synchronized preview');
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });

    try {
      const referenceSource = this.createSynchronizedPreviewSource(context);
      reference = referenceSource;
      const candidateSource = this.createSynchronizedPreviewSource(context);
      candidate = candidateSource;
      const referenceOutputGain = context.createGain();
      referenceGain = referenceOutputGain;
      const candidateOutputGain = context.createGain();
      candidateGain = candidateOutputGain;
      referenceOutputGain.gain.value = 0.5;
      candidateOutputGain.gain.value = 0.5;
      ensureOwned();
      await Promise.all([referenceSource.load(referenceTrack), candidateSource.load(candidateTrack)]);
      ensureOwned();
      referenceSource.seek(options.referencePosition);
      candidateSource.seek(options.candidatePosition);
      referenceSource.setTempo(options.referenceTempo);
      candidateSource.setTempo(options.candidateTempo);
      // Do not engage time/pitch-preserving processing. Playback-rate tempo
      // changes pitch naturally until a qualified key-lock path exists.
      referenceSource.setKeyLock(false);
      candidateSource.setKeyLock(false);
      referenceSource.outputNode.connect(referenceOutputGain);
      referenceConnected = true;
      referenceOutputGain.connect(cueBus);
      candidateSource.outputNode.connect(candidateOutputGain);
      candidateConnected = true;
      candidateOutputGain.connect(cueBus);
      ensureOwned();
      await Promise.all([referenceSource.play(), candidateSource.play()]);
      ensureOwned();
      return { reference: referenceSource, candidate: candidateSource, dispose };
    } catch (error) {
      dispose();
      throw error;
    }
  }

  /** Fully load a candidate into a detached source without mutating the active deck. */
  async prepareTrack(deck: DeckId, track: Song): Promise<PreparedDeckTrack> {
    const context = this.audioContext;
    const expectedSource = this.getDeckSource(deck);
    if (!context || !expectedSource) throw new Error('Audio engine is not initialized');
    const source = this.createPreparedSource(context);
    const expectedLoadGeneration = this.getDeckLoadGeneration(deck);
    try {
      const audioURL = await source.load(track);
      return { deck, track, source, expectedSource, expectedLoadGeneration, audioURL, state: 'prepared' };
    } catch (error) {
      source.dispose();
      throw error;
    }
  }

  /** Copy source-local mix state onto a detached candidate before it is audible. */
  async configurePreparedTrack(
    prepared: PreparedDeckTrack,
    deckState: DeckState,
    keyLock: boolean,
    stemMode: StemDeckStatus['mode'],
    stemState: StemDeckState,
  ): Promise<void> {
    if (prepared.state !== 'prepared') throw new Error('Prepared source is no longer available');
    const stem = prepared.source;
    if (stemMode === 'stems' || stemMode === 'full') {
      const status = stem.getStemStatus();
      if (!status.available) throw new Error(`Prepared source cannot restore ${stemMode} mode`);
      await stem.setStemMode(stemMode);
      if (prepared.state !== 'prepared' || stem.getStemStatus().mode !== stemMode) throw new Error('Prepared source mode changed');
    }
    stem.setTempo(deckState.tempo);
    stem.setKeyLock(keyLock);
    stem.setLoop(deckState.loop.start, deckState.loop.end, deckState.loop.enabled);
    for (const bus of ['vocals', 'drums', 'bass', 'music'] as const) {
      stem.setStemGain(bus, stemState[bus].gain);
      stem.setStemMuted(bus, stemState[bus].muted);
      stem.setStemSolo(bus, stemState[bus].solo);
    }
  }

  /**
   * Atomically install a detached source after a synchronous final ownership check.
   * Returns the exact prior source so it can be restored without reloading it.
   */
  commitPreparedTrack(
    prepared: PreparedDeckTrack,
    stillOwned: () => boolean,
    originalTransport?: { position: number; wasPlaying: boolean },
  ): RetainedDeckSource | null {
    const { deck, source } = prepared;
    const current = this.getDeckSource(deck);
    if (prepared.state !== 'prepared' || current !== prepared.expectedSource
      || this.getDeckLoadGeneration(deck) !== prepared.expectedLoadGeneration || !stillOwned()) {
      this.discardPreparedTrack(prepared);
      return null;
    }
    const gain = deck === 'A' ? this.gainNodeA : this.gainNodeB;
    if (!gain) { this.discardPreparedTrack(prepared); return null; }
    const retained: RetainedDeckSource = {
      deck, source: current, trackId: this.getDeckLoadedTrackId(deck),
      audioURL: this.deckAudioUrls[deck], autoGainFactor: this.getAutoGainFactor(deck),
      position: originalTransport?.position ?? current.getPosition(),
      wasPlaying: originalTransport?.wasPlaying ?? current.isPlaying(),
      committedSource: source, committedLoadGeneration: this.getDeckLoadGeneration(deck) + 1, state: 'retained',
    };
    current.pause();
    this.clearScratchAudio(deck);
    this.bindDeckSourceListeners(deck, null);
    try {
      current.outputNode.disconnect(gain);
      source.outputNode.connect(gain);
    } catch (error) {
      try { source.outputNode.disconnect(gain); } catch { /* no connection */ }
      try { current.outputNode.connect(gain); } catch { /* engine is no longer safely swappable */ }
      this.bindDeckSourceListeners(deck, current);
      if (retained.wasPlaying) void current.play().then(() => this.reconcileLoopTicker());
      this.discardPreparedTrack(prepared);
      console.error(`Unable to connect prepared source for Deck ${deck}`, error);
      return null;
    }
    this.resetAutoGain(deck);
    this.setActiveDeckSource(deck, source);
    this.bindDeckSourceListeners(deck, source);
    if (deck === 'A') { ++this.trackLoadGenerationA; this.loadedTrackIdA = prepared.track.id; }
    else { ++this.trackLoadGenerationB; this.loadedTrackIdB = prepared.track.id; }
    this.deckTracks[deck] = prepared.track;
    prepared.state = 'committed';
    this.deckAudioUrls[deck] = prepared.audioURL;
    if (!(source instanceof StemDeckSource && source.getStemStatus().mode === 'stems')) this.queueScratchAudio(deck, this.deckAudioUrls[deck]!, this.getDeckLoadGeneration(deck));
    this.prepareAutoGain(deck, prepared.track, this.deckAudioUrls[deck]!, this.getDeckLoadGeneration(deck));
    return retained;
  }

  discardPreparedTrack(prepared: PreparedDeckTrack): void {
    if (prepared.state !== 'prepared') return;
    prepared.state = 'discarded';
    prepared.source.dispose();
  }

  /** Restore the retained source synchronously, or discard it if ownership moved. */
  restoreRetainedDeckSource(retained: RetainedDeckSource, stillOwned: () => boolean, beforeResume?: () => void): boolean {
    const { deck, source } = retained;
    const current = this.getDeckSource(deck);
    if (retained.state !== 'retained') return false;
    if (current !== retained.committedSource || this.getDeckLoadGeneration(deck) !== retained.committedLoadGeneration || !stillOwned()) {
      this.discardRetainedDeckSource(retained);
      return false;
    }
    const gain = deck === 'A' ? this.gainNodeA : this.gainNodeB;
    if (!gain) { this.discardRetainedDeckSource(retained); return false; }
    current.pause();
    this.bindDeckSourceListeners(deck, null);
    try {
      current.outputNode.disconnect(gain);
      source.outputNode.connect(gain);
    } catch (error) {
      try { source.outputNode.disconnect(gain); } catch { /* no connection */ }
      try { current.outputNode.connect(gain); } catch { /* preserve current reference */ }
      this.bindDeckSourceListeners(deck, current);
      console.error(`Unable to restore retained source for Deck ${deck}`, error);
      this.discardRetainedDeckSource(retained);
      return false;
    }
    this.clearScratchAudio(deck);
    this.resetAutoGain(deck);
    this.setActiveDeckSource(deck, source);
    this.bindDeckSourceListeners(deck, source);
    source.seek(retained.position);
    if (deck === 'A') { ++this.trackLoadGenerationA; this.loadedTrackIdA = retained.trackId; }
    else { ++this.trackLoadGenerationB; this.loadedTrackIdB = retained.trackId; }
    retained.state = "restored";
    if (retained.audioURL) this.deckAudioUrls[deck] = retained.audioURL;
    else delete this.deckAudioUrls[deck];
    beforeResume?.();
    this.setAutoGainFactor(deck, retained.autoGainFactor);
    if (retained.audioURL && !(source instanceof StemDeckSource && source.getStemStatus().mode === "stems")) {
      this.queueScratchAudio(deck, retained.audioURL, this.getDeckLoadGeneration(deck));
    }
    current.dispose();
    if (retained.wasPlaying) void source.play().then(() => this.reconcileLoopTicker());
    return true;
  }

  applyDeckMixSnapshot(deck: DeckId, state: DeckState, keyLock: boolean, stems: StemDeckState): void {
    const source = this.getDeckSource(deck);
    if (!source) throw new Error(`Deck ${deck} source is unavailable`);
    this.setVolume(deck, state.volume);
    this.setEQ(deck, 'low', state.eq.low);
    this.setEQ(deck, 'mid', state.eq.mid);
    this.setEQ(deck, 'high', state.eq.high);
    this.setTempo(deck, state.tempo);
    this.setFilterFX(deck, state.fx.filter.enabled, state.fx.filter.type, state.fx.filter.frequency, state.fx.filter.resonance);
    this.setDelayFX(deck, state.fx.delay.enabled, state.fx.delay.time, state.fx.delay.feedback, state.fx.delay.mix);
    this.setFlangerFX(deck, state.fx.flanger.enabled, state.fx.flanger.rate, state.fx.flanger.depth, state.fx.flanger.feedback);
    this.setReverbFX(deck, state.fx.reverb.enabled, state.fx.reverb.roomSize, state.fx.reverb.damping, state.fx.reverb.mix);
    source.setLoop(state.loop.start, state.loop.end, state.loop.enabled);
    source.setKeyLock(keyLock);
    this.setCueEnabled(deck, state.cueEnabled);
    const stem = this.getStemDeckSource(deck);
    for (const bus of ['vocals', 'drums', 'bass', 'music'] as const) {
      stem?.setStemGain(bus, stems[bus].gain);
      stem?.setStemMuted(bus, stems[bus].muted);
      stem?.setStemSolo(bus, stems[bus].solo);
    }
  }

  discardRetainedDeckSource(retained: RetainedDeckSource): void {
    if (retained.state !== 'retained') return;
    retained.state = 'discarded';
    retained.source.dispose();
  }

  private setActiveDeckSource(deck: DeckId, source: DeckSource): void {
    if (deck === 'A') this.deckSourceA = source;
    else this.deckSourceB = source;
    this.reconcileLoopTicker();
  }

  /** User-visible transport actions, separate from natural playback position updates. */
  getDeckTransportControlGeneration(deck: DeckId): number {
    return deck === 'A' ? this.transportControlGenerationA : this.transportControlGenerationB;
  }

  private bumpTransportControlGeneration(deck: DeckId): void {
    if (deck === 'A') ++this.transportControlGenerationA; else ++this.transportControlGenerationB;
  }

  /**
   * Play a deck
   */
  async play(deck: DeckId): Promise<void> {
    this.bumpTransportControlGeneration(deck);
    const scratch = deck === 'A' ? this.scratchStateA : this.scratchStateB;
    if (scratch) { scratch.wasPlaying = true; return; }
    const source = this.getDeckSource(deck);
    if (source?.isLoaded()) {
      // Resume audio context if needed
      if (this.audioContext?.state === 'suspended') {
        await this.audioContext.resume();
      }
      await source.play();
      this.reconcileLoopTicker();
    }
  }

  /**
   * Pause a deck
   */
  pause(deck: DeckId): void {
    this.bumpTransportControlGeneration(deck);
    const scratch = deck === 'A' ? this.scratchStateA : this.scratchStateB;
    if (scratch) scratch.wasPlaying = false;
    if (scratch?.coasting) this.endScratch(deck, 0, false);
    this.getDeckSource(deck)?.pause();
    this.reconcileLoopTicker();
  }

  /**
   * Toggle play/pause
   */
  async togglePlay(deck: DeckId): Promise<boolean> {
    const source = this.getDeckSource(deck);
    if (!source?.isLoaded()) return false;

    const scratch = deck === 'A' ? this.scratchStateA : this.scratchStateB;
    if (scratch ? !scratch.wasPlaying : !source.isPlaying()) {
      await this.play(deck);
      return true;
    } else {
      this.pause(deck);
      return false;
    }
  }

  /**
   * Seek to position (in seconds)
   */
  seek(deck: DeckId, position: number): void {
    this.bumpTransportControlGeneration(deck);
    this.endScratch(deck);
    this.getDeckSource(deck)?.seek(position);
  }

  // ============================================================================
  // Vinyl Scratch / Jog Wheel
  // ============================================================================

  private scratchNodes: Partial<Record<DeckId, AudioWorkletNode>> = {};
  private scratchReady: Partial<Record<DeckId, boolean>> = {};
  private scratchLoads: Partial<Record<DeckId, AbortController>> = {};
  private scratchQueue: Partial<Record<DeckId, { url: string; generation: number }>> = {};
  private scratchBytes: Partial<Record<DeckId, number>> = {};
  private loopBufferBytes: Partial<Record<DeckId, number>> = {};
  private scratchTimer: ReturnType<typeof setTimeout> | undefined;
  private scratchPreparing = false;
  private static readonly scratchBudget = 192 * 1024 * 1024;
  private static readonly loopBufferBudget = 128 * 1024 * 1024;
  private scratchModule: Promise<void> | null = null;
  private scratchToken = 0;
  private deckAudioUrls: Partial<Record<DeckId, string>> = {};

  /** Stem mode scratches the buffered stems in the stem worklet; otherwise the decoded full track. */
  private scratchPort(deck: DeckId): { postMessage(message: Record<string, unknown>): void } | null {
    const stem = this.getStemDeckSource(deck);
    if (stem?.getStemStatus().mode === 'stems') return stem.scratchPort;
    return stem?.bufferedScratchPort ?? this.scratchNodes[deck]?.port ?? null;
  }

  canScratch(deck: DeckId): boolean {
    const stem = this.getStemDeckSource(deck);
    if (stem?.getStemStatus().mode === 'stems') return stem.canScratch();
    return !!stem?.bufferedScratchPort || (!!this.scratchReady[deck] && !!this.scratchNodes[deck]);
  }

  private handleScratchMessage(deck: DeckId, message: { type: string; token?: number; position?: number; time?: number; rate?: number }): void {
    if (message.type === 'ready') { this.scratchReady[deck] = true; return; }
    const scratch = deck === 'A' ? this.scratchStateA : this.scratchStateB;
    if (!scratch || scratch.token !== message.token || !Number.isFinite(message.position)) return;
    if (message.type === 'held' && scratch.holdBase !== undefined) {
      scratch.position = Math.max(0, Math.min(this.getDuration(deck), scratch.position + message.position! - scratch.holdBase));
      delete scratch.holdBase;
      return;
    }
    if (!scratch.coasting) return;
    const elapsed = Math.max(0, (this.audioContext?.currentTime ?? message.time ?? 0) - (message.time ?? 0));
    scratch.position = Math.max(0, Math.min(this.getDuration(deck), message.position! + elapsed * (message.rate ?? 0)));
    if (message.type === 'settled') this.endScratch(deck, 0, true);
  }

  getScratchStatus(deck: DeckId): string {
    const stem = this.getStemDeckSource(deck);
    if (stem?.getStemStatus().mode === 'stems') return stem.canScratch() ? 'Scratch' : 'Scratch unavailable';
    if (stem?.bufferedScratchPort || this.scratchReady[deck]) return 'Scratch';
    return this.scratchQueue[deck] || this.scratchLoads[deck] || this.scratchNodes[deck] ? 'Preparing scratch…' : 'Scratch unavailable';
  }

  private clearScratchAudio(deck: DeckId): void {
    this.endScratch(deck, 0, false);
    this.getStemDeckSource(deck)?.setLoopBuffer(null);
    delete this.scratchQueue[deck];
    delete this.scratchBytes[deck];
    delete this.loopBufferBytes[deck];
    this.scratchLoads[deck]?.abort();
    delete this.scratchLoads[deck];
    this.scratchNodes[deck]?.port.close();
    this.scratchNodes[deck]?.disconnect();
    delete this.scratchNodes[deck];
    this.scratchReady[deck] = false;
  }

  /** Reconsider an unprepared deck when it becomes the active work surface. */
  prioritizeScratch(deck: DeckId): void {
    const url = this.deckAudioUrls[deck];
    const source = this.getStemDeckSource(deck);
    if (!url || this.scratchNodes[deck] || this.scratchLoads[deck] || this.scratchQueue[deck]
      || source?.bufferedScratchPort || source?.getStemStatus().mode === 'stems') return;
    this.queueScratchAudio(deck, url, this.getDeckLoadGeneration(deck));
  }

  private queueScratchAudio(deck: DeckId, url: string, generation: number): void {
    if (!this.audioContext?.audioWorklet) return;
    this.scratchQueue[deck] = { url, generation };
    this.scheduleScratchPreparation();
  }

  private scheduleScratchPreparation(): void {
    if (this.scratchPreparing || this.scratchTimer !== undefined || (!this.scratchQueue.A && !this.scratchQueue.B)) return;
    // Leave the playback load and transport controls a turn before decoding.
    this.scratchTimer = setTimeout(async () => {
      this.scratchTimer = undefined;
      const selected = useStore.getState().djActiveDeck;
      const deck: DeckId = this.scratchQueue[selected] ? selected : selected === "A" ? "B" : "A";
      const request = this.scratchQueue[deck];
      if (!request) return;
      delete this.scratchQueue[deck];
      this.scratchPreparing = true;
      try { await this.prepareScratchAudio(deck, request.url, request.generation); }
      finally {
        this.scratchPreparing = false;
        this.scheduleScratchPreparation();
      }
    }, 100);
  }

  private async prepareScratchAudio(deck: DeckId, url: string, generation: number): Promise<void> {
    const context = this.audioContext;
    if (!context?.audioWorklet || generation !== this.getDeckLoadGeneration(deck)) return;
    const other: DeckId = deck === "A" ? "B" : "A";
    let retained = this.scratchBytes[other] ?? 0;
    const duration = this.getDuration(deck);
    const estimatedBytes = Math.ceil(duration * context.sampleRate) * 2 * Float32Array.BYTES_PER_ELEMENT;
    if (!Number.isFinite(estimatedBytes) || estimatedBytes <= 0 || estimatedBytes > DJAudioEngine.scratchBudget) return;
    if (retained + estimatedBytes > DJAudioEngine.scratchBudget) {
      if (useStore.getState().djActiveDeck !== deck || this.isPlaying(other) || this.isScratching(other)) return;
      this.clearScratchAudio(other);
      retained = 0;
    }
    const controller = new AbortController();
    this.scratchLoads[deck] = controller;
    const current = () => !controller.signal.aborted && this.audioContext === context &&
      generation === (deck === 'A' ? this.trackLoadGenerationA : this.trackLoadGenerationB);
    const source = this.getStemDeckSource(deck);
    const useBufferedTransport = source && isMacOSWails();
    const loadVinylModule = () => {
      this.scratchModule ??= context.audioWorklet.addModule(new URL('./vinylScratch.worklet.js', import.meta.url).href)
        .catch(error => { this.scratchModule = null; throw error; });
      return this.scratchModule;
    };
    try {
      if (!useBufferedTransport) await loadVinylModule();
      if (!current()) return;
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) throw new Error(`Scratch audio: HTTP ${response.status}`);
      const compressed = await response.arrayBuffer();
      if (!current()) return;
      const buffer = await context.decodeAudioData(compressed);
      if (!current()) return;
      const channelCount = Math.min(2, buffer.numberOfChannels);
      const bytes = buffer.length * channelCount * Float32Array.BYTES_PER_ELEMENT;
      if (retained + bytes > DJAudioEngine.scratchBudget) return;
      if (useBufferedTransport && buffer.numberOfChannels <= 2) {
        const prepared = await source.prepareBufferedTransport(buffer, () => {
          if (this.getDeckSource(deck) !== source || generation !== this.getDeckLoadGeneration(deck)) return;
          delete this.scratchBytes[deck];
          this.endScratch(deck, 0, true);
          this.reconcileLoopTicker();
        });
        if (!current()) return;
        if (prepared) {
          this.scratchBytes[deck] = bytes;
          this.reconcileLoopTicker();
          return;
        }
      }
      if (useBufferedTransport) {
        // Keep the media element's speaker downmix for multichannel material.
        await loadVinylModule();
        if (!current()) return;
      }
      const node = new AudioWorkletNode(context, 'vinyl-scratch', {
        numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [channelCount],
      });
      const channels: Float32Array<ArrayBuffer>[] = [];
      for (let channel = 0; channel < channelCount; channel++) channels.push(buffer.getChannelData(channel).slice());
      node.port.postMessage({ type: 'load', channels }, channels.map(channel => channel.buffer));
      node.connect((deck === 'A' ? this.gainNodeA : this.gainNodeB)!);
      this.scratchNodes[deck] = node;
      this.scratchBytes[deck] = bytes;
      // Keep native loop buffers independently bounded.
      const bufferBytes = buffer.length * buffer.numberOfChannels * Float32Array.BYTES_PER_ELEMENT;
      node.port.onmessage = event => {
        if (this.scratchNodes[deck] === node) this.handleScratchMessage(deck, event.data);
      };
      node.onprocessorerror = () => {
        if (this.scratchNodes[deck] !== node) return;
        this.scratchReady[deck] = false;
        this.endScratch(deck, 0, true);
        node.disconnect();
        node.port.close();
        delete this.scratchNodes[deck];
        this.getStemDeckSource(deck)?.setLoopBuffer(null);
        delete this.scratchBytes[deck];
        delete this.loopBufferBytes[deck];
        this.reconcileLoopTicker();
      };
      if (source && (this.loopBufferBytes[other] ?? 0) + bufferBytes <= DJAudioEngine.loopBufferBudget) {
        source.setLoopBuffer(buffer);
        this.loopBufferBytes[deck] = bufferBytes;
        this.reconcileLoopTicker();
      }
    } catch (error) {
      if (current()) console.warn(`Scratch audio unavailable on Deck ${deck}`, error);
    } finally {
      if (this.scratchLoads[deck] === controller) delete this.scratchLoads[deck];
    }
  }

  // Track scratch state per deck
  private scratchStateA: { active: boolean; position: number; wasPlaying: boolean; coasting: boolean; token: number; holdBase?: number } | null = null;
  private scratchStateB: { active: boolean; position: number; wasPlaying: boolean; coasting: boolean; token: number; holdBase?: number } | null = null;

  // Slip mode: shadow position tracks where playback would be if scratch hadn't happened
  private slipShadowA: { startRealTime: number; startPosition: number; tempo: number } | null = null;
  private slipShadowB: { startRealTime: number; startPosition: number; tempo: number } | null = null;

  // Auto-gain: normalization gain factor per deck (1.0 = no adjustment)
  private autoGainFactorA: number = 1.0;
  private autoGainFactorB: number = 1.0;

  /** Grab the vinyl: the normal transport stops immediately. */
  startScratch(deck: DeckId): boolean {
    this.bumpTransportControlGeneration(deck);
    const source = this.getDeckSource(deck);
    if (!source?.isLoaded() || !this.canScratch(deck)) return false;
    const previous = deck === 'A' ? this.scratchStateA : this.scratchStateB;
    if (previous?.coasting) {
      previous.coasting = false;
      previous.holdBase = previous.position;
      previous.token = ++this.scratchToken;
      this.scratchPort(deck)!.postMessage({ type: 'hold', token: previous.token });
      return true;
    }
    if (previous) return false;
    const scratch = { active: true, position: source.getPosition(), wasPlaying: source.isPlaying(),
      coasting: false, token: ++this.scratchToken };
    if (deck === 'A') this.scratchStateA = scratch;
    else this.scratchStateB = scratch;
    const mixer = useStore.getState().djMixer;
    if (scratch.wasPlaying && (deck === 'A' ? mixer.slipModeA : mixer.slipModeB)) {
      const shadow = { startRealTime: performance.now(), startPosition: source.getPosition(), tempo: deck === 'A' ? useStore.getState().djDeckA.tempo : useStore.getState().djDeckB.tempo };
      if (deck === 'A') this.slipShadowA = shadow;
      else this.slipShadowB = shadow;
    }
    source.pause();
    void this.audioContext?.resume().catch(() => {});
    this.reconcileLoopTicker();
    this.scratchPort(deck)?.postMessage({ type: 'start', position: scratch.position, token: scratch.token });
    return true;
  }

  /** Position is controlled solely by the hand; the audio thread smooths signed motion. */
  updateScratch(deck: DeckId, deltaTime: number, _velocity: number): void {
    const source = this.getDeckSource(deck);
    const scratch = deck === 'A' ? this.scratchStateA : this.scratchStateB;
    if (!source || !scratch || !Number.isFinite(deltaTime)) return;
    const duration = source.getDuration();
    scratch.position = Math.max(0, Math.min(Number.isFinite(duration) ? duration : 0, scratch.position + deltaTime));
    this.scratchPort(deck)?.postMessage({ type: 'move', delta: deltaTime });
  }

  /** Release returns to the deck transport, preserving paused state and slip time. */
  endScratch(deck: DeckId, finalVelocity = 0, resumePlayback = true): void {
    const source = this.getDeckSource(deck);
    const scratch = deck === 'A' ? this.scratchStateA : this.scratchStateB;
    if (!source || !scratch) return;
    if (resumePlayback && this.canScratch(deck) && Number.isFinite(finalVelocity) && Math.abs(finalVelocity) > 0.15) {
      const state = useStore.getState();
      scratch.coasting = true;
      scratch.token = ++this.scratchToken;
      const shadow = deck === 'A' ? this.slipShadowA : this.slipShadowB;
      this.scratchPort(deck)!.postMessage({ type: 'coast', token: scratch.token,
        velocity: Math.max(-8, Math.min(8, finalVelocity)),
        targetRate: scratch.wasPlaying ? (deck === 'A' ? state.djDeckA.tempo : state.djDeckB.tempo) : 0,
        shadowPosition: shadow ? shadow.startPosition + (performance.now() - shadow.startRealTime) / 1000 * shadow.tempo : undefined,
        shadowRate: shadow?.tempo });
      return;
    }
    this.scratchPort(deck)?.postMessage({ type: 'stop' });
    const shadow = deck === 'A' ? this.slipShadowA : this.slipShadowB;
    const position = shadow ? shadow.startPosition + (performance.now() - shadow.startRealTime) / 1000 * shadow.tempo : scratch.position;
    if (deck === 'A') { this.scratchStateA = null; this.slipShadowA = null; }
    else { this.scratchStateB = null; this.slipShadowB = null; }
    source.seek(position);
    const state = useStore.getState();
    source.setTempo(deck === 'A' ? state.djDeckA.tempo : state.djDeckB.tempo);
    state.setDeckPosition(deck, source.getPosition());
    if (resumePlayback && scratch.wasPlaying) {
      source.play().then(() => this.reconcileLoopTicker()).catch(() => state.setDeckPlaying(deck, false));
    } else {
      source.pause();
    }
    this.reconcileLoopTicker();
  }

  /**
   * Check if deck is currently in scratch mode
   */
  isScratching(deck: DeckId): boolean {
    const scratchState = deck === 'A' ? this.scratchStateA : this.scratchStateB;
    return scratchState?.active ?? false;
  }

  /**
   * Get current position (in seconds)
   */
  getPosition(deck: DeckId): number {
    const source = this.getDeckSource(deck);
    const scratch = deck === 'A' ? this.scratchStateA : this.scratchStateB;
    return scratch?.position ?? (source?.getPosition() || 0);
  }

  /**
   * Get duration (in seconds)
   */
  getDuration(deck: DeckId): number {
    return this.getDeckSource(deck)?.getDuration() || 0;
  }

  // ============================================================================
  // Volume & Mixing
  // ============================================================================

  /**
   * Set deck volume (0-1), accounting for auto-gain factor when enabled
   */
  setVolume(deck: DeckId, volume: number): void {
    const gainNode = deck === 'A' ? this.gainNodeA : this.gainNodeB;
    if (gainNode && this.audioContext) {
      // Guard against NaN/Infinity
      const safeVolume = (typeof volume === 'number' && isFinite(volume))
        ? Math.max(0, Math.min(1, volume))
        : 1.0;
      
      // Apply auto-gain factor if enabled
      const storeState = useStore.getState();
      const autoGainEnabled = deck === 'A' ? storeState.djMixer.autoGainA : storeState.djMixer.autoGainB;
      const autoGainFactor = autoGainEnabled
        ? (deck === 'A' ? this.autoGainFactorA : this.autoGainFactorB)
        : 1.0;
      
      const effectiveVolume = Math.max(0, Math.min(3, safeVolume * autoGainFactor));
      gainNode.gain.setValueAtTime(effectiveVolume, this.audioContext.currentTime);
    }
  }

  /**
   * Set crossfader position (-1 = full A, 0 = center, 1 = full B)
   * Applies the selected linear, constant-power or sharp/cut curve.
   */
  setCrossfader(position: number): void {
    if (!this.crossfaderGainA || !this.crossfaderGainB || !this.audioContext) return;

    // Guard against NaN/Infinity - clamp position to -1 to 1
    const pos = (typeof position === 'number' && isFinite(position))
      ? Math.max(-1, Math.min(1, position))
      : 0;

    // Curve selection is read here as well as forwarded by the sync hook,
    // so direct pointer/MIDI actions and restored settings use the same law.
    const { a: gainA, b: gainB } = crossfaderGains(pos, useStore.getState().djMixer.crossfaderCurve);

    const now = this.audioContext.currentTime;
    this.crossfaderGainA.gain.setValueAtTime(gainA, now);
    this.crossfaderGainB.gain.setValueAtTime(gainB, now);
  }

  /**
   * Set master volume (0-1)
   */
  setMasterVolume(volume: number): void {
    if (this.masterGain && this.audioContext) {
      // Guard against NaN/Infinity
      const safeVolume = (typeof volume === 'number' && isFinite(volume))
        ? Math.max(0, Math.min(1, volume))
        : 0.8;
      this.masterGain.gain.setValueAtTime(safeVolume, this.audioContext.currentTime);
    }
  }

  // ============================================================================
  // Headphone Cue (Phase 4)
  // ============================================================================

  /**
   * Enable/disable cue for a deck
   * When enabled, deck's post-EQ signal is sent to headphones
   */
  setCueEnabled(deck: DeckId, enabled: boolean): void {
    if (!this.audioContext) return;
    
    const cueGain = deck === 'A' ? this.headphoneCueGainA : this.headphoneCueGainB;
    if (!cueGain) return;
    
    if (deck === 'A') {
      this.cueEnabledA = enabled;
    } else {
      this.cueEnabledB = enabled;
    }
    
    // Set cue send gain (1 = enabled, 0 = disabled)
    const now = this.audioContext.currentTime;
    cueGain.gain.setTargetAtTime(enabled ? 1.0 : 0, now, 0.01);
    
    if (DJ_DEBUG) console.log(`🎧 Deck ${deck} CUE ${enabled ? 'enabled' : 'disabled'}`);
  }

  /**
   * Update headphone mix (cue vs master balance)
   * @param mix - 0 = cue only, 1 = master only
   *
   * Design intent:
   *   - Separate-device mode gates the master send with masterCueEnabled.
   *     This prevents the master from bleeding into the headphone output just because
   *     the mix knob is at center, which caused both outputs to sound identical.
   *   - When masterCueEnabled = false, cued decks play at full gain in headphones,
   *     and the mix knob has no effect (it is only relevant when master monitoring is on).
   *   - Four-channel mode always enables the mix knob. When master monitoring
   *     is enabled in separate mode, it also provides a constant-power crossfade
   *     between cue-only (mix=0) and master-only (mix=1).
   */
  updateHeadphoneMix(mix: number): void {
    if (!this.audioContext || !this.headphoneCueMix || !this.headphoneMasterMix) return;
    
    // Guard against NaN/Infinity - use safe default if invalid
    const safeMix = (typeof mix === 'number' && isFinite(mix))
      ? Math.max(0, Math.min(1, mix))
      : 0;
    
    this.headphoneMixValue = safeMix;

    let cueGain: number;
    let masterGain: number;

    if (this.masterCueEnabled || this.outputMode === 'four-channel') {
      // Master monitoring on: mix knob blends between cue (0) and master (1)
      cueGain = safeMix === 1 ? 0 : Math.cos(safeMix * Math.PI / 2);
      masterGain = Math.sin(safeMix * Math.PI / 2); // 0 at mix=0, 1 at mix=1
    } else {
      // Master monitoring off: only cued decks play in headphones at full gain.
      // Master never bleeds in, regardless of the mix knob position.
      cueGain = 1.0;
      masterGain = 0;
    }
    
    const now = this.audioContext.currentTime;
    this.headphoneCueMix.gain.setTargetAtTime(cueGain, now, 0.01);
    this.headphoneMasterMix.gain.setTargetAtTime(masterGain, now, 0.01);
    
    if (DJ_DEBUG) console.log(`🎧 Headphone mix: cue=${cueGain.toFixed(2)} master=${masterGain.toFixed(2)}, masterCue=${this.masterCueEnabled}`);
  }

  /**
   * Enable/disable master monitoring in the headphone output.
   * This only gates the headphone master send and never affects live master output.
   */
  setMasterCueEnabled(enabled: boolean): void {
    this.masterCueEnabled = enabled;
    this.updateHeadphoneMix(this.headphoneMixValue);
  }

  getMasterCueEnabled(): boolean {
    return this.outputMode === 'four-channel' ? this.headphoneMixValue > 0 : this.masterCueEnabled;
  }

  /**
   * Set headphone output volume
   */
  setHeadphoneVolume(volume: number): void {
    if (!this.audioContext || !this.headphoneMixer) return;
    
    // Guard against NaN/Infinity - use safe default if invalid
    const safeVolume = (typeof volume === 'number' && isFinite(volume))
      ? Math.max(0, Math.min(1, volume))
      : 1.0;
    
    const now = this.audioContext.currentTime;
    this.headphoneMixer.gain.setTargetAtTime(safeVolume, now, 0.01);
    
    if (DJ_DEBUG) console.log(`🎧 Headphone volume: ${(safeVolume * 100).toFixed(0)}%`);
  }

  /**
   * Get current cue state for a deck
   */
  getCueEnabled(deck: DeckId): boolean {
    return deck === 'A' ? this.cueEnabledA : this.cueEnabledB;
  }

  // ============================================================================
  // Output Device Routing
  // ============================================================================

  /**
   * Returns true when the headphone output is configured to the same physical
   * device as the master output.  In that case the headphone stream must be
   * kept silent to avoid doubling the master signal on the same speakers.
   */
  private headphoneAndMasterSameDevice(): boolean {
    const headIsDefault = !this.headphoneOutputDeviceId || this.headphoneOutputDeviceId === 'default';
    const mainIsDefault = !this.mainOutputDeviceId || this.mainOutputDeviceId === 'default';
    if (headIsDefault && mainIsDefault) return true;
    if (this.headphoneOutputDeviceId && this.headphoneOutputDeviceId === this.mainOutputDeviceId) return true;
    return false;
  }

  private async ensureHeadphoneOutputPlaying(): Promise<void> {
    if (this.headphoneAndMasterSameDevice()) {
      await this.suspendHeadphoneOutput();
      return;
    }
    if (this.headphoneContext) {
      if (this.headphoneContext.state === 'suspended') {
        try {
          await this.headphoneContext.resume();
          this.headphoneOutputActive = true;
          console.log('🎧 Headphone secondary AudioContext resumed');
        } catch (error) {
          console.error('🎧 Headphone secondary AudioContext could not resume:', error);
        }
      }
      return;
    }

    const audio = this.headphoneAudioElement;
    if (!audio) return;

    audio.muted = false;
    audio.volume = 1.0;

    if (!audio.paused) return;

    try {
      await audio.play();
      this.headphoneOutputActive = true;
      console.log('🎧 Headphone audio playback started');
    } catch (error) {
      console.error('🎧 Headphone audio playback could not start:', error);
    }
  }

  /**
   * Suspend/stop the headphone output stream without destroying the graph.
   * Called when the headphone device is reset to default (same as master) to
   * prevent the signal from doubling on the same physical output.
   */
  private async suspendHeadphoneOutput(): Promise<void> {
    this.headphoneOutputActive = false;
    if (this.headphoneContext && this.headphoneContext.state === 'running') {
      try {
        await this.headphoneContext.suspend();
        console.log('🎧 Headphone secondary AudioContext suspended (same-device guard)');
      } catch (error) {
        console.warn('🎧 Headphone context suspend failed:', error);
      }
      return;
    }
    const audio = this.headphoneAudioElement;
    if (audio && typeof audio.pause === 'function' && !audio.paused) {
      audio.pause();
      console.log('🎧 Headphone audio element paused (same-device guard)');
    }
  }

  /** Re-apply auto-gain after the user toggles normalization for a loaded deck. */
  refreshAutoGain(deck: DeckId): void {
    const mixer = useStore.getState().djMixer;
    const enabled = deck === 'A' ? mixer.autoGainA : mixer.autoGainB;
    if (enabled) {
      const track = this.deckTracks[deck];
      const audioUrl = this.deckAudioUrls[deck];
      // A track loaded while auto-gain was off never had its factor computed.
      if (track && audioUrl && !this.autoGainLoads[deck] && this.getAutoGainFactor(deck) === 1) {
        this.prepareAutoGain(deck, track, audioUrl, this.getDeckLoadGeneration(deck));
      }
    }
    this.applyAutoGain(deck);
  }

  private async ensureMainOutputElementPlaying(): Promise<void> {
    const audio = this.mainOutputAudioElement;
    if (!audio) return;

    audio.muted = false;
    audio.volume = 1.0;

    if (!audio.paused) return;

    try {
      await audio.play();
      console.log('🔊 Main routed audio playback started');
    } catch (error) {
      console.error('🔊 Main routed audio playback could not start:', error);
    }
  }

  private disconnectMasterDirectOutput(): void {
    if (!this.audioContext || !this.analyserMaster || !this.masterDirectOutputConnected) return;

    try {
      this.analyserMaster.disconnect(this.audioContext.destination);
    } catch (error) {
      if (DJ_DEBUG) console.warn('Master direct output disconnect failed:', error);
    } finally {
      this.masterDirectOutputConnected = false;
    }
  }

  private connectMasterDirectOutput(): void {
    if (!this.audioContext || !this.analyserMaster || this.masterDirectOutputConnected || this.outputMode === 'four-channel') return;

    this.analyserMaster.connect(this.audioContext.destination);
    this.masterDirectOutputConnected = true;
  }

  private async enableMainOutputElementRouting(deviceId: string): Promise<void> {
    if (!this.audioContext || !this.analyserMaster) {
      console.warn('Audio graph not initialized, main output device will be set on next init');
      return;
    }

    if (!this.mainOutputStreamDestination) {
      this.mainOutputStreamDestination = this.audioContext.createMediaStreamDestination();
    }

    if (!this.mainOutputAudioElement) {
      this.mainOutputAudioElement = new Audio();
      this.mainOutputAudioElement.style.display = 'none';
      this.mainOutputAudioElement.id = 'dj-main-audio';
      if (!document.getElementById('dj-main-audio')) {
        document.body.appendChild(this.mainOutputAudioElement);
      }
      this.mainOutputAudioElement.autoplay = true;
      this.mainOutputAudioElement.volume = 1.0;
    }

    this.mainOutputAudioElement.srcObject = this.mainOutputStreamDestination.stream;

    const audio = this.mainOutputAudioElement as HTMLAudioElement & { setSinkId?: (deviceId: string) => Promise<void> };
    if (typeof audio.setSinkId !== 'function') {
      throw new Error('AudioContext.setSinkId() and HTMLMediaElement.setSinkId() are not supported by this browser or WebView. Master output routing cannot be changed here.');
    }

    if (!this.mainOutputElementRoutingEnabled) {
      this.analyserMaster.connect(this.mainOutputStreamDestination);
      this.mainOutputElementRoutingEnabled = true;
    }

    await audio.setSinkId(deviceId);
    await this.ensureMainOutputElementPlaying();
    this.disconnectMasterDirectOutput();
  }

  private disableMainOutputElementRouting(): void {
    if (this.mainOutputElementRoutingEnabled && this.analyserMaster && this.mainOutputStreamDestination) {
      try {
        this.analyserMaster.disconnect(this.mainOutputStreamDestination);
      } catch (error) {
        if (DJ_DEBUG) console.warn('Main routed output disconnect failed:', error);
      }
    }

    this.mainOutputElementRoutingEnabled = false;
    this.mainOutputAudioElement?.pause();
    this.connectMasterDirectOutput();
  }

  getOutputMode(): DJOutputMode { return this.outputMode; }

  getOutputDiagnostics() {
    const context = this.audioContext;
    const sink = (context as AudioContext & { sinkId?: unknown } | null)?.sinkId;
    return {
      mode: this.outputMode,
      contextState: context?.state ?? 'not initialized',
      sampleRate: context?.sampleRate ?? 0,
      channelCount: context?.destination.channelCount ?? 0,
      maxChannelCount: context?.destination.maxChannelCount ?? 0,
      selectedDeviceId: this.mainOutputDeviceId,
      actualDeviceId: typeof sink === 'string' ? sink : null,
      cueA: this.cueEnabledA,
      cueB: this.cueEnabledB,
      cueMix: this.headphoneMixValue,
      headphoneVolume: this.headphoneMixer?.gain.value ?? 0,
    };
  }

  async testOutputChannel(channel: number): Promise<void> {
    if (this.changingOutput) throw new Error('Wait for the output change to finish.');
    const route = this.fourChannelOutput;
    if (!this.isInitialized || !route || this.outputMode !== 'four-channel') {
      throw new Error('Apply the four-channel output device before testing its channels.');
    }
    if (this.audioContext?.state === 'suspended') await this.audioContext.resume();
    if (this.fourChannelOutput !== route || this.changingOutput) throw new Error('The audio route changed. Please test again.');
    await route.testChannel(channel);
  }

  stopOutputTest(): void { this.fourChannelOutput?.stopTests(); }

  private async clearHeadphoneDeviceOutput(): Promise<void> {
    if (this.headphoneStreamDestination && this.headphoneMixer) {
      this.headphoneMixer.disconnect(this.headphoneStreamDestination);
    }
    this.headphoneStreamDestination = null;
    this.headphoneStreamSource?.disconnect();
    this.headphoneStreamSource = null;
    const context = this.headphoneContext;
    this.headphoneContext = null;
    this.headphoneAudioElement?.pause();
    if (this.headphoneAudioElement) {
      this.headphoneAudioElement.srcObject = null;
      this.headphoneAudioElement.remove();
      this.headphoneAudioElement = null;
    }
    this.headphoneOutputActive = false;
    if (context && context.state !== 'closed') await context.close();
  }

  private async applyOutputConfiguration(mode: DJOutputMode, deviceId: string): Promise<void> {
    const ctx = this.audioContext! as AudioContext & { setSinkId?: (id: string) => Promise<void> };
    this.fourChannelOutput?.disconnect();
    this.fourChannelOutput = null;
    this.disconnectMasterDirectOutput();
    if (this.mainOutputElementRoutingEnabled) {
      this.analyserMaster!.disconnect(this.mainOutputStreamDestination!);
      this.mainOutputElementRoutingEnabled = false;
    }
    this.mainOutputAudioElement?.pause();
    await this.clearHeadphoneDeviceOutput();

    if (mode === 'four-channel') {
      if (typeof ctx.setSinkId === 'function') await ctx.setSinkId(deviceId || '');
      else if (deviceId && deviceId !== 'default') {
        throw new Error('This runtime cannot select a four-channel device. Choose the controller as the OS default and select System default here.');
      }
      this.fourChannelOutput = connectFourChannelOutput(ctx, this.analyserMaster!, this.headphoneMixer!);
      this.outputMode = mode;
      this.mainOutputDeviceId = deviceId;
    } else {
      ctx.destination.channelCount = 2;
      ctx.destination.channelCountMode = 'explicit';
      ctx.destination.channelInterpretation = 'speakers';
      this.outputMode = mode;
      await this.setMainOutputDevice(deviceId);
      this.createSeparateHeadphoneOutput();
      await this.setHeadphoneOutputDevice(this.headphoneOutputDeviceId);
      await this.ensureHeadphoneOutputPlaying();
    }
    this.updateHeadphoneMix(this.headphoneMixValue);
  }

  /** Reconfigure the live graph; never route a four-channel bus through a media element. */
  async setOutputRouting(mode: DJOutputMode, deviceId: string): Promise<void> {
    if (this.changingOutput) throw new Error('An audio output change is already in progress.');
    this.changingOutput = true;
    try {
      if (!this.isInitialized) {
        this.outputConfigured = true;
        this.outputMode = mode;
        this.mainOutputDeviceId = deviceId;
        await this.initialize();
        return;
      }
      const ctx = this.audioContext!;
      const previous = { mode: this.outputMode, device: this.mainOutputDeviceId };
      const wasRunning = ctx.state === 'running';
      // Suspend before changing the sink, so an old four-channel graph cannot
      // downmix headphone audio into the new device's speakers during the switch.
      if (wasRunning) await ctx.suspend();
      try {
        await this.applyOutputConfiguration(mode, deviceId);
      } catch (error) {
        try { await this.applyOutputConfiguration(previous.mode, previous.device); }
        catch (restoreError) { console.error('Could not restore previous audio route:', restoreError); }
        throw error;
      } finally {
        if (wasRunning) await ctx.resume();
      }
    } finally {
      this.changingOutput = false;
    }
  }

  /**
   * Set the main/live audio output device
   * Uses AudioContext.setSinkId() when available, otherwise falls back to a
   * sink-routed media element for non-default devices.
   * @param deviceId - Device ID from navigator.mediaDevices.enumerateDevices(), or empty for default
   */
  async setMainOutputDevice(deviceId: string): Promise<void> {
    if (this.outputMode === 'four-channel') return this.setOutputRouting('four-channel', deviceId);
    this.mainOutputDeviceId = deviceId;
    
    if (!this.audioContext) {
      console.warn('Audio context not initialized, main output device will be set on next init');
      return;
    }
    
    // Check if setSinkId is supported on AudioContext
    const ctx = this.audioContext as AudioContext & { setSinkId?: (deviceId: string) => Promise<void> };
    if (typeof ctx.setSinkId === 'function') {
      try {
        this.disableMainOutputElementRouting();
        await ctx.setSinkId(deviceId || '');
        console.log(`🔊 Main output device set to: ${deviceId || 'default'}`);
      } catch (error) {
        console.error('Failed to set main output device:', error);
        throw error;
      }
      return;
    }

    if (!deviceId) {
      this.disableMainOutputElementRouting();
      console.log('🔊 Main output device set to: default');
      return;
    }

    try {
      await this.enableMainOutputElementRouting(deviceId);
      console.log(`🔊 Main output device set via media element fallback: ${deviceId}`);
    } catch (error) {
      console.error('Failed to set main output device:', error);
      throw error;
    }
  }

  /**
   * Set the headphone/cue audio output device
   * Uses HTMLAudioElement.setSinkId() for routing headphone mix to separate device
   * @param deviceId - Device ID from navigator.mediaDevices.enumerateDevices(), or empty for default
   */
  async setHeadphoneOutputDevice(deviceId: string): Promise<void> {
    if (this.outputMode === 'four-channel') {
      throw new Error('Headphones use channels 3–4 of the shared four-channel output device.');
    }
    this.headphoneOutputDeviceId = deviceId;

    // Primary approach: use secondary AudioContext
    if (this.headphoneContext && typeof (this.headphoneContext as any).setSinkId === 'function') {
      try {
        await (this.headphoneContext as any).setSinkId(deviceId || '');
        await this.ensureHeadphoneOutputPlaying();
        console.log(`🎧 Headphone output device set (via AudioContext) to: ${deviceId || 'default'}`);
        return;
      } catch (error) {
        console.error('Failed to set headphone output device via AudioContext:', error);
        throw error;
      }
    }

    if (!this.headphoneAudioElement) {
      console.warn('Headphone audio element not initialized, device will be set on next init');
      return;
    }
    
    // Fallback approach: use HTMLAudioElement
    const audio = this.headphoneAudioElement as HTMLAudioElement & { setSinkId?: (deviceId: string) => Promise<void> };
    // WebKit asks for a user gesture even when selecting the already-active
    // system default. The element is already routed there without a request.
    const currentSink = audio.sinkId === 'default' ? '' : audio.sinkId || '';
    const requestedSink = deviceId === 'default' ? '' : deviceId;
    if (currentSink === requestedSink) {
      await this.ensureHeadphoneOutputPlaying();
      return;
    }
    if (typeof audio.setSinkId === 'function') {
      try {
        await audio.setSinkId(requestedSink);
        await this.ensureHeadphoneOutputPlaying();
        console.log(`🎧 Headphone output device set to: ${deviceId || 'default'}`);
      } catch (error) {
        console.error('Failed to set headphone output device:', error);
        throw error;
      }
    } else {
      throw new Error('HTMLMediaElement.setSinkId() is not supported by this browser or WebView. Headphone output routing cannot be changed here.');
    }
  }

  /**
   * Get current main output device ID
   */
  getMainOutputDeviceId(): string {
    return this.mainOutputDeviceId;
  }

  /**
   * Get current headphone output device ID
   */
  getHeadphoneOutputDeviceId(): string {
    return this.outputMode === 'four-channel' ? this.mainOutputDeviceId : this.headphoneOutputDeviceId;
  }

  // ============================================================================
  // EQ
  // ============================================================================

  /**
   * Set EQ band gain for a deck
   * @param deck - Deck ID
   * @param band - EQ band ('low', 'mid', 'high')
   * @param gain - Gain in dB (-24 to +12, -Infinity for kill)
   */
  setEQ(deck: DeckId, band: 'low' | 'mid' | 'high', gain: number): void {
    let eqNode: BiquadFilterNode | null = null;

    if (deck === 'A') {
      eqNode = band === 'low' ? this.eqLowA : band === 'mid' ? this.eqMidA : this.eqHighA;
    } else {
      eqNode = band === 'low' ? this.eqLowB : band === 'mid' ? this.eqMidB : this.eqHighB;
    }

    if (eqNode && this.audioContext) {
      // Guard against NaN/Infinity and clamp gain to reasonable range
      const safeGain = (typeof gain === 'number' && isFinite(gain))
        ? Math.max(-24, Math.min(12, gain))
        : 0;
      eqNode.gain.setValueAtTime(safeGain, this.audioContext.currentTime);
    }
  }

  // ============================================================================
  // Tempo (Playback Rate)
  // ============================================================================

  /**
   * Set tempo/playback rate (0.5 to 1.5)
   * Note: This changes pitch along with tempo (no time-stretching)
   */
  setTempo(deck: DeckId, tempo: number): void {
    this.getDeckSource(deck)?.setTempo(tempo);
    this.reconcileLoopTicker();
  }

  /**
   * Set key lock (preservesPitch) for a deck
   * When ON, tempo changes don't affect pitch. When OFF, pitch follows tempo.
   */
  setKeyLock(deck: DeckId, enabled: boolean): void {
    this.getDeckSource(deck)?.setKeyLock(enabled);
    this.reconcileLoopTicker();
  }

  /**
   * Nudge deck position slightly for beat-phase sync
   * @param deck - Deck to nudge
   * @param offsetMs - Offset in milliseconds (positive = forward, negative = backward)
   */
  nudgePosition(deck: DeckId, offsetMs: number): void {
    this.bumpTransportControlGeneration(deck);
    const source = this.getDeckSource(deck);
    if (!source) return;
    
    const currentTime = source.getPosition();
    const offsetSeconds = offsetMs / 1000;
    const newTime = Math.max(0, currentTime + offsetSeconds);
    
    source.seek(newTime);
    
    if (DJ_DEBUG) console.log(`🎯 Deck ${deck} nudged by ${offsetMs.toFixed(1)}ms`);
  }

  /**
   * Perform beat-phase sync: align target deck's beat phase with source deck
   * @param targetDeck - Deck to sync
   * @param targetBeatGrid - Beat grid timestamps for target deck
   * @param sourceBeatGrid - Beat grid timestamps for source deck
   * @param sourcePosition - Current position of source deck (seconds)
   */
  syncBeatPhase(
    targetDeck: DeckId,
    targetBeatGrid: number[],
    sourceBeatGrid: number[],
    sourcePosition: number
  ): void {
    const state = useStore.getState();
    if (!canSyncBeatGrid(state.djDeckA) || !canSyncBeatGrid(state.djDeckB)) return;
    const targetSource = this.getDeckSource(targetDeck);
    if (!targetSource || !sourceBeatGrid.length || !targetBeatGrid.length) {
      console.warn('Beat-phase sync: Missing deck source or beat grids');
      return;
    }
    
    const target = targetDeck === 'A' ? state.djDeckA : state.djDeckB;
    const source = targetDeck === 'A' ? state.djDeckB : state.djDeckA;
    const liveSourcePosition = this.getDeckSource(targetDeck === 'A' ? 'B' : 'A')?.getPosition() ?? sourcePosition;
    const phaseOffset = beatPhaseCorrection(
      { beatGrid: targetBeatGrid, beatGridOffset: target.beatGridOffset },
      { beatGrid: sourceBeatGrid, beatGridOffset: source.beatGridOffset },
      targetSource.getPosition(), liveSourcePosition,
    );
    if (Number.isFinite(phaseOffset) && Math.abs(phaseOffset) > 0.005) {
      this.nudgePosition(targetDeck, phaseOffset * 1000);
    }
  }

  // ============================================================================
  // Effects (Phase 3)
  // ============================================================================

  /**
   * Set Filter FX parameters
   */
  setFilterFX(
    deck: DeckId, 
    enabled: boolean, 
    type: 'lowpass' | 'highpass', 
    frequency: number, 
    resonance: number
  ): void {
    const filterFX = deck === 'A' ? this.filterFXA : this.filterFXB;
    const filterGain = deck === 'A' ? this.filterFXGainA : this.filterFXGainB;
    const filterDryGain = deck === 'A' ? this.filterDryGainA : this.filterDryGainB;
    
    if (!filterFX || !filterGain || !filterDryGain || !this.audioContext) return;
    
    const now = this.audioContext.currentTime;
    
    // Guard against NaN/Infinity
    const safeFrequency = (typeof frequency === 'number' && isFinite(frequency))
      ? Math.max(20, Math.min(20000, frequency))
      : 1000;
    const safeResonance = (typeof resonance === 'number' && isFinite(resonance))
      ? Math.max(0.1, Math.min(30, resonance))
      : 1;
    
    filterFX.type = type;
    filterFX.frequency.setValueAtTime(safeFrequency, now);
    filterFX.Q.setValueAtTime(safeResonance, now);
    
    // When enabled: wet=1, dry=0 (only filtered signal)
    // When disabled: wet=0, dry=1 (only dry signal)
    filterGain.gain.setValueAtTime(enabled ? 1 : 0, now);
    filterDryGain.gain.setValueAtTime(enabled ? 0 : 1, now);
    
    if (DJ_DEBUG) console.log(`🎛️ Filter FX ${deck}: ${enabled ? 'ON' : 'OFF'}, ${type}, freq=${frequency}Hz, Q=${resonance}`);
  }

  /**
   * Set Delay FX parameters
   */
  setDelayFX(
    deck: DeckId, 
    enabled: boolean, 
    time: number, 
    feedback: number, 
    mix: number
  ): void {
    const delayNode = deck === 'A' ? this.delayNodeA : this.delayNodeB;
    const delayFeedback = deck === 'A' ? this.delayFeedbackA : this.delayFeedbackB;
    const delayWetGain = deck === 'A' ? this.delayWetGainA : this.delayWetGainB;
    
    if (!delayNode || !delayFeedback || !delayWetGain || !this.audioContext) return;
    
    const now = this.audioContext.currentTime;
    
    // Guard against NaN/Infinity
    const safeTime = (typeof time === 'number' && isFinite(time))
      ? Math.max(0.01, Math.min(2, time))
      : 0.3;
    const safeFeedback = (typeof feedback === 'number' && isFinite(feedback))
      ? Math.max(0, Math.min(0.9, feedback))
      : 0.3;
    const safeMix = (typeof mix === 'number' && isFinite(mix))
      ? Math.max(0, Math.min(1, mix))
      : 0.5;
    
    // Set delay time and feedback
    delayNode.delayTime.setValueAtTime(safeTime, now);
    
    if (enabled) {
      delayWetGain.gain.setValueAtTime(safeMix, now);
      delayFeedback.gain.setValueAtTime(safeFeedback, now);
    } else {
      // When disabled: no wet signal, no feedback (stop echoes)
      delayWetGain.gain.setValueAtTime(0, now);
      delayFeedback.gain.setValueAtTime(0, now);
    }
    
    if (DJ_DEBUG) console.log(`🎛️ Delay FX ${deck}: ${enabled ? 'ON' : 'OFF'}, time=${time}s, feedback=${feedback}, mix=${mix}`);
  }

  /**
   * Set Flanger FX parameters
   */
  setFlangerFX(
    deck: DeckId, 
    enabled: boolean, 
    rate: number, 
    depth: number, 
    feedback: number
  ): void {
    const flangerDelay = deck === 'A' ? this.flangerDelayA : this.flangerDelayB;
    const flangerLfo = deck === 'A' ? this.flangerLfoA : this.flangerLfoB;
    const flangerLfoGain = deck === 'A' ? this.flangerLfoGainA : this.flangerLfoGainB;
    const flangerFeedback = deck === 'A' ? this.flangerFeedbackA : this.flangerFeedbackB;
    const flangerWetGain = deck === 'A' ? this.flangerWetGainA : this.flangerWetGainB;
    
    if (!flangerDelay || !flangerLfo || !flangerLfoGain || !flangerFeedback || !flangerWetGain || !this.audioContext) return;
    
    const now = this.audioContext.currentTime;
    
    // Guard against NaN/Infinity
    const safeRate = (typeof rate === 'number' && isFinite(rate))
      ? Math.max(0.1, Math.min(8, rate))
      : 0.5;
    const safeDepth = (typeof depth === 'number' && isFinite(depth))
      ? Math.max(0, Math.min(1, depth))
      : 0.5;
    const safeFeedback = (typeof feedback === 'number' && isFinite(feedback))
      ? Math.max(0, Math.min(0.9, feedback))
      : 0.3;
    
    if (enabled) {
      flangerLfo.frequency.setValueAtTime(safeRate, now);
      flangerLfoGain.gain.setValueAtTime(safeDepth * 0.005, now); // Scale depth to delay time modulation
      flangerFeedback.gain.setValueAtTime(safeFeedback, now);
      flangerWetGain.gain.setValueAtTime(0.5, now);
    } else {
      // When disabled: stop modulation, no feedback, no wet signal
      flangerLfoGain.gain.setValueAtTime(0, now);
      flangerFeedback.gain.setValueAtTime(0, now);
      flangerWetGain.gain.setValueAtTime(0, now);
    }
    
    if (DJ_DEBUG) console.log(`🎛️ Flanger FX ${deck}: ${enabled ? 'ON' : 'OFF'}, rate=${rate}Hz, depth=${depth}, feedback=${feedback}`);
  }

  /**
   * Set Reverb FX parameters
   */
  setReverbFX(
    deck: DeckId, 
    enabled: boolean, 
    roomSize: number, 
    damping: number, 
    mix: number
  ): void {
    const reverbConvolver = deck === 'A' ? this.reverbConvolverA : this.reverbConvolverB;
    const reverbWetGain = deck === 'A' ? this.reverbWetGainA : this.reverbWetGainB;
    const cachedParams = deck === 'A' ? this.reverbParamsA : this.reverbParamsB;
    
    if (!reverbConvolver || !reverbWetGain || !this.audioContext) return;
    
    const now = this.audioContext.currentTime;
    
    // Only regenerate impulse response when roomSize or damping changes
    // This is expensive, so we cache and compare
    if (cachedParams.roomSize !== roomSize || cachedParams.damping !== damping) {
      createReverbImpulse(this.audioContext, reverbConvolver, roomSize, damping);
      cachedParams.roomSize = roomSize;
      cachedParams.damping = damping;
    }
    
    if (enabled) {
      reverbWetGain.gain.setValueAtTime(mix, now);
    } else {
      reverbWetGain.gain.setValueAtTime(0, now);
    }
    
    if (DJ_DEBUG) console.log(`🎛️ Reverb FX ${deck}: ${enabled ? 'ON' : 'OFF'}, room=${roomSize}, damp=${damping}, mix=${mix}`);
  }

  // ============================================================================
  // Beat FX (Phase 6)
  // ============================================================================

  private clearPreviousBeatFX(bpm: number): void {
    if (!this.lastBeatFXTarget || !this.lastBeatFXType) return;
    this.applyBeatFXToTarget(
      this.lastBeatFXTarget,
      this.lastBeatFXType,
      false,
      '1',
      0,
      bpm,
    );
    this.lastBeatFXTarget = null;
    this.lastBeatFXType = null;
  }

  setBeatFX(
    target: BeatFXTarget,
    type: BeatFXType,
    enabled: boolean,
    fraction: BeatFraction,
    depth: number,
    bpm: number = 120,
  ): void {
    const safeDepth = (typeof depth === 'number' && isFinite(depth))
      ? Math.max(0, Math.min(1, depth))
      : 0.45;

    const changedTargetOrType =
      this.lastBeatFXTarget !== null &&
      this.lastBeatFXType !== null &&
      (this.lastBeatFXTarget !== target || this.lastBeatFXType !== type);

    if (!enabled) {
      if (this.lastBeatFXTarget || this.lastBeatFXType) {
        this.clearPreviousBeatFX(bpm);
      } else {
        this.applyBeatFXToTarget(target, type, false, fraction, safeDepth, bpm);
      }
      return;
    }

    if (changedTargetOrType) {
      this.clearPreviousBeatFX(bpm);
    }

    this.applyBeatFXToTarget(target, type, true, fraction, safeDepth, bpm);
    this.lastBeatFXTarget = target;
    this.lastBeatFXType = type;
  }

  private applyBeatFXToTarget(
    target: BeatFXTarget,
    type: BeatFXType,
    enabled: boolean,
    fraction: BeatFraction,
    depth: number,
    bpm: number,
  ): void {
    if (target === 'master') {
      this.applyDeckBeatFX('A', type, enabled, fraction, depth, bpm);
      this.applyDeckBeatFX('B', type, enabled, fraction, depth, bpm);
      return;
    }

    this.applyDeckBeatFX(target, type, enabled, fraction, depth, bpm);
  }

  private applyDeckBeatFX(
    deck: DeckId,
    type: BeatFXType,
    enabled: boolean,
    fraction: BeatFraction,
    depth: number,
    bpm: number,
  ): void {
    const delayTime = getBeatFXDelayTime(fraction, bpm);
    const safeDepth = Math.max(0, Math.min(1, depth));

    switch (type) {
      case 'delay':
        this.setDelayFX(deck, enabled, delayTime, 0.12 + safeDepth * 0.48, 0.15 + safeDepth * 0.55);
        break;
      case 'echo':
        this.setDelayFX(deck, enabled, delayTime, 0.35 + safeDepth * 0.5, 0.2 + safeDepth * 0.65);
        break;
      case 'reverb':
        this.setReverbFX(deck, enabled, 0.25 + safeDepth * 0.7, 0.35, 0.12 + safeDepth * 0.65);
        break;
      case 'filter': {
        const frequency = enabled ? Math.max(180, 20000 * Math.pow(0.035, safeDepth)) : 20000;
        this.setFilterFX(deck, enabled, 'lowpass', frequency, 0.7 + safeDepth * 12);
        break;
      }
      case 'flanger': {
        const rate = Math.max(0.1, Math.min(8, 1 / delayTime));
        this.setFlangerFX(deck, enabled, rate, 0.2 + safeDepth * 0.8, 0.1 + safeDepth * 0.65);
        break;
      }
    }
  }

  private resetMasterBeatFX(now: number): void {
    this.masterBeatFXDryGain?.gain.setValueAtTime(1, now);
    this.masterBeatFXDelayWetGain?.gain.setValueAtTime(0, now);
    this.masterBeatFXDelayFeedback?.gain.setValueAtTime(0, now);
    this.masterBeatFXFilterWetGain?.gain.setValueAtTime(0, now);
    this.masterBeatFXFlangerWetGain?.gain.setValueAtTime(0, now);
    this.masterBeatFXFlangerFeedback?.gain.setValueAtTime(0, now);
    this.masterBeatFXFlangerLfoGain?.gain.setValueAtTime(0, now);
    this.masterBeatFXReverbWetGain?.gain.setValueAtTime(0, now);
  }

  private applyMasterBeatFX(
    type: BeatFXType,
    enabled: boolean,
    fraction: BeatFraction,
    depth: number,
    bpm: number,
  ): void {
    if (
      !this.audioContext ||
      !this.masterBeatFXDryGain ||
      !this.masterBeatFXDelay ||
      !this.masterBeatFXDelayFeedback ||
      !this.masterBeatFXDelayWetGain ||
      !this.masterBeatFXFilter ||
      !this.masterBeatFXFilterWetGain ||
      !this.masterBeatFXFlangerDelay ||
      !this.masterBeatFXFlangerLfo ||
      !this.masterBeatFXFlangerLfoGain ||
      !this.masterBeatFXFlangerFeedback ||
      !this.masterBeatFXFlangerWetGain ||
      !this.masterBeatFXReverb ||
      !this.masterBeatFXReverbWetGain
    ) return;

    const now = this.audioContext.currentTime;
    this.resetMasterBeatFX(now);
    if (!enabled) return;

    const safeDepth = Math.max(0, Math.min(1, depth));
    const delayTime = getBeatFXDelayTime(fraction, bpm);

    switch (type) {
      case 'delay':
        this.masterBeatFXDelay.delayTime.setValueAtTime(delayTime, now);
        this.masterBeatFXDelayFeedback.gain.setValueAtTime(0.12 + safeDepth * 0.48, now);
        this.masterBeatFXDelayWetGain.gain.setValueAtTime(0.15 + safeDepth * 0.55, now);
        break;
      case 'echo':
        this.masterBeatFXDelay.delayTime.setValueAtTime(delayTime, now);
        this.masterBeatFXDelayFeedback.gain.setValueAtTime(0.35 + safeDepth * 0.5, now);
        this.masterBeatFXDelayWetGain.gain.setValueAtTime(0.2 + safeDepth * 0.65, now);
        break;
      case 'reverb':
        createReverbImpulse(this.audioContext, this.masterBeatFXReverb, 0.25 + safeDepth * 0.7, 0.35);
        this.masterBeatFXReverbWetGain.gain.setValueAtTime(0.12 + safeDepth * 0.65, now);
        break;
      case 'filter':
        this.masterBeatFXDryGain.gain.setValueAtTime(0, now);
        this.masterBeatFXFilter.type = 'lowpass';
        this.masterBeatFXFilter.frequency.setValueAtTime(Math.max(180, 20000 * Math.pow(0.035, safeDepth)), now);
        this.masterBeatFXFilter.Q.setValueAtTime(0.7 + safeDepth * 12, now);
        this.masterBeatFXFilterWetGain.gain.setValueAtTime(1, now);
        break;
      case 'flanger':
        this.masterBeatFXFlangerLfo.frequency.setValueAtTime(Math.max(0.1, Math.min(8, 1 / delayTime)), now);
        this.masterBeatFXFlangerLfoGain.gain.setValueAtTime((0.2 + safeDepth * 0.8) * 0.005, now);
        this.masterBeatFXFlangerFeedback.gain.setValueAtTime(0.1 + safeDepth * 0.65, now);
        this.masterBeatFXFlangerWetGain.gain.setValueAtTime(0.45, now);
        break;
    }
  }

  // ============================================================================
  // Loop Controls
  // ============================================================================

  /**
   * Set loop points for a deck
   */
  setLoop(deck: DeckId, startTime: number, endTime: number, presetBeats?: number): void {
    const source = this.getDeckSource(deck);
    if (!source) return;
    
    // Validate loop points
    if (startTime >= endTime || startTime < 0 || endTime > source.getDuration()) {
      console.warn(`⚠️ Invalid loop points for deck ${deck}: ${startTime} - ${endTime}`);
      return;
    }
    
    // Update store
    if (presetBeats !== undefined) useStore.getState().setLoop(deck, startTime, endTime, true, presetBeats);
    else useStore.getState().setLoop(deck, startTime, endTime);
    this.setDeckLoopOnSource(deck);
    if (DJ_DEBUG) console.log(`🔁 Loop set for deck ${deck}: ${startTime.toFixed(2)}s - ${endTime.toFixed(2)}s`);
  }

  /**
   * Toggle loop on/off for a deck
   */
  toggleLoop(deck: DeckId): void {
    const state = useStore.getState();
    const deckState = deck === 'A' ? state.djDeckA : state.djDeckB;
    if (!(deckState.loop.end > deckState.loop.start)) {
      const source = this.getDeckSource(deck);
      if (!source || !Number.isFinite(source.getDuration())) return;
      this.setLoopBeats(deck, 4);
      return;
    }
    state.toggleLoop(deck);
    this.setDeckLoopOnSource(deck);
    const updated = deck === 'A' ? useStore.getState().djDeckA : useStore.getState().djDeckB;
    if (DJ_DEBUG) console.log(`🔁 Loop ${deck}: ${updated.loop.enabled ? 'ON' : 'OFF'}`);
  }

  /**
   * Clear loop for a deck
   */
  clearLoop(deck: DeckId): void {
    useStore.getState().clearLoop(deck);
    this.setDeckLoopOnSource(deck);
    if (DJ_DEBUG) console.log(`🔁 Loop cleared for deck ${deck}`);
  }

  /**
   * Set loop-in point (start of loop at current position)
   */
  setLoopIn(deck: DeckId): void {
    const source = this.getDeckSource(deck);
    if (!source) return;
    
    const position = source.getPosition();
    const deckState = deck === 'A' ? useStore.getState().djDeckA : useStore.getState().djDeckB;
    
    // Editing an active loop moves its start; otherwise store a pending in-point.
    if (deckState.loop.enabled && deckState.loop.end > position) {
      useStore.getState().setLoop(deck, position, deckState.loop.end, true);
      this.setDeckLoopOnSource(deck);
    } else {
      useStore.getState().setPendingLoopIn(deck, position);
    }
    if (DJ_DEBUG) console.log(`🔁 Loop IN set for deck ${deck}: ${position.toFixed(2)}s`);
  }

  /**
   * Set loop-out point (end of loop at current position) and enable loop
   */
  setLoopOut(deck: DeckId): void {
    const source = this.getDeckSource(deck);
    if (!source) return;
    
    const position = source.getPosition();
    const deckState = deck === 'A' ? useStore.getState().djDeckA : useStore.getState().djDeckB;
    
    // Validate against start point
    const start = deckState.loop.pendingIn ?? deckState.loop.start;
    if (position > start) {
      useStore.getState().setLoop(deck, start, position, true);
      this.setDeckLoopOnSource(deck);
    } else {
      console.warn(`⚠️ Loop OUT must be after loop IN point`);
    }
    if (DJ_DEBUG) console.log(`🔁 Loop OUT set for deck ${deck}: ${position.toFixed(2)}s`);
  }

  /**
   * Set a beat-synced loop of specified length (in beats)
   */
  setLoopBeats(deck: DeckId, beats: number): void {
    const source = this.getDeckSource(deck);
    if (!source) return;
    
    const deckState = deck === 'A' ? useStore.getState().djDeckA : useStore.getState().djDeckB;
    // Loop boundaries use source-track seconds; playback tempo already changes
    // how quickly those seconds pass. Do not apply pitch a second time here.
    const bpm = deckState.originalBpm || 120;
    
    const state = useStore.getState();
    const latestDeck = deck === 'A' ? state.djDeckA : state.djDeckB;
    const beatGrid = latestDeck.beatGrid;
    let start = source.getPosition();
    let end = start + beats * (60 / bpm);
    // Unreviewed timing remains advisory; keep a playhead-relative tempo loop
    // until the DJ explicitly reviews and locks a manual grid.
    if (state.djMixer.quantize && canSyncBeatGrid(latestDeck) && beatGrid) {
      const offset = latestDeck.beatGridOffset || 0;
      let nearest = 0;
      for (let index = 1; index < beatGrid.length; index++) {
        if (Math.abs(beatGrid[index] + offset - start) < Math.abs(beatGrid[nearest] + offset - start)) nearest = index;
      }
      const endBeat = nearest + beats;
      const whole = Math.floor(endBeat);
      const fraction = endBeat - whole;
      const lastBeat = beatGrid.length - 1;
      const finalInterval = beatGrid[lastBeat] - beatGrid[lastBeat - 1];
      const beatAt = (index: number) => beatGrid[Math.min(index, lastBeat)] + offset +
        Math.max(0, index - lastBeat) * finalInterval;
      start = beatAt(nearest);
      end = beatAt(whole) + (beatAt(whole + 1) - beatAt(whole)) * fraction;
    }
    end = Math.min(end, source.getDuration());
    
    this.setLoop(deck, start, end, beats);
    if (DJ_DEBUG) console.log(`🔁 ${beats}-beat loop set for deck ${deck}: ${(end - start).toFixed(2)}s @ ${bpm.toFixed(1)} BPM`);
  }

  /**
   * Double the current loop length
   */
  doubleLoop(deck: DeckId): void {
    const deckState = deck === 'A' ? useStore.getState().djDeckA : useStore.getState().djDeckB;
    const source = this.getDeckSource(deck);
    if (!source || !deckState.loop.enabled || !(deckState.loop.end > deckState.loop.start)) return;
    
    const currentLength = deckState.loop.end - deckState.loop.start;
    const newEnd = Math.min(deckState.loop.start + currentLength * 2, source.getDuration());
    
    if (newEnd <= deckState.loop.start) return;
    useStore.getState().setLoop(deck, deckState.loop.start, newEnd, true);
    this.setDeckLoopOnSource(deck);
    if (DJ_DEBUG) console.log(`🔁 Loop doubled for deck ${deck}: ${(newEnd - deckState.loop.start).toFixed(2)}s`);
  }

  /**
   * Halve the current loop length
   */
  halveLoop(deck: DeckId): void {
    const deckState = deck === 'A' ? useStore.getState().djDeckA : useStore.getState().djDeckB;
    if (!deckState.loop.enabled || !(deckState.loop.end > deckState.loop.start)) return;
    
    const currentLength = deckState.loop.end - deckState.loop.start;
    const bpm = deckState.effectiveBpm || deckState.originalBpm || 120;
    const minLength = 60 / bpm / 32;
    const newEnd = deckState.loop.start + Math.max(currentLength / 2, minLength);
    
    useStore.getState().setLoop(deck, deckState.loop.start, newEnd, true);
    this.setDeckLoopOnSource(deck);
    if (DJ_DEBUG) console.log(`🔁 Loop halved for deck ${deck}: ${(newEnd - deckState.loop.start).toFixed(2)}s`);
  }

  // ============================================================================
  // Position Tracking
  // ============================================================================

  private startPositionTracking(): void {
    if (this.animationFrameId !== null || this.positionIdleTimer !== null) return;
    this.loopTrackingActive = true;
    this.loopWorkerFailed = false;
    this.loopStoreUnsubscribe?.();
    this.loopStoreUnsubscribe = useStore.subscribe((state, previous) => {
      if (state.djDeckA.loop !== previous.djDeckA.loop) this.setDeckLoopOnSource('A');
      if (state.djDeckB.loop !== previous.djDeckB.loop) this.setDeckLoopOnSource('B');
      this.reconcileLoopTicker();
    });
    this.reconcileLoopTicker();
    const updatePositions = () => {
      this.reconcileLoopTicker();
      const storeState = useStore.getState();
      const now = performance.now();
      const aPaused = !this.deckSourceA || !this.deckSourceA.isPlaying();
      const bPaused = !this.deckSourceB || !this.deckSourceB.isPlaying();
      const aScratch = this.scratchStateA?.active ?? false;
      const bScratch = this.scratchStateB?.active ?? false;

      let positionA: number | undefined;
      let positionB: number | undefined;
      if (this.deckSourceA && (!aPaused || aScratch) && now - this.lastPositionUpdateA >= this.POSITION_UPDATE_INTERVAL) {
        this.lastPositionUpdateA = now;
        positionA = this.getPosition('A');
        this.onPositionUpdate?.('A', positionA);
      }
      if (this.deckSourceB && (!bPaused || bScratch) && now - this.lastPositionUpdateB >= this.POSITION_UPDATE_INTERVAL) {
        this.lastPositionUpdateB = now;
        positionB = this.getPosition('B');
        this.onPositionUpdate?.('B', positionB);
      }
      if (positionA !== undefined || positionB !== undefined) storeState.setDeckPositions(positionA, positionB);
      // Clear the RAF handle first: onPositionUpdate can synchronously re-enter
      // startPositionTracking, and a stale non-null id would block the new loop.
      if (this.animationFrameId !== null) {
        cancelAnimationFrame(this.animationFrameId);
        this.animationFrameId = null;
      }
      if (aPaused && !aScratch && bPaused && !bScratch) {
        this.positionIdleTimer = setTimeout(() => { this.positionIdleTimer = null; this.animationFrameId = requestAnimationFrame(updatePositions); }, 250);
      } else this.animationFrameId = requestAnimationFrame(updatePositions);
    };
    this.animationFrameId = requestAnimationFrame(updatePositions);
  }

  private needsFallbackLoopTick(): boolean {
    const state = useStore.getState();
    return (['A', 'B'] as const).some(deck => {
      const source = this.getDeckSource(deck);
      const loop = (deck === 'A' ? state.djDeckA : state.djDeckB).loop;
      return source?.isPlaying() && !this.isScratching(deck) && loop.enabled && loop.end > loop.start
        && !this.hasSampleAccurateLoop(source);
    });
  }

  private hasSampleAccurateLoop(source: DeckSource | null): boolean {
    return source instanceof StemDeckSource
      ? source.getStemStatus().supportsSampleAccurateLoop
      : source?.supportsSampleAccurateLoop?.() ?? false;
  }

  private stopLoopTicker(): void {
    this.loopWorker?.terminate(); this.loopWorker = null;
    if (this.loopCheckTimer) clearInterval(this.loopCheckTimer);
    this.loopCheckTimer = null;
  }

  private reconcileLoopTicker(): void {
    if (!this.loopTrackingActive || !this.needsFallbackLoopTick()) { this.stopLoopTicker(); return; }
    if (this.loopWorker || this.loopCheckTimer) return;
    if (typeof Worker !== 'undefined' && !this.loopWorkerFailed) {
      try {
        this.loopWorker = new Worker(new URL('./djLoopTicker.worker.ts', import.meta.url), { type: 'module' });
        this.loopWorker.onmessage = () => this.wrapActiveLoops();
        this.loopWorker.onerror = () => {
          this.loopWorkerFailed = true;
          this.stopLoopTicker();
          this.reconcileLoopTicker();
        };
      } catch (error) {
        this.loopWorkerFailed = true;
        console.warn('[DJAudio] Loop worker unavailable; using timer fallback', error);
      }
    }
    if (!this.loopWorker && !this.loopCheckTimer) this.loopCheckTimer = setInterval(() => this.wrapActiveLoops(), 5);
  }

  private wrapActiveLoops(): void {
    const state = useStore.getState();
    for (const deck of ['A', 'B'] as const) {
      const source = this.getDeckSource(deck);
      const loop = (deck === 'A' ? state.djDeckA : state.djDeckB).loop;
      if (this.hasSampleAccurateLoop(source)) continue;
      if (!source || !source.isPlaying() || (this.scratchStateA?.active && deck === 'A') || (this.scratchStateB?.active && deck === 'B')) continue;
      const length = loop.end - loop.start;
      const position = source.getPosition();
      if (!loop.enabled || length <= 0 || position < loop.end) continue;
      const overshoot = (position - loop.start) % length;
      source.seek(loop.start + overshoot);
    }
  }

  // ============================================================================
  // VU Metering
  // ============================================================================

  private ensureVUDataBuffer(
    current: Uint8Array<ArrayBuffer> | null,
    analyser: AnalyserNode,
  ): Uint8Array<ArrayBuffer> {
    const length = analyser.fftSize || 256;
    if (current && current.length === length) return current;
    return new Uint8Array(length);
  }

  private sampleVULevels(force = false): VULevels {
    const now = performance.now();
    if (!force && now - this.lastVUSampleTime < this.VU_SAMPLE_INTERVAL_MS) {
      return this.vuLevels;
    }
    this.lastVUSampleTime = now;

    const aActive = Boolean(this.deckSourceA?.isPlaying() || this.isScratching('A'));
    const bActive = Boolean(this.deckSourceB?.isPlaying() || this.isScratching('B'));
    if (!aActive && !bActive) {
      this.vuLevels = {
        deckA: { left: 0, right: 0 },
        deckB: { left: 0, right: 0 },
        master: { left: 0, right: 0 },
      };
      return this.vuLevels;
    }

    const levels: VULevels = {
      deckA: { left: 0, right: 0 },
      deckB: { left: 0, right: 0 },
      master: { left: 0, right: 0 },
    };

    if (aActive && this.analyserA) {
      this.vuDataA = this.ensureVUDataBuffer(this.vuDataA, this.analyserA);
      this.analyserA.getByteTimeDomainData(this.vuDataA);
      const level = this.getRmsLevel(this.vuDataA);
      levels.deckA = { left: level, right: level };
    }

    if (bActive && this.analyserB) {
      this.vuDataB = this.ensureVUDataBuffer(this.vuDataB, this.analyserB);
      this.analyserB.getByteTimeDomainData(this.vuDataB);
      const level = this.getRmsLevel(this.vuDataB);
      levels.deckB = { left: level, right: level };
    }

    if (this.analyserMaster) {
      this.vuDataMaster = this.ensureVUDataBuffer(this.vuDataMaster, this.analyserMaster);
      this.analyserMaster.getByteTimeDomainData(this.vuDataMaster);
      const level = this.getRmsLevel(this.vuDataMaster);
      levels.master = { left: level, right: level };
    }

    this.vuLevels = levels;
    return levels;
  }

  private scheduleVUCallbackLoop(): void {
    if (this.vuTimerId) {
      clearTimeout(this.vuTimerId);
      this.vuTimerId = null;
    }
    if (!this.onVUUpdate) return;

    const tick = () => {
      this.vuTimerId = null;
      if (!this.isInitialized || !this.onVUUpdate) return;
      const levels = this.sampleVULevels(true);
      this.onVUUpdate(levels);
      const active = Boolean(
        this.deckSourceA?.isPlaying()
        || this.deckSourceB?.isPlaying()
        || this.isScratching('A')
        || this.isScratching('B'),
      );
      this.vuTimerId = setTimeout(tick, active ? this.VU_SAMPLE_INTERVAL_MS : 250);
    };

    this.vuTimerId = setTimeout(tick, this.VU_SAMPLE_INTERVAL_MS);
  }

  private startVUMetering(): void {
    this.lastVUSampleTime = -Infinity;
    if (this.analyserA) this.vuDataA = this.ensureVUDataBuffer(this.vuDataA, this.analyserA);
    if (this.analyserB) this.vuDataB = this.ensureVUDataBuffer(this.vuDataB, this.analyserB);
    if (this.analyserMaster) this.vuDataMaster = this.ensureVUDataBuffer(this.vuDataMaster, this.analyserMaster);
    // Poll on a lightweight ~25 Hz timer only when an onVUUpdate listener is registered;
    // visual meters (DJVUMeter / DJScopeView) pull lazily via getVULevels() on demand.
    if (this.onVUUpdate) {
      this.scheduleVUCallbackLoop();
    }
  }

  private getRmsLevel(dataArray: Uint8Array): number {
    if (dataArray.length === 0) return 0;
    let sumSquares = 0;
    for (let i = 0; i < dataArray.length; i++) {
      const sample = (dataArray[i] - 128) / 128;
      sumSquares += sample * sample;
    }
    return Math.min(1, Math.sqrt(sumSquares / dataArray.length));
  }

  // ============================================================================
  // Callbacks
  // ============================================================================

  setOnPositionUpdate(callback: (deck: DeckId, position: number) => void): void {
    this.onPositionUpdate = callback;
  }

  setOnVUUpdate(callback: ((levels: VULevels) => void) | null): void {
    this.onVUUpdate = callback;
    if (!callback) {
      if (this.vuTimerId) {
        clearTimeout(this.vuTimerId);
        this.vuTimerId = null;
      }
      return;
    }
    if (this.isInitialized && !this.vuTimerId) {
      this.scheduleVUCallbackLoop();
    }
  }

  setOnTrackEnd(callback: (deck: DeckId) => void): void {
    this.onTrackEnd = callback;
  }

  // ============================================================================
  // Cleanup
  // ============================================================================

  /**
   * Clean up and release resources
   */
  dispose(): void {
    getDJSamplerEngine().detachOutput();
    this.fourChannelOutput?.disconnect();
    this.fourChannelOutput = null;
    void this.clearHeadphoneDeviceOutput().catch(error => console.warn('Headphone cleanup failed:', error));
    this.loopTrackingActive = false;
    this.loopStoreUnsubscribe?.(); this.loopStoreUnsubscribe = null;
    this.stopLoopTicker();
    ++this.trackLoadGenerationA;
    ++this.trackLoadGenerationB;
    this.clearScratchAudio('A');
    this.clearScratchAudio('B');
    this.resetAutoGain('A');
    this.resetAutoGain('B');
    this.deckTracks = {};
    clearTimeout(this.scratchTimer);
    this.scratchTimer = undefined;
    this.scratchModule = null;
    // Stop animation loops
    if (this.animationFrameId) {
      cancelAnimationFrame(this.animationFrameId);
    }
    if (this.positionIdleTimer) {
      clearTimeout(this.positionIdleTimer);
      this.positionIdleTimer = null;
    }
    this.loopWorker?.terminate();
    this.loopWorker = null;
    this.bindDeckSourceListeners('A', null);
    this.bindDeckSourceListeners('B', null);
    if (this.loopCheckTimer) {
      clearInterval(this.loopCheckTimer);
      this.loopCheckTimer = null;
    }
    if (this.vuTimerId) {
      clearTimeout(this.vuTimerId);
      this.vuTimerId = null;
    }
    this.vuDataA = null;
    this.vuDataB = null;
    this.vuDataMaster = null;
    this.lastVUSampleTime = -Infinity;
    this.vuLevels = { deckA: { left: 0, right: 0 }, deckB: { left: 0, right: 0 }, master: { left: 0, right: 0 } };

    // Stop and clean up deck transports.
    this.deckSourceA?.dispose();
    this.deckSourceB?.dispose();
    this.deckSourceA = null;
    this.deckSourceB = null;

    for (const dest of this.masterStreamDestinations) {
      try { this.masterGain?.disconnect(dest); } catch { /* already disconnected */ }
    }
    this.masterStreamDestinations = [];

    // Clean up routed main output audio element
    if (this.mainOutputAudioElement) {
      this.mainOutputAudioElement.pause();
      this.mainOutputAudioElement.srcObject = null;
      this.mainOutputAudioElement.remove();
      this.mainOutputAudioElement = null;
    }
    this.mainOutputStreamDestination = null;
    this.mainOutputElementRoutingEnabled = false;
    this.masterDirectOutputConnected = false;

    // Clean up headphone audio element
    if (this.headphoneAudioElement) {
      this.headphoneAudioElement.pause();
      this.headphoneAudioElement.srcObject = null;
      this.headphoneAudioElement = null;
    }
    this.headphoneStreamDestination = null;

    // Close audio context
    if (this.audioContext) {
      this.audioContext.close();
    }
    this.audioContext = null;

    this.isInitialized = false;
    console.log('🎧 DJ Audio Engine disposed');
  }

  // ============================================================================
  // State Getters
  // ============================================================================

  get initialized(): boolean {
    return this.isInitialized;
  }

  isPlaying(deck: DeckId): boolean {
    const scratch = deck === 'A' ? this.scratchStateA : this.scratchStateB;
    return scratch?.wasPlaying ?? (this.getDeckSource(deck)?.isPlaying() ?? false);
  }

  isLoaded(deck: DeckId): boolean {
    return this.getDeckSource(deck)?.isLoaded() ?? false;
  }

  /**
   * Get VU levels sampled at most every VU_SAMPLE_INTERVAL_MS (~25 Hz).
   */
  getVULevels(): VULevels {
    if (!this.isInitialized) return this.vuLevels;
    return this.sampleVULevels(false);
  }
  /**
   * Get a MediaStream from the master output for recording.
   * Creates a MediaStreamDestinationNode connected to the master gain.
   */
  getMasterStream(): MediaStream | null {
    if (!this.audioContext || !this.masterGain) return null;
    
    const dest = this.audioContext.createMediaStreamDestination();
    // Tap after masterGain (before limiter) to get clean signal
    this.masterGain.connect(dest);
    this.masterStreamDestinations.push(dest);
    return dest.stream;
  }

  /**
   * Get the current slip shadow position for a deck (null if not in slip).
   * This is where normal playback would be if scratch hadn't happened.
   */
  getSlipShadowPosition(deck: DeckId): number | null {
    const shadow = deck === 'A' ? this.slipShadowA : this.slipShadowB;
    if (!shadow) return null;
    const elapsedRealMs = Date.now() - shadow.startRealTime;
    const elapsedAudioSec = (elapsedRealMs / 1000) * shadow.tempo;
    return shadow.startPosition + elapsedAudioSec;
  }
}

// ============================================================================
// Singleton Instance
// ============================================================================

let djAudioEngine: DJAudioEngine | null = null;

/**
 * Get the singleton DJ Audio Engine instance
 */
export function getDJAudioEngine(): DJAudioEngine {
  if (!djAudioEngine) {
    djAudioEngine = new DJAudioEngine();
  }
  return djAudioEngine;
}

/**
 * Dispose the singleton DJ Audio Engine
 */
export function disposeDJAudioEngine(): void {
  if (djAudioEngine) {
    djAudioEngine.dispose();
    djAudioEngine = null;
  }
}

export default DJAudioEngine;
