/**
 * ViiB MediaHub - Slice Type Definitions
 * 
 * TypeScript interfaces defining the shape of each Zustand slice.
 * These interfaces ensure type safety across state management.
 * 
 * Slices:
 * - PlayerSlice: Playback, queue, and audio settings
 * - LibrarySlice: Songs, playlists, metadata, scanning
 * - SpotifySlice: Backend connection state, session generation, profile, and legacy OAuth fields
 * - UISlice: Context menus, dialogs, logs, panel states, toast notifications
 * - AIDJSlice: AI DJ search state and preferences (persisted)
 * 
 * Key Types:
 * - ToastConfig: Toast notification structure (type, message, action, duration)
 * - ConfirmDialogConfig: Confirmation dialog options
 * - ScanFolder: Music folder for library scanning
 * 
 * AppState combines all slices into the complete store type.
 * 
 * @module slices/types
 */

import React from 'react';
import type { AlbumMetadataPatch } from '../types';
import { Song, Playlist, SmartMix, ArtistMetadata, AlbumMetadata, SpotifyProfile, LogEntry, AudioSettings, VisualizerMode, ContextMenuType, MilkdropSettings, HomeLayoutVariant, PlaybackContext, SidebarPreferences } from '../types';
import { SmartPlaylistFilter, SmartPlaylistSource, SmartPlaylistValidation, DJPersona, DJSetPlan, DJPhaseResult, DJNarration } from '../services/api';
import type { PartyStageLayout, VisualizerScene } from '../lib/visualizerScenes';
import type { RepeatMode } from '../lib/playbackOrder';

export interface PlayerSlice {
  isPlaying: boolean;
  playbackGeneration: number;
  currentSong: Song | null;
  currentSongIndex: number;
  queue: Song[];
  shuffleEnabled: boolean;
  shuffleOrder: number[] | null;
  repeatMode: RepeatMode;
  volume: number;
  audioSettings: AudioSettings;
  isEqOpen: boolean;
  visualizerScenes: VisualizerScene[];
  activeVisualizerSceneId: string | null;
  artworkOverlayEnabled: boolean;
  partyStageLayout: PartyStageLayout;
  partyTrackInfoPinned: boolean;
  partySceneRotationEnabled: boolean;
  partySceneLocked: boolean;
  
  // Milkdrop visualization settings
  milkdropSettings: MilkdropSettings;
  milkdropPresetKeys: string[]; // Available preset keys (loaded from Butterchurn)
  
  // Buffering state for streaming
  isBuffering: boolean;
  bufferProgress: number; // 0-100 percentage
  preloadedTrackId: string | null; // ID of preloaded next track
  
  // Streaming error state
  streamError: StreamingError | null;
  retryCount: number;
  
  playSong: (song: Song, context?: Song[], playbackContext?: PlaybackContext, queueIndex?: number, autoplay?: boolean) => Promise<void>;
  togglePlay: () => void;
  nextSong: (automatic?: boolean) => void;
  prevSong: () => void;
  toggleShuffle: () => void;
  cycleRepeatMode: () => void;
  setVolume: (vol: number) => void;
  addToQueue: (items: Song | Song[]) => void;
  playNext: (items: Song | Song[]) => void;
  removeFromQueue: (index: number) => void;
  clearQueue: () => void;
  retireSpotifyPlayback: () => void;
  reorderQueue: (fromIndex: number, toIndex: number) => void;
  playQueueItem: (index: number) => void;
  
  setLowPowerVisuals: (enabled: boolean) => void;
  setArtworkOverlayEnabled: (enabled: boolean) => void;
  saveVisualizerScene: (name: string) => void;
  applyVisualizerScene: (id: string) => void;
  toggleVisualizerSceneFavorite: (id: string) => void;
  removeVisualizerScene: (id: string) => void;
  setPartyStageLayout: (layout: PartyStageLayout) => void;
  setPartyTrackInfoPinned: (pinned: boolean) => void;
  setPartySceneRotationEnabled: (enabled: boolean) => void;
  setPartySceneLocked: (locked: boolean) => void;
  setVisualizerMode: (mode: VisualizerMode) => void;
  setVisualizerBackgroundMode: (mode: VisualizerMode) => void;
  setVisualizerArtworkOpacity: (opacity: number) => void;
  setVisualizerFullscreenEnabled: (enabled: boolean) => void;
  setVisualizerFullscreenOpacity: (opacity: number) => void;
  setEqEnabled: (enabled: boolean) => void;
  setEqBand: (index: number, gain: number) => void;
  setEqPreset: (presetId: string) => void;
  setCrossfade: (seconds: number) => void;
  setGapless: (enabled: boolean) => void;
  setNormalization: (enabled: boolean) => void;
  setMainOutputDevice: (deviceId: string) => void;
  setHeadphoneOutputDevice: (deviceId: string) => void;
  setDJOutputRouting: (mode: 'separate' | 'four-channel', mainDeviceId: string, headphoneDeviceId: string) => void;
  toggleEqPanel: () => void;
  loadAudioSettings: () => Promise<void>; // Load audio settings from backend on startup
  
