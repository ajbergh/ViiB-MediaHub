/** Connects DJ store state and guarded deck loading to the audio engine lifecycle. */

import { reportAudioReadFailure } from '../services/audioReadDiagnostics';
import { canSyncBeatGrid, resolvedGridPatch } from '../lib/beatGridConfidence';
import { useEffect, useRef, useCallback } from 'react';
import { useStore } from '../store';
import { getDJAudioEngine, disposeDJAudioEngine, VULevels } from '../lib/djAudio';
import { api } from '../services/api';
import { generateClientWaveform } from '../lib/clientWaveform';
import { createLogger } from '../services/loggerService';
import type { BeatFXTarget, DeckId } from '../slices/djMixerSlice';
import type { Song } from '../types';
import type { StemBus, StemDeckState, StemDeckStatus } from '../lib/stemDeckSource';

const logger = createLogger('DJAudioEngine');

function getBeatFXBpm(state: ReturnType<typeof useStore.getState>, target: BeatFXTarget): number {
  if (target === 'A') {
    return state.djDeckA.effectiveBpm || state.djDeckA.originalBpm || 120;
  }
  if (target === 'B') {
    return state.djDeckB.effectiveBpm || state.djDeckB.originalBpm || 120;
  }

  const activeDeck = state.djActiveDeck === 'A' ? state.djDeckA : state.djDeckB;
  if (activeDeck.effectiveBpm || activeDeck.originalBpm) {
    return activeDeck.effectiveBpm || activeDeck.originalBpm || 120;
  }
  if (state.djDeckA.isPlaying && (state.djDeckA.effectiveBpm || state.djDeckA.originalBpm)) {
    return state.djDeckA.effectiveBpm || state.djDeckA.originalBpm || 120;
  }
  if (state.djDeckB.isPlaying && (state.djDeckB.effectiveBpm || state.djDeckB.originalBpm)) {
    return state.djDeckB.effectiveBpm || state.djDeckB.originalBpm || 120;
  }
  return 120;
}

function isAbortError(error: unknown): boolean {
  return (error as { name?: string } | null)?.name === 'AbortError';
}

function isSupersededTrackLoad(error: unknown): boolean {
  return isAbortError(error);
}

/** Discard only this load's audio; a newer deck operation always owns its own cleanup. */
function discardUncommittedLoad(engine: ReturnType<typeof getDJAudioEngine>, deck: DeckId, generation: number) {
  if (engine.getDeckLoadGeneration(deck) !== generation) return;
  engine.unloadDeck(deck);
  const current = deck === 'A' ? useStore.getState().djDeckA : useStore.getState().djDeckB;
  if (current.track === null) useStore.getState().setDeckDuration(deck, 0);
}

/** A transient read may recover once, only while this audio load still owns the deck. */
async function readDeckAnalysis(trackId: string, stillOwned: () => boolean, signal?: AbortSignal) {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!stillOwned() || signal?.aborted) return null;
    try {
      return await api.getTrackAnalysisFeature(trackId, signal);
    } catch (error) {
      const status = (error as { status?: number } | null)?.status;
      if (status === 404) return null;
      const transient = status === undefined ? error instanceof TypeError
        : status >= 500 && status <= 599;
      if (isAbortError(error) || signal?.aborted
        || !transient || attempt === 1 || !stillOwned()) throw error;
      await new Promise<void>(resolve => {
        if (!signal) {
          setTimeout(resolve, 250);
          return;
        }
        if (signal.aborted) {
          resolve();
          return;
        }
        const onAbort = () => {
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(() => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        }, 250);
        signal.addEventListener('abort', onAbort, { once: true });
      });
    }
  }
  return null;
}

export interface GuardedDeckLoad {
  /** Generation observed before the explicit load action started. */
  expectedLoadGeneration: number;
  /** Rechecked immediately before and after audio loading, before store commit. */
  shouldCommit: () => boolean;
}

export interface UseDJAudioEngineReturn {
  /** Initialize the audio engine (must be called after user interaction) */
  initialize: () => Promise<void>;
  /** Whether the engine is initialized */
  isInitialized: boolean;
  /** Load a track to a deck */
  loadTrack: (deck: DeckId, track: Song, guard?: GuardedDeckLoad) => Promise<void>;
  /** Toggle play/pause for a deck */
  togglePlay: (deck: DeckId) => Promise<void>;
  /** Seek to position in seconds */
  seek: (deck: DeckId, position: number) => void;
  /** Set cue point at current position */
  setCue: (deck: DeckId) => void;
  /** Return to cue point */
  returnToCue: (deck: DeckId) => void;
  /** Set deck volume (0-1) */
  setVolume: (deck: DeckId, volume: number) => void;
  /** Set crossfader position (-1 to 1) */
  setCrossfader: (position: number) => void;
  /** Set master volume (0-1) */
  setMasterVolume: (volume: number) => void;
  /** Set EQ band gain */
  setEQ: (deck: DeckId, band: 'low' | 'mid' | 'high', gain: number) => void;
  /** Set tempo/playback rate (0.5-1.5) */
  setTempo: (deck: DeckId, tempo: number) => void;
  /** Set key lock (preserve pitch when tempo changes) */
  setKeyLock: (deck: DeckId, enabled: boolean) => void;
  setStemMode: (deck: DeckId, mode: 'full' | 'stems') => Promise<void>;
  setStemGain: (deck: DeckId, bus: StemBus, gain: number) => void;
  setStemMuted: (deck: DeckId, bus: StemBus, muted: boolean) => void;
  setStemSolo: (deck: DeckId, bus: StemBus, solo: boolean) => void;
  getStemState: (deck: DeckId) => StemDeckState;
  getStemStatus: (deck: DeckId) => StemDeckStatus;
  /** Start vinyl scratch mode */
  startScratch: (deck: DeckId) => void;
  /** Update scratch position during drag */
  updateScratch: (deck: DeckId, deltaTime: number, velocity: number) => void;
  /** End scratch mode */
  endScratch: (deck: DeckId, finalVelocity?: number, resumePlayback?: boolean) => void;
  /** Check if deck is scratching */
  isScratching: (deck: DeckId) => boolean;
  /** Set Filter FX parameters */
  setFilterFX: (deck: DeckId, enabled: boolean, type: 'lowpass' | 'highpass', frequency: number, resonance: number) => void;
  /** Set Delay FX parameters */
  setDelayFX: (deck: DeckId, enabled: boolean, time: number, feedback: number, mix: number) => void;
  /** Set Flanger FX parameters */
  setFlangerFX: (deck: DeckId, enabled: boolean, rate: number, depth: number, feedback: number) => void;
  /** Set Reverb FX parameters */
  setReverbFX: (deck: DeckId, enabled: boolean, roomSize: number, damping: number, mix: number) => void;
  /** Set loop points for a deck */
  setLoop: (deck: DeckId, start: number, end: number) => void;
  /** Toggle loop on/off */
  toggleLoop: (deck: DeckId) => void;
  /** Clear loop */
  clearLoop: (deck: DeckId) => void;
  /** Set loop-in point at current position */
  setLoopIn: (deck: DeckId) => void;
  /** Set loop-out point at current position and enable loop */
  setLoopOut: (deck: DeckId) => void;
  /** Set a beat-synced loop of specified length */
  setLoopBeats: (deck: DeckId, beats: number) => void;
  /** Double the current loop length */
  doubleLoop: (deck: DeckId) => void;
  /** Halve the current loop length */
  halveLoop: (deck: DeckId) => void;
  /** Enable/disable headphone cue for a deck (Phase 4) */
  setCueEnabled: (deck: DeckId, enabled: boolean) => void;
  /** Toggle headphone cue for a deck (Phase 4) */
  toggleCue: (deck: DeckId) => void;
  /** Set headphone volume (Phase 4) */
  setHeadphoneVolume: (volume: number) => void;
  /** Set headphone cue/master mix (0 = cue only, 1 = master only) (Phase 4) */
  setHeadphoneMix: (mix: number) => void;
  /** Enable/disable master monitoring in headphones (Phase 7) */
  setMasterCueEnabled: (enabled: boolean) => void;
  /** Toggle master monitoring in headphones (Phase 7) */
  toggleMasterCue: () => void;
  /** Nudge deck position for manual beat matching (Phase 4) */
  nudgePosition: (deck: DeckId, offsetMs: number) => void;
  /** Perform beat-phase sync (Phase 4) */
  syncBeatPhase: (targetDeck: DeckId) => void;
  /** Get current VU levels (call inside rAF loop for real-time meters) */
  getVULevels: () => VULevels;
  /** Get master audio stream for recording */
  getMasterStream: () => MediaStream | null;
  /** Cleanup the engine */
  dispose: () => void;
}

