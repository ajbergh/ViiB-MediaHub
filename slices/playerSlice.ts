/**
 * ViiB MediaHub - Player State Slice
 * 
 * Zustand slice managing audio playback state and settings.
 * 
 * State:
 * - isPlaying: Current playback state
 * - currentSong: Currently loaded song object
 * - queue: Array of songs in playback queue
 * - volume: Master volume level (0-1)
 * - audioSettings: EQ, crossfade, visualizer configuration
 * 
 * Features:
 * - Song playback with automatic file handle resolution
 * - Queue management (add, remove, clear, shuffle)
 * - Auto-EQ based on song genre
 * - Navigation between songs (next/prev)
 * - Play count recording
 * - Audio settings persistence to backend database
 * 
 * @module playerSlice
 */

import { StateCreator } from 'zustand';
import { AppState, PlayerSlice, StreamingError, StreamingStats, StreamingEvent } from './types';
import { EQ_PRESETS, generateId } from '../utils';
import { libraryService } from '../services/libraryService';
import { api } from '../services/api';
import { AudioSettings, MilkdropSettings } from '../types';
import { managedObjectUrls } from '../lib/playbackLifecycle';
import { nextFavoriteScene, starterVisualizerScenes, type VisualizerScene } from '../lib/visualizerScenes';
import { appendToShuffleOrder, createShuffleOrder, insertIntoShuffleOrder, nextQueueIndex, previousQueueIndex, removeFromShuffleOrder, reorderShuffleOrder } from '../lib/playbackOrder';

// Maximum retry attempts for streaming errors
const MAX_RETRY_ATTEMPTS = 3;
// Base delay for exponential backoff (in ms)
const BASE_RETRY_DELAY = 1000;

// Debounce timeout for saving settings (prevent rapid saves)
let saveSettingsTimeout: ReturnType<typeof setTimeout> | null = null;

let latestPlaybackRequestId = 0;
const spotifyPreloadCancellations = new Set<() => void>();


/**
 * Saves audio settings to the backend database with debouncing.
 * This ensures we don't spam the backend with every slider movement.
 */
const saveAudioSettingsToBackend = (settings: AudioSettings) => {
    if (saveSettingsTimeout) {
        clearTimeout(saveSettingsTimeout);
    }
    saveSettingsTimeout = setTimeout(async () => {
        try {
            await api.saveAudioSettings(settings);
            console.log('💾 Audio settings saved to backend');
        } catch (e) {
            console.warn('Failed to save audio settings to backend:', e);
        }
    }, 500); // 500ms debounce
};

// Initial streaming stats
const initialStreamingStats: StreamingStats = {
    totalStreams: 0,
    successfulStreams: 0,
    failedStreams: 0,
    totalBufferingTime: 0,
    bufferingEvents: 0,
    averageBufferingDuration: 0,
    errorsByType: {
        network: 0,
        auth: 0,
        unavailable: 0,
        unknown: 0
    },
    lastStreamedTrack: null,
    sessionStartTime: Date.now()
};

// Default Milkdrop settings
const defaultMilkdropSettings: MilkdropSettings = {
    enabled: false,
    currentPreset: null,
    presetCycleEnabled: true,
    presetCycleInterval: 30, // seconds
    blendDuration: 2.7, // seconds (classic Milkdrop default)
    quality: 'medium',
    favoritePresets: []
};

function sceneSettings(state: AppState, scene: VisualizerScene): Partial<PlayerSlice> {
    const audioSettings = { ...state.audioSettings, ...scene.layers };
    saveAudioSettingsToBackend(audioSettings);
    return {
        audioSettings,
        artworkOverlayEnabled: scene.overlayEnabled,
        activeVisualizerSceneId: scene.id,
        milkdropSettings: { ...state.milkdropSettings, currentPreset: scene.milkdropPreset },
    };
}