  // Milkdrop actions
  setMilkdropSettings: (settings: Partial<MilkdropSettings>) => void;
  setMilkdropPreset: (preset: string | null) => void;
  toggleMilkdropFavorite: (preset: string) => void;
  setMilkdropPresetKeys: (keys: string[]) => void;
  
  // Buffering actions
  setBuffering: (isBuffering: boolean) => void;
  setBufferProgress: (progress: number) => void;
  preloadNextTrack: () => Promise<void>;
  setPreloadedTrackId: (id: string | null) => void;
  
  // Error recovery actions
  setStreamError: (error: StreamingError | null) => void;
  retryStream: () => Promise<void>;
  clearStreamError: () => void;
  
  // Streaming analytics
  streamingStats: StreamingStats;
  recordStreamEvent: (event: StreamingEvent) => void;
  resetStreamingStats: () => void;
}

// Streaming error types
export type StreamingErrorType = 'network' | 'auth' | 'unavailable' | 'unknown';

export interface StreamingError {
  type: StreamingErrorType;
  message: string;
  canRetry: boolean;
  timestamp: number;
}

// Streaming analytics types
export interface StreamingStats {
  totalStreams: number;
  successfulStreams: number;
  failedStreams: number;
  totalBufferingTime: number; // in seconds
  bufferingEvents: number;
  averageBufferingDuration: number; // in seconds
  errorsByType: Record<StreamingErrorType, number>;
  lastStreamedTrack: string | null;
  sessionStartTime: number;
}

export type StreamingEventType = 'start' | 'complete' | 'error' | 'buffer_start' | 'buffer_end' | 'retry' | 'skip';

export interface StreamingEvent {
  type: StreamingEventType;
  trackId?: string;
  trackTitle?: string;
  errorType?: StreamingErrorType;
  duration?: number; // for buffer events, duration in ms
  timestamp: number;
}

// Scan folder type (from backend)
export interface ScanFolder {
  id: string;
  path: string;
  addedAt: number;
  lastScan?: number;
  songCount: number;
}

// Genre enrichment progress
export interface EnrichmentStatus {
  isEnriching: boolean;
  totalSongs: number;
  processedSongs: number;
  currentBatch: number;
  totalBatches: number;
  message: string;
}

export interface LibrarySlice {
  songs: Song[];
  playlists: Playlist[];
  smartMixes: SmartMix[];
  artistMetadata: Record<string, ArtistMetadata>;
  albumMetadata: Record<string, AlbumMetadata>;
  fetchingArtists: Set<string>;
  fetchingAlbums: Set<string>;
  isScanning: boolean;
  scanProgress: string;
  backendAvailable: boolean;
  isLibraryInitializing: boolean;
  libraryPreviewSongs: Song[] | undefined;
  scanFolders: ScanFolder[];
  
  // Likes state
  likedSongIds: Set<string>;
  likedAlbumKeys: Set<string>;
  
  // Genre enrichment state
  enrichmentStatus: EnrichmentStatus;
  
  initLibrary: () => Promise<void>;
  refreshLibrary: () => Promise<void>;
  syncLibraryCatalog: (recover?: boolean) => Promise<void>;
  getLibraryRevision: () => number | null;
  addSongs: (newSongs: Song[]) => void;
  resetLibrary: () => Promise<void>;
  createPlaylist: (name: string, songIds?: string[]) => Promise<Playlist | void>;
  addToPlaylist: (playlistId: string, songId: string) => void;
  updatePlaylistContents: (playlistId: string, songIds: string[], expectedSongIds?: string[]) => Promise<void>;
  deletePlaylist: (playlistId: string) => Promise<void>;
  
  refreshSmartMixes: () => void;
  saveSmartMixAsPlaylist: (mixId: string) => Promise<Playlist | void>;
  recordPlay: (songId: string) => void;
  /**
   * Record a listening event for AI DJ preference learning.
   * Called when a song ends or is skipped.
   * @param songId - The song ID
   * @param playDuration - Seconds played before event
   * @param songDuration - Total song duration
   * @param context - 'ai_dj' | 'album' | 'playlist' | 'queue' | 'search'
   */
  recordListenEvent: (songId: string, playDuration: number, songDuration: number, context: PlaybackContext) => void;
  updateSongDuration: (songId: string, duration: number) => void;
  updateSongMetadata: (songId: string, patch: Partial<Song>) => Promise<void>;
  updateAlbumMetadata: (songIds: string[], patch: AlbumMetadataPatch) => Promise<{ album: string; artist: string }>;
  