export function useDJAudioEngine(): UseDJAudioEngineReturn {
  const isInitializedRef = useRef(false);
  const loadAbortRef = useRef<Record<DeckId, AbortController | null>>({ A: null, B: null });
  
  // Get store actions (these don't cause re-renders - they're stable function references)
  const loadTrackToDeck = useStore(state => state.loadTrackToDeck);
  const unloadDeck = useStore(state => state.unloadDeck);
  const togglePlayDeck = useStore(state => state.togglePlayDeck);
  const setDeckPosition = useStore(state => state.setDeckPosition);
  const setDeckDuration = useStore(state => state.setDeckDuration);
  const setDeckPlaying = useStore(state => state.setDeckPlaying);
  const cueDeck = useStore(state => state.cueDeck);
  const setCuePoint = useStore(state => state.setCuePoint);
  const setDeckVolume = useStore(state => state.setDeckVolume);
  const setStoreCrossfader = useStore(state => state.setCrossfader);
  const setStoreMasterVolume = useStore(state => state.setMasterVolume);
  const setDeckEQ = useStore(state => state.setDeckEQ);
  const setDeckTempo = useStore(state => state.setDeckTempo);
  const setDeckWaveform = useStore(state => state.setDeckWaveform);
  const setDeckAnalysis = useStore(state => state.setDeckAnalysis);
  const loadHotCues = useStore(state => state.loadHotCues);
  const setDeckCue = useStore(state => state.setDeckCue);
  const toggleDeckCue = useStore(state => state.toggleDeckCue);
  const setStoreHeadphoneVolume = useStore(state => state.setHeadphoneVolume);
  const setStoreHeadphoneMix = useStore(state => state.setHeadphoneMix);
  const setStoreMasterCueEnabled = useStore(state => state.setMasterCueEnabled);
  
  // Subscribe only to the specific values needed for sync effects
  // These are the only values that should trigger re-renders
  const djCrossfader = useStore(state => state.djMixer.crossfader);
  const djCrossfaderCurve = useStore(state => state.djMixer.crossfaderCurve);
  const djMasterVolume = useStore(state => state.djMixer.masterVolume);
  const djDeckAVolume = useStore(state => state.djDeckA.volume);
  const djDeckAEqLow = useStore(state => state.djDeckA.eq.low);
  const djDeckAEqMid = useStore(state => state.djDeckA.eq.mid);
  const djDeckAEqHigh = useStore(state => state.djDeckA.eq.high);
  const djDeckATempo = useStore(state => state.djDeckA.tempo);
  const djDeckBVolume = useStore(state => state.djDeckB.volume);
  const djDeckBEqLow = useStore(state => state.djDeckB.eq.low);
  const djDeckBEqMid = useStore(state => state.djDeckB.eq.mid);
  const djDeckBEqHigh = useStore(state => state.djDeckB.eq.high);
  const djDeckBTempo = useStore(state => state.djDeckB.tempo);
  
  // Headphone cue state (Phase 4)
  const djDeckACueEnabled = useStore(state => state.djDeckA.cueEnabled);
  const djDeckBCueEnabled = useStore(state => state.djDeckB.cueEnabled);
  const djHeadphoneVolume = useStore(state => state.djMixer.headphoneVolume);
  const djHeadphoneMix = useStore(state => state.djMixer.headphoneMix);
  const djMasterCueEnabled = useStore(state => state.djMixer.masterCueEnabled);
  const djKeyLockA = useStore(state => state.djMixer.keyLockA);
  const djKeyLockB = useStore(state => state.djMixer.keyLockB);

  // Initialize the engine
  const initialize = useCallback(async () => {
    logger.debug(`Initialize called, isInitializedRef: ${isInitializedRef.current}`);
    if (isInitializedRef.current) {
      logger.debug('Already initialized, skipping');
      return;
    }

    try {
      const engine = getDJAudioEngine();
      logger.info('Initializing audio engine...');
      await engine.initialize();
      isInitializedRef.current = true;
      logger.info('Engine initialized successfully');

      // Set up callbacks
      engine.setOnTrackEnd((deck) => {
        logger.info(`Track ended on Deck ${deck}`);
        setDeckPlaying(deck, false);
      });

      // Apply initial state from store
      const initialState = useStore.getState();
      engine.setCrossfader(djCrossfader);
      engine.setMasterVolume(djMasterVolume);
      engine.setHeadphoneVolume(djHeadphoneVolume);
      engine.setMasterCueEnabled(djMasterCueEnabled);
      engine.updateHeadphoneMix(djHeadphoneMix);
      
      // Sync initial Deck states
      engine.setVolume('A', initialState.djDeckA.volume);
      engine.setEQ('A', 'low', initialState.djDeckA.eq.low);
      engine.setEQ('A', 'mid', initialState.djDeckA.eq.mid);
      engine.setEQ('A', 'high', initialState.djDeckA.eq.high);
      engine.setTempo('A', initialState.djDeckA.tempo);
      engine.setCueEnabled('A', initialState.djDeckA.cueEnabled);
      
      engine.setVolume('B', initialState.djDeckB.volume);
      engine.setEQ('B', 'low', initialState.djDeckB.eq.low);
      engine.setEQ('B', 'mid', initialState.djDeckB.eq.mid);
      engine.setEQ('B', 'high', initialState.djDeckB.eq.high);
      engine.setTempo('B', initialState.djDeckB.tempo);
      engine.setCueEnabled('B', initialState.djDeckB.cueEnabled);
      
      engine.setKeyLock('A', initialState.djMixer.keyLockA);
      engine.setKeyLock('B', initialState.djMixer.keyLockB);
      engine.refreshAutoGain('A');
      engine.refreshAutoGain('B');
      const beatFX = initialState.djMixer.beatFX;
      engine.setBeatFX(
        beatFX.target,
        beatFX.type,
        beatFX.enabled,
        beatFX.fraction,
        beatFX.depth,
        getBeatFXBpm(initialState, beatFX.target),
      );
      logger.debug('Initial state applied');
    } catch (error) {
      logger.logError(error, 'Initialization failed');
      throw error;
    }
  }, [djCrossfader, djHeadphoneMix, djHeadphoneVolume, djMasterCueEnabled, djMasterVolume, setDeckPlaying]);

  // Load track to deck
  const loadTrack = useCallback(async (deck: DeckId, track: Song, guard?: GuardedDeckLoad) => {
    logger.info(`Loading track to Deck ${deck}: ${track.title}`);
    const engine = getDJAudioEngine();
    if (guard && (!engine.initialized || engine.getDeckLoadGeneration(deck) !== guard.expectedLoadGeneration || !guard.shouldCommit())) return;
    if (!engine.initialized) {
      logger.info('Engine not initialized, initializing...');
      await initialize();
    }

    if (guard && (engine.getDeckLoadGeneration(deck) !== guard.expectedLoadGeneration || !guard.shouldCommit())) return;
    loadAbortRef.current[deck]?.abort();
    const controller = new AbortController();
    loadAbortRef.current[deck] = controller;
    const { signal } = controller;
    const loadGeneration = engine.getDeckLoadGeneration(deck) + 1;
    const loadSession = useStore.getState().spotifySessionGeneration;
    try {
      logger.debug(`Calling engine.loadTrack for Deck ${deck}...`);
      await engine.loadTrack(deck, track);
      logger.debug(`engine.loadTrack complete, updating store...`);
      if (signal.aborted
        || engine.getDeckLoadGeneration(deck) !== loadGeneration
        || engine.getDeckLoadedTrackId(deck) !== track.id || !engine.isLoaded(deck)
        || useStore.getState().spotifySessionGeneration !== loadSession
        || (guard && !guard.shouldCommit())) {
        discardUncommittedLoad(engine, deck, loadGeneration);
        return;
      }
      loadTrackToDeck(deck, track);
      
      // Helper to check if the deck is still playing the same track
      const isTrackStillLoaded = () => {
        if (signal.aborted) return false;
        const currentDeckState = deck === 'A' ? useStore.getState().djDeckA : useStore.getState().djDeckB;
        return currentDeckState.track?.id === track.id
          && engine.getDeckLoadGeneration(deck) === loadGeneration
          && engine.getDeckLoadedTrackId(deck) === track.id && engine.isLoaded(deck)
          && useStore.getState().spotifySessionGeneration === loadSession;
      };
      
      // Fetch waveform data from backend, with client-side fallback
      const loadWaveform = async () => {
        try {
          // Try server-side first
          const waveformResponse = await api.getDJWaveform(track.id, signal);
          if (waveformResponse && waveformResponse.peaks) {
            if (isTrackStillLoaded()) {
              setDeckWaveform(deck, waveformResponse.peaks);
              logger.debug(`Waveform loaded from server for Deck ${deck}: ${waveformResponse.peaks.length} peaks`);
            }
            return;
          }
        } catch (serverErr) {
          if (isAbortError(serverErr) || signal.aborted) return;
          logger.debug(`Server waveform unavailable for Deck ${deck}, trying client-side generation...`);
        }
        
        // Fall back to client-side generation
        try {
          const audioUrl = `/api/audio/${track.id}`;
          const peaks = await generateClientWaveform(audioUrl, undefined, signal);
          if (isTrackStillLoaded()) {
            setDeckWaveform(deck, peaks);
            logger.debug(`Waveform generated client-side for Deck ${deck}: ${peaks.length} peaks`);
          }
        } catch (clientErr) {
          if (isAbortError(clientErr) || signal.aborted) return;
          logger.warn(`Failed to generate waveform for Deck ${deck}`, clientErr);
          // Non-critical error - waveform display will show loading state
        }
      };
      
      // Run waveform loading asynchronously (non-blocking)
      loadWaveform();

      // Fetch the feature record first. A missing record means there cannot be
      // a persisted beat grid, so do not issue a second guaranteed 404.
      try {
        const feature = await readDeckAnalysis(track.id, isTrackStillLoaded, signal);
        if (!feature) {
          if (isTrackStillLoaded()) useStore.getState().setDeckAnalysisStatus(deck, 'not_analyzed');
        } else {
          if (!isTrackStillLoaded()) return;
          const grid = feature.status === 'unsupported' && feature.hasManualBeatGrid === false
            ? null
            : await api.getTrackBeatGrid(track.id, signal).catch(err => {
              if (isAbortError(err)) throw err;
              return null;
            });
          if (isTrackStillLoaded()) {
            const loadedDeck = deck === 'A' ? useStore.getState().djDeckA : useStore.getState().djDeckB;
            const patch = resolvedGridPatch(feature, grid, loadedDeck.duration || track.duration || 0);
            setDeckAnalysis(deck, patch);
            const hasResolvedScalarOrGrid = Boolean(
              (typeof patch.bpm === 'number' && Number.isFinite(patch.bpm) && patch.bpm > 0)
              || patch.key
              || (patch.beatGrid && patch.beatGrid.length > 0),
            );
            useStore.getState().setDeckAnalysisStatus(
              deck,
              feature.status === 'unsupported' && !hasResolvedScalarOrGrid ? 'unsupported' : 'available',
            );
          }
        }
      } catch (analysisErr) {
        if (!isAbortError(analysisErr) && isTrackStillLoaded()) {
          reportAudioReadFailure('deck_analysis', analysisErr);
          useStore.getState().setDeckAnalysisStatus(deck, 'error');
        }
        if (!isAbortError(analysisErr)) {
          logger.debug(`Persisted analysis unavailable for Deck ${deck}`, analysisErr);
        }
      }
      
      // Load hot cues from backend
      const loadSavedHotCues = async () => {
        try {
          logger.debug(`Loading hot cues for track ${track.id}...`);
          const response = await api.getDJHotCues(track.id, signal);
          
          if (!isTrackStillLoaded()) return;
          
          if (response && response.hotCues && response.hotCues.length > 0) {
            loadHotCues(deck, response.hotCues.map(hc => ({ ...hc })));
            logger.debug(`Loaded ${response.hotCues.length} hot cues for Deck ${deck}`);
          } else {
            // Clear any previous hot cues when loading new track with no saved cues
            loadHotCues(deck, []);
            logger.debug(`No hot cues found for track ${track.id}`);
          }
        } catch (hotCueErr) {
          if (isAbortError(hotCueErr) || signal.aborted) return;
          logger.warn(`Failed to load hot cues for Deck ${deck}`, hotCueErr);
          if (isTrackStillLoaded()) {
            loadHotCues(deck, []);
          }
        }
      };
      
      loadSavedHotCues();
    } catch (error) {
      if (guard && engine.getDeckLoadedTrackId(deck) === null) {
        discardUncommittedLoad(engine, deck, loadGeneration);
      }
      if (isSupersededTrackLoad(error)) return;
      logger.logError(error, `Failed to load track to Deck ${deck}`);
      throw error;
    }
  }, [initialize, loadTrackToDeck, setDeckWaveform, setDeckAnalysis, loadHotCues]);

  // Toggle play/pause
  const togglePlay = useCallback(async (deck: DeckId) => {
    const engine = getDJAudioEngine();
    if (!engine.initialized) return;

    const isNowPlaying = await engine.togglePlay(deck);
    setDeckPlaying(deck, isNowPlaying);
  }, [setDeckPlaying]);

  // Seek
  const seek = useCallback((deck: DeckId, position: number) => {
    const engine = getDJAudioEngine();
    if (!engine.initialized) return;

    engine.seek(deck, position);
    setDeckPosition(deck, position);
  }, [setDeckPosition]);

  // Set cue point
  const setCue = useCallback((deck: DeckId) => {
    const engine = getDJAudioEngine();
    if (!engine.initialized) return;

    const position = engine.getPosition(deck);
    setCuePoint(deck, position);
  }, [setCuePoint]);

  // Return to cue
  const returnToCue = useCallback((deck: DeckId) => {
    const engine = getDJAudioEngine();
    if (!engine.initialized) return;

    // Get cue point from store directly to avoid stale closures
    const deckState = deck === 'A' ? useStore.getState().djDeckA : useStore.getState().djDeckB;
    const cuePosition = deckState.cuePoint;

    if (cuePosition !== null) {
      engine.seek(deck, cuePosition);
      setDeckPosition(deck, cuePosition);
    }
    
    // Pause if playing (classic cue behavior)
    if (engine.isPlaying(deck)) {
      engine.pause(deck);
      setDeckPlaying(deck, false);
    }
  }, [setDeckPosition, setDeckPlaying]);

  // Set volume
  const setVolume = useCallback((deck: DeckId, volume: number) => {
    const engine = getDJAudioEngine();
    engine.setVolume(deck, volume);
    setDeckVolume(deck, volume);
  }, [setDeckVolume]);

  // Set crossfader
  const setCrossfader = useCallback((position: number) => {
    const engine = getDJAudioEngine();
    engine.setCrossfader(position);
    setStoreCrossfader(position);
  }, [setStoreCrossfader]);

  // Set master volume
  const setMasterVolume = useCallback((volume: number) => {
    const engine = getDJAudioEngine();
    engine.setMasterVolume(volume);
    setStoreMasterVolume(volume);
  }, [setStoreMasterVolume]);

  // Set EQ
  const setEQ = useCallback((deck: DeckId, band: 'low' | 'mid' | 'high', gain: number) => {
    const engine = getDJAudioEngine();
    engine.setEQ(deck, band, gain);
    setDeckEQ(deck, band, gain);
  }, [setDeckEQ]);

  // Set tempo
  const setTempo = useCallback((deck: DeckId, tempo: number) => {
    const engine = getDJAudioEngine();
    engine.setTempo(deck, tempo);
    setDeckTempo(deck, tempo);
  }, [setDeckTempo]);

  // Set key lock (preservesPitch)
  const setKeyLock = useCallback((deck: DeckId, enabled: boolean) => {
    useStore.getState().setKeyLock(deck, enabled);
    const engine = getDJAudioEngine();
    engine.setKeyLock(deck, enabled);
  }, []);

  const setStemMode = useCallback((deck: DeckId, mode: 'full' | 'stems') => getDJAudioEngine().setStemMode(deck, mode), []);
  const setStemGain = useCallback((deck: DeckId, bus: StemBus, gain: number) => getDJAudioEngine().setStemGain(deck, bus, gain), []);
  const setStemMuted = useCallback((deck: DeckId, bus: StemBus, muted: boolean) => getDJAudioEngine().setStemMuted(deck, bus, muted), []);
  const setStemSolo = useCallback((deck: DeckId, bus: StemBus, solo: boolean) => getDJAudioEngine().setStemSolo(deck, bus, solo), []);
  const getStemState = useCallback((deck: DeckId) => getDJAudioEngine().getStemState(deck), []);
  const getStemStatus = useCallback((deck: DeckId) => getDJAudioEngine().getStemStatus(deck), []);

  // Dispose
  const dispose = useCallback(() => {
    disposeDJAudioEngine();
    isInitializedRef.current = false;
  }, []);

  // Sync store state to engine when store changes
  useEffect(() => {
    const engine = getDJAudioEngine();
    if (!engine.initialized) return;

    // Sync crossfader
    engine.setCrossfader(djCrossfader);
  }, [djCrossfader, djCrossfaderCurve]);

  useEffect(() => {
    const engine = getDJAudioEngine();
    if (!engine.initialized) return;

    // Sync master volume
    engine.setMasterVolume(djMasterVolume);
  }, [djMasterVolume]);

  // Sync deck A state
  useEffect(() => {
    const engine = getDJAudioEngine();
    if (!engine.initialized) return;

    engine.setVolume('A', djDeckAVolume);
    engine.setEQ('A', 'low', djDeckAEqLow);
    engine.setEQ('A', 'mid', djDeckAEqMid);
    engine.setEQ('A', 'high', djDeckAEqHigh);
    engine.setTempo('A', djDeckATempo);
  }, [djDeckAVolume, djDeckAEqLow, djDeckAEqMid, djDeckAEqHigh, djDeckATempo]);

  // Sync deck B state
  useEffect(() => {
    const engine = getDJAudioEngine();
    if (!engine.initialized) return;

    engine.setVolume('B', djDeckBVolume);
    engine.setEQ('B', 'low', djDeckBEqLow);
    engine.setEQ('B', 'mid', djDeckBEqMid);
    engine.setEQ('B', 'high', djDeckBEqHigh);
    engine.setTempo('B', djDeckBTempo);
  }, [djDeckBVolume, djDeckBEqLow, djDeckBEqMid, djDeckBEqHigh, djDeckBTempo]);

  // Sync headphone cue state (Phase 4)
  useEffect(() => {
    const engine = getDJAudioEngine();
    if (!engine.initialized) return;

    engine.setCueEnabled('A', djDeckACueEnabled);
    engine.setCueEnabled('B', djDeckBCueEnabled);
  }, [djDeckACueEnabled, djDeckBCueEnabled]);

  // Sync headphone volume, mix, and master cue (Phase 4/7)
  useEffect(() => {
    const engine = getDJAudioEngine();
    if (!engine.initialized) return;

    // Guard against NaN/Infinity values from corrupted state
    const volume = typeof djHeadphoneVolume === 'number' && isFinite(djHeadphoneVolume)
      ? djHeadphoneVolume
        : 1.0; // Default
    const mix = typeof djHeadphoneMix === 'number' && isFinite(djHeadphoneMix)
      ? djHeadphoneMix
      : 0.5; // Default
    
    engine.setHeadphoneVolume(volume);
    engine.setMasterCueEnabled(djMasterCueEnabled);
    engine.updateHeadphoneMix(mix);
  }, [djHeadphoneVolume, djHeadphoneMix, djMasterCueEnabled]);

  // Sync key lock state
  useEffect(() => {
    const engine = getDJAudioEngine();
    if (!engine.initialized) return;

    engine.setKeyLock('A', djKeyLockA);
    engine.setKeyLock('B', djKeyLockB);
  }, [djKeyLockA, djKeyLockB]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      loadAbortRef.current.A?.abort();
      loadAbortRef.current.B?.abort();
      loadAbortRef.current = { A: null, B: null };
      // Don't dispose on unmount to allow returning to DJ mode
      // The engine will be disposed when the app closes
    };
  }, []);

  // Scratch functions
  const startScratch = useCallback((deck: DeckId) => {
    const engine = getDJAudioEngine();
    if (!engine) return;
    engine.startScratch(deck);
  }, []);

  const updateScratch = useCallback((deck: DeckId, deltaTime: number, velocity: number) => {
    const engine = getDJAudioEngine();
    if (!engine) return;
    engine.updateScratch(deck, deltaTime, velocity);
  }, []);

  const endScratch = useCallback((deck: DeckId, finalVelocity: number = 0, resumePlayback: boolean = true) => {
    const engine = getDJAudioEngine();
    if (!engine) return;
    engine.endScratch(deck, finalVelocity, resumePlayback);
  }, []);

  const isScratching = useCallback((deck: DeckId): boolean => {
    const engine = getDJAudioEngine();
    if (!engine) return false;
    return engine.isScratching(deck);
  }, []);

  // FX control functions
  const setFilterFX = useCallback((
    deck: DeckId, 
    enabled: boolean, 
    type: 'lowpass' | 'highpass', 
    frequency: number, 
    resonance: number
  ) => {
    useStore.getState().setFilterFX(deck, { enabled, type, frequency, resonance });
    const engine = getDJAudioEngine();
    if (!engine) return;
    engine.setFilterFX(deck, enabled, type, frequency, resonance);
  }, []);

  const setDelayFX = useCallback((
    deck: DeckId, 
    enabled: boolean, 
    time: number, 
    feedback: number, 
    mix: number
  ) => {
    useStore.getState().setDelayFX(deck, { enabled, time, feedback, mix });
    const engine = getDJAudioEngine();
    if (!engine) return;
    engine.setDelayFX(deck, enabled, time, feedback, mix);
  }, []);

  const setFlangerFX = useCallback((
    deck: DeckId, 
    enabled: boolean, 
    rate: number, 
    depth: number, 
    feedback: number
  ) => {
    useStore.getState().setFlangerFX(deck, { enabled, rate, depth, feedback });
    const engine = getDJAudioEngine();
    if (!engine) return;
    engine.setFlangerFX(deck, enabled, rate, depth, feedback);
  }, []);

  const setReverbFX = useCallback((
    deck: DeckId, 
    enabled: boolean, 
    roomSize: number, 
    damping: number, 
    mix: number
  ) => {
    useStore.getState().setReverbFX(deck, { enabled, roomSize, damping, mix });
    const engine = getDJAudioEngine();
    if (!engine) return;
    engine.setReverbFX(deck, enabled, roomSize, damping, mix);
  }, []);

  // Loop controls
  const setLoop = useCallback((deck: DeckId, start: number, end: number) => {
    const engine = getDJAudioEngine();
    if (!engine) return;
    engine.setLoop(deck, start, end);
  }, []);

  const toggleLoop = useCallback((deck: DeckId) => {
    const engine = getDJAudioEngine();
    if (!engine) return;
    engine.toggleLoop(deck);
  }, []);

  const clearLoop = useCallback((deck: DeckId) => {
    const engine = getDJAudioEngine();
    if (!engine) return;
    engine.clearLoop(deck);
  }, []);

  const setLoopIn = useCallback((deck: DeckId) => {
    const engine = getDJAudioEngine();
    if (!engine) return;
    engine.setLoopIn(deck);
  }, []);

  const setLoopOut = useCallback((deck: DeckId) => {
    const engine = getDJAudioEngine();
    if (!engine) return;
    engine.setLoopOut(deck);
  }, []);

  const setLoopBeats = useCallback((deck: DeckId, beats: number) => {
    const engine = getDJAudioEngine();
    if (!engine) return;
    engine.setLoopBeats(deck, beats);
  }, []);

  const doubleLoop = useCallback((deck: DeckId) => {
    const engine = getDJAudioEngine();
    if (!engine) return;
    engine.doubleLoop(deck);
  }, []);

  const halveLoop = useCallback((deck: DeckId) => {
    const engine = getDJAudioEngine();
    if (!engine) return;
    engine.halveLoop(deck);
  }, []);

  // Headphone cue functions (Phase 4)
  const setCueEnabled = useCallback((deck: DeckId, enabled: boolean) => {
    const engine = getDJAudioEngine();
    if (!engine) return;
    engine.setCueEnabled(deck, enabled);
    setDeckCue(deck, enabled);
  }, [setDeckCue]);

  const toggleCue = useCallback((deck: DeckId) => {
    const engine = getDJAudioEngine();
    if (!engine) return;
    const currentState = engine.getCueEnabled(deck);
    engine.setCueEnabled(deck, !currentState);
    toggleDeckCue(deck);
  }, [toggleDeckCue]);

  const setHeadphoneVolume = useCallback((volume: number) => {
    const engine = getDJAudioEngine();
    if (!engine) return;
    engine.setHeadphoneVolume(volume);
    setStoreHeadphoneVolume(volume);
  }, [setStoreHeadphoneVolume]);

  const setHeadphoneMix = useCallback((mix: number) => {
    const engine = getDJAudioEngine();
    if (!engine) return;
    engine.updateHeadphoneMix(mix);
    setStoreHeadphoneMix(mix);
  }, [setStoreHeadphoneMix]);

  const setMasterCueEnabled = useCallback((enabled: boolean) => {
    const engine = getDJAudioEngine();
    if (!engine) return;
    engine.setMasterCueEnabled(enabled);
    setStoreMasterCueEnabled(enabled);
  }, [setStoreMasterCueEnabled]);

  const toggleMasterCue = useCallback(() => {
    const engine = getDJAudioEngine();
    if (!engine) return;
    const nextEnabled = !useStore.getState().djMixer.masterCueEnabled;
    engine.setMasterCueEnabled(nextEnabled);
    setStoreMasterCueEnabled(nextEnabled);
  }, [setStoreMasterCueEnabled]);

  // Beat sync functions (Phase 4)
  const nudgePosition = useCallback((deck: DeckId, offsetMs: number) => {
    const engine = getDJAudioEngine();
    if (!engine) return;
    engine.nudgePosition(deck, offsetMs);
    setDeckPosition(deck, engine.getPosition(deck));
  }, [setDeckPosition]);

  const syncBeatPhase = useCallback((targetDeck: DeckId) => {
    const engine = getDJAudioEngine();
    if (!engine) return;
    
    // Get beat grids from store
    const state = useStore.getState();
    const sourceDeck = targetDeck === 'A' ? state.djDeckB : state.djDeckA;
    const target = targetDeck === 'A' ? state.djDeckA : state.djDeckB;
    
    if (!canSyncBeatGrid(sourceDeck) || !canSyncBeatGrid(target)) {
      console.warn('Beat-phase sync requires reviewed, locked beat grids on both decks');
      return;
    }
    
    engine.syncBeatPhase(
      targetDeck,
      target.beatGrid,
      sourceDeck.beatGrid,
      sourceDeck.position
    );
  }, []);

  const getVULevels = useCallback((): VULevels => {
    const engine = getDJAudioEngine();
    if (!engine.initialized) {
      return { deckA: { left: 0, right: 0 }, deckB: { left: 0, right: 0 }, master: { left: 0, right: 0 } };
    }
    return engine.getVULevels();
  }, []);

  const getMasterStream = useCallback((): MediaStream | null => {
    const engine = getDJAudioEngine();
    if (!engine.initialized) return null;
    return engine.getMasterStream();
  }, []);

  return {
    initialize,
    isInitialized: isInitializedRef.current,
    loadTrack,
    togglePlay,
    seek,
    setCue,
    returnToCue,
    setVolume,
    setCrossfader,
    setMasterVolume,
    setEQ,
    setTempo,
    setKeyLock,
    setStemMode,
    setStemGain,
    setStemMuted,
    setStemSolo,
    getStemState,
    getStemStatus,
    startScratch,
    updateScratch,
    endScratch,
    isScratching,
    setFilterFX,
    setDelayFX,
    setFlangerFX,
    setReverbFX,
    setLoop,
    toggleLoop,
    clearLoop,
    setLoopIn,
    setLoopOut,
    setLoopBeats,
    doubleLoop,
    halveLoop,
    setCueEnabled,
    toggleCue,
    setHeadphoneVolume,
    setHeadphoneMix,
    setMasterCueEnabled,
    toggleMasterCue,
    nudgePosition,
    syncBeatPhase,
    getVULevels,
    getMasterStream,
    dispose,
  };
}