export const createPlayerSlice: StateCreator<AppState, [], [], PlayerSlice> = (set, get) => ({
    isPlaying: false,
    playbackGeneration: 0,
    currentSong: null,
    currentSongIndex: -1,
    queue: [],
    shuffleEnabled: false,
    shuffleOrder: null,
    repeatMode: 'off',
    volume: 0.8,
    audioSettings: {
        crossfadeDuration: 0,
        gapless: false,
        normalization: false,
        visualizerMode: 'SPECTRUM',
        lowPowerVisuals: false,
        visualizerEnabled: true,
        visualizerArtworkOpacity: 30,         // Show artwork at 30% when visualizer active
        visualizerFullscreenEnabled: true,    // Fullscreen background visualizer on by default
        visualizerFullscreenOpacity: 20,      // Fullscreen background at 20% opacity
        visualizerBackgroundMode: 'MILKDROP', // Background visualizer mode (can differ from album art)
        eqEnabled: false,
        eqBands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
        activePresetId: 'flat',
        mainOutputDevice: '',        // Empty = default device
        headphoneOutputDevice: '',   // Empty = default device (same as main)
        djOutputMode: 'separate',
    },
    isEqOpen: false,
    
    // Milkdrop visualization state
    milkdropSettings: { ...defaultMilkdropSettings },
    milkdropPresetKeys: [],
    visualizerScenes: starterVisualizerScenes,
    activeVisualizerSceneId: null,
    artworkOverlayEnabled: false,
    partyStageLayout: 'artwork',
    partyTrackInfoPinned: false,
    partySceneRotationEnabled: false,
    partySceneLocked: false,
    
    // Buffering state for streaming
    isBuffering: false,
    bufferProgress: 0,
    preloadedTrackId: null,
    
    // Streaming error state
    streamError: null,
    retryCount: 0,
    
    // Streaming analytics
    streamingStats: { ...initialStreamingStats },

    playSong: async (song, context, requestedContext = song.playbackContext || 'queue', queueIndex, autoplay = true) => {
        const playbackRequestId = ++latestPlaybackRequestId;
        set({ playbackGeneration: playbackRequestId });
        // 1. Resolve URL if missing (e.g. after page reload)
        let playableSong = { ...song };

        // Check if this is a Spotify streaming song (has spotifyId but no local file)
        if (playableSong.spotifyId && (!playableSong.url || playableSong.isStreaming)) {
            // Get streaming preferences
            const { streamingQuality } = get();
            const streamingEnabled = get().streamingEnabled && get().spotifyAccountProduct === 'premium';
            const preferLocalPlayback = get().preferLocalPlayback || !streamingEnabled;
            
            // If preferLocalPlayback is enabled, check for downloaded version first
            if (preferLocalPlayback) {
                const downloadedSong = get().songs?.find(candidate => candidate.spotifyId === playableSong.spotifyId && !candidate.isStreaming && (candidate.url || candidate.fileHandle))
                    ?? await libraryService.getSongBySpotifyId(playableSong.spotifyId).catch(() => undefined);
                
                if (downloadedSong && (downloadedSong.fileHandle || downloadedSong.url)) {
                    // Use downloaded version instead of streaming
                    console.log('[Player] Found downloaded version, using local file:', downloadedSong.title);
                    playableSong = { ...downloadedSong };
                    playableSong.isStreaming = false;
                    
                    // Resolve file handle to blob URL
                    try {
                        const permitted = !downloadedSong.fileHandle || await libraryService.verifyPermission(downloadedSong.fileHandle);
                        if (permitted) {
                            if (downloadedSong.fileHandle) {
                                const file = await downloadedSong.fileHandle.getFile();
                                playableSong.url = managedObjectUrls.create(file);
                            }
                        } else {
                            console.warn('[Player] Permission denied for downloaded file, falling back to streaming');
                            // Check if streaming is enabled before falling back
                            if (streamingEnabled) {
                                const { api } = await import('../services/api');
                                playableSong.url = await api.resolveSpotifyStreamUrl(playableSong.spotifyId!, streamingQuality);
                                playableSong.isStreaming = true;
                            } else {
                                console.warn('[Player] Streaming disabled, cannot play track');
                                return;
                            }
                        }
                    } catch (e) {
                        console.error('[Player] Failed to read downloaded file, falling back to streaming:', e);
                        // Check if streaming is enabled before falling back
                        if (streamingEnabled) {
                            const { api } = await import('../services/api');
                            playableSong.url = await api.resolveSpotifyStreamUrl(playableSong.spotifyId!, streamingQuality);
                            playableSong.isStreaming = true;
                        } else {
                            console.warn('[Player] Streaming disabled, cannot play track');
                            return;
                        }
                    }
                } else {
                    // No downloaded version - use streaming if enabled
                    if (!streamingEnabled) {
                        console.warn('[Player] Streaming disabled, cannot play Spotify track without download');
                        return;
                    }
                    const { api } = await import('../services/api');
                    playableSong.url = await api.resolveSpotifyStreamUrl(playableSong.spotifyId, streamingQuality);
                    playableSong.isStreaming = true;
                    console.log('[Player] Using Spotify stream URL:', playableSong.url);
                }
            } else {
                // preferLocalPlayback is false - always stream if enabled
                if (!streamingEnabled) {
                    console.warn('[Player] Streaming disabled, cannot play Spotify track');
                    return;
                }
                const { api } = await import('../services/api');
                playableSong.url = await api.resolveSpotifyStreamUrl(playableSong.spotifyId, streamingQuality);
                playableSong.isStreaming = true;
                console.log('[Player] Streaming preferred, using Spotify stream URL:', playableSong.url);
            }
        }
        // Check if we need to regenerate Blob URL from File Handle
        else if (!managedObjectUrls.owns(playableSong.url) && playableSong.fileHandle) {
            try {
                // Verify permission or request it (browser might show prompt)
                const permitted = await libraryService.verifyPermission(playableSong.fileHandle);
                if (permitted) {
                    const file = await playableSong.fileHandle.getFile();
                    playableSong.url = managedObjectUrls.create(file);
                    // We don't save this ephemeral URL to DB, just to state
                } else {
                    console.warn("Permission denied for file handle");
                    // Fallback or error handling
                }
            } catch (e) {
                console.error("Failed to resolve file handle for playback", e);
            }
        }

        if (playbackRequestId !== latestPlaybackRequestId) {
            if (get().currentSong?.url !== playableSong.url) managedObjectUrls.release(playableSong.url);
            return;
        }
        playableSong.playbackContext = requestedContext;
        const previousUrl = get().currentSong?.url;
        if (previousUrl && previousUrl !== playableSong.url) {
            const settings = get().audioSettings;
            const fadeSeconds = settings.gapless ? 0 : Math.max(0, settings.crossfadeDuration || 0);
            // Keep the outgoing Blob alive until the audio engine has paused the old element.
            setTimeout(() => {
                if (get().currentSong?.url !== previousUrl) managedObjectUrls.release(previousUrl);
            }, fadeSeconds * 1000 + 1000);
        }

        // When no explicit context is provided, default the queue to just this
        // one song instead of the entire library. Callers that want the user's
        // visible list to become the queue (e.g. Songs page row click) must
        // pass their filtered list as `context`.
        const newQueue = context ? [...context] : [playableSong];

        // Use ID to match, ensuring we map to the possibly updated playableSong object
        const index = queueIndex !== undefined && newQueue[queueIndex]?.id === song.id
            ? queueIndex : newQueue.findIndex(s => s.id === song.id);
        const validIndex = index !== -1 ? index : 0;

        // If context was passed, we might need to update the object in queue if it was stale
        if (index !== -1) {
            newQueue[index] = playableSong;
        }
        const finalQueue = index !== -1 ? newQueue : [playableSong];

        // Simple Auto-EQ Logic based on Genre
        if (playableSong.genre && playableSong.genre.length > 0) {
            const genre = playableSong.genre[0].toLowerCase();
            let presetId = 'flat';
            if (genre.includes('rock') || genre.includes('metal')) presetId = 'rock';
            else if (genre.includes('pop')) presetId = 'pop';
            else if (genre.includes('jazz')) presetId = 'jazz';
            else if (genre.includes('classical')) presetId = 'classical';
            else if (genre.includes('electronic') || genre.includes('dance')) presetId = 'electronic';

            if (presetId !== 'flat') {
                const preset = EQ_PRESETS.find(p => p.id === presetId);
                if (preset) {
                    set(state => ({
                        audioSettings: {
                            ...state.audioSettings,
                            activePresetId: presetId,
                            eqBands: [...preset.gains]
                        }
                    }));
                }
            }
        }

        const playbackState = get();
        const sameQueue = playbackState.queue.length === finalQueue.length
            && playbackState.queue.every((item, index) => item.id === finalQueue[index].id);
        let shuffleOrder = playbackState.shuffleOrder;
        if (!playbackState.shuffleEnabled) {
            shuffleOrder = null;
        } else if (!sameQueue || !shuffleOrder || shuffleOrder.length !== finalQueue.length) {
            shuffleOrder = createShuffleOrder(finalQueue.length, validIndex);
        }

        set(state => {
            const trackChanged = state.currentSong?.id !== playableSong.id || state.currentSongIndex !== validIndex;
            const scene = trackChanged && state.isPartyMode && state.partySceneRotationEnabled && !state.partySceneLocked
                ? nextFavoriteScene(state.visualizerScenes, state.activeVisualizerSceneId)
                : undefined;
            return {
                ...(scene ? sceneSettings(state, scene) : {}),
                currentSong: playableSong,
                currentSongIndex: validIndex,
                queue: finalQueue,
                shuffleOrder,
                isPlaying: autoplay ? true : state.isPlaying,
            };
        });
    },

    togglePlay: () => {
        const generation = ++latestPlaybackRequestId;
        set(state => ({ isPlaying: !state.isPlaying, playbackGeneration: generation }));
    },

    nextSong: (automatic = false) => {
        const { queue, currentSongIndex, shuffleOrder, repeatMode, playSong } = get();
        if (queue.length === 0) return;

        const nextIndex = nextQueueIndex({
            length: queue.length,
            currentIndex: currentSongIndex,
            shuffleOrder,
            repeatMode,
            automatic,
        });
        if (nextIndex === null) {
            set({ isPlaying: false, playbackGeneration: ++latestPlaybackRequestId });
            return;
        }

        // playSong resolves file handles/stream URLs; repeat-one restarts the current track.
        void playSong(queue[nextIndex], queue, undefined, nextIndex);
    },

    prevSong: () => {
        const { queue, currentSongIndex, shuffleOrder, playSong } = get();
        if (queue.length === 0) return;

        const prevIndex = previousQueueIndex({
            length: queue.length,
            currentIndex: currentSongIndex,
            shuffleOrder,
        });
        if (prevIndex === null) return;
        void playSong(queue[prevIndex], queue, undefined, prevIndex);
    },

    toggleShuffle: () => set(state => {
        const shuffleEnabled = !state.shuffleEnabled;
        return {
            shuffleEnabled,
            shuffleOrder: shuffleEnabled
                ? createShuffleOrder(state.queue.length, state.currentSongIndex)
                : null,
        };
    }),

    cycleRepeatMode: () => set(state => ({
        repeatMode: state.repeatMode === 'off' ? 'all' : state.repeatMode === 'all' ? 'one' : 'off',
    })),

    setVolume: (volume) => set({ volume }),

    addToQueue: (items) => {
        const { queue, currentSong } = get();
        const itemsArr = Array.isArray(items) ? items : [items];
        const newQueue = [...queue, ...itemsArr];

        if (!currentSong && itemsArr.length > 0) {
            // Play first item using playSong to resolve handle
            get().playSong(itemsArr[0], newQueue);
        } else {
            set(state => ({
                queue: newQueue,
                shuffleOrder: state.shuffleEnabled && state.shuffleOrder
                    ? appendToShuffleOrder(state.shuffleOrder, queue.length, itemsArr.length)
                    : state.shuffleOrder,
            }));
        }
    },

    playNext: (items) => {
        const { queue, currentSongIndex } = get();
        const itemsArr = Array.isArray(items) ? items : [items];
        const newQueue = [...queue];
        newQueue.splice(currentSongIndex + 1, 0, ...itemsArr);
        set(state => ({
            queue: newQueue,
            shuffleOrder: state.shuffleEnabled && state.shuffleOrder
                ? insertIntoShuffleOrder(state.shuffleOrder, currentSongIndex, currentSongIndex + 1, itemsArr.length)
                : state.shuffleOrder,
        }));
    },

    removeFromQueue: (index) => {
        set({ playbackGeneration: ++latestPlaybackRequestId });
        const { queue, currentSongIndex, isPlaying, shuffleEnabled, shuffleOrder } = get();
        if (index < 0 || index >= queue.length) return;
        const newQueue = [...queue];
        newQueue.splice(index, 1);

        if (newQueue.length === 0) {
            set({ queue: [], currentSongIndex: -1, currentSong: null, isPlaying: false, shuffleOrder: shuffleEnabled ? [] : null });
            return;
        }

        const nextShuffleOrder = shuffleEnabled && shuffleOrder
            ? removeFromShuffleOrder(shuffleOrder, index)
            : shuffleOrder;
        let newIndex = currentSongIndex;
        if (index < currentSongIndex) {
            newIndex = Math.max(0, currentSongIndex - 1);
        } else if (index === currentSongIndex) {
            if (shuffleEnabled && shuffleOrder && shuffleOrder.length === queue.length && nextShuffleOrder?.length) {
                const removedPosition = shuffleOrder.indexOf(index);
                newIndex = nextShuffleOrder[removedPosition >= 0
                    ? removedPosition % nextShuffleOrder.length
                    : 0];
            } else {
                newIndex = index < newQueue.length ? index : Math.max(0, newQueue.length - 1);
            }
            const next = newQueue[newIndex];
            const needsResolution = Boolean(next.spotifyId && (!next.url || next.isStreaming))
                || Boolean(!managedObjectUrls.owns(next.url) && next.fileHandle);
            if (needsResolution || isPlaying) {
                // playSong resolves streaming/blob URLs; keep a paused player paused.
                set({ queue: newQueue, currentSongIndex: newIndex, currentSong: next, shuffleOrder: nextShuffleOrder });
                void get().playSong(next, newQueue, next.playbackContext, newIndex, isPlaying)
                    .catch(error => console.error('Failed to resolve replacement queue track:', error));
                return;
            }
        }

        set({
            queue: newQueue,
            currentSongIndex: newIndex,
            currentSong: newQueue[newIndex],
            shuffleOrder: nextShuffleOrder,
            isPlaying
        });
    },

    clearQueue: () => {
        set({ playbackGeneration: ++latestPlaybackRequestId });
        const { currentSong, shuffleEnabled } = get();
        if (currentSong) {
            set({ queue: [currentSong], currentSongIndex: 0, shuffleOrder: shuffleEnabled ? [0] : null });
        } else {
            set({ queue: [], currentSongIndex: -1, shuffleOrder: null, isPlaying: false });
        }
    },

    retireSpotifyPlayback: () => {
        for (const cancel of spotifyPreloadCancellations) cancel();
        // Invalidate pending song resolution and delayed retries as well as active playback.
        const state = get();
        const requiresSpotify = (song: typeof state.currentSong) =>
            !!song?.spotifyId && (song.isStreaming || !song.url);
        const queue = state.queue.filter(song => !requiresSpotify(song));
        const stopped = requiresSpotify(state.currentSong);
        const currentSongIndex = stopped ? -1 : state.queue.slice(0, state.currentSongIndex)
            .filter(song => !requiresSpotify(song)).length;
        const nextCurrentIndex = state.currentSong ? currentSongIndex : -1;
        set({
            playbackGeneration: ++latestPlaybackRequestId,
            queue,
            currentSongIndex: nextCurrentIndex,
            shuffleOrder: state.shuffleEnabled && queue.length > 0
                ? createShuffleOrder(queue.length, nextCurrentIndex >= 0 ? nextCurrentIndex : 0)
                : null,
            preloadedTrackId: null,
            ...(stopped ? {
                currentSong: null, isPlaying: false, isBuffering: false,
                bufferProgress: 0, streamError: null, retryCount: 0,
            } : {}),
        });
    },
    reorderQueue: (fromIndex, toIndex) => {
        const { queue, currentSongIndex } = get();
        if (fromIndex === toIndex || fromIndex < 0 || fromIndex >= queue.length) return;
        if (toIndex < 0 || toIndex >= queue.length) return;
        const newQueue = [...queue];
        const [movedItem] = newQueue.splice(fromIndex, 1);
        newQueue.splice(toIndex, 0, movedItem);

        let newCurrentIndex = currentSongIndex;
        if (currentSongIndex === fromIndex) {
            newCurrentIndex = toIndex;
        } else if (currentSongIndex > fromIndex && currentSongIndex <= toIndex) {
            newCurrentIndex--;
        } else if (currentSongIndex < fromIndex && currentSongIndex >= toIndex) {
            newCurrentIndex++;
        }

        set(state => ({
            queue: newQueue,
            currentSongIndex: newCurrentIndex,
            shuffleOrder: state.shuffleEnabled && state.shuffleOrder
                ? reorderShuffleOrder(state.shuffleOrder, fromIndex, toIndex)
                : state.shuffleOrder,
        }));
    },

    playQueueItem: (index) => {
        const { queue, playSong } = get();
        if (index >= 0 && index < queue.length) {
            playSong(queue[index], queue, undefined, index);
        }
    },

    setArtworkOverlayEnabled: (enabled) => set({ artworkOverlayEnabled: enabled }),
    saveVisualizerScene: (name) => set(state => {
        const trimmed = name.trim().slice(0, 48);
        if (!trimmed) return state;
        const {
            visualizerMode, visualizerArtworkOpacity, visualizerFullscreenEnabled,
            visualizerFullscreenOpacity, visualizerBackgroundMode,
        } = state.audioSettings;
        const scene: VisualizerScene = {
            id: generateId(),
            name: trimmed,
            favorite: false,
            overlayEnabled: state.artworkOverlayEnabled,
            milkdropPreset: state.milkdropSettings.currentPreset,
            layers: {
                visualizerMode, visualizerArtworkOpacity, visualizerFullscreenEnabled,
                visualizerFullscreenOpacity, visualizerBackgroundMode,
            },
        };
        return {
            visualizerScenes: [...state.visualizerScenes, scene],
            activeVisualizerSceneId: scene.id,
        };
    }),
    applyVisualizerScene: (id) => set(state => {
        const scene = state.visualizerScenes.find(item => item.id === id);
        return scene ? sceneSettings(state, scene) : state;
    }),
    toggleVisualizerSceneFavorite: (id) => set(state => ({
        visualizerScenes: state.visualizerScenes.map(scene => scene.id === id
            ? { ...scene, favorite: !scene.favorite }
            : scene),
    })),
    removeVisualizerScene: (id) => set(state => ({
        visualizerScenes: state.visualizerScenes.filter(scene => scene.id !== id),
        activeVisualizerSceneId: state.activeVisualizerSceneId === id ? null : state.activeVisualizerSceneId,
    })),
    setPartyStageLayout: (partyStageLayout) => set({ partyStageLayout }),
    setPartyTrackInfoPinned: (partyTrackInfoPinned) => set({ partyTrackInfoPinned }),
    setPartySceneRotationEnabled: (partySceneRotationEnabled) => set({ partySceneRotationEnabled }),
    setPartySceneLocked: (partySceneLocked) => set({ partySceneLocked }),

    setLowPowerVisuals: (enabled) => set(state => {
        const audioSettings = { ...state.audioSettings, lowPowerVisuals: enabled };
        saveAudioSettingsToBackend(audioSettings);
        return { audioSettings };
    }),

    setVisualizerMode: (mode) => {
        set((state) => {
            const newSettings = { ...state.audioSettings, visualizerMode: mode };
            saveAudioSettingsToBackend(newSettings);
            return { audioSettings: newSettings };
        });
    },
    setVisualizerBackgroundMode: (mode) => {
        set((state) => {
            const newSettings = { ...state.audioSettings, visualizerBackgroundMode: mode };
            saveAudioSettingsToBackend(newSettings);
            return { audioSettings: newSettings };
        });
    },
    setVisualizerArtworkOpacity: (opacity) => {
        set((state) => {
            const newSettings = { ...state.audioSettings, visualizerArtworkOpacity: opacity };
            saveAudioSettingsToBackend(newSettings);
            return { audioSettings: newSettings };
        });
    },
    setVisualizerFullscreenEnabled: (enabled) => {
        set((state) => {
            const newSettings = { ...state.audioSettings, visualizerFullscreenEnabled: enabled };
            saveAudioSettingsToBackend(newSettings);
            return { audioSettings: newSettings };
        });
    },
    setVisualizerFullscreenOpacity: (opacity) => {
        set((state) => {
            const newSettings = { ...state.audioSettings, visualizerFullscreenOpacity: opacity };
            saveAudioSettingsToBackend(newSettings);
            return { audioSettings: newSettings };
        });
    },
    setEqEnabled: (enabled) => {
        set((state) => {
            const newSettings = { ...state.audioSettings, eqEnabled: enabled };
            saveAudioSettingsToBackend(newSettings);
            return { audioSettings: newSettings };
        });
    },
    setEqBand: (index, gain) => set((state) => {
        const newBands = [...state.audioSettings.eqBands];
        newBands[index] = gain;
        const newSettings = {
            ...state.audioSettings,
            eqBands: newBands,
            activePresetId: 'custom'
        };
        saveAudioSettingsToBackend(newSettings);
        return { audioSettings: newSettings };
    }),
    setEqPreset: (presetId) => set((state) => {
        const preset = EQ_PRESETS.find(p => p.id === presetId);
        if (!preset) return state;
        const newSettings = {
            ...state.audioSettings,
            activePresetId: presetId,
            eqBands: [...preset.gains]
        };
        saveAudioSettingsToBackend(newSettings);
        return { audioSettings: newSettings };
    }),
    setCrossfade: (val) => {
        set((state) => {
            const newSettings = { ...state.audioSettings, crossfadeDuration: val };
            saveAudioSettingsToBackend(newSettings);
            return { audioSettings: newSettings };
        });
    },
    setGapless: (val) => {
        set((state) => {
            const newSettings = { ...state.audioSettings, gapless: val };
            saveAudioSettingsToBackend(newSettings);
            return { audioSettings: newSettings };
        });
    },
    setNormalization: (val) => {
        set((state) => {
            const newSettings = { ...state.audioSettings, normalization: val };
            saveAudioSettingsToBackend(newSettings);
            return { audioSettings: newSettings };
        });
    },
    setMainOutputDevice: (deviceId) => {
        set((state) => {
            const newSettings = { ...state.audioSettings, mainOutputDevice: deviceId };
            saveAudioSettingsToBackend(newSettings);
            return { audioSettings: newSettings };
        });
    },
    setDJOutputRouting: (mode, mainDeviceId, headphoneDeviceId) => {
        set((state) => {
            const newSettings = { ...state.audioSettings, djOutputMode: mode,
                mainOutputDevice: mainDeviceId, headphoneOutputDevice: headphoneDeviceId };
            saveAudioSettingsToBackend(newSettings);
            return { audioSettings: newSettings };
        });
    },
    setHeadphoneOutputDevice: (deviceId) => {
        set((state) => {
            const newSettings = { ...state.audioSettings, headphoneOutputDevice: deviceId };
            saveAudioSettingsToBackend(newSettings);
            return { audioSettings: newSettings };
        });
    },
    toggleEqPanel: () => set((state) => ({ isEqOpen: !state.isEqOpen })),
    
    // Milkdrop visualization actions
    setMilkdropSettings: (settings) => set((state) => ({
        milkdropSettings: { ...state.milkdropSettings, ...settings }
    })),
    
    setMilkdropPreset: (preset) => set((state) => ({
        milkdropSettings: { ...state.milkdropSettings, currentPreset: preset }
    })),
    
    toggleMilkdropFavorite: (preset) => set((state) => {
        const favorites = state.milkdropSettings.favoritePresets;
        const isFavorite = favorites.includes(preset);
        return {
            milkdropSettings: {
                ...state.milkdropSettings,
                favoritePresets: isFavorite
                    ? favorites.filter(p => p !== preset)
                    : [...favorites, preset]
            }
        };
    }),
    
    setMilkdropPresetKeys: (keys) => set({ milkdropPresetKeys: keys }),
    
    // Load audio settings from backend database on startup
    loadAudioSettings: async () => {
        try {
            const backendSettings = await api.getAudioSettings();
            if (backendSettings) {
                console.log('🔊 Loaded audio settings from backend:', backendSettings);
                set((state) => ({
                    audioSettings: {
                        ...state.audioSettings,
                        ...backendSettings
                    }
                }));
            } else {
                console.log('🔊 No audio settings in backend, using defaults');
            }
        } catch (e) {
            console.warn('Failed to load audio settings from backend:', e);
        }
    },
    
    // Buffering actions
    setBuffering: (isBuffering) => set({ isBuffering }),
    setBufferProgress: (bufferProgress) => set({ bufferProgress }),
    setPreloadedTrackId: (preloadedTrackId) => set({ preloadedTrackId }),
    
    // Pre-buffer the next track in queue for smoother playback
    preloadNextTrack: async () => {
        const { queue, currentSongIndex, shuffleOrder, repeatMode, preloadedTrackId, streamingQuality } = get();
        const nextIndex = nextQueueIndex({
            length: queue.length,
            currentIndex: currentSongIndex,
            shuffleOrder,
            repeatMode,
            automatic: true,
        });
        if (nextIndex === null || nextIndex === currentSongIndex) {
            return; // No next track to preload
        }
        
        const nextTrack = queue[nextIndex];
        if (nextTrack.spotifyId && nextTrack.source !== 'plex' &&
            (!get().streamingEnabled || get().spotifyAccountProduct !== 'premium')) return;
        
        // Skip if already preloaded
        if (preloadedTrackId === nextTrack.id) {
            return;
        }
        
        // Local files do not need a network warm-up. Remote tracks use their
        // normal ViiB playback URL, whether they originate in Spotify or Plex.
        if (!nextTrack.isStreaming && nextTrack.source !== 'plex') {
            return;
        }
        
        console.log('[Player] Pre-buffering next track:', nextTrack.title);
        
        try {
            const generation = get().playbackGeneration;
            // Create a hidden audio element to pre-buffer
            const preloadAudio = new Audio();
            const { api } = await import('../services/api');
            const streamUrl = nextTrack.source === 'plex'
                ? nextTrack.url
                : await api.resolveSpotifyStreamUrl(nextTrack.spotifyId!, streamingQuality);
            
            if (get().playbackGeneration !== generation) return;
            preloadAudio.preload = 'auto';
            preloadAudio.src = streamUrl;
            
            // Retirement releases hidden network preloads, including a pending completion.
            await new Promise<void>((resolve, reject) => {
                const cleanup = () => {
                    clearTimeout(timeout);
                    spotifyPreloadCancellations.delete(cancel);
                    preloadAudio.removeEventListener('canplaythrough', complete);
                    preloadAudio.removeEventListener('error', failed);
                    preloadAudio.removeAttribute('src');
                    preloadAudio.load();
                };
                const cancel = () => { cleanup(); resolve(); };
                const complete = () => { cleanup(); resolve(); };
                const failed = () => { cleanup(); reject(new Error('Preload failed')); };
                const timeout = setTimeout(() => {
                    cleanup();
                    reject(new Error('Preload timeout'));
                }, 30000);
                if (nextTrack.source !== 'plex') spotifyPreloadCancellations.add(cancel);
                preloadAudio.addEventListener('canplaythrough', complete, {once: true});
                preloadAudio.addEventListener('error', failed, {once: true});
                preloadAudio.load();
            });
            if (get().playbackGeneration !== generation) return;
            console.log('[Player] Next track pre-buffered successfully:', nextTrack.title);
            set({ preloadedTrackId: nextTrack.id });
            
        } catch (error) {
            console.warn('[Player] Failed to pre-buffer next track:', error);
            // Non-fatal - playback will still work, just might buffer when switching
        }
    },
    
    // Error recovery actions
    setStreamError: (error: StreamingError | null) => {
        if (error) {
            console.error('[Player] Stream error:', error.type, error.message);
        }
        set({ streamError: error });
    },
    
    clearStreamError: () => {
        set({ streamError: null, retryCount: 0 });
    },
    
    retryStream: async () => {
        const { currentSong, currentSongIndex, playbackGeneration, retryCount, playSong, queue, showToast, recordStreamEvent } = get();
        
        if (!currentSong) {
            console.warn('[Player] No current song to retry');
            return;
        }
        
        if (retryCount >= MAX_RETRY_ATTEMPTS) {
            console.warn('[Player] Max retry attempts reached');
            showToast({
                type: 'error',
                message: 'Unable to play track after multiple attempts. Try downloading it instead.',
                duration: 5000
            });
            set({ streamError: null, retryCount: 0 });
            return;
        }
        
        // Record retry event
        recordStreamEvent({
            type: 'retry',
            trackId: currentSong.spotifyId || currentSong.id,
            trackTitle: currentSong.title,
            timestamp: Date.now()
        });
        
        // Calculate delay with exponential backoff
        const delay = BASE_RETRY_DELAY * Math.pow(2, retryCount);
        console.log(`[Player] Retrying stream in ${delay}ms (attempt ${retryCount + 1}/${MAX_RETRY_ATTEMPTS})`);
        
        set({ retryCount: retryCount + 1, streamError: null, isBuffering: true });
        
        // Wait before retrying
        await new Promise(resolve => setTimeout(resolve, delay));
        
        if (get().playbackGeneration !== playbackGeneration) return;
        if (!get().isPlaying) {
            if (get().isBuffering) set({ isBuffering: false });
            return;
        }
        // Retry playback
        try {
            await playSong(currentSong, queue, currentSong.playbackContext || 'queue', currentSongIndex);
            console.log('[Player] Stream retry successful');
            set({ retryCount: 0 });
        } catch (error) {
            console.error('[Player] Stream retry failed:', error);
            // The error handler in useAudioPlayer will handle this
        }
    },
    
    // Streaming analytics actions
    recordStreamEvent: (event: StreamingEvent) => {
        const { streamingStats, addLog } = get();
        const newStats = { ...streamingStats, errorsByType: { ...streamingStats.errorsByType } };
        
        // Log the event for debugging visibility
        const logLevel = event.type === 'error' ? 'error' : 
                         event.type === 'buffer_start' ? 'warn' : 'info';
        const logMessage = `[Streaming] ${event.type.toUpperCase()}: ${event.trackTitle || 'Unknown track'}`;
        addLog(logLevel, logMessage, event);
        
        console.log(`[StreamingAnalytics] ${event.type}:`, event);
        
        switch (event.type) {
            case 'start':
                newStats.totalStreams++;
                newStats.lastStreamedTrack = event.trackTitle || null;
                break;
                
            case 'complete':
                newStats.successfulStreams++;
                break;
                
            case 'error':
                newStats.failedStreams++;
                if (event.errorType) {
                    newStats.errorsByType[event.errorType]++;
                }
                break;
                
            case 'buffer_start':
                newStats.bufferingEvents++;
                break;
                
            case 'buffer_end':
                if (event.duration) {
                    const durationSecs = event.duration / 1000;
                    newStats.totalBufferingTime += durationSecs;
                    newStats.averageBufferingDuration = 
                        newStats.bufferingEvents > 0 
                            ? newStats.totalBufferingTime / newStats.bufferingEvents 
                            : 0;
                }
                break;
                
            case 'skip':
                // Track skips (e.g., when unavailable track is auto-skipped)
                break;
                
            case 'retry':
                // Retries are already counted in error handling
                break;
        }
        
        set({ streamingStats: newStats });
    },
    
    resetStreamingStats: () => {
        set({ streamingStats: { ...initialStreamingStats, errorsByType: { ...initialStreamingStats.errorsByType }, sessionStartTime: Date.now() } });
    },
});