  fetchArtistMetadata: (artistName: string) => Promise<boolean>;
  fetchAlbumMetadata: (albumName: string, artistName: string) => Promise<boolean>;
  clearAlbumMetadata: (albumKey: string) => void;
  
  setScanning: (isScanning: boolean) => void;
  setScanProgress: (progress: string) => void;
  setEnrichmentStatus: (status: Partial<EnrichmentStatus>) => void;
  
  // Likes management
  toggleLikeSong: (songId: string) => Promise<void>;
  syncLikedSongs: () => Promise<void>;
  isLikedSong: (songId: string) => boolean;
  
  // Album likes management
  toggleLikeAlbum: (albumKey: string) => Promise<void>;
  syncLikedAlbums: () => Promise<void>;
  isLikedAlbum: (albumKey: string) => boolean;
  
  // Backend folder management
  loadScanFolders: () => Promise<void>;
  addScanFolder: (path: string) => Promise<void>;
  removeScanFolder: (id: string) => Promise<void>;
  startBackendScan: () => Promise<void>;
  startQuickScan: () => Promise<void>;
  pollScanStatus: () => Promise<void>;
}

export interface SpotifySlice {
  spotifyAccountProduct: 'premium' | 'free' | 'unknown';
  spotifyWebAPIOnly: boolean;
  setSpotifyAccountProduct: (product?: string, webAPIOnly?: boolean) => void;
  spotifyConnected: boolean;
  spotifySessionGeneration: number;
  spotifyAuthRequired: boolean;
  markSpotifyAuthRequired: () => void;
  setSpotifyConnected: (connected: boolean) => void;
  spotifyClientId: string;
  spotifyClientSecret: string;
  spotifyAccessToken: string | null;
  spotifyRefreshToken: string | null;
  spotifyTokenExpiry: number;
  spotifyUser: SpotifyProfile | null;
  
  // Search & library persistence (in-memory across route changes within the same session generation)
  spotifySearchQuery: string;
  spotifyLastSearchedQuery: string;
  spotifySearchResults: any | null;
  spotifyActiveTab: 'search' | 'recent' | 'albums' | 'playlists' | 'account';
  spotifyRecentlyPlayed: any | null;
  spotifySavedAlbums: any | null;
  spotifySavedPlaylists: any | null;
  spotifyCacheGeneration: number;
  
  setSpotifyCredentials: (clientId: string, clientSecret: string) => void;
  setSpotifyTokens: (accessToken: string, refreshToken: string, expiry: number) => void;
  setSpotifyUser: (user: SpotifyProfile | null) => void;
  logoutSpotify: () => void;
  
  // Search & library persistence actions
  setSpotifySearchQuery: (query: string) => void;
  setSpotifyLastSearchedQuery: (query: string) => void;
  setSpotifySearchResults: (results: any | null) => void;
  setSpotifyActiveTab: (tab: 'search' | 'recent' | 'albums' | 'playlists' | 'account') => void;
  setSpotifyRecentlyPlayed: (data: any | null) => void;
  setSpotifySavedAlbums: (data: any | null) => void;
  setSpotifySavedPlaylists: (data: any | null) => void;
  
  // Download state
  downloadCount: number;
  setDownloadCount: (count: number) => void;
  
  // Streaming settings
  streamingEnabled: boolean;
  streamingQuality: 'high' | 'medium' | 'low';
  preferLocalPlayback: boolean; // When true, prefer downloaded files over streaming
  setStreamingEnabled: (enabled: boolean) => void;
  setStreamingQuality: (quality: 'high' | 'medium' | 'low') => void;
  setPreferLocalPlayback: (prefer: boolean) => void;
}

export interface ConfirmDialogConfig {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: 'danger' | 'warning' | 'default';
  onConfirm: () => void;
}

export interface ToastConfig {
  id: string;
  type: 'success' | 'error' | 'info' | 'warning';
  message: string;
  duration?: number;
  action?: {
    label: string;
    onClick: () => void;
  };
}

export interface UISlice {
  isQueueOpen: boolean;
  isNowPlayingOpen: boolean;
  showSmartMixes: boolean;
  homeLayoutVariant: HomeLayoutVariant;
  sidebarPreferences: SidebarPreferences;
  hasCompletedSetup: boolean;
  isPartyMode: boolean; // Fullscreen immersive mode with minimal UI
  isSkinnyMode: boolean;
  isSkinnyAlwaysOnTop: boolean;
  windowCloseAction: 'hide' | 'quit';
  contextMenu: {
    isOpen: boolean;
    x: number;
    y: number;
    type: ContextMenuType | null;
    data: any;
  };
  confirmDialog: ConfirmDialogConfig | null;
  songInfoModalSong: Song | null;
  logs: LogEntry[];
  toasts: ToastConfig[];
  