/**
 * Zero-rerender store→engine synchronization hook.
 *
 * Uses useStore.subscribe() (outside React) with manual diffing so that
 * crossfader / volume / EQ / tempo / cue / headphone / keylock changes
 * are forwarded to the audio engine WITHOUT causing the host component
 * (DJModeV2) to re-render.
 *
 * Must be called exactly ONCE at the top level of the DJ page.
 */
export function useDJAudioEngineSync(): void {
  useEffect(() => {
    let prev = {
      crossfader: 0,
      crossfaderCurve: undefined as ReturnType<typeof useStore.getState>['djMixer']['crossfaderCurve'] | undefined,
      masterVolume: 0,
      deckAVolume: 0,
      deckAEqLow: 0,
      deckAEqMid: 0,
      deckAEqHigh: 0,
      deckATempo: 0,
      deckBVolume: 0,
      deckBEqLow: 0,
      deckBEqMid: 0,
      deckBEqHigh: 0,
      deckBTempo: 0,
      deckACue: false as boolean,
      deckBCue: false as boolean,
      headphoneVolume: 1,
      headphoneMix: 0.5,
      masterCueEnabled: false,
      beatFXEnabled: false,
      beatFXTarget: 'A' as BeatFXTarget,
      beatFXType: 'delay',
      beatFXFraction: '1',
      beatFXDepth: 0.45,
      keyLockA: false as boolean,
      keyLockB: false as boolean,
      autoGainA: false as boolean,
      autoGainB: false as boolean,
    };

    const syncToEngine = (state: ReturnType<typeof useStore.getState>, prevState?: ReturnType<typeof useStore.getState>) => {
      // Fast path: skip if none of the synced sub-objects changed.
      // Position/isPlaying updates create new deck objects but don't touch
      // volume/eq/tempo/cue primitives or the mixer object, so these
      // reference/primitive checks bail out in ~9 comparisons on ~15fps
      // position ticks instead of building + diffing an 18-field snapshot.
      if (
        prevState &&
        state.djMixer === prevState.djMixer &&
        state.djDeckA.volume === prevState.djDeckA.volume &&
        state.djDeckA.eq === prevState.djDeckA.eq &&
        state.djDeckA.tempo === prevState.djDeckA.tempo &&
        state.djDeckA.cueEnabled === prevState.djDeckA.cueEnabled &&
        state.djDeckB.volume === prevState.djDeckB.volume &&
        state.djDeckB.eq === prevState.djDeckB.eq &&
        state.djDeckB.tempo === prevState.djDeckB.tempo &&
        state.djDeckB.cueEnabled === prevState.djDeckB.cueEnabled
      ) return;

      const engine = getDJAudioEngine();
      if (!engine.initialized) return;

      const next = {
        crossfader: state.djMixer.crossfader,
        crossfaderCurve: state.djMixer.crossfaderCurve,
        masterVolume: state.djMixer.masterVolume,
        deckAVolume: state.djDeckA.volume,
        deckAEqLow: state.djDeckA.eq.low,
        deckAEqMid: state.djDeckA.eq.mid,
        deckAEqHigh: state.djDeckA.eq.high,
        deckATempo: state.djDeckA.tempo,
        deckBVolume: state.djDeckB.volume,
        deckBEqLow: state.djDeckB.eq.low,
        deckBEqMid: state.djDeckB.eq.mid,
        deckBEqHigh: state.djDeckB.eq.high,
        deckBTempo: state.djDeckB.tempo,
        deckACue: state.djDeckA.cueEnabled,
        deckBCue: state.djDeckB.cueEnabled,
        headphoneVolume: state.djMixer.headphoneVolume,
        headphoneMix: state.djMixer.headphoneMix,
        masterCueEnabled: state.djMixer.masterCueEnabled,
        beatFXEnabled: state.djMixer.beatFX.enabled,
        beatFXTarget: state.djMixer.beatFX.target,
        beatFXType: state.djMixer.beatFX.type,
        beatFXFraction: state.djMixer.beatFX.fraction,
        beatFXDepth: state.djMixer.beatFX.depth,
        keyLockA: state.djMixer.keyLockA,
        keyLockB: state.djMixer.keyLockB,
        autoGainA: state.djMixer.autoGainA,
        autoGainB: state.djMixer.autoGainB,
      };

      // Crossfader & master
      if (next.crossfader !== prev.crossfader || next.crossfaderCurve !== prev.crossfaderCurve) engine.setCrossfader(next.crossfader);
      if (next.masterVolume !== prev.masterVolume) engine.setMasterVolume(next.masterVolume);

      // Deck A
      if (next.deckAVolume !== prev.deckAVolume) engine.setVolume('A', next.deckAVolume);
      if (next.deckAEqLow !== prev.deckAEqLow) engine.setEQ('A', 'low', next.deckAEqLow);
      if (next.deckAEqMid !== prev.deckAEqMid) engine.setEQ('A', 'mid', next.deckAEqMid);
      if (next.deckAEqHigh !== prev.deckAEqHigh) engine.setEQ('A', 'high', next.deckAEqHigh);
      if (next.deckATempo !== prev.deckATempo) engine.setTempo('A', next.deckATempo);

      // Deck B
      if (next.deckBVolume !== prev.deckBVolume) engine.setVolume('B', next.deckBVolume);
      if (next.deckBEqLow !== prev.deckBEqLow) engine.setEQ('B', 'low', next.deckBEqLow);
      if (next.deckBEqMid !== prev.deckBEqMid) engine.setEQ('B', 'mid', next.deckBEqMid);
      if (next.deckBEqHigh !== prev.deckBEqHigh) engine.setEQ('B', 'high', next.deckBEqHigh);
      if (next.deckBTempo !== prev.deckBTempo) engine.setTempo('B', next.deckBTempo);

      // Headphone cue
      if (next.deckACue !== prev.deckACue) engine.setCueEnabled('A', next.deckACue);
      if (next.deckBCue !== prev.deckBCue) engine.setCueEnabled('B', next.deckBCue);

      // Headphone volume, mix, and master cue
      if (next.masterCueEnabled !== prev.masterCueEnabled) {
        engine.setMasterCueEnabled(next.masterCueEnabled);
      }
      if (
        next.headphoneVolume !== prev.headphoneVolume ||
        next.headphoneMix !== prev.headphoneMix ||
        next.masterCueEnabled !== prev.masterCueEnabled
      ) {
        const vol = typeof next.headphoneVolume === 'number' && isFinite(next.headphoneVolume) ? next.headphoneVolume : 1.0;
        const mix = typeof next.headphoneMix === 'number' && isFinite(next.headphoneMix) ? next.headphoneMix : 0.5;
        engine.setHeadphoneVolume(vol);
        engine.updateHeadphoneMix(mix);
      }

      // Key lock
      if (next.keyLockA !== prev.keyLockA) engine.setKeyLock('A', next.keyLockA);
      if (next.keyLockB !== prev.keyLockB) engine.setKeyLock('B', next.keyLockB);

      if (next.autoGainA !== prev.autoGainA) engine.refreshAutoGain('A');
      if (next.autoGainB !== prev.autoGainB) engine.refreshAutoGain('B');

      if (
        next.beatFXEnabled !== prev.beatFXEnabled ||
        next.beatFXTarget !== prev.beatFXTarget ||
        next.beatFXType !== prev.beatFXType ||
        next.beatFXFraction !== prev.beatFXFraction ||
        next.beatFXDepth !== prev.beatFXDepth
      ) {
        engine.setBeatFX(
          next.beatFXTarget,
          next.beatFXType,
          next.beatFXEnabled,
          next.beatFXFraction,
          next.beatFXDepth,
          getBeatFXBpm(state, next.beatFXTarget),
        );
        // Beat FX shares the deck FX nodes. When Beat FX is turned off (or moved
        // away from a deck), restore that deck's persisted FX settings.
        const restore = (deck: DeckId) => {
          const fx = deck === 'A' ? state.djDeckA?.fx : state.djDeckB?.fx;
          if (!fx) return;
          engine.setFilterFX(deck, fx.filter.enabled, fx.filter.type, fx.filter.frequency, fx.filter.resonance);
          engine.setDelayFX(deck, fx.delay.enabled, fx.delay.time, fx.delay.feedback, fx.delay.mix);
          engine.setReverbFX(deck, fx.reverb.enabled, fx.reverb.roomSize, fx.reverb.damping, fx.reverb.mix);
          engine.setFlangerFX(deck, fx.flanger.enabled, fx.flanger.rate, fx.flanger.depth, fx.flanger.feedback);
        };
        if (!next.beatFXEnabled) {
          restore('A');
          restore('B');
        } else if (next.beatFXTarget !== prev.beatFXTarget) {
          // Beat FX on "master" covers both decks; a deck target covers only one.
          // Restore any deck the new target no longer controls.
          if (next.beatFXTarget === 'A') restore('B');
          else if (next.beatFXTarget === 'B') restore('A');
        }
      }

      prev = next;
    };

    // Initial sync
    syncToEngine(useStore.getState());

    // Subscribe — fires outside React, zero re-renders
    const unsub = useStore.subscribe(syncToEngine);
    return unsub;
  }, []);
}
/**
 * Lightweight version of useDJAudioEngine for leaf components.
 * Returns only stable action callbacks — ZERO store subscriptions, ZERO sync effects.
 * Each callback reads fresh store state via getState() at invocation time,
 * so references never go stale and never cause React re-renders.
 * 
 * The DJ workstation mounts useDJAudioEngineSync once to apply store changes.
 */
export function useDJAudioEngineActions(): UseDJAudioEngineReturn {
  const isInitializedRef = useRef(false);
  const loadAbortRef = useRef<Record<DeckId, AbortController | null>>({ A: null, B: null });

  useEffect(() => {
    return () => {
      loadAbortRef.current.A?.abort();
      loadAbortRef.current.B?.abort();
      loadAbortRef.current = { A: null, B: null };
    };
  }, []);

  // ---- Core lifecycle ----

  const initialize = useCallback(async () => {
    if (isInitializedRef.current) return;
    const engine = getDJAudioEngine();
    await engine.initialize();
    isInitializedRef.current = true;
    const s = useStore.getState();
    engine.setOnTrackEnd((deck) => useStore.getState().setDeckPlaying(deck, false));
    engine.setCrossfader(s.djMixer.crossfader);
    engine.setMasterVolume(s.djMixer.masterVolume);
    engine.setVolume('A', s.djDeckA.volume);
    engine.setVolume('B', s.djDeckB.volume);
    engine.setEQ('A', 'low', s.djDeckA.eq.low);
    engine.setEQ('A', 'mid', s.djDeckA.eq.mid);
    engine.setEQ('A', 'high', s.djDeckA.eq.high);
    engine.setEQ('B', 'low', s.djDeckB.eq.low);
    engine.setEQ('B', 'mid', s.djDeckB.eq.mid);
    engine.setEQ('B', 'high', s.djDeckB.eq.high);
    engine.setTempo('A', s.djDeckA.tempo);
    engine.setTempo('B', s.djDeckB.tempo);
    engine.setCueEnabled('A', s.djDeckA.cueEnabled);
    engine.setCueEnabled('B', s.djDeckB.cueEnabled);
    engine.setHeadphoneVolume(s.djMixer.headphoneVolume);
    engine.setMasterCueEnabled(s.djMixer.masterCueEnabled);
    engine.updateHeadphoneMix(s.djMixer.headphoneMix);
    engine.setKeyLock('A', s.djMixer.keyLockA);
    engine.setKeyLock('B', s.djMixer.keyLockB);
    const beatFX = s.djMixer.beatFX;
    engine.setBeatFX(
      beatFX.target,
      beatFX.type,
      beatFX.enabled,
      beatFX.fraction,
      beatFX.depth,
      getBeatFXBpm(s, beatFX.target),
    );
  }, []);

  const loadTrack = useCallback(async (deck: DeckId, track: Song, guard?: GuardedDeckLoad) => {
    const engine = getDJAudioEngine();
    if (guard && (!engine.initialized || engine.getDeckLoadGeneration(deck) !== guard.expectedLoadGeneration || !guard.shouldCommit())) return;
    if (!engine.initialized) await initialize();

    if (guard && (engine.getDeckLoadGeneration(deck) !== guard.expectedLoadGeneration || !guard.shouldCommit())) return;
    loadAbortRef.current[deck]?.abort();
    const controller = new AbortController();
    loadAbortRef.current[deck] = controller;
    const { signal } = controller;
    const loadGeneration = engine.getDeckLoadGeneration(deck) + 1;
    const loadSession = useStore.getState().spotifySessionGeneration;
    try {
      await engine.loadTrack(deck, track);
    } catch (error) {
      if (guard) {
        if (engine.getDeckLoadGeneration(deck) === guard.expectedLoadGeneration + 1
          && engine.getDeckLoadedTrackId(deck) === null) {
          engine.unloadDeck(deck);
          const current = deck === 'A' ? useStore.getState().djDeckA : useStore.getState().djDeckB;
          if (current.track === null) useStore.getState().setDeckDuration(deck, 0);
        }
        if (isSupersededTrackLoad(error)) return;
      }
      if (isSupersededTrackLoad(error)) return;
      throw error;
    }
    if (guard && (engine.getDeckLoadGeneration(deck) !== guard.expectedLoadGeneration + 1
      || engine.getDeckLoadedTrackId(deck) !== track.id || !engine.isLoaded(deck) || !guard.shouldCommit())) {
      if (engine.getDeckLoadGeneration(deck) === guard.expectedLoadGeneration + 1
        && engine.getDeckLoadedTrackId(deck) === track.id) {
        engine.unloadDeck(deck);
        const current = deck === 'A' ? useStore.getState().djDeckA : useStore.getState().djDeckB;
        if (current.track === null) useStore.getState().setDeckDuration(deck, 0);
      }
      return;
    }
    if (signal.aborted
      || engine.getDeckLoadGeneration(deck) !== loadGeneration
      || engine.getDeckLoadedTrackId(deck) !== track.id || !engine.isLoaded(deck)
      || useStore.getState().spotifySessionGeneration !== loadSession) {
      discardUncommittedLoad(engine, deck, loadGeneration);
      return;
    }
    useStore.getState().loadTrackToDeck(deck, track);

    const isTrackStillLoaded = () => {
      if (signal.aborted) return false;
      const ds = deck === 'A' ? useStore.getState().djDeckA : useStore.getState().djDeckB;
      return ds.track?.id === track.id
        && engine.getDeckLoadGeneration(deck) === loadGeneration
        && engine.getDeckLoadedTrackId(deck) === track.id && engine.isLoaded(deck)
        && useStore.getState().spotifySessionGeneration === loadSession;
    };

    // Waveform (async, non-blocking)
    (async () => {
      try {
        const resp = await api.getDJWaveform(track.id, signal);
        if (resp?.peaks) { 
          if (isTrackStillLoaded()) useStore.getState().setDeckWaveform(deck, resp.peaks); 
          return; 
        }
      } catch (serverErr) {
        if (isAbortError(serverErr) || signal.aborted) return;
      }
      try {
        const peaks = await generateClientWaveform(`/api/audio/${track.id}`, undefined, signal);
        if (isTrackStillLoaded()) useStore.getState().setDeckWaveform(deck, peaks);
      } catch (clientErr) {
        if (isAbortError(clientErr) || signal.aborted) return;
      }
    })();

    // Resolve the feature first: beat-grid data cannot exist without its base
    // analysis feature, and issuing both requests together creates avoidable
    // 404s for tracks that have not been analysed.
    try {
      const feature = await readDeckAnalysis(track.id, isTrackStillLoaded, signal);
      if (!feature) {
        if (isTrackStillLoaded()) useStore.getState().setDeckAnalysisStatus(deck, 'not_analyzed');
      } else {
        if (!isTrackStillLoaded()) return;
        const grid = feature.status === 'unsupported' && feature.hasManualBeatGrid === false
          ? null
          : await api.getTrackBeatGrid(track.id, signal).catch(err => {
            if (isAbortError(err)) throw err;
            return null;
          });
        if (isTrackStillLoaded()) {
          const loadedDeck = deck === 'A' ? useStore.getState().djDeckA : useStore.getState().djDeckB;
          const patch = resolvedGridPatch(feature, grid, loadedDeck.duration || track.duration || 0);
          useStore.getState().setDeckAnalysis(deck, patch);
          const hasResolvedScalarOrGrid = Boolean(
            (typeof patch.bpm === 'number' && Number.isFinite(patch.bpm) && patch.bpm > 0)
            || patch.key
            || (patch.beatGrid && patch.beatGrid.length > 0),
          );
          useStore.getState().setDeckAnalysisStatus(
            deck,
            feature.status === 'unsupported' && !hasResolvedScalarOrGrid ? 'unsupported' : 'available',
          );
        }
      }
    } catch (analysisErr) {
      if (!isAbortError(analysisErr) && isTrackStillLoaded()) {
        reportAudioReadFailure('deck_analysis', analysisErr);
        useStore.getState().setDeckAnalysisStatus(deck, 'error');
      }
    }

    // Hot cues (async, non-blocking)
    (async () => {
      try {
        const resp = await api.getDJHotCues(track.id, signal);
        if (!isTrackStillLoaded()) return;
        const cues = resp?.hotCues?.length
          ? resp.hotCues.map(hc => ({ ...hc }))
          : [];
        useStore.getState().loadHotCues(deck, cues);
      } catch (hotCueErr) {
        if (isAbortError(hotCueErr) || signal.aborted) return;
        if (isTrackStillLoaded()) useStore.getState().loadHotCues(deck, []);
      }
    })();
  }, [initialize]);

  const dispose = useCallback(() => {
    disposeDJAudioEngine();
    isInitializedRef.current = false;
  }, []);

  // ---- Playback controls (engine + store write) ----

  const togglePlay = useCallback(async (deck: DeckId) => {
    const engine = getDJAudioEngine();
    if (!engine.initialized) return;
    const isNowPlaying = await engine.togglePlay(deck);
    useStore.getState().setDeckPlaying(deck, isNowPlaying);
  }, []);

  const seek = useCallback((deck: DeckId, position: number) => {
    const engine = getDJAudioEngine();
    if (!engine.initialized) return;
    engine.seek(deck, position);
    useStore.getState().setDeckPosition(deck, position);
  }, []);

  const setCue = useCallback((deck: DeckId) => {
    const engine = getDJAudioEngine();
    if (!engine.initialized) return;
    useStore.getState().setCuePoint(deck, engine.getPosition(deck));
  }, []);

  const returnToCue = useCallback((deck: DeckId) => {
    const engine = getDJAudioEngine();
    if (!engine.initialized) return;
    const ds = deck === 'A' ? useStore.getState().djDeckA : useStore.getState().djDeckB;
    if (ds.cuePoint !== null) {
      engine.seek(deck, ds.cuePoint);
      useStore.getState().setDeckPosition(deck, ds.cuePoint);
    }
    if (engine.isPlaying(deck)) {
      engine.pause(deck);
      useStore.getState().setDeckPlaying(deck, false);
    }
  }, []);

  const setVolume = useCallback((deck: DeckId, volume: number) => {
    const engine = getDJAudioEngine();
    if (engine.initialized) engine.setVolume(deck, volume);
    useStore.getState().setDeckVolume(deck, volume);
  }, []);

  const setCrossfader = useCallback((position: number) => {
    const engine = getDJAudioEngine();
    if (engine.initialized) engine.setCrossfader(position);
    useStore.getState().setCrossfader(position);
  }, []);

  const setMasterVolume = useCallback((volume: number) => {
    const engine = getDJAudioEngine();
    if (engine.initialized) engine.setMasterVolume(volume);
    useStore.getState().setMasterVolume(volume);
  }, []);

  const setEQ = useCallback((deck: DeckId, band: 'low' | 'mid' | 'high', gain: number) => {
    const engine = getDJAudioEngine();
    if (engine.initialized) engine.setEQ(deck, band, gain);
    useStore.getState().setDeckEQ(deck, band, gain);
  }, []);

  const setTempo = useCallback((deck: DeckId, tempo: number) => {
    // The synchronous store subscription applies this rate to the transport.
    useStore.getState().setDeckTempo(deck, tempo);
  }, []);

  const setKeyLock = useCallback((deck: DeckId, enabled: boolean) => {
    useStore.getState().setKeyLock(deck, enabled);
    getDJAudioEngine().setKeyLock(deck, enabled);
  }, []);

  const setStemMode = useCallback(async (deck: DeckId, mode: 'full' | 'stems') => {
    const engine = getDJAudioEngine();
    if (!engine.initialized) return;
    await engine.setStemMode(deck, mode);
    useStore.getState().setDeckPosition(deck, engine.getPosition(deck));
  }, []);
  const setStemGain = useCallback((deck: DeckId, bus: StemBus, gain: number) => getDJAudioEngine().setStemGain(deck, bus, gain), []);
  const setStemMuted = useCallback((deck: DeckId, bus: StemBus, muted: boolean) => getDJAudioEngine().setStemMuted(deck, bus, muted), []);
  const setStemSolo = useCallback((deck: DeckId, bus: StemBus, solo: boolean) => getDJAudioEngine().setStemSolo(deck, bus, solo), []);
  const getStemState = useCallback((deck: DeckId) => getDJAudioEngine().getStemState(deck), []);
  const getStemStatus = useCallback((deck: DeckId) => getDJAudioEngine().getStemStatus(deck), []);

  // ---- Scratch ----

  const startScratch = useCallback((deck: DeckId) => { getDJAudioEngine()?.startScratch(deck); }, []);
  const updateScratch = useCallback((deck: DeckId, dt: number, v: number) => { getDJAudioEngine()?.updateScratch(deck, dt, v); }, []);
  const endScratch = useCallback((deck: DeckId, fv: number = 0, resume: boolean = true) => { getDJAudioEngine()?.endScratch(deck, fv, resume); }, []);
  const isScratching = useCallback((deck: DeckId): boolean => getDJAudioEngine()?.isScratching(deck) ?? false, []);

  // ---- FX ----

  const setFilterFX = useCallback((deck: DeckId, enabled: boolean, type: 'lowpass' | 'highpass', freq: number, res: number) => {
    useStore.getState().setFilterFX(deck, { enabled, type, frequency: freq, resonance: res });
    getDJAudioEngine()?.setFilterFX(deck, enabled, type, freq, res);
  }, []);
  const setDelayFX = useCallback((deck: DeckId, enabled: boolean, time: number, fb: number, mix: number) => {
    useStore.getState().setDelayFX(deck, { enabled, time, feedback: fb, mix });
    getDJAudioEngine()?.setDelayFX(deck, enabled, time, fb, mix);
  }, []);
  const setFlangerFX = useCallback((deck: DeckId, enabled: boolean, rate: number, depth: number, fb: number) => {
    useStore.getState().setFlangerFX(deck, { enabled, rate, depth, feedback: fb });
    getDJAudioEngine()?.setFlangerFX(deck, enabled, rate, depth, fb);
  }, []);
  const setReverbFX = useCallback((deck: DeckId, enabled: boolean, roomSize: number, damping: number, mix: number) => {
    useStore.getState().setReverbFX(deck, { enabled, roomSize, damping, mix });
    getDJAudioEngine()?.setReverbFX(deck, enabled, roomSize, damping, mix);
  }, []);

  // ---- Loop ----

  const setLoop = useCallback((deck: DeckId, start: number, end: number) => { getDJAudioEngine()?.setLoop(deck, start, end); }, []);
  const toggleLoop = useCallback((deck: DeckId) => { getDJAudioEngine()?.toggleLoop(deck); }, []);
  const clearLoop = useCallback((deck: DeckId) => { getDJAudioEngine()?.clearLoop(deck); }, []);
  const setLoopIn = useCallback((deck: DeckId) => { getDJAudioEngine()?.setLoopIn(deck); }, []);
  const setLoopOut = useCallback((deck: DeckId) => { getDJAudioEngine()?.setLoopOut(deck); }, []);
  const setLoopBeats = useCallback((deck: DeckId, beats: number) => { getDJAudioEngine()?.setLoopBeats(deck, beats); }, []);
  const doubleLoop = useCallback((deck: DeckId) => { getDJAudioEngine()?.doubleLoop(deck); }, []);
  const halveLoop = useCallback((deck: DeckId) => { getDJAudioEngine()?.halveLoop(deck); }, []);

  // ---- Headphone / Cue ----

  const setCueEnabled = useCallback((deck: DeckId, enabled: boolean) => {
    useStore.getState().setDeckCue(deck, enabled);
  }, []);
  const toggleCue = useCallback((deck: DeckId) => {
    useStore.getState().toggleDeckCue(deck);
  }, []);
  const setHeadphoneVolume = useCallback((volume: number) => {
    useStore.getState().setHeadphoneVolume(volume);
  }, []);
  const setHeadphoneMix = useCallback((mix: number) => {
    useStore.getState().setHeadphoneMix(mix);
  }, []);
  const setMasterCueEnabled = useCallback((enabled: boolean) => {
    useStore.getState().setMasterCueEnabled(enabled);
  }, []);
  const toggleMasterCue = useCallback(() => {
    useStore.getState().toggleMasterCue();
  }, []);

  // ---- Sync / Nudge ----

  const nudgePosition = useCallback((deck: DeckId, offsetMs: number) => {
    const engine = getDJAudioEngine();
    engine.nudgePosition(deck, offsetMs);
    useStore.getState().setDeckPosition(deck, engine.getPosition(deck));
  }, []);

  const syncBeatPhase = useCallback((targetDeck: DeckId) => {
    const engine = getDJAudioEngine();
    if (!engine) return;
    const s = useStore.getState();
    const src = targetDeck === 'A' ? s.djDeckB : s.djDeckA;
    const tgt = targetDeck === 'A' ? s.djDeckA : s.djDeckB;
    if (!canSyncBeatGrid(src) || !canSyncBeatGrid(tgt)) return;
    engine.syncBeatPhase(targetDeck, tgt.beatGrid, src.beatGrid, src.position);
  }, []);

  // ---- Meters / Stream ----

  const getVULevels = useCallback((): VULevels => {
    const engine = getDJAudioEngine();
    if (!engine.initialized) return { deckA: { left: 0, right: 0 }, deckB: { left: 0, right: 0 }, master: { left: 0, right: 0 } };
    return engine.getVULevels();
  }, []);

  const getMasterStream = useCallback((): MediaStream | null => {
    const engine = getDJAudioEngine();
    return engine.initialized ? engine.getMasterStream() : null;
  }, []);

  return {
    initialize,
    isInitialized: isInitializedRef.current,
    loadTrack,
    togglePlay,
    seek,
    setCue,
    returnToCue,
    setVolume,
    setCrossfader,
    setMasterVolume,
    setEQ,
    setTempo,
    setKeyLock,
    setStemMode,
    setStemGain,
    setStemMuted,
    setStemSolo,
    getStemState,
    getStemStatus,
    startScratch,
    updateScratch,
    endScratch,
    isScratching,
    setFilterFX,
    setDelayFX,
    setFlangerFX,
    setReverbFX,
    setLoop,
    toggleLoop,
    clearLoop,
    setLoopIn,
    setLoopOut,
    setLoopBeats,
    doubleLoop,
    halveLoop,
    setCueEnabled,
    toggleCue,
    setHeadphoneVolume,
    setHeadphoneMix,
    setMasterCueEnabled,
    toggleMasterCue,
    nudgePosition,
    syncBeatPhase,
    getVULevels,
    getMasterStream,
    dispose,
  };
}