  // Local search persistence
  localSearchQuery: string;
  localSearchTab: 'all' | 'tracks' | 'albums' | 'artists' | 'playlists';

  setQueueOpen: (isOpen: boolean) => void;
  setNowPlayingOpen: (isOpen: boolean) => void;
  setShowSmartMixes: (show: boolean) => void;
  setHomeLayoutVariant: (variant: HomeLayoutVariant) => void;
  setSidebarPreferences: (preferences: SidebarPreferences) => void;
  resetSidebarPreferences: () => void;
  setHasCompletedSetup: (completed: boolean) => void;
  setPartyMode: (enabled: boolean) => void;
  togglePartyMode: () => void;
  setSkinnyMode: (enabled: boolean) => void;
  setSkinnyAlwaysOnTop: (enabled: boolean) => void;
  setWindowCloseAction: (action: 'hide' | 'quit') => void;
  
  openContextMenu: (e: React.MouseEvent, type: ContextMenuType, data: any) => void;
  closeContextMenu: () => void;
  
  showConfirmDialog: (config: ConfirmDialogConfig) => void;
  closeConfirmDialog: () => void;
  
  openSongInfoModal: (song: Song) => void;
  closeSongInfoModal: () => void;
  
  showToast: (toast: Omit<ToastConfig, 'id'>) => void;
  dismissToast: (id: string) => void;
  
  addLog: (level: LogEntry['level'], message: string, details?: any) => void;
  clearLogs: () => void;
  
  // Local search persistence
  setLocalSearchQuery: (query: string) => void;
  setLocalSearchTab: (tab: 'all' | 'tracks' | 'albums' | 'artists' | 'playlists') => void;
}

export interface AIDJSlice {
  // Search and results
  aiDjPrompt: string;
  aiDjGeneratedSongs: Song[];
  aiDjFilter: SmartPlaylistFilter | null;
  aiDjValidation: SmartPlaylistValidation | null;
  aiDjIsLoading: boolean;
  
  // User preferences
  aiDjDiscoverMode: 'balanced' | 'discover' | 'favorites';
  aiDjAvoidRecentlyHours: number;
  aiDjOnePerArtist: boolean;
  aiDjUseTimeContext: boolean;
  aiDjSource: SmartPlaylistSource;
  
  // DJ Mode state
  aiDjMode: boolean; // true = DJ mode, false = playlist mode
  aiDjPersona: DJPersona;
  aiDjTargetDurationMinutes: number;
  aiDjFlowStrictness: number; // 0-100
  aiDjTalkMode: boolean;
  aiDjPlan: DJSetPlan | null;
  aiDjPhases: DJPhaseResult[];
  aiDjNarration: DJNarration | null;
  
  // Actions
  setAIDJPrompt: (prompt: string) => void;
  setAIDJGeneratedSongs: (songs: Song[]) => void;
  setAIDJFilter: (filter: SmartPlaylistFilter | null) => void;
  setAIDJValidation: (validation: SmartPlaylistValidation | null) => void;
  setAIDJIsLoading: (isLoading: boolean) => void;
  setAIDJDiscoverMode: (mode: 'balanced' | 'discover' | 'favorites') => void;
  setAIDJAvoidRecentlyHours: (hours: number) => void;
  setAIDJOnePerArtist: (onePerArtist: boolean) => void;
  setAIDJUseTimeContext: (useTimeContext: boolean) => void;
  setAIDJSource: (source: SmartPlaylistSource) => void;
  setAIDJResult: (prompt: string, songs: Song[], filter: SmartPlaylistFilter | null) => void;
  
  // DJ Mode actions
  setAIDJMode: (djMode: boolean) => void;
  setAIDJPersona: (persona: DJPersona) => void;
  setAIDJTargetDurationMinutes: (minutes: number) => void;
  setAIDJFlowStrictness: (strictness: number) => void;
  setAIDJTalkMode: (talkMode: boolean) => void;
  setAIDJPlan: (plan: DJSetPlan | null) => void;
  setAIDJPhases: (phases: DJPhaseResult[]) => void;
  setAIDJNarration: (narration: DJNarration | null) => void;
  
  // Bulk update for DJ mode result
  setAIDJDJResult: (
    prompt: string, 
    songs: Song[], 
    filter: SmartPlaylistFilter | null,
    plan: DJSetPlan | null,
    phases: DJPhaseResult[],
    narration: DJNarration | null
  ) => void;
  
  clearAIDJ: () => void;
}

// DJ Mixer types are defined in djMixerSlice.ts to avoid circular dependencies
// Import them when needed: import { DJMixerSlice } from './djMixerSlice';
import type { DJMixerSlice } from './djMixerSlice';

export type AppState = PlayerSlice & LibrarySlice & SpotifySlice & UISlice & AIDJSlice & DJMixerSlice;
