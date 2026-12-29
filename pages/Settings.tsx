/**
 * ViiB MediaHub - Settings Page
 * 
 * Tabbed settings interface for application configuration.
 * 
 * Sections:
 * - Library Sources: Music/stem folders, monitoring, Plex, maintenance, and reset
 * - Library Operations: Track analysis, metadata operations, diagnostics, repair, and backup/restore
 * - Playback & Audio: Playback controls, EQ, and audio output routing
 * - Integrations & Spotify: Download/conversion settings, Spotify, and Last.FM
 * - AI & Enrichment: AI provider, semantic retrieval, and metadata enrichment
 * - Appearance & Now Playing: Home layout, Smart Mix visibility, and player presentation
 * - System & Logs: System information, support tools, and the debug log
 * 
 * Last.FM Features (added 2025-12-31):
 * - API key and shared secret configuration
 * - Connection testing
 * - Optional scrobbling with username/password authentication
 * - Last.FM-based enrichment trigger
 * 
 * Folder browser dialogs allow navigation and selection of:
 * - Music scan directories and separate stem-library roots
 * - Spotify download destination and conversion settings
 * 
 * AI Features (requires configured AI provider):
 * - AI Smart Mix and metadata features use the configured AI Provider & Model section
 * - Genre enrichment runs during library scans or can be triggered manually
 * - Mood analysis detects emotional characteristics without audio processing
 * - Results are stored in the songs table for AI Smart Mix playlist generation
 * 
 * @module Settings
 */

import { SpotifyAccountNotice } from '../components/SpotifyAccountNotice';
import { SpotifySessionConnect } from '../components/SpotifySessionConnect';
import React, { useState, useRef, useEffect } from 'react';
import { useLocation } from 'react-router';
import { Wifi, Volume2, HardDrive, Trash2, Terminal, XCircle, SlidersHorizontal, Activity, Layers, Sparkles, FolderOpen, Loader2, AlertTriangle, Plus, X, RefreshCw, Server, MonitorOff, BarChart3, Zap, Music, Headphones, Speaker, Copy, ShieldCheck, Wrench, FileArchive, Calendar, Search, ListTree } from 'lucide-react';
import { useStore } from '../store';
import { AudioOutputSettings } from '../components/AudioOutputSettings';
import { HomeLayoutVariant, VisualizerMode, Song } from '../types';
import { parseSong } from '../metadata';
import { api } from '../services/api';
import { podcastsAPI, type PodcastDirectoryStatus, type PodcastGlobalPlaybackSettings } from '../services/podcasts';
import { useStemLibraryScan } from '../hooks/useStemLibraryScan';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { Button } from '../components/ui/Button';
import { ToggleSwitch } from '../components/ui/ToggleSwitch';
import { Page } from '../components/ui/Page';
import { TextInput } from '../components/ui/TextInput';
import { isWailsEnvironment, SPOTIFY_DESKTOP_CALLBACK_URL } from '../utils';
import { PlexMusicSourceSettings } from '../components/PlexMusicSourceSettings';
import { LibraryMonitoringPanel, LibraryOperationsPanel } from './LibraryOperations';
import { isMacOSWails } from '../lib/webglSafety';
import { closeNativeWindow, persistNativeWindowCloseAction } from '../services/skinnyWindowService';
import { isBrowserImportSupportedFile } from '../services/mediaCapabilities';
import { SidebarNavigationSettings } from '../components/SidebarNavigationSettings';

const HOME_LAYOUT_OPTIONS: Array<{
  value: HomeLayoutVariant;
  label: string;
  description: string;
}> = [
  {
    value: 'shelves',
    label: 'Music Shelves',
    description: 'Spotlight feature with album, artist, and mix shelves.',
  },
  {
    value: 'coverWall',
    label: 'Cover Wall',
    description: 'Large album-art collage hero with shelves below.',
  },
  {
    value: 'dashboard',
    label: 'Compact Dashboard',
    description: 'Dense personalized rows for faster browsing.',
  },
];

export const Settings: React.FC = () => {
  const spotifyMediaDisabled = useStore(s => !s.spotifyConnected || s.spotifyAccountProduct !== 'premium');
  const { 
      audioSettings, setCrossfade, setGapless, setNormalization,
      setMainOutputDevice, setHeadphoneOutputDevice,
      setVisualizerMode, setVisualizerArtworkOpacity, 
      setVisualizerFullscreenEnabled, setVisualizerFullscreenOpacity,
      setEqEnabled, toggleEqPanel,
      // Milkdrop settings
      milkdropSettings, setMilkdropSettings, milkdropPresetKeys,
      showSmartMixes, setShowSmartMixes,
      homeLayoutVariant, setHomeLayoutVariant,
      sidebarPreferences, setSidebarPreferences, resetSidebarPreferences,
      windowCloseAction, setWindowCloseAction,
      streamingEnabled, streamingQuality, setStreamingEnabled, setStreamingQuality,
      preferLocalPlayback, setPreferLocalPlayback,
      streamingStats, resetStreamingStats,
      logs, clearLogs, addLog, addSongs, resetLibrary,
      isScanning, scanProgress, setScanning, setScanProgress,
      backendAvailable, scanFolders, loadScanFolders, addScanFolder, removeScanFolder, startBackendScan, startQuickScan,
      setEnrichmentStatus, refreshLibrary
  } = useStore();

  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [isResetting, setIsResetting] = useState(false);
  const resetDialogRef = useFocusTrap<HTMLDivElement>(showResetConfirm, () => {
      if (!isResetting) setShowResetConfirm(false);
  });
  const [supportBundleStatus, setSupportBundleStatus] = useState<'idle' | 'working' | 'success' | 'error'>('idle');
  const [supportBundleMessage, setSupportBundleMessage] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const activeEnrichmentStreamRef = useRef<EventSource | null>(null);
  const settingsMountedRef = useRef(true);
  
  // Folder browser state
  const [showFolderBrowser, setShowFolderBrowser] = useState(false);
  const [folderBrowserPurpose, setFolderBrowserPurpose] = useState<'music' | 'stems' | 'downloads'>('music');
  const [browserPath, setBrowserPath] = useState('');
  const [browserError, setBrowserError] = useState('');
  const browserRequest = useRef(0);
  const [stemLibraryLocations, setStemLibraryLocations] = useState<import('../services/api').StemLibraryLocation[]>([]);
  const [stemLibraryError, setStemLibraryError] = useState('');
  const stemScan = useStemLibraryScan(backendAvailable);
  const stemScanJob = stemScan.job;
  const [savingStemLocations, setSavingStemLocations] = useState(false);
  
  // Enrichment State
  const [isEnriching, setIsEnriching] = useState(false);
  const [enrichStatus, setEnrichStatus] = useState('');
  const [forceEnrichment, setForceEnrichment] = useState(false);
  const [enrichProgress, setEnrichProgress] = useState<{
    processedSongs: number;
    totalSongs: number;
    currentBatch: number;
    totalBatches: number;
  } | null>(null);

  // Mood Analysis State
  const [isMoodAnalyzing, setIsMoodAnalyzing] = useState(false);
  const [moodStatus, setMoodStatus] = useState('');
  const [moodProgress, setMoodProgress] = useState<{
    processedSongs: number;
    totalSongs: number;
    currentBatch: number;
    totalBatches: number;
  } | null>(null);

  // Unified Enrichment State (genres + mood + years in one call)
  const [isUnifiedEnriching, setIsUnifiedEnriching] = useState(false);
  const [unifiedStatus, setUnifiedStatus] = useState('');
  const [forceUnified, setForceUnified] = useState(false);
  const [unifiedProgress, setUnifiedProgress] = useState<{
    processedSongs: number;
    totalSongs: number;
    currentBatch: number;
    totalBatches: number;
  } | null>(null);

  // Year Backfill State
  const [yearBackfillStatus, setYearBackfillStatus] = useState('');
  
  // Remaster Detection State
  const [remasterStatus, setRemasterStatus] = useState('');

  const updateGlobalEnrichmentStatus = (progress: import('../services/api').EnrichmentProgress, fallbackMessage: string) => {
    const isFinished = progress.status === 'complete' || progress.status === 'error';
    setEnrichmentStatus({
      isEnriching: !isFinished,
      totalSongs: progress.totalSongs || 0,
      processedSongs: progress.processedSongs || 0,
      currentBatch: progress.currentBatch || 0,
      totalBatches: progress.totalBatches || 0,
      message: progress.status === 'error'
        ? `Error: ${progress.error || progress.message || fallbackMessage}`
        : progress.message || fallbackMessage,
    });

    const details = {
      processedSongs: progress.processedSongs || 0,
      totalSongs: progress.totalSongs || 0,
      currentBatch: progress.currentBatch || 0,
      totalBatches: progress.totalBatches || 0,
      changedSongs: progress.changedSongs || 0,
      emptyResults: progress.emptyResults || 0,
    };
    if (progress.status === 'started') {
      addLog('info', `[AI Enrichment] ${progress.message || fallbackMessage}`, details);
    } else if (progress.status === 'batch_complete') {
      addLog('info', `[AI Enrichment] ${progress.message || fallbackMessage}`, details);
    } else if (progress.status === 'complete') {
      addLog('success', `[AI Enrichment] ${progress.message || 'Completed'}`, details);
    } else if (progress.status === 'error') {
      addLog('error', `[AI Enrichment] ${progress.error || progress.message || 'Failed'}`, details);
    }
  };

  // Genre Normalization State
  const [isNormalizingGenres, setIsNormalizingGenres] = useState(false);
  const [normalizeGenresStatus, setNormalizeGenresStatus] = useState('');

  // LLM Provider Settings State
  const [llmProvider, setLlmProvider] = useState('ollama');
  const [llmModel, setLlmModel] = useState('llama3.2:8b');
  const [llmApiKey, setLlmApiKey] = useState('');
  const [llmBaseURL, setLlmBaseURL] = useState('http://localhost:11434');
  const [llmProviders, setLlmProviders] = useState<import('../services/api').LLMProviderInfo[]>([]);
  const [llmModels, setLlmModels] = useState<Record<string, import('../services/api').LLMModelInfo[]>>({});
  const [llmLoading, setLlmLoading] = useState(false);
  const [llmSaveStatus, setLlmSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [llmTestStatus, setLlmTestStatus] = useState<'idle' | 'testing' | 'success' | 'error'>('idle');
  const [llmTestMessage, setLlmTestMessage] = useState('');

  const [semanticStatus, setSemanticStatus] = useState<import('../services/api').SemanticStatus | null>(null);
  const [semanticLoading, setSemanticLoading] = useState(false);
  const [semanticActionStatus, setSemanticActionStatus] = useState<'idle' | 'working' | 'success' | 'error'>('idle');
  const [semanticActionMessage, setSemanticActionMessage] = useState('');

  const [browserEntries, setBrowserEntries] = useState<{ name: string; path: string; isDir: boolean }[]>([]);
  const [loadingBrowser, setLoadingBrowser] = useState(false);

  // Last.FM Settings State
  const [lastfmApiKey, setLastfmApiKey] = useState('');
  const [lastfmSecret, setLastfmSecret] = useState('');
  const [lastfmEnabled, setLastfmEnabled] = useState(false);
  const [lastfmUsername, setLastfmUsername] = useState('');
  const [lastfmPassword, setLastfmPassword] = useState('');
  const [lastfmConfigured, setLastfmConfigured] = useState(false);
  const [lastfmConnected, setLastfmConnected] = useState(false);
  const [lastfmCanScrobble, setLastfmCanScrobble] = useState(false);
  const [lastfmLoading, setLastfmLoading] = useState(false);
  const [lastfmSaveStatus, setLastfmSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [lastfmTestStatus, setLastfmTestStatus] = useState<'idle' | 'testing' | 'success' | 'error'>('idle');
  const [lastfmTestMessage, setLastfmTestMessage] = useState('');
  const [lastfmEnrichStatus, setLastfmEnrichStatus] = useState('');
  const [lastfmEnrichProgress, setLastfmEnrichProgress] = useState<{ queued: number } | null>(null);
  const [isLastfmEnriching, setIsLastfmEnriching] = useState(false);
  
  // Enrichment Source Selection - controls whether to use AI or Last.FM for metadata
  const [enrichmentSource, setEnrichmentSource] = useState<'ai' | 'lastfm' | 'hybrid'>('ai');

  // Load LLM Settings
  useEffect(() => {
      const loadLLMSettings = async () => {
          try {
              setLlmLoading(true);
              const settings = await api.getLLMSettings();
              setLlmProvider(settings.provider || 'ollama');
              setLlmModel(settings.model || 'llama3.2:8b');
              setLlmApiKey(settings.apiKey || '');
              setLlmBaseURL(settings.baseURL || (settings.provider === 'ollama' ? 'http://localhost:11434' : ''));
              setLlmProviders(settings.providers || []);
              setLlmModels(settings.models || {});
          } catch (e) {
              console.error('Failed to load LLM settings:', e);
          } finally {
              setLlmLoading(false);
          }
      };
      if (backendAvailable) {
          loadLLMSettings();
      }
  }, [backendAvailable]);

  const refreshSemanticStatus = async () => {
      const status = await api.getSemanticStatus();
      setSemanticStatus(status);
  };

  // Load semantic configuration and then keep the non-blocking background
  // indexer's visible status current while this page is open.
  useEffect(() => {
      if (!backendAvailable) return;
      let active = true;
      const loadSemanticSettings = async () => {
          try {
              setSemanticLoading(true);
              const status = await api.getSemanticStatus();
              if (!active) return;
              setSemanticStatus(status);
          } catch (e) {
              console.error('Failed to load semantic index settings:', e);
          } finally {
              if (active) setSemanticLoading(false);
          }
      };
      void loadSemanticSettings();
      const timer = window.setInterval(() => {
          if (!active) return;
          void api.getSemanticStatus()
              .then(status => { if (active) setSemanticStatus(status); })
              .catch((e) => console.error('Failed to refresh semantic index status:', e));
      }, 4000);
      return () => {
          active = false;
          window.clearInterval(timer);
      };
  }, [backendAvailable]);

  useEffect(() => {
      settingsMountedRef.current = true;
      return () => {
          settingsMountedRef.current = false;
          activeEnrichmentStreamRef.current?.close();
          activeEnrichmentStreamRef.current = null;
      };
  }, []);

  // Load Last.FM Settings
  useEffect(() => {
      const loadLastFMSettings = async () => {
          try {
              setLastfmLoading(true);
              const settings = await api.getLastFMSettings();
              setLastfmConfigured(settings.apiKey !== '');
              setLastfmEnabled(settings.enabled);
              setLastfmUsername(settings.username || '');
              // Load enrichment source preference (default to 'ai' if not set)
              setEnrichmentSource(settings.enrichmentSource || 'ai');
              // Don't load masked API key into input
              if (settings.apiKey && !settings.apiKey.includes('...')) {
                  setLastfmApiKey(settings.apiKey);
              }
              
              // Get status for connection info
              try {
                  const status = await api.getLastFMStatus();
                  setLastfmConnected(status.connected);
                  setLastfmCanScrobble(status.canScrobble);
              } catch (e) {
                  console.error('Failed to get Last.FM status:', e);
              }
          } catch (e) {
              console.error('Failed to load Last.FM settings:', e);
          } finally {
              setLastfmLoading(false);
          }
      };
      if (backendAvailable) {
          loadLastFMSettings();
      }
  }, [backendAvailable]);

  // Integrations & Spotify download/conversion state
  const [podcastsPreviewEnabled, setPodcastsPreviewEnabled] = useState(false);
  const [podcastsPreviewSaving, setPodcastsPreviewSaving] = useState(false);
  const [podcastsPreviewError, setPodcastsPreviewError] = useState('');
  const [podcastPlayback, setPodcastPlayback] = useState<PodcastGlobalPlaybackSettings>({
    defaultSpeed: 1,
    skipBackSeconds: 15,
    skipForwardSeconds: 30,
  });
  const [podcastPlaybackSaving, setPodcastPlaybackSaving] = useState(false);
  const [podcastPlaybackStatus, setPodcastPlaybackStatus] = useState('');
  const [podcastPlaybackError, setPodcastPlaybackError] = useState('');
  const [discoverStatus, setDiscoverStatus] = useState<PodcastDirectoryStatus | null>(null);
  const [discoverLoading, setDiscoverLoading] = useState(false);
  const [discoverApiKey, setDiscoverApiKey] = useState('');
  const [discoverApiSecret, setDiscoverApiSecret] = useState('');
  const [discoverSaving, setDiscoverSaving] = useState(false);
  const [discoverRemoving, setDiscoverRemoving] = useState(false);
  const [discoverFeedback, setDiscoverFeedback] = useState('');
  const [discoverError, setDiscoverError] = useState('');
  useEffect(() => {
    if (!backendAvailable) return;
    let active = true;
    setDiscoverLoading(true);
    void api.getSetting('podcasts_preview_enabled')
      .then(value => { if (active) setPodcastsPreviewEnabled(value === 'true'); })
      .catch(() => { if (active) setPodcastsPreviewError('Unable to load podcast refresh setting'); });
    void podcastsAPI.getGlobalSettings()
      .then(({ playback }) => { if (active) setPodcastPlayback(playback); })
      .catch(() => { if (active) setPodcastPlaybackError('Unable to load podcast playback defaults'); });
    void podcastsAPI.getDiscoverStatus()
      .then(({ status }) => { if (active) setDiscoverStatus(status); })
      .catch(() => { if (active) setDiscoverError('Unable to load Podcast Index discovery status'); })
      .finally(() => { if (active) setDiscoverLoading(false); });
    return () => { active = false; };
  }, [backendAvailable]);

  const savePodcastPlayback = async (next: PodcastGlobalPlaybackSettings) => {
    if (!backendAvailable || podcastPlaybackSaving) return;
    const previous = podcastPlayback;
    setPodcastPlayback(next);
    setPodcastPlaybackSaving(true);
    setPodcastPlaybackError('');
    setPodcastPlaybackStatus('');
    try {
      const { playback } = await podcastsAPI.setGlobalSettings(next);
      setPodcastPlayback(playback);
      setPodcastPlaybackStatus('Podcast playback defaults saved.');
      window.dispatchEvent(new CustomEvent('viib:podcast-playback-settings-changed', { detail: playback }));
    } catch {
      setPodcastPlayback(previous);
      setPodcastPlaybackError('Unable to save podcast playback defaults');
    } finally {
      setPodcastPlaybackSaving(false);
    }
  };
  const changePodcastsPreview = async (enabled: boolean) => {
    setPodcastsPreviewSaving(true);
    setPodcastsPreviewError('');
    try {
      await api.setSetting('podcasts_preview_enabled', enabled ? 'true' : 'false');
      setPodcastsPreviewEnabled(enabled);
      window.dispatchEvent(new Event('viib:podcasts-refresh-changed'));
    } catch {
      setPodcastsPreviewError('Unable to save podcast refresh setting');
    } finally {
      setPodcastsPreviewSaving(false);
    }
  };

  const handleSaveDiscoverCredentials = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!backendAvailable || discoverSaving || discoverRemoving) return;
    const apiKey = discoverApiKey.trim();
    const apiSecret = discoverApiSecret.trim();
    if (!apiKey || !apiSecret) {
      setDiscoverError('Provide both an API Key and an API Secret.');
      setDiscoverFeedback('');
      return;
    }
    setDiscoverSaving(true);
    setDiscoverError('');
    setDiscoverFeedback('');
    try {
      const { status } = await podcastsAPI.setDiscoverCredentials(apiKey, apiSecret);
      setDiscoverStatus(status);
      setDiscoverApiKey('');
      setDiscoverApiSecret('');
      setDiscoverFeedback('Podcast Index credentials saved.');
    } catch (error) {
      setDiscoverError(error instanceof Error ? error.message : 'Unable to save Podcast Index credentials');
    } finally {
      setDiscoverSaving(false);
    }
  };

  const handleRemoveDiscoverCredentials = async () => {
    if (!backendAvailable || discoverSaving || discoverRemoving) return;
    setDiscoverRemoving(true);
    setDiscoverError('');
    setDiscoverFeedback('');
    try {
      const { status } = await podcastsAPI.deleteDiscoverCredentials();
      setDiscoverStatus(status);
      setDiscoverApiKey('');
      setDiscoverApiSecret('');
      setDiscoverFeedback('Podcast Index credentials removed.');
    } catch (error) {
      setDiscoverError(error instanceof Error ? error.message : 'Unable to remove Podcast Index credentials');
    } finally {
      setDiscoverRemoving(false);
    }
  };

  const [spotifyDownloadPath, setSpotifyDownloadPath] = useState('');
  const [downloadPathSaved, setDownloadPathSaved] = useState(false);
  const [savingDownloadPath, setSavingDownloadPath] = useState(false);
  const [downloadPathError, setDownloadPathError] = useState('');
  const [autoConvertOggToMp3, setAutoConvertOggToMp3] = useState(false);
  const [autoConvertOggSaving, setAutoConvertOggSaving] = useState(false);
  const [conversionWorkers, setConversionWorkers] = useState(() => Math.min(4, Math.max(1, (navigator.hardwareConcurrency || 2) - 1)));
  const [conversionWorkersSaved, setConversionWorkersSaved] = useState(false);
  const [downloadRescanThreshold, setDownloadRescanThreshold] = useState(1);
  const [downloadRescanThresholdSaved, setDownloadRescanThresholdSaved] = useState(false);

  // Settings Tab State
  type SettingsTab = 'library' | 'health' | 'audio' | 'integrations' | 'ai' | 'appearance' | 'navigation' | 'system';
  const location = useLocation();
  const initialTab = (location.state as { tab?: SettingsTab } | null)?.tab || 'library';
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const [settingsSearchQuery, setSettingsSearchQuery] = useState('');
  const settingsSearchEntries: Array<{ tab: SettingsTab; label: string; description: string; keywords: string }> = [
    { tab: 'library', label: 'Library Sources', description: 'Music folders, scanning, imports, database reset', keywords: 'folders scan import reset database library sources monitor watcher' },
    { tab: 'health', label: 'Library Operations', description: 'Metadata health, track analysis, diagnostics, backups', keywords: 'health metadata analysis diagnostics repair backups restore duplicates operations' },
    { tab: 'audio', label: 'Playback & Audio', description: 'Equalizer, crossfade, gapless, output devices, podcast defaults', keywords: 'equalizer crossfade gapless normalization audio output device dj headphones podcast playback speed skip' },
    { tab: 'integrations', label: 'Integrations & Spotify', description: 'Spotify accounts, downloads, podcast index, Last.fm', keywords: 'spotify account downloads podcast index credentials lastfm integration streaming' },
    { tab: 'ai', label: 'AI & Enrichment', description: 'LLM provider, API key, Ollama, semantic matching', keywords: 'ai llm enrichment provider api key ollama model semantic embeddings metadata' },
    { tab: 'appearance', label: 'Appearance & Now Playing', description: 'Home layout, visualizer, player appearance', keywords: 'appearance home layout visualizer milkdrop visuals now playing theme' },
    { tab: 'navigation', label: 'Navigation', description: 'Sidebar navigation groups and ordering', keywords: 'navigation sidebar groups order menu' },
    { tab: 'system', label: 'System & Logs', description: 'Server info, support bundle, application logs', keywords: 'system logs support bundle diagnostics environment close behavior' },
  ];
  const settingsSearchMatches = settingsSearchQuery.trim()
    ? settingsSearchEntries.filter(entry => {
        const query = settingsSearchQuery.trim().toLocaleLowerCase();
        return `${entry.label} ${entry.description} ${entry.keywords}`.toLocaleLowerCase().includes(query);
      })
    : [];
  const settingsTabOrder: SettingsTab[] = ['library', 'health', 'audio', 'integrations', 'ai', 'appearance', 'navigation', 'system'];
  const settingsTabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const handleSettingsTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, current: SettingsTab) => {
    const index = settingsTabOrder.indexOf(current);
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % settingsTabOrder.length;
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + settingsTabOrder.length) % settingsTabOrder.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = settingsTabOrder.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    const nextTab = settingsTabOrder[nextIndex];
    setActiveTab(nextTab);
    settingsTabRefs.current[nextTab]?.focus();
  };
  // Wails serves its WebView from wails.localhost over HTTP(S), so protocol
  // alone cannot distinguish the native desktop shell from a browser tab.
  const isBrowserRuntime = !isWailsEnvironment();
  const isMacDesktopApp = isMacOSWails();

  const createSupportBundle = async () => {
    try {
      setSupportBundleStatus('working');
      setSupportBundleMessage('');

      if (isWailsEnvironment()) {
        const { SaveSupportBundle } = await import('../backend/cmd/wails/frontend/wailsjs/go/main/App');
        const path = await SaveSupportBundle();
        if (!path) {
          setSupportBundleStatus('idle');
          return;
        }
        setSupportBundleStatus('success');
        setSupportBundleMessage(`Support bundle saved to ${path}`);
        addLog('success', 'Support bundle created');
        return;
      }

      const blob = await api.downloadSupportBundle();
      const objectURL = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectURL;
      link.download = `viib-support-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.zip`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(objectURL);
      setSupportBundleStatus('success');
      setSupportBundleMessage('Support bundle downloaded.');
      addLog('success', 'Support bundle created');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Failed to create support bundle:', error);
      setSupportBundleStatus('error');
      setSupportBundleMessage(`Could not create support bundle: ${message}`);
      addLog('error', 'Failed to create support bundle', { error: message });
    }
  };

  useEffect(() => {
    const tabFromState = (location.state as { tab?: SettingsTab } | null)?.tab;
    if (tabFromState) {
      setActiveTab(tabFromState);
    }
  }, [location.state]);

  // Concurrent downloads setting
  const [concurrentDownloads, setConcurrentDownloads] = useState(3);
  const [concurrentSaved, setConcurrentSaved] = useState(false);

  // Load scan folders on mount if backend available
  useEffect(() => {
      if (backendAvailable) {
          loadScanFolders();
          void api.getStemLibraryLocations().then(setStemLibraryLocations).catch(error => {
              console.error('Failed to load Stem Library locations', error);
              setStemLibraryError('Unable to load Stem Library locations.');
          });
      }
  }, [backendAvailable]);

  // Load Spotify download and conversion settings
  useEffect(() => {
      const loadDownloadSettings = async () => {
          try {
              const path = await api.getSetting('spotify_download_path');
              if (path) {
                  setSpotifyDownloadPath(path);
              }
          } catch (e) {
              console.error('Failed to load download path:', e);
          }
          try {
              const concurrent = await api.getSetting('concurrent_downloads');
              if (concurrent) {
                  const n = parseInt(concurrent, 10);
                  if (n >= 1 && n <= 10) {
                      setConcurrentDownloads(n);
                  }
              }
          } catch (e) {
              console.error('Failed to load concurrent downloads:', e);
          }
          try {
              const autoConvert = await api.getSetting('spotify_auto_convert_ogg_to_mp3');
              setAutoConvertOggToMp3(autoConvert === 'true');
          } catch (e) {
              console.error('Failed to load automatic Ogg conversion setting:', e);
          }
          try {
              const workers = await api.getSetting('spotify_conversion_workers');
              if (workers) {
                  const n = parseInt(workers, 10);
                  if (n >= 1 && n <= 4) {
                      setConversionWorkers(n);
                  }
              }
          } catch (e) {
              console.error('Failed to load MP3 conversion worker setting:', e);
          }
          try {
              const threshold = await api.getSetting('spotify_download_rescan_threshold');
              if (threshold) {
                  const n = parseInt(threshold, 10);
                  if (Number.isInteger(n) && n >= 0) {
                      setDownloadRescanThreshold(n);
                  }
              }
          } catch (e) {
              console.error('Failed to load automatic library scan threshold:', e);
          }
      };
      if (backendAvailable) {
          loadDownloadSettings();
      }
  }, [backendAvailable]);

  const handleSaveConcurrentDownloads = async () => {
      try {
          await api.setSetting('concurrent_downloads', concurrentDownloads.toString());
          addLog('success', `Concurrent downloads set to ${concurrentDownloads}`);
          setConcurrentSaved(true);
          setTimeout(() => setConcurrentSaved(false), 3000);
      } catch (e) {
          addLog('error', 'Failed to save concurrent downloads setting', e);
      }
  };

  const handleToggleAutoConvertOgg = async () => {
      const nextValue = !autoConvertOggToMp3;
      setAutoConvertOggToMp3(nextValue);
      setAutoConvertOggSaving(true);
      try {
          await api.setSetting('spotify_auto_convert_ogg_to_mp3', nextValue.toString());
          addLog('success', `Automatic Ogg to MP3 conversion ${nextValue ? 'enabled' : 'disabled'}`);
      } catch (e) {
          setAutoConvertOggToMp3(!nextValue);
          addLog('error', 'Failed to save automatic Ogg conversion setting', e);
      } finally {
          setAutoConvertOggSaving(false);
      }
  };

  const handleSaveConversionWorkers = async () => {
      try {
          await api.setSetting('spotify_conversion_workers', conversionWorkers.toString());
          addLog('success', `MP3 conversion workers set to ${conversionWorkers}`);
          setConversionWorkersSaved(true);
          setTimeout(() => setConversionWorkersSaved(false), 3000);
      } catch (e) {
          addLog('error', 'Failed to save MP3 conversion worker setting', e);
      }
  };

  const handleSaveDownloadRescanThreshold = async () => {
      try {
          await api.setSetting('spotify_download_rescan_threshold', downloadRescanThreshold.toString());
          addLog('success', downloadRescanThreshold === 0
              ? 'Automatic library scans after downloads disabled'
              : `Library quick scan scheduled after every ${downloadRescanThreshold} completed download${downloadRescanThreshold === 1 ? '' : 's'}`);
          setDownloadRescanThresholdSaved(true);
          setTimeout(() => setDownloadRescanThresholdSaved(false), 3000);
      } catch (e) {
          addLog('error', 'Failed to save automatic library scan threshold', e);
      }
  };

  const saveDownloadPath = async (path: string) => {
      setSavingDownloadPath(true);
      setDownloadPathSaved(false);
      setDownloadPathError('');
      try {
          await api.setSetting('spotify_download_path', path);
          setSpotifyDownloadPath(path);
          addLog('success', 'Download location saved');
          setDownloadPathSaved(true);
          setTimeout(() => setDownloadPathSaved(false), 3000);
          return true;
      } catch (e) {
          setDownloadPathError(e instanceof Error ? e.message : 'Unable to save the download location.');
          addLog('error', 'Failed to save download location', e);
          return false;
      } finally {
          setSavingDownloadPath(false);
      }
  };

  const confirmResetLibrary = async () => {
      setIsResetting(true);
      try {
          await resetLibrary();
          // resetLibrary reloads the page on success; keep controls locked until then.
      } catch (e) {
          console.error("Reset failed", e);
          setIsResetting(false);
          alert("An error occurred while resetting the library.");
      }
  };

  const handleNormalizeGenres = async () => {
      setIsNormalizingGenres(true);
      setNormalizeGenresStatus('Normalizing genre capitalization...');
      try {
          const result = await api.normalizeGenres();
          setNormalizeGenresStatus(`✓ Normalized ${result.normalized} songs${result.errors > 0 ? `, ${result.errors} errors` : ''}`);
          addLog('info', `Genre normalization complete: ${result.normalized} songs normalized`);
      } catch (e) {
          console.error("Genre normalization failed", e);
          setNormalizeGenresStatus('✗ Normalization failed');
          addLog('error', 'Genre normalization failed', e);
      } finally {
          setIsNormalizingGenres(false);
      }
  };

  // Folder browser functions
  const openFolderBrowserFor = (purpose: typeof folderBrowserPurpose) => {
      setFolderBrowserPurpose(purpose);
      setShowFolderBrowser(true);
      setBrowserPath('');
      setBrowserEntries([]);
      setDownloadPathError('');
      const savedPath = purpose === 'downloads' ? spotifyDownloadPath : '';
      const homePath = navigator.platform.toLowerCase().includes('win') ? 'drives' : undefined;
      void navigateFolder(savedPath || homePath, !!savedPath);
  };

  const openFolderBrowser = () => openFolderBrowserFor('music');
  const openStemFolderBrowser = () => openFolderBrowserFor('stems');

  const closeFolderBrowser = () => {
      browserRequest.current += 1;
      setShowFolderBrowser(false);
  };

  const navigateFolder = async (path?: string, fallbackToHome = false) => {
      const request = ++browserRequest.current;
      setLoadingBrowser(true);
      setBrowserError('');
      setDownloadPathError('');
      try {
          const result = await api.browseFolder(path).catch(error => {
              if (fallbackToHome) return api.browseFolder();
              throw error;
          });
          if (request !== browserRequest.current) return;
          setBrowserPath(result.currentPath);
          setBrowserEntries(result.entries ?? []);
      } catch (e) {
          if (request !== browserRequest.current) return;
          setBrowserError(e instanceof Error ? e.message : 'Unable to open this folder.');
      } finally {
          if (request === browserRequest.current) setLoadingBrowser(false);
      }
  };

  const selectCurrentFolder = async () => {
      if (browserPath && browserPath !== 'Drives' && !loadingBrowser && !savingDownloadPath) {
          if (folderBrowserPurpose === 'music') {
              await addScanFolder(browserPath);
          } else if (folderBrowserPurpose === 'downloads') {
              if (!await saveDownloadPath(browserPath)) return;
          } else {
              const nextPaths = [...stemLibraryLocations.map(location => location.path), browserPath];
              setSavingStemLocations(true);
              setStemLibraryError('');
              try {
                  setStemLibraryLocations(await api.setStemLibraryLocations(nextPaths));
              } catch (error) {
                  console.error('Failed to save Stem Library location', error);
                  setStemLibraryError('Unable to save this Stem Library location.');
                  return;
              } finally {
                  setSavingStemLocations(false);
              }
          }
          closeFolderBrowser();
      }
  };

  const removeStemLibraryLocation = async (path: string) => {
      setSavingStemLocations(true);
      setStemLibraryError('');
      try {
          setStemLibraryLocations(await api.setStemLibraryLocations(stemLibraryLocations.filter(location => location.path !== path).map(location => location.path)));
      } catch (error) {
          console.error('Failed to remove Stem Library location', error);
          setStemLibraryError('Unable to remove this Stem Library location.');
      } finally {
          setSavingStemLocations(false);
      }
  };

  // Helper to determine if an entry is a drive letter (e.g., "C:")
  const isDriveLetter = (name: string): boolean => {
      return /^[A-Z]:$/.test(name);
  };

  const getLogColor = (level: string) => {
      switch(level) {
          case 'error': return 'text-error';
          case 'warn': return 'text-warning';
          case 'success': return 'text-success';
          default: return 'text-text-secondary';
      }
  };

  // Helper to collect all files recursively from a directory handle
  async function* getFilesRecursively(entry: FileSystemDirectoryHandle): AsyncGenerator<{ handle: FileSystemFileHandle, path: string }> {
    const queue: { handle: FileSystemDirectoryHandle, path: string }[] = [{ handle: entry, path: entry.name }];
    
    while (queue.length > 0) {
        const { handle, path } = queue.shift()!;
        
        // Iterate over the directory handle
        // @ts-ignore - The File System Access API types might not be fully available in all environments
        for await (const entry of handle.values()) {
            const newPath = `${path}/${entry.name}`;
            if (entry.kind === 'file') {
                yield { handle: entry as FileSystemFileHandle, path: newPath };
            } else if (entry.kind === 'directory') {
                queue.push({ handle: entry as FileSystemDirectoryHandle, path: newPath });
            }
        }
    }
  }

  const processBatch = async (items: any[], processFn: (item: any) => Promise<Song | null>) => {
        const CONCURRENCY = 3; 
        const BATCH_SIZE = 20;
        let pendingBatch: Song[] = [];
        let totalParsed = 0;

        for (let i = 0; i < items.length; i += CONCURRENCY) {
            setScanProgress(`Scanning ${Math.min(i + 1, items.length)} - ${Math.min(i + CONCURRENCY, items.length)} of ${items.length}...`);
            
            const batchPromises = items.slice(i, i + CONCURRENCY).map(processFn);
            
            const results = await Promise.all(batchPromises);
            results.forEach(song => {
                if (song) {
                    pendingBatch.push(song);
                    totalParsed++;
                }
            });

            if (pendingBatch.length >= BATCH_SIZE) {
                addSongs(pendingBatch);
                pendingBatch = [];
            }
            
            await new Promise(resolve => setTimeout(resolve, 10)); // Yield
        }

        if (pendingBatch.length > 0) {
            addSongs(pendingBatch);
        }
        
        return totalParsed;
  };

  const handleScanClick = async () => {
    // Check for API support and if blocked by iframe policy
    const supportsFSA = 'showDirectoryPicker' in window;
    const isIframe = window.self !== window.top;

    if (!supportsFSA || isIframe) {
        // Fallback to legacy input
        if (fileInputRef.current) {
            fileInputRef.current.click();
        } else {
            alert("File import not supported in this browser.");
        }
        return;
    }

    try {
        // Cast window to any to access the experimental API
        const dirHandle = await (window as any).showDirectoryPicker({ id: 'music-lib', mode: 'read' });
        
        setScanning(true);
        setScanProgress('Reading directory structure...');

        const audioHandles: { handle: FileSystemFileHandle, path: string }[] = [];
        const imageFiles = new Map<string, File[]>();

        // 1. First Pass: Collect Handles
        for await (const { handle, path } of getFilesRecursively(dirHandle)) {
            const lowerName = handle.name.toLowerCase();
            if (isBrowserImportSupportedFile(lowerName)) {
                audioHandles.push({ handle, path });
            } else if (lowerName.endsWith('.jpg') || lowerName.endsWith('.jpeg') || lowerName.endsWith('.png')) {
                const file = await handle.getFile();
                const pathParts = path.split('/');
                pathParts.pop(); // remove filename
                const folderPath = pathParts.join('/');
                
                if (!imageFiles.has(folderPath)) {
                    imageFiles.set(folderPath, []);
                }
                imageFiles.get(folderPath)!.push(file);
            }
        }

        if (audioHandles.length === 0) {
            setScanning(false);
            alert("No supported audio files found.");
            return;
        }

        // 2. Process Files
        const total = await processBatch(audioHandles, async ({ handle, path }) => {
            try {
                const file = await handle.getFile();
                const song = await parseSong(file, imageFiles);
                song.fileHandle = handle;
                song.path = path;
                return song;
            } catch (e) {
                console.error(`Failed to parse ${handle.name}`, e);
                return null;
            }
        });

        setScanning(false);
        setScanProgress('');
        alert(`Import complete! Added ${total} songs.`);

    } catch (err: any) {
        setScanning(false);
        if (err.name !== 'AbortError') {
            console.error(err);
            // Fallback for security errors
            if (err.name === 'SecurityError' || err.message?.includes('frame')) {
                alert("Browser restricted file access. Using standard upload instead.");
                fileInputRef.current?.click();
            } else {
                alert("Failed to scan directory. See console.");
            }
        }
    }
  };

  const handleLegacyImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = e.target.files;
      if (!files || files.length === 0) return;

      setScanning(true);
      setScanProgress('Analyzing files...');

      const audioFiles: File[] = [];
      const imageFiles = new Map<string, File[]>();

      // Pre-process to sort images and audio
      for (let i = 0; i < files.length; i++) {
          const file = files[i];
          const lowerName = file.name.toLowerCase();
          
          if (isBrowserImportSupportedFile(lowerName)) {
              audioFiles.push(file);
          } else if (lowerName.endsWith('.jpg') || lowerName.endsWith('.jpeg') || lowerName.endsWith('.png')) {
              const path = file.webkitRelativePath || '';
              const parts = path.split('/');
              parts.pop();
              const folderPath = parts.join('/');
              if (!imageFiles.has(folderPath)) imageFiles.set(folderPath, []);
              imageFiles.get(folderPath)!.push(file);
          }
      }

      if (audioFiles.length === 0) {
          setScanning(false);
          alert("No audio files found in selection.");
          return;
      }

      const total = await processBatch(audioFiles, async (file) => {
           try {
               // Legacy import cannot persist fileHandle
               const song = await parseSong(file, imageFiles);
               return song;
           } catch (e) {
               return null;
           }
      });

      setScanning(false);
      setScanProgress('');
      alert(`Import complete! Added ${total} songs.`);
      
      // Reset input
      if (fileInputRef.current) fileInputRef.current.value = '';
  };

    return (
        <Page className="max-w-[1400px] w-full mx-auto px-4 sm:px-6 lg:px-8">
            <h1 className="text-display mb-4 sm:mb-6">Settings</h1>

      {/* Settings search */}
      <div className="mb-4 max-w-xl">
        <TextInput
          aria-label="Search settings"
          placeholder="Search settings…"
          value={settingsSearchQuery}
          onChange={event => setSettingsSearchQuery(event.target.value)}
          leftIcon={<Search size={16} aria-hidden="true" />}
        />
        {settingsSearchQuery.trim().length > 0 && (
          <div className="mt-2 rounded-xl border border-surface-border bg-surface-2 p-1.5 shadow-lg" role="region" aria-label="Matching settings sections">
            {settingsSearchMatches.length > 0 ? (
              <div className="space-y-0.5">
                {settingsSearchMatches.map(entry => (
                  <button
                    key={entry.tab}
                    type="button"
                    onClick={() => {
                      setActiveTab(entry.tab);
                      setSettingsSearchQuery('');
                      window.requestAnimationFrame(() => settingsTabRefs.current[entry.tab]?.focus());
                    }}
                    className="flex w-full flex-col items-start rounded-lg px-3 py-2 text-left hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                  >
                    <span className="text-sm font-semibold text-text-main">{entry.label}</span>
                    <span className="text-xs text-text-secondary">{entry.description}</span>
                  </button>
                ))}
              </div>
            ) : (
              <p className="px-3 py-2 text-sm text-text-secondary">No matching settings sections.</p>
            )}
          </div>
        )}
      </div>

      {/* Hidden Fallback Input */}
      <input 
          type="file" 
          ref={fileInputRef} 
          onChange={handleLegacyImport} 
          className="hidden" 
          // @ts-ignore
          webkitdirectory="" 
          directory="" 
          multiple 
      />

      {/* Category Tabs Header */}
      <div role="tablist" aria-label="Settings sections" className="flex flex-wrap items-center gap-1.5 mb-8 pb-4 border-b border-surface-border">
        <button
          id="settings-tab-library"
          ref={el => { settingsTabRefs.current['library'] = el; }}
          type="button"
          role="tab"
          aria-selected={activeTab === 'library'}
          aria-controls="settings-panel"
          tabIndex={activeTab === 'library' ? 0 : -1}
          onClick={() => setActiveTab('library')}
          onKeyDown={event => handleSettingsTabKeyDown(event, 'library')}
          className={`shrink-0 flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-semibold transition-colors whitespace-nowrap ${
            activeTab === 'library'
              ? 'bg-text-main text-surface-0 font-bold'
              : 'bg-surface-2 text-text-secondary hover:text-text-main hover:bg-surface-hover'
          }`}
        >
          <FolderOpen size={15} aria-hidden="true" />
          Library Sources
        </button>

        <button
          id="settings-tab-health"
          ref={el => { settingsTabRefs.current['health'] = el; }}
          type="button"
          role="tab"
          aria-selected={activeTab === 'health'}
          aria-controls="settings-panel"
          tabIndex={activeTab === 'health' ? 0 : -1}
          onClick={() => setActiveTab('health')}
          onKeyDown={event => handleSettingsTabKeyDown(event, 'health')}
          className={`shrink-0 flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-semibold transition-colors whitespace-nowrap ${
            activeTab === 'health'
              ? 'bg-text-main text-surface-0 font-bold'
              : 'bg-surface-2 text-text-secondary hover:text-text-main hover:bg-surface-hover'
          }`}
        >
          <ShieldCheck size={15} aria-hidden="true" />
          Library Operations
        </button>

        <button
          id="settings-tab-audio"
          ref={el => { settingsTabRefs.current['audio'] = el; }}
          type="button"
          role="tab"
          aria-selected={activeTab === 'audio'}
          aria-controls="settings-panel"
          tabIndex={activeTab === 'audio' ? 0 : -1}
          onClick={() => setActiveTab('audio')}
          onKeyDown={event => handleSettingsTabKeyDown(event, 'audio')}
          className={`shrink-0 flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-semibold transition-colors whitespace-nowrap ${
            activeTab === 'audio'
              ? 'bg-text-main text-surface-0 font-bold'
              : 'bg-surface-2 text-text-secondary hover:text-text-main hover:bg-surface-hover'
          }`}
        >
          <Volume2 size={15} aria-hidden="true" />
          Playback & Audio
        </button>

        <button
          id="settings-tab-integrations"
          ref={el => { settingsTabRefs.current['integrations'] = el; }}
          type="button"
          role="tab"
          aria-selected={activeTab === 'integrations'}
          aria-controls="settings-panel"
          tabIndex={activeTab === 'integrations' ? 0 : -1}
          onClick={() => setActiveTab('integrations')}
          onKeyDown={event => handleSettingsTabKeyDown(event, 'integrations')}
          className={`shrink-0 flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-semibold transition-colors whitespace-nowrap ${
            activeTab === 'integrations'
              ? 'bg-text-main text-surface-0 font-bold'
              : 'bg-surface-2 text-text-secondary hover:text-text-main hover:bg-surface-hover'
          }`}
        >
          <Wifi size={15} aria-hidden="true" />
          Integrations & Spotify
        </button>

        <button
          id="settings-tab-ai"
          ref={el => { settingsTabRefs.current['ai'] = el; }}
          type="button"
          role="tab"
          aria-selected={activeTab === 'ai'}
          aria-controls="settings-panel"
          tabIndex={activeTab === 'ai' ? 0 : -1}
          onClick={() => setActiveTab('ai')}
          onKeyDown={event => handleSettingsTabKeyDown(event, 'ai')}
          className={`shrink-0 flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-semibold transition-colors whitespace-nowrap ${
            activeTab === 'ai'
              ? 'bg-text-main text-surface-0 font-bold'
              : 'bg-surface-2 text-text-secondary hover:text-text-main hover:bg-surface-hover'
          }`}
        >
          <Sparkles size={15} aria-hidden="true" />
          AI & Enrichment
        </button>

        <button
          id="settings-tab-appearance"
          ref={el => { settingsTabRefs.current['appearance'] = el; }}
          type="button"
          role="tab"
          aria-selected={activeTab === 'appearance'}
          aria-controls="settings-panel"
          tabIndex={activeTab === 'appearance' ? 0 : -1}
          onClick={() => setActiveTab('appearance')}
          onKeyDown={event => handleSettingsTabKeyDown(event, 'appearance')}
          className={`shrink-0 flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-semibold transition-colors whitespace-nowrap ${
            activeTab === 'appearance'
              ? 'bg-text-main text-surface-0 font-bold'
              : 'bg-surface-2 text-text-secondary hover:text-text-main hover:bg-surface-hover'
          }`}
        >
          <SlidersHorizontal size={15} aria-hidden="true" />
          Appearance & Now Playing
        </button>

        <button
          id="settings-tab-navigation"
          ref={el => { settingsTabRefs.current['navigation'] = el; }}
          type="button"
          role="tab"
          aria-selected={activeTab === 'navigation'}
          aria-controls="settings-panel"
          tabIndex={activeTab === 'navigation' ? 0 : -1}
          onClick={() => setActiveTab('navigation')}
          onKeyDown={event => handleSettingsTabKeyDown(event, 'navigation')}
          className={`shrink-0 flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-semibold transition-colors whitespace-nowrap ${
            activeTab === 'navigation'
              ? 'bg-text-main text-surface-0 font-bold'
              : 'bg-surface-2 text-text-secondary hover:text-text-main hover:bg-surface-hover'
          }`}
        >
          <ListTree size={15} aria-hidden="true" />
          Navigation
        </button>

        <button
          id="settings-tab-system"
          ref={el => { settingsTabRefs.current['system'] = el; }}
          type="button"
          role="tab"
          aria-selected={activeTab === 'system'}
          aria-controls="settings-panel"
          tabIndex={activeTab === 'system' ? 0 : -1}
          onClick={() => setActiveTab('system')}
          onKeyDown={event => handleSettingsTabKeyDown(event, 'system')}
          className={`shrink-0 flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-semibold transition-colors whitespace-nowrap ${
            activeTab === 'system'
              ? 'bg-text-main text-surface-0 font-bold'
              : 'bg-surface-2 text-text-secondary hover:text-text-main hover:bg-surface-hover'
          }`}
        >
          <Terminal size={15} aria-hidden="true" />
          System & Logs
        </button>
      </div>

      <div
        role="tabpanel"
        id="settings-panel"
        aria-labelledby={`settings-tab-${activeTab}`}
        tabIndex={0}
        className="focus-visible:outline-none"
      >
      {/* TAB: LIBRARY SOURCES */}
      {activeTab === 'library' && (
        <div className="space-y-6 animate-in fade-in duration-200">
          {/* Library Management */}
          <section className="bg-surface-2 rounded-xl p-6 border border-surface-3">
            <div className="flex items-center gap-3 mb-6 text-brand flex-wrap">
                <FolderOpen size={20} aria-hidden="true" />
                <h2 className="text-lg font-bold text-text-main">Library Folders & Scanning</h2>
                {backendAvailable ? (
                    <span className="flex items-center gap-1 text-xs bg-success/20 text-success px-2 py-1 rounded-full">
                        <Server size={12} /> Backend Connected
                    </span>
                ) : (
                    <span className="flex items-center gap-1 text-xs bg-warning/20 text-warning px-2 py-1 rounded-full">
                        <MonitorOff size={12} /> Browser Mode
                    </span>
                )}
            </div>
            
            {/* Backend Mode - Folder Management */}
            {backendAvailable && (
                <div className="mb-6">
                    <h3 className="text-base font-semibold text-text-main mb-3">Music Folders</h3>
                    <p className="text-sm text-text-secondary mb-4">
                        Add folders containing your music files. The backend will scan these folders for audio files.
                    </p>
                    
                    {/* List of scan folders */}
                    <div className="space-y-2 mb-4">
                        {scanFolders.length === 0 ? (
                            <div className="text-text-subtle text-sm italic p-4 bg-surface-1 rounded-lg text-center">
                                No folders added yet. Add a folder to start scanning.
                            </div>
                        ) : (
                            scanFolders.map(folder => (
                                <div key={folder.id} className="flex items-center justify-between gap-3 bg-surface-1 p-3 rounded-lg border border-surface-border">
                                    <div className="flex-1 min-w-0">
                                        <div className="font-mono text-sm text-text-main truncate">{folder.path}</div>
                                        <div className="text-xs text-text-subtle">
                                            {folder.songCount} songs • Last scan: {folder.lastScan ? new Date(folder.lastScan).toLocaleDateString() : 'Never'}
                                        </div>
                                    </div>
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        onClick={() => removeScanFolder(folder.id)}
                                        className="text-text-subtle hover:text-error"
                                        title="Remove folder"
                                        aria-label="Remove folder"
                                    >
                                        <X size={18} aria-hidden="true" />
                                    </Button>
                                </div>
                            ))
                        )}
                    </div>
                    
                    {/* Add folder & Scan buttons */}
                    <div className="flex items-center gap-2 flex-wrap">
                        <Button
                            variant="secondary"
                            size="sm"
                            onClick={openFolderBrowser}
                            leftIcon={<Plus size={16} aria-hidden="true" />}
                        >
                            Add Folder
                        </Button>
                        <Button
                            variant="secondary"
                            size="sm"
                            onClick={startQuickScan}
                            disabled={isScanning || scanFolders.length === 0}
                            leftIcon={isScanning ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <Zap size={16} aria-hidden="true" />}
                            title="Fast scan using signatures - detects new/changed/deleted files only"
                        >
                            Quick Scan
                        </Button>
                        <Button
                            variant="primary"
                            size="sm"
                            accent="brand"
                            onClick={startBackendScan}
                            disabled={isScanning || scanFolders.length === 0}
                            leftIcon={isScanning ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <RefreshCw size={16} aria-hidden="true" />}
                            title="Performs a complete rescan of all configured folders"
                        >
                            {isScanning ? 'Rescanning...' : 'Full Rescan'}
                        </Button>
                    </div>
                    {isScanning && <div className="text-sm text-brand font-mono mt-2">{scanProgress}</div>}
                    <LibraryMonitoringPanel />
                </div>
            )}

            {/* Browser Mode - File Picker */}
            {!backendAvailable && (
                <div className="flex flex-col gap-4">
                    <p className="text-sm text-text-secondary">
                        Import music from your local folders. Supported formats: MP3, OGG, FLAC, M4A.
                    </p>
                    
                    <div className="flex items-center gap-4 flex-wrap">
                        <Button
                            variant="secondary"
                            size="md"
                            onClick={handleScanClick}
                            disabled={isScanning}
                            leftIcon={isScanning ? <Loader2 size={18} className="animate-spin" aria-hidden="true" /> : <FolderOpen size={18} aria-hidden="true" />}
                        >
                            {isScanning ? 'Scanning...' : 'Scan Local Directory'}
                        </Button>
                        {isScanning && <span className="text-sm text-brand font-mono">{scanProgress}</span>}
                    </div>
                    
                    <div className="text-xs text-text-subtle mt-2">
                        Uses File System Access API where available. Fallback to standard upload in restricted environments.
                    </div>
                </div>
            )}

            {backendAvailable && (
                <div className="mt-8 border-t border-surface-border pt-6" aria-label="Stem Library settings">
                    <div className="flex items-center gap-2 mb-2 text-text-main">
                        <Layers size={18} className="text-brand" aria-hidden="true" />
                        <h3 className="text-base font-semibold">Stem Libraries</h3>
                    </div>
                    <p className="text-sm text-text-secondary mb-4">
                        Choose separate roots for stem packages. You can organize them in Artist/Album subfolders; each named <code>.viibstems</code> folder is treated as one package. Adjacent packages beside a matching music file are also checked. Scanning validates packages for tracks already in your music library and never adds stem audio as songs. If a previous scan added package audio to Music Folders, run Full Rescan once to remove those old catalog entries.
                    </p>
                    <div className="space-y-2 mb-4">
                        {stemLibraryLocations.length === 0 ? (
                            <div className="text-text-subtle text-sm italic p-4 bg-surface-1 rounded-lg text-center">No Stem Libraries added yet.</div>
                        ) : stemLibraryLocations.map(location => (
                            <div key={location.id} className="flex items-center justify-between gap-3 bg-surface-1 p-3 rounded-lg border border-surface-border">
                                <div className="min-w-0 flex-1 break-all font-mono text-sm text-text-main" title={location.path}>{location.path || 'Path unavailable'}</div>
                                <Button variant="ghost" size="icon" onClick={() => void removeStemLibraryLocation(location.path)} disabled={savingStemLocations} className="text-text-subtle hover:text-error" title="Remove Stem Library" aria-label={`Remove Stem Library ${location.path}`}>
                                    <X size={18} aria-hidden="true" />
                                </Button>
                            </div>
                        ))}
                    </div>
                    <div className="flex items-center gap-2 flex-wrap">
                        <Button variant="secondary" size="sm" onClick={openStemFolderBrowser} disabled={savingStemLocations} leftIcon={<Plus size={16} aria-hidden="true" />}>Add Stem Library</Button>
                        <Button variant="primary" size="sm" accent="brand" onClick={() => void stemScan.start()} disabled={savingStemLocations || stemScan.starting || (stemScan.active && !stemScan.canPromote)} leftIcon={stemScan.starting || (stemScanJob?.status === 'running' && !stemScan.progressError) ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <RefreshCw size={16} aria-hidden="true" />}>{stemScan.starting ? 'Starting scan…' : stemScan.canPromote ? 'Run scan now' : 'Scan Stem Libraries'}</Button>
                        {stemScan.active && <Button variant="secondary" size="sm" onClick={() => void stemScan.cancel()} disabled={stemScan.canceling || stemScanJob?.status === 'canceling'}>Cancel scan</Button>}
                    </div>
                    {stemLibraryError && <p role="alert" className="text-sm text-error mt-3">{stemLibraryError}</p>}
                    {(stemScan.error || stemScan.progressError) && <p role="alert" className="text-sm text-error mt-3">{stemScan.error || stemScan.progressError}</p>}
                    <p className="text-xs text-text-subtle mt-3">Stems are checked in the background at startup. New packages are found and deleted packages are removed automatically.</p>
                    {stemScanJob && <p role="status" className="text-sm text-brand font-mono mt-3">{stemScanJob.status === 'paused' ? 'Stem Library scan paused in the background queue.' : stemScanJob.errorMessage || stemScanJob.message || stemScanJob.status}{stemScanJob.progressTotal > 0 ? ` (${stemScanJob.progressCurrent}/${stemScanJob.progressTotal})` : ''}</p>}
                </div>
            )}
          </section>

          {/* Plex Media Server */}
          <PlexMusicSourceSettings />

          {/* Library Maintenance */}
          <section className="bg-surface-2 rounded-xl p-6 border border-surface-3">
            <div className="flex items-center gap-3 mb-4 text-brand">
                <Wrench size={20} aria-hidden="true" />
                <h2 className="text-lg font-bold text-text-main">Library Maintenance</h2>
            </div>
            {/* Genre Normalization */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-surface-1 p-4 rounded-xl border border-surface-highlight">
                <div>
                    <h3 className="text-base font-semibold text-text-main mb-1">Genre Normalization</h3>
                    <p className="text-xs text-text-subtle">
                        {normalizeGenresStatus || 'Fix inconsistent genre capitalization (e.g., "acid jazz" → "Acid Jazz").'}
                    </p>
                </div>
                <Button
                    variant="secondary"
                    size="sm"
                    onClick={handleNormalizeGenres}
                    disabled={isNormalizingGenres}
                    leftIcon={isNormalizingGenres ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : <SlidersHorizontal size={15} aria-hidden="true" />}
                    className="self-start sm:self-auto"
                >
                    {isNormalizingGenres ? 'Normalizing...' : 'Normalize Genres'}
                </Button>
            </div>
          </section>

          {/* Danger Zone */}
          <section className="rounded-xl border border-error/30 bg-error/5 p-6">
            <div className="flex items-center gap-2 mb-3">
              <AlertTriangle size={18} className="text-error flex-shrink-0" aria-hidden="true" />
              <h2 className="text-sm font-bold text-error uppercase tracking-wider">Danger Zone</h2>
            </div>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                  <h3 className="text-base font-semibold text-text-main mb-1">Database &amp; Cache</h3>
                  <p className="text-xs text-text-subtle">Clear local database to resolve indexing issues or reset app state.</p>
              </div>
              <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setShowResetConfirm(true)}
                  leftIcon={<Trash2 size={15} aria-hidden="true" />}
                  className="self-start sm:self-auto hover:bg-error/20 hover:text-error hover:border-error/50"
              >
                  Reset Library
              </Button>
            </div>
          </section>
        </div>
      )}

      {/* TAB: LIBRARY OPERATIONS */}
      {activeTab === 'health' && (
        <div className="space-y-6 animate-in fade-in duration-200">
          <section className="bg-surface-2 rounded-xl p-6 border border-surface-3">
            <div className="flex items-center gap-3 mb-6 text-brand">
              <ShieldCheck size={20} aria-hidden="true" />
              <h2 className="text-lg font-bold text-text-main">Library Operations</h2>
            </div>
            <div className="space-y-6">
              <LibraryOperationsPanel />

              <section className="rounded-xl border border-surface-highlight bg-surface-1 p-5">
                <div className="mb-2 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <Sparkles className="text-brand" size={18} aria-hidden="true" />
                    <h3 className="text-base font-semibold text-text-main">Metadata &amp; Enrichment Operations</h3>
                  </div>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => setActiveTab('ai')}
                    leftIcon={<Sparkles size={14} aria-hidden="true" />}
                    className="self-start sm:self-auto"
                  >
                    Configure AI &amp; Enrichment
                  </Button>
                </div>
                <p className="mb-4 text-sm text-text-secondary">
                  Run library-changing enrichment and year maintenance here. Configure AI providers and enrichment sources in AI &amp; Enrichment.
                </p>
                <div className="space-y-4">
                  {/* Unified AI Enrichment */}
                  <div className="bg-surface-2 rounded-xl p-4 border-2 border-brand">
                    <div className="flex items-center gap-2 mb-2">
                      <span className="px-2 py-0.5 text-xs font-bold bg-brand text-black rounded">RECOMMENDED</span>
                      <h4 className="text-sm font-semibold text-text-main">Unified AI Enrichment</h4>
                    </div>
                    <p className="text-text-subtle text-sm mb-4">
                      Enrich your entire library with genres, mood, energy, tempo, BPM, and original year detection
                      in a <strong>single efficient operation</strong>.
                    </p>

                    <div className="flex flex-col gap-4">
                      <div className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          id="force-unified"
                          checked={forceUnified}
                          onChange={(e) => setForceUnified(e.target.checked)}
                          disabled={isUnifiedEnriching}
                          className="rounded border-surface-border bg-surface-3 text-brand focus:ring-brand"
                        />
                        <label htmlFor="force-unified" className="text-sm text-text-main cursor-pointer select-none">
                          Force re-analyze all songs (overwrites existing metadata)
                        </label>
                      </div>

                      <Button
                        size="md"
                        onClick={async () => {
                          const hasLLMAccess = llmProvider && (llmProvider === 'ollama' ? llmBaseURL : llmApiKey);
                          if (!hasLLMAccess) {
                            alert("Please configure an AI Provider & Model in the AI & Enrichment tab first.");
                            return;
                          }

                          setIsUnifiedEnriching(true);
                          setUnifiedStatus('Connecting to unified enrichment service...');
                          setUnifiedProgress(null);
                          setEnrichmentStatus({
                            isEnriching: true,
                            totalSongs: 0,
                            processedSongs: 0,
                            currentBatch: 0,
                            totalBatches: 0,
                            message: 'Connecting to AI enrichment service…',
                          });

                          try {
                            activeEnrichmentStreamRef.current?.close();
                            const stream = await api.enrichAllMetadataStream(forceUnified, (progress) => {
                              if (!settingsMountedRef.current) return;
                            setUnifiedStatus(progress.message);
                            updateGlobalEnrichmentStatus(progress, 'AI metadata enrichment is running');

                            if (progress.status === 'started' || progress.status === 'processing' || progress.status === 'batch_complete') {
                              setUnifiedProgress({
                                processedSongs: progress.processedSongs,
                                totalSongs: progress.totalSongs,
                                currentBatch: progress.currentBatch,
                                totalBatches: progress.totalBatches,
                              });
                            }

                            if (progress.status === 'complete') {
                              setIsUnifiedEnriching(false);
                              void refreshLibrary();
                              window.dispatchEvent(new CustomEvent('enrichment_complete', { detail: progress }));
                              setTimeout(() => setUnifiedProgress(null), 5000);
                            }

                            if (progress.status === 'batch_complete') {
                              void refreshLibrary();
                            }

                            if (progress.status === 'error') {
                              setIsUnifiedEnriching(false);
                              setUnifiedProgress(null);
                              setUnifiedStatus(`Error: ${progress.error || progress.message}`);
                            }
                            });
                            if (!settingsMountedRef.current) {
                              stream.close();
                              return;
                            }
                            activeEnrichmentStreamRef.current = stream;
                          } catch (error) {
                            console.error('Failed to open metadata enrichment stream:', error);
                            setIsUnifiedEnriching(false);
                            setUnifiedProgress(null);
                            setUnifiedStatus('Error: Unable to connect to the AI enrichment service');
                          }
                        }}
                        disabled={isUnifiedEnriching || !(llmProvider && (llmProvider === 'ollama' ? llmBaseURL : llmApiKey))}
                        variant={isUnifiedEnriching || !(llmProvider && (llmProvider === 'ollama' ? llmBaseURL : llmApiKey)) ? 'secondary' : 'primary'}
                        accent="brand"
                        leftIcon={isUnifiedEnriching ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <Sparkles size={16} aria-hidden="true" />}
                        className="self-start"
                      >
                        {isUnifiedEnriching ? 'Enriching Library...' : 'Enrich All Metadata'}
                      </Button>

                      {unifiedProgress && unifiedProgress.totalSongs > 0 && (
                        <div className="w-full">
                          <div className="flex justify-between text-xs text-text-subtle mb-1">
                            <span>Batch {unifiedProgress.currentBatch} of {unifiedProgress.totalBatches}</span>
                            <span>{unifiedProgress.processedSongs} / {unifiedProgress.totalSongs} songs</span>
                          </div>
                          <div className="w-full bg-surface-3 rounded-full h-2.5 overflow-hidden">
                            <div
                              className="bg-brand h-full rounded-full transition-all duration-300 ease-out"
                              style={{
                                width: `${Math.round((unifiedProgress.processedSongs / unifiedProgress.totalSongs) * 100)}%`
                              }}
                            />
                          </div>
                        </div>
                      )}

                      {unifiedStatus && (
                        <div className={`text-sm mt-2 ${
                          unifiedStatus.startsWith('Error') ? 'text-error' :
                          unifiedStatus.includes('complete') || unifiedStatus.startsWith('Success') ? 'text-success' :
                          'text-text-subtle'
                        }`}>
                          {unifiedStatus}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Year Backfill & Remaster Detection */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="bg-surface-2 rounded-xl p-4 border border-surface-border">
                      <h4 className="text-sm font-semibold text-text-main mb-1">Year Data Backfill</h4>
                      <p className="text-text-subtle text-xs mb-3">
                        Populate missing song year values from album metadata release dates.
                      </p>
                      <Button
                        size="sm"
                        onClick={async () => {
                          setYearBackfillStatus('Backfilling years...');
                          try {
                            const result = await api.backfillSongYears();
                            setYearBackfillStatus(`Success: ${result.message}`);
                          } catch (err: unknown) {
                            setYearBackfillStatus(`Error: ${err instanceof Error ? err.message : 'Failed to backfill years'}`);
                          }
                        }}
                        variant="primary"
                        accent="brand"
                        leftIcon={<Calendar size={14} aria-hidden="true" />}
                        className="self-start"
                      >
                        Backfill Song Years
                      </Button>
                      {yearBackfillStatus && (
                        <div className={`text-xs mt-2 ${yearBackfillStatus.startsWith('Error') ? 'text-error' : 'text-success'}`}>
                          {yearBackfillStatus}
                        </div>
                      )}
                    </div>

                    <div className="bg-surface-2 rounded-xl p-4 border border-surface-border">
                      <h4 className="text-sm font-semibold text-text-main mb-1">Original Year Detection</h4>
                      <p className="text-text-subtle text-xs mb-3">
                        Detect songs with remaster dates vs original release years.
                      </p>
                      <div className="flex gap-2">
                        <Button
                          size="sm"
                          onClick={async () => {
                            setRemasterStatus('Detecting remasters...');
                            try {
                              const result = await api.detectRemasters();
                              setRemasterStatus(`Success: ${result.message}`);
                            } catch (err: unknown) {
                              setRemasterStatus(`Error: ${err instanceof Error ? err.message : 'Failed to detect remasters'}`);
                            }
                          }}
                          variant="primary"
                          accent="brand"
                          leftIcon={<Search size={14} aria-hidden="true" />}
                        >
                          Detect Remasters
                        </Button>
                      </div>
                      {remasterStatus && (
                        <div className={`text-xs mt-2 ${remasterStatus.startsWith('Error') ? 'text-error' : 'text-success'}`}>
                          {remasterStatus}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </section>
            </div>
          </section>
        </div>
      )}

      {/* TAB: PLAYBACK & AUDIO */}
      {(activeTab === 'audio' || activeTab === 'appearance') && (
        <div className="space-y-6 animate-in fade-in duration-200">
          <section className="bg-surface-2 rounded-xl p-6 border border-surface-3">
            <div className="flex items-center gap-3 mb-6 text-brand">
                <Volume2 size={20} />
                <h2 className="text-lg font-bold text-text-main">{activeTab === 'appearance' ? 'Now Playing Visuals' : 'Playback & Audio'}</h2>
            </div>

            <div className="space-y-6">
              {activeTab === 'audio' && (
                <>
                {/* Equalizer */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-surface-hover">
                    <div className="flex items-center gap-4 min-w-0">
                        <div className="p-2 bg-surface-hover rounded-lg text-text-main shrink-0">
                            <SlidersHorizontal size={20} aria-hidden="true" />
                        </div>
                        <div className="min-w-0">
                            <h3 className="text-base font-semibold text-text-main">Equalizer</h3>
                            <p className="text-sm text-text-subtle">Adjust frequency levels or choose a preset</p>
                        </div>
                    </div>
                    <div className="flex items-center gap-3 self-end sm:self-auto">
                        <Button
                            variant="ghost"
                            size="sm"
                            onClick={toggleEqPanel}
                            className="text-brand"
                        >
                            Open Panel
                        </Button>
                        <ToggleSwitch
                            checked={audioSettings.eqEnabled}
                            onChange={setEqEnabled}
                            aria-label="Enable Equalizer"
                        />
                    </div>
                </div>
                </>
              )}

              {activeTab === 'appearance' && (
                <>
                {/* Visualizer Mode */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-surface-hover">
                     <div className="flex items-center gap-4 min-w-0">
                        <div className="p-2 bg-surface-hover rounded-lg text-text-main shrink-0">
                            <Activity size={20} aria-hidden="true" />
                        </div>
                        <div className="min-w-0">
                            <h3 className="text-base font-semibold text-text-main">Visualizer Style</h3>
                            <p className="text-sm text-text-subtle">Choose appearance for Now Playing screen</p>
                        </div>
                    </div>
                    <select 
                        aria-label="Visualizer Style"
                        value={audioSettings.visualizerMode}
                        onChange={(e) => setVisualizerMode(e.target.value as VisualizerMode)}
                        className="w-full sm:w-auto max-w-full bg-surface-1 border border-surface-border rounded px-3 py-2 text-sm text-text-main focus:border-brand outline-none"
                    >
                        <option value="OFF">Disabled</option>
                        <option value="WAVE">Waveform</option>
                        <option value="SPECTRUM">Spectrum Bars</option>
                        <option value="FLAME_SPECTRUM">Flame Spectrum Crown</option>
                        <option value="STARDUST_HALO">Stardust Pulse Halo</option>
                        <option value="AURORA_RIBBON">Aurora Ribbon</option>
                        <option value="ELECTRIC_ARC">Electric Arc Wireframe</option>
                        <option value="GRASS_OSCILLOSCOPE">Growing Grass Oscilloscope</option>
                        <option value="FIREFLY_FIELD">Holiday Firefly Field</option>
                        <option value="TUNNEL_WAVEFORM">3D Tunnel Waveform</option>
                        <option value="WIND_FIELD">Soft Wind Field</option>
                        <option value="MILKDROP">Milkdrop (WebGL)</option>
                    </select>
                </div>

                {/* Milkdrop Settings - Only show when Milkdrop is selected */}
                {audioSettings.visualizerMode === 'MILKDROP' && (
                    <div className="pl-4 ml-2 sm:ml-4 border-l-2 border-surface-hover space-y-4">
                        {/* Current Preset Display */}
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                            <div className="min-w-0">
                                <h3 className="text-base font-semibold text-text-main">Current Preset</h3>
                                <p className="text-sm text-text-subtle truncate">
                                    {milkdropSettings.currentPreset 
                                        ? milkdropSettings.currentPreset.replace(/_/g, ' ').replace(/\.milk$/i, '')
                                        : 'Random (auto-selected)'
                                    }
                                </p>
                            </div>
                            <span className="text-xs text-text-subtle shrink-0">
                                {milkdropPresetKeys.length} presets available
                            </span>
                        </div>

                        {/* Auto-Cycle Toggle */}
                        <div className="flex items-center justify-between gap-3">
                            <div>
                                <h3 className="text-base font-semibold text-text-main">Auto-Cycle Presets</h3>
                                <p className="text-sm text-text-subtle">Automatically switch presets over time</p>
                            </div>
                            <ToggleSwitch
                                checked={milkdropSettings.presetCycleEnabled}
                                onChange={(checked) => setMilkdropSettings({ presetCycleEnabled: checked })}
                                aria-label="Auto-Cycle Presets"
                            />
                        </div>

                        {/* Cycle Interval */}
                        {milkdropSettings.presetCycleEnabled && (
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                                <div>
                                    <h3 className="text-base font-semibold text-text-main">Cycle Interval</h3>
                                    <p className="text-sm text-text-subtle">Seconds between preset changes</p>
                                </div>
                                <select
                                    aria-label="Cycle Interval"
                                    value={milkdropSettings.presetCycleInterval}
                                    onChange={(e) => setMilkdropSettings({ presetCycleInterval: parseInt(e.target.value) })}
                                    className="w-full sm:w-auto max-w-full bg-surface-1 border border-surface-border rounded px-3 py-2 text-sm text-text-main focus:border-brand outline-none"
                                >
                                    <option value={15}>15 seconds</option>
                                    <option value={30}>30 seconds</option>
                                    <option value={45}>45 seconds</option>
                                    <option value={60}>1 minute</option>
                                    <option value={90}>90 seconds</option>
                                    <option value={120}>2 minutes</option>
                                </select>
                            </div>
                        )}

                        {/* Blend Duration */}
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                            <div>
                                <h3 className="text-base font-semibold text-text-main">Blend Duration</h3>
                                <p className="text-sm text-text-subtle">Transition time between presets</p>
                            </div>
                            <select
                                aria-label="Blend Duration"
                                value={milkdropSettings.blendDuration}
                                onChange={(e) => setMilkdropSettings({ blendDuration: parseFloat(e.target.value) })}
                                className="w-full sm:w-auto max-w-full bg-surface-1 border border-surface-border rounded px-3 py-2 text-sm text-text-main focus:border-brand outline-none"
                            >
                                <option value={0}>Instant</option>
                                <option value={1}>1 second</option>
                                <option value={2}>2 seconds</option>
                                <option value={2.7}>2.7s (classic)</option>
                                <option value={4}>4 seconds</option>
                                <option value={5}>5 seconds</option>
                            </select>
                        </div>

                        {/* Quality Setting */}
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                            <div>
                                <h3 className="text-base font-semibold text-text-main">Quality</h3>
                                <p className="text-sm text-text-subtle">Rendering resolution (higher = more GPU usage)</p>
                            </div>
                            <select
                                aria-label="Quality"
                                value={milkdropSettings.quality}
                                onChange={(e) => setMilkdropSettings({ quality: e.target.value as 'low' | 'medium' | 'high' })}
                                className="w-full sm:w-auto max-w-full bg-surface-1 border border-surface-border rounded px-3 py-2 text-sm text-text-main focus:border-brand outline-none"
                            >
                                <option value="low">Low (640×480)</option>
                                <option value="medium">Medium (720p)</option>
                                <option value="high">High (1080p)</option>
                            </select>
                        </div>

                        {/* Favorites Count */}
                        {milkdropSettings.favoritePresets.length > 0 && (
                            <div className="text-xs text-text-subtle">
                                ★ {milkdropSettings.favoritePresets.length} favorite preset{milkdropSettings.favoritePresets.length !== 1 ? 's' : ''}
                            </div>
                        )}
                    </div>
                )}

                <div className="flex items-center justify-between gap-4">
                    <label htmlFor="settings-low-power-visuals" className="cursor-pointer">
                        <span className="block font-medium text-text-main">Low-power visuals</span>
                        <span className="block text-sm text-text-subtle">Use a lightweight visualizer and a static background.</span>
                    </label>
                    <ToggleSwitch
                        id="settings-low-power-visuals"
                        checked={!!audioSettings.lowPowerVisuals}
                        onChange={checked => useStore.getState().setLowPowerVisuals(checked)}
                        aria-label="Low-power visuals"
                    />
                </div>

                {/* Visualizer Overlay Settings - Show when visualizer is not OFF */}
                {audioSettings.visualizerMode !== 'OFF' && (
                    <div className="space-y-4 pl-4 ml-2 sm:ml-4 border-l-2 border-surface-hover">
                        {/* Album Art Opacity */}
                        <div>
                            <div className="flex items-center justify-between mb-2">
                                <div>
                                    <h3 className="text-base font-semibold text-text-main">Album Art Opacity</h3>
                                    <p className="text-sm text-text-subtle">Visibility of album artwork behind visualizer</p>
                                </div>
                                <span className="font-mono text-sm text-brand">{audioSettings.visualizerArtworkOpacity}%</span>
                            </div>
                            <input 
                                type="range" 
                                aria-label="Album art opacity"
                                min="0" 
                                max="100" 
                                step="5"
                                value={audioSettings.visualizerArtworkOpacity}
                                onChange={(e) => setVisualizerArtworkOpacity(parseInt(e.target.value))}
                                className="w-full accent-brand"
                            />
                        </div>

                        {/* Fullscreen Background Visualizer Toggle */}
                        <div className="flex items-center justify-between gap-3">
                            <div>
                                <h3 className="text-base font-semibold text-text-main">Fullscreen Background</h3>
                                <p className="text-sm text-text-subtle">Show visualizer across entire Now Playing screen</p>
                            </div>
                            <ToggleSwitch
                                checked={audioSettings.visualizerFullscreenEnabled}
                                onChange={setVisualizerFullscreenEnabled}
                                aria-label="Fullscreen Background Visualizer"
                            />
                        </div>

                        {/* Fullscreen Opacity - Only show when fullscreen is enabled */}
                        {audioSettings.visualizerFullscreenEnabled && (
                            <div>
                                <div className="flex items-center justify-between mb-2">
                                    <div>
                                        <h3 className="text-base font-semibold text-text-main">Background Opacity</h3>
                                        <p className="text-sm text-text-subtle">Intensity of fullscreen visualizer</p>
                                    </div>
                                    <span className="font-mono text-sm text-brand">{audioSettings.visualizerFullscreenOpacity}%</span>
                                </div>
                                <input 
                                    type="range" 
                                    aria-label="Fullscreen background opacity"
                                    min="5" 
                                    max="50" 
                                    step="5"
                                    value={audioSettings.visualizerFullscreenOpacity}
                                    onChange={(e) => setVisualizerFullscreenOpacity(parseInt(e.target.value))}
                                    className="w-full accent-brand"
                                />
                            </div>
                        )}
                    </div>
                )}
                </>
              )}

              {activeTab === 'audio' && (
                <>
                {/* Crossfade */}
                <div>
                    <div className="flex items-center justify-between mb-2">
                        <div className="flex items-center gap-4">
                            <div className="p-2 bg-surface-hover rounded-lg text-text-main shrink-0">
                                <Layers size={20} aria-hidden="true" />
                            </div>
                            <div>
                                <h3 className="text-base font-semibold text-text-main">Crossfade</h3>
                                <p className="text-sm text-text-subtle">Overlap songs for smooth transitions</p>
                            </div>
                        </div>
                        <span className="font-mono text-sm text-brand">{audioSettings.crossfadeDuration === 0 ? 'Off' : `${audioSettings.crossfadeDuration}s`}</span>
                    </div>
                    <input 
                        type="range" 
                        aria-label="Crossfade duration"
                        aria-valuetext={audioSettings.crossfadeDuration === 0 ? 'Off' : `${audioSettings.crossfadeDuration} seconds`}
                        min="0" 
                        max="12" 
                        step="1"
                        value={audioSettings.crossfadeDuration}
                        onChange={(e) => setCrossfade(parseInt(e.target.value))}
                        className="w-full h-1 bg-surface-border rounded-lg appearance-none cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white hover:[&::-webkit-slider-thumb]:bg-brand"
                    />
                </div>

                {/* Toggles */}
                <div className="flex items-center justify-between gap-3">
                    <div>
                        <h3 className="text-base font-semibold text-text-main">Gapless Playback</h3>
                        <p className="text-sm text-text-subtle">Eliminate silence between tracks</p>
                    </div>
                    <ToggleSwitch
                        checked={audioSettings.gapless}
                        onChange={setGapless}
                        aria-label="Gapless Playback"
                    />
                </div>

                 <div className="flex items-center justify-between gap-3">
                    <div>
                        <h3 className="text-base font-semibold text-text-main">Loudness Normalization</h3>
                        <p className="text-sm text-text-subtle">Adjust volume to the same level for all tracks</p>
                    </div>
                    <ToggleSwitch
                        checked={audioSettings.normalization}
                        onChange={setNormalization}
                        aria-label="Loudness Normalization"
                    />
                </div>

                {/* DJ Audio Output Devices */}
                <AudioOutputSettings />

                {/* Global Podcast Playback Defaults */}
                <div className="border-t border-surface-3 pt-6">
                  <div className="mb-4 flex items-center gap-3">
                    <div className="p-2 bg-surface-hover rounded-lg text-text-main shrink-0">
                      <Headphones size={20} aria-hidden="true" />
                    </div>
                    <div>
                      <h3 className="text-base font-semibold text-text-main">Podcast Playback Defaults</h3>
                      <p className="text-sm text-text-subtle">Default speed and skip intervals for podcast episodes. Individual shows can override speed and intro/outro skips.</p>
                    </div>
                  </div>
                  <div className="grid gap-4 sm:grid-cols-3">
                    <div>
                      <label htmlFor="settings-podcast-default-speed" className="block text-xs font-semibold text-text-secondary mb-1.5">
                        Default speed
                      </label>
                      <select id="settings-podcast-default-speed" aria-label="Global podcast default speed"
                        value={podcastPlayback.defaultSpeed}
                        disabled={!backendAvailable || podcastPlaybackSaving}
                        onChange={event => void savePodcastPlayback({ ...podcastPlayback, defaultSpeed: Number(event.target.value) })}
                        className="w-full rounded-lg border border-surface-3 bg-surface-1 px-3 py-2 text-sm text-text-main">
                        <option value={0.75}>0.75×</option>
                        <option value={1}>1×</option>
                        <option value={1.25}>1.25×</option>
                        <option value={1.5}>1.5×</option>
                        <option value={1.75}>1.75×</option>
                        <option value={2}>2×</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor="settings-podcast-skip-back" className="block text-xs font-semibold text-text-secondary mb-1.5">
                        Skip back interval
                      </label>
                      <select id="settings-podcast-skip-back" aria-label="Podcast skip back interval"
                        value={podcastPlayback.skipBackSeconds}
                        disabled={!backendAvailable || podcastPlaybackSaving}
                        onChange={event => void savePodcastPlayback({ ...podcastPlayback, skipBackSeconds: Number(event.target.value) })}
                        className="w-full rounded-lg border border-surface-3 bg-surface-1 px-3 py-2 text-sm text-text-main">
                        <option value={5}>5 seconds</option>
                        <option value={10}>10 seconds</option>
                        <option value={15}>15 seconds</option>
                        <option value={20}>20 seconds</option>
                        <option value={30}>30 seconds</option>
                        <option value={45}>45 seconds</option>
                        <option value={60}>60 seconds</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor="settings-podcast-skip-forward" className="block text-xs font-semibold text-text-secondary mb-1.5">
                        Skip forward interval
                      </label>
                      <select id="settings-podcast-skip-forward" aria-label="Podcast skip forward interval"
                        value={podcastPlayback.skipForwardSeconds}
                        disabled={!backendAvailable || podcastPlaybackSaving}
                        onChange={event => void savePodcastPlayback({ ...podcastPlayback, skipForwardSeconds: Number(event.target.value) })}
                        className="w-full rounded-lg border border-surface-3 bg-surface-1 px-3 py-2 text-sm text-text-main">
                        <option value={10}>10 seconds</option>
                        <option value={15}>15 seconds</option>
                        <option value={30}>30 seconds</option>
                        <option value={45}>45 seconds</option>
                        <option value={60}>60 seconds</option>
                        <option value={90}>90 seconds</option>
                      </select>
                    </div>
                  </div>
                  {podcastPlaybackStatus && <p role="status" className="mt-3 text-sm text-brand">{podcastPlaybackStatus}</p>}
                  {podcastPlaybackError && <p role="alert" className="mt-3 text-sm text-error">{podcastPlaybackError}</p>}
                </div>
                </>
              )}
            </div>
          </section>
        </div>
      )}

      {/* TAB: INTEGRATIONS & SPOTIFY */}
      {activeTab === 'integrations' && (
        <div className="space-y-6 animate-in fade-in duration-200">

          <section className="rounded-xl border border-surface-3 bg-surface-2 p-6">
            <div className="mb-2 flex items-center justify-between gap-4">
              <h2 className="text-lg font-semibold text-text-main">Automatic Podcast Feed Refresh</h2>
              <label className="flex cursor-pointer items-center gap-2 text-sm text-text-main">
                <input type="checkbox" checked={podcastsPreviewEnabled} disabled={!backendAvailable || podcastsPreviewSaving}
                  onChange={event => void changePodcastsPreview(event.target.checked)} />
                Enable
              </label>
            </div>
            <p className="text-sm text-text-secondary">Allow background RSS checks and manual feed refreshes for followed podcasts. The Podcasts sidebar and RSS follow/browse views work regardless of this setting. Off by default to avoid unsolicited background network traffic.</p>
            {podcastsPreviewError && <p role="alert" className="mt-3 text-sm text-error">{podcastsPreviewError}</p>}
          </section>

          <section className="bg-surface-2 rounded-xl p-6 border border-surface-3">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-2">
              <div className="flex items-center gap-3 text-brand">
                <Search size={20} aria-hidden="true" />
                <h2 className="text-lg font-bold text-text-main">Podcast Index Discovery</h2>
              </div>
              <span
                className={`inline-flex items-center gap-2 text-xs font-semibold ${
                  discoverStatus?.configured ? 'text-success' : 'text-text-subtle'
                }`}
              >
                <span
                  className={`w-2 h-2 rounded-full inline-block ${
                    discoverStatus?.configured ? 'bg-success' : 'bg-text-subtle'
                  }`}
                />
                {discoverLoading
                  ? 'Checking status…'
                  : discoverStatus?.configured
                    ? discoverStatus.source === 'embedded'
                      ? 'Enabled (Built-in)'
                      : `Configured (${discoverStatus.keyHint})`
                    : 'Not configured'}
              </span>
            </div>
            <p className="text-sm text-text-secondary mb-4">
              {discoverStatus?.source === 'embedded'
                ? 'Podcast Index search and trending discovery are enabled by default in this build. You can optionally enter personal credentials from podcastindex.org below to override the built-in key (stored encrypted at rest).'
                : 'Optional free credentials from Podcast Index (https://api.podcastindex.org) enable public podcast search and trending discovery. Stored encrypted at rest; saved secrets are never pre-filled or displayed.'}
            </p>

            <form onSubmit={handleSaveDiscoverCredentials} className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="podcast-index-api-key" className="block text-xs font-bold text-text-secondary uppercase mb-2">
                    API Key
                  </label>
                  <TextInput
                    id="podcast-index-api-key"
                    type="password"
                    value={discoverApiKey}
                    onChange={(event) => {
                      setDiscoverApiKey(event.target.value);
                      setDiscoverError('');
                      setDiscoverFeedback('');
                    }}
                    placeholder={discoverStatus?.configured ? 'Enter new API key to replace' : 'Enter Podcast Index API key'}
                    autoComplete="off"
                    disabled={!backendAvailable || discoverSaving || discoverRemoving}
                    inputClassName="font-mono text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="podcast-index-api-secret" className="block text-xs font-bold text-text-secondary uppercase mb-2">
                    API Secret
                  </label>
                  <TextInput
                    id="podcast-index-api-secret"
                    type="password"
                    value={discoverApiSecret}
                    onChange={(event) => {
                      setDiscoverApiSecret(event.target.value);
                      setDiscoverError('');
                      setDiscoverFeedback('');
                    }}
                    placeholder={discoverStatus?.configured ? 'Enter new API secret to replace' : 'Enter Podcast Index API secret'}
                    autoComplete="off"
                    disabled={!backendAvailable || discoverSaving || discoverRemoving}
                    inputClassName="font-mono text-sm"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <Button
                  type="submit"
                  variant="primary"
                  size="md"
                  accent="brand"
                  disabled={!backendAvailable || discoverSaving || discoverRemoving || !discoverApiKey.trim() || !discoverApiSecret.trim()}
                  leftIcon={discoverSaving ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : undefined}
                >
                  {discoverSaving ? 'Saving…' : 'Save Credentials'}
                </Button>
                {discoverStatus?.configured && discoverStatus.source !== 'embedded' && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="md"
                    onClick={() => void handleRemoveDiscoverCredentials()}
                    disabled={!backendAvailable || discoverSaving || discoverRemoving}
                    leftIcon={discoverRemoving ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : <Trash2 size={15} aria-hidden="true" />}
                  >
                    {discoverRemoving ? 'Removing…' : 'Remove Credentials'}
                  </Button>
                )}
              </div>
            </form>

            {discoverFeedback && <p role="status" className="mt-3 text-sm text-success">{discoverFeedback}</p>}
            {discoverError && <p role="alert" className="mt-3 text-sm text-error">{discoverError}</p>}
          </section>
          {/* Downloads & Conversion */}
          <section className="bg-surface-2 rounded-xl p-6 border border-surface-3">
            <div className="flex items-center gap-3 mb-6 text-brand">
                <HardDrive size={20} />
                <h2 className="text-lg font-bold text-text-main">Downloads &amp; Conversion</h2>
            </div>

            {/* Spotify Download Location */}
            {backendAvailable && (
                <div className="mb-6">
                    <label htmlFor="spotify-download-path" className="block text-xs font-bold text-text-secondary uppercase mb-2">Spotify Download Location</label>
                    <p className="text-xs text-text-subtle mb-3">
                        Specify where Spotify downloads should be saved. Leave empty to use default location.
                    </p>
                    <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                        <TextInput
                            id="spotify-download-path"
                            type="text"
                            value={spotifyDownloadPath}
                            onChange={(e) => {
                                setSpotifyDownloadPath(e.target.value);
                                setDownloadPathSaved(false);
                                setDownloadPathError('');
                            }}
                            placeholder="Default download folder"
                            disabled={savingDownloadPath}
                            className="flex-1 min-w-0"
                            inputClassName="font-mono text-sm"
                        />
                        <div className="flex items-center gap-2 shrink-0">
                            <Button
                                variant="secondary"
                                size="md"
                                onClick={() => openFolderBrowserFor('downloads')}
                                disabled={savingDownloadPath}
                                title="Browse folders"
                                aria-label="Browse folders"
                            >
                                <FolderOpen size={16} aria-hidden="true" />
                            </Button>
                            {downloadPathSaved && (
                                <span className="text-success text-sm font-bold">
                                    Saved!
                                </span>
                            )}
                            <Button
                                variant="primary"
                                size="md"
                                accent="brand"
                                onClick={() => void saveDownloadPath(spotifyDownloadPath)}
                                disabled={savingDownloadPath}
                            >
                                Save
                            </Button>
                        </div>
                    </div>
                    {downloadPathError && !showFolderBrowser && (
                        <p role="alert" className="mt-2 text-sm text-error">{downloadPathError}</p>
                    )}
                </div>
            )}

            {/* Concurrent Downloads */}
            {backendAvailable && (
                <div className="mb-6">
                    <label className="block text-xs font-bold text-text-secondary uppercase mb-2">Concurrent Downloads</label>
                    <p className="text-xs text-text-subtle mb-3">
                        Number of tracks to download simultaneously. Higher values may improve speed on fast connections.
                    </p>
                    <div className="flex flex-wrap items-center gap-3">
                        <div className="flex-1 min-w-[180px] flex items-center gap-4">
                            <input
                                type="range"
                                aria-label="Concurrent downloads"
                                min={1}
                                max={10}
                                value={concurrentDownloads}
                                onChange={(e) => setConcurrentDownloads(parseInt(e.target.value, 10))}
                                className="flex-1 h-2 bg-surface-1 rounded-lg appearance-none cursor-pointer accent-brand"
                            />
                            <span className="text-text-main font-bold w-8 text-center">{concurrentDownloads}</span>
                        </div>
                        {concurrentSaved && (
                            <span className="text-success text-sm font-bold">
                                Saved!
                            </span>
                        )}
                        <Button
                            variant="primary"
                            size="md"
                            accent="brand"
                            onClick={handleSaveConcurrentDownloads}
                        >
                            Save
                        </Button>
                    </div>
                    <p className="text-xs text-text-subtle mt-2">
                        Recommended: 3 for most connections, up to 6-10 for high-speed connections (100+ Mbps).
                    </p>
                </div>
            )}

            {/* Automatic library quick scan threshold */}
            {backendAvailable && (
                <div className="mb-6">
                    <label className="block text-xs font-bold text-text-secondary uppercase mb-2">Quick Scan After Downloads</label>
                    <p className="text-xs text-text-subtle mb-3">
                        Run a quick library scan after this many downloads finish. Use 0 to disable automatic scans. Converted files count after MP3 conversion completes.
                    </p>
                    <div className="flex flex-wrap items-center gap-3">
                        <input
                            type="number"
                            min={0}
                            step={1}
                            value={downloadRescanThreshold}
                            onChange={(e) => setDownloadRescanThreshold(Math.max(0, parseInt(e.target.value, 10) || 0))}
                            className="w-24 bg-surface-1 border border-surface-3 rounded-lg px-3 py-2 text-sm text-text-main"
                            aria-label="Completed downloads before automatic quick scan"
                        />
                        {downloadRescanThresholdSaved && (
                            <span className="text-success text-sm font-bold">Saved!</span>
                        )}
                        <Button
                            variant="primary"
                            size="md"
                            accent="brand"
                            onClick={handleSaveDownloadRescanThreshold}
                        >
                            Save
                        </Button>
                    </div>
                </div>
            )}

            {/* Automatic Ogg to MP3 conversion */}
            {backendAvailable && (
                <div className="mb-6 flex items-center justify-between gap-4 bg-surface-1 p-4 rounded-xl border border-surface-highlight">
                    <div>
                        <h3 className="text-base font-semibold text-text-main">Convert downloads to MP3</h3>
                        <p className="text-xs text-text-subtle">
                            Automatically convert downloaded Ogg/Vorbis files to 320 kbps MP3 using the built-in converter. The Ogg file is removed only after conversion succeeds.
                        </p>
                    </div>
                    <ToggleSwitch
                        checked={autoConvertOggToMp3}
                        onChange={() => void handleToggleAutoConvertOgg()}
                        disabled={autoConvertOggSaving}
                        aria-label="Automatically convert downloaded Ogg files to MP3"
                    />
                </div>
            )}

            {/* MP3 Conversion Workers */}
            {backendAvailable && (
                <div className="mb-6">
                    <label className="block text-xs font-bold text-text-secondary uppercase mb-2">MP3 Conversion Workers</label>
                    <p className="text-xs text-text-subtle mb-3">
                        Number of files to convert in parallel. These workers are separate from download slots; when possible, the automatic default leaves one logical CPU core available and is capped at four workers.
                    </p>
                    <div className="flex flex-wrap items-center gap-3">
                        <div className="flex-1 min-w-[180px] flex items-center gap-4">
                            <input
                                type="range"
                                aria-label="MP3 conversion workers"
                                min={1}
                                max={4}
                                value={conversionWorkers}
                                onChange={(e) => setConversionWorkers(parseInt(e.target.value, 10))}
                                disabled={!autoConvertOggToMp3}
                                className="flex-1 h-2 bg-surface-1 rounded-lg appearance-none cursor-pointer accent-brand disabled:opacity-50 disabled:cursor-not-allowed"
                            />
                            <span className="text-text-main font-bold w-8 text-center">{conversionWorkers}</span>
                        </div>
                        {conversionWorkersSaved && (
                            <span className="text-success text-sm font-bold">Saved!</span>
                        )}
                        <Button
                            variant="primary"
                            size="md"
                            accent="brand"
                            onClick={handleSaveConversionWorkers}
                            disabled={!autoConvertOggToMp3}
                        >
                            Save
                        </Button>
                    </div>
                    <p className="text-xs text-text-subtle mt-2">
                        {!autoConvertOggToMp3
                          ? 'Enable MP3 conversion above to adjust this setting.'
                          : 'Increase for faster batch conversion; reduce if playback or other CPU-heavy work becomes less responsive.'}
                    </p>
                </div>
            )}

          </section>

          <section className="bg-surface-2 rounded-xl p-6 border border-surface-3">
            <h2 className="text-lg font-bold mb-4">Spotify account</h2>
            <SpotifySessionConnect />
          </section>

          {/* Spotify Direct Streaming */}
          <section className="bg-surface-2 rounded-xl p-6 border border-surface-3">
            <div className="flex items-center gap-3 mb-6 text-brand">
                <Music size={20} />
                <h2 className="text-lg font-bold text-text-main">Spotify Direct Streaming</h2>
            </div>

            <div className="space-y-4">
                <p className="text-xs text-text-subtle mb-3">
                    Stream Spotify tracks directly without downloading first. Requires Spotify Premium.
                </p>
                
                <SpotifyAccountNotice />
                {/* Enable/Disable Streaming Toggle */}
                <div className="flex items-center justify-between gap-4 bg-surface-1 p-4 rounded-xl border border-surface-highlight">
                    <div>
                        <h3 className="text-base font-semibold text-text-main">Enable Streaming</h3>
                        <p className="text-xs text-text-subtle">Play Spotify tracks instantly without downloading</p>
                    </div>
                    <ToggleSwitch
                        checked={streamingEnabled && !spotifyMediaDisabled}
                        onChange={() => setStreamingEnabled(!streamingEnabled)}
                        disabled={spotifyMediaDisabled}
                        aria-label="Enable Spotify streaming"
                    />
                </div>
                
                {/* Streaming Quality Selector */}
                <div className="bg-surface-1 p-4 rounded-xl border border-surface-highlight">
                    <div className="flex items-center justify-between mb-2">
                        <div>
                            <h3 className="text-base font-semibold text-text-main">Streaming Quality</h3>
                            <p className="text-xs text-text-subtle">Higher quality uses more bandwidth</p>
                        </div>
                    </div>
                    <div className="flex flex-col sm:flex-row gap-2 mt-3">
                        <Button
                            size="sm"
                            disabled={spotifyMediaDisabled}
                            onClick={() => setStreamingQuality('high')}
                            variant={streamingQuality === 'high' ? 'primary' : 'secondary'}
                            className="flex-1"
                        >
                            High (320kbps)
                        </Button>
                        <Button
                            size="sm"
                            disabled={spotifyMediaDisabled}
                            onClick={() => setStreamingQuality('medium')}
                            variant={streamingQuality === 'medium' ? 'primary' : 'secondary'}
                            className="flex-1"
                        >
                            Medium (160kbps)
                        </Button>
                        <Button
                            size="sm"
                            disabled={spotifyMediaDisabled}
                            onClick={() => setStreamingQuality('low')}
                            variant={streamingQuality === 'low' ? 'primary' : 'secondary'}
                            className="flex-1"
                        >
                            Low (96kbps)
                        </Button>
                    </div>
                </div>
                
                {/* Prefer Local Playback Toggle */}
                <div className="flex items-center justify-between gap-4 bg-surface-1 p-4 rounded-xl border border-surface-highlight">
                    <div>
                        <h3 className="text-base font-semibold text-text-main">Prefer Local Files</h3>
                        <p className="text-xs text-text-subtle">When enabled, downloaded tracks play locally instead of streaming</p>
                    </div>
                    <ToggleSwitch
                        checked={preferLocalPlayback}
                        onChange={setPreferLocalPlayback}
                        aria-label="Prefer local files over streaming"
                    />
                </div>
                
                {/* Streaming Statistics */}
                <div className="bg-surface-1 p-4 rounded-lg">
                    <div className="flex items-center justify-between mb-3">
                        <div className="flex items-center gap-2">
                            <BarChart3 size={16} className="text-brand" />
                            <h3 className="text-sm text-text-main font-medium">Streaming Statistics</h3>
                        </div>
                        <Button
                            variant="ghost"
                            onClick={resetStreamingStats}
                            className="px-0 py-0 text-xs text-text-subtle hover:text-text-secondary"
                        >
                            Reset Stats
                        </Button>
                    </div>
                    
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                        <div className="bg-surface-2 p-3 rounded-lg">
                            <div className="text-lg font-bold text-brand">{streamingStats.totalStreams}</div>
                            <div className="text-xs text-text-subtle">Total Streams</div>
                        </div>
                        
                        <div className="bg-surface-2 p-3 rounded-lg">
                            <div className="text-lg font-bold text-success">
                                {streamingStats.totalStreams > 0 
                                    ? Math.round((streamingStats.successfulStreams / streamingStats.totalStreams) * 100)
                                    : 100}%
                            </div>
                            <div className="text-xs text-text-subtle">Success Rate</div>
                        </div>
                        
                        <div className="bg-surface-2 p-3 rounded-lg">
                            <div className="text-lg font-bold text-warning">{streamingStats.bufferingEvents}</div>
                            <div className="text-xs text-text-subtle">Buffer Events</div>
                        </div>
                        
                        <div className="bg-surface-2 p-3 rounded-lg">
                            <div className="text-lg font-bold text-text-main">
                                {streamingStats.averageBufferingDuration.toFixed(1)}s
                            </div>
                            <div className="text-xs text-text-subtle">Avg Buffer Time</div>
                        </div>
                    </div>
                    
                    {/* Error Breakdown (if any errors) */}
                    {streamingStats.failedStreams > 0 && (
                        <div className="mt-3 pt-3 border-t border-surface-3">
                            <div className="text-xs text-text-subtle mb-2">Errors by Type</div>
                            <div className="flex gap-4 text-xs">
                                {streamingStats.errorsByType.network > 0 && (
                                    <span className="text-error">Network: {streamingStats.errorsByType.network}</span>
                                )}
                                {streamingStats.errorsByType.auth > 0 && (
                                    <span className="text-accent-orange">Auth: {streamingStats.errorsByType.auth}</span>
                                )}
                                {streamingStats.errorsByType.unavailable > 0 && (
                                    <span className="text-warning">Unavailable: {streamingStats.errorsByType.unavailable}</span>
                                )}
                                {streamingStats.errorsByType.unknown > 0 && (
                                    <span className="text-text-subtle">Unknown: {streamingStats.errorsByType.unknown}</span>
                                )}
                            </div>
                        </div>
                    )}
                    
                    {/* Last Streamed Track */}
                    {streamingStats.lastStreamedTrack && (
                        <div className="mt-3 pt-3 border-t border-surface-3">
                            <div className="text-xs text-text-subtle">Last Streamed</div>
                            <div className="text-sm text-text-main truncate">{streamingStats.lastStreamedTrack}</div>
                        </div>
                    )}
                </div>
            </div>
          </section>

          {/* Last.FM Integration */}
          <section className="bg-surface-2 rounded-xl p-6 border border-surface-3">
            <div className="flex items-center gap-3 mb-2">
              <Music size={20} className="text-[#d51007]" />
              <h2 className="text-lg font-bold text-text-main">Last.FM Integration</h2>
            </div>
            <p className="text-text-subtle text-sm mb-4">
              Use Last.FM's community-sourced tags and metadata as an alternative to AI enrichment.
              Free API with no usage costs. Can also enable scrobbling to track your listening history.
            </p>

            {lastfmLoading ? (
              <div className="flex items-center gap-2 text-text-subtle">
                <Loader2 size={16} className="animate-spin" />
                Loading Last.FM settings...
              </div>
            ) : (
              <div className="flex flex-col gap-4">
                {/* Connection Status */}
                {lastfmConfigured && (
                  <div className={`flex items-center gap-2 text-sm ${lastfmConnected ? 'text-success' : 'text-text-subtle'}`}>
                    <span className={`w-2 h-2 rounded-full ${lastfmConnected ? 'bg-success' : 'bg-text-subtle'} inline-block`}></span>
                    {lastfmConnected ? 'Connected to Last.FM' : 'Not connected'} 
                    {lastfmCanScrobble && ' • Scrobbling enabled'}
                    {lastfmUsername && ` • ${lastfmUsername}`}
                  </div>
                )}

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-text-subtle uppercase tracking-wider mb-1">
                      API Key
                    </label>
                    <TextInput
                      type="password"
                      value={lastfmApiKey}
                      onChange={(e) => {
                        setLastfmApiKey(e.target.value);
                        setLastfmSaveStatus('idle');
                      }}
                      placeholder={lastfmConfigured ? 'API Key saved (hidden)' : 'Enter your Last.FM API Key'}
                      className="w-full bg-surface-1"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-text-subtle uppercase tracking-wider mb-1">
                      Shared Secret
                    </label>
                    <TextInput
                      type="password"
                      value={lastfmSecret}
                      onChange={(e) => {
                        setLastfmSecret(e.target.value);
                        setLastfmSaveStatus('idle');
                      }}
                      placeholder="Enter your Shared Secret"
                      className="w-full bg-surface-1"
                    />
                    <p className="text-xs text-text-subtle mt-1">
                      Get your API key from <a href="https://www.last.fm/api/account/create" target="_blank" rel="noreferrer" className="text-brand hover:underline">last.fm/api/account/create</a>
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    id="lastfm-enabled"
                    checked={lastfmEnabled}
                    onChange={(e) => {
                      setLastfmEnabled(e.target.checked);
                      setLastfmSaveStatus('idle');
                    }}
                    className="rounded border-surface-border bg-surface-1 text-brand focus:ring-brand"
                  />
                  <label htmlFor="lastfm-enabled" className="text-sm text-text-main cursor-pointer select-none">
                    Enable Last.FM integration
                  </label>
                </div>

                <div className="flex gap-2 flex-wrap">
                  <Button
                    variant="primary"
                    onClick={async () => {
                      try {
                        setLastfmSaveStatus('saving');
                        await api.saveLastFMSettings({
                          apiKey: lastfmApiKey || undefined,
                          sharedSecret: lastfmSecret || undefined,
                          enabled: lastfmEnabled,
                        });
                        setLastfmConfigured(true);
                        setLastfmSaveStatus('saved');
                        setTimeout(() => setLastfmSaveStatus('idle'), 3000);
                      } catch (e) {
                        console.error('Failed to save Last.FM settings:', e);
                        setLastfmSaveStatus('error');
                      }
                    }}
                    disabled={lastfmSaveStatus === 'saving'}
                    leftIcon={lastfmSaveStatus === 'saving' ? <Loader2 size={16} className="animate-spin" /> : undefined}
                    className="text-sm font-bold"
                  >
                    {lastfmSaveStatus === 'saved' ? 'Saved!' : lastfmSaveStatus === 'saving' ? 'Saving...' : 'Save Settings'}
                  </Button>

                  <Button
                    variant="secondary"
                    onClick={async () => {
                      try {
                        setLastfmTestStatus('testing');
                        setLastfmTestMessage('');
                        const result = await api.testLastFMConnection();
                        setLastfmTestStatus(result.success ? 'success' : 'error');
                        setLastfmTestMessage(result.message);
                        setLastfmConnected(result.success);
                        setTimeout(() => setLastfmTestStatus('idle'), 5000);
                      } catch (e) {
                        console.error('Failed to test Last.FM connection:', e);
                        setLastfmTestStatus('error');
                        setLastfmTestMessage(e instanceof Error ? e.message : 'Unknown error');
                      }
                    }}
                    disabled={lastfmTestStatus === 'testing' || !lastfmConfigured}
                    leftIcon={lastfmTestStatus === 'testing' ? <Loader2 size={16} className="animate-spin" /> : undefined}
                    className="text-sm font-bold"
                  >
                    {lastfmTestStatus === 'testing' ? 'Testing...' : 'Test Connection'}
                  </Button>
                </div>

                {lastfmTestStatus !== 'idle' && lastfmTestStatus !== 'testing' && lastfmTestMessage && (
                  <div className={`text-sm p-2 rounded ${lastfmTestStatus === 'success' ? 'bg-success/20 text-success' : 'bg-error/20 text-error'}`}>
                    {lastfmTestMessage}
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      )}

      {/* TAB: AI & ENRICHMENT */}
      {activeTab === 'ai' && (
        <div className="space-y-6 animate-in fade-in duration-200">
          <section className="bg-surface-2 rounded-xl p-6 border border-surface-3">
            <div className="flex items-center gap-3 mb-6">
              <Sparkles className="text-brand" size={20} aria-hidden="true" />
              <h2 className="text-lg font-bold text-text-main">AI & Metadata Enrichment</h2>
            </div>

            <div className="space-y-6">
              {/* Chat and metadata provider settings */}
              <div className="bg-surface-1 rounded-xl p-5 border border-surface-highlight">
                <h3 className="text-base font-semibold text-text-main mb-2">AI Provider & Model</h3>
                <p className="text-text-subtle text-sm mb-4">
                  Choose the chat model used for AI Smart Mix playlist generation and AI metadata enrichment.
                  Ollama runs locally (free, no API key), or use cloud providers for more powerful models.
                </p>
                
                {llmLoading ? (
                  <div className="flex items-center gap-2 text-text-subtle">
                    <Loader2 size={16} className="animate-spin" />
                    Loading provider settings...
                  </div>
                ) : (
                  <div className="flex flex-col gap-4">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {/* Provider Select */}
                      <div>
                        <label className="block text-xs font-medium text-text-subtle uppercase tracking-wider mb-1">
                          Provider
                        </label>
                        <select
                          aria-label="AI provider"
                          value={llmProvider}
                          onChange={(e) => {
                            const newProvider = e.target.value;
                            setLlmProvider(newProvider);
                            setLlmApiKey('');
                            setLlmModel(llmModels[newProvider]?.[0]?.id || '');
                            const providerModels = llmModels[newProvider];
                            if (providerModels && providerModels.length > 0) {
                              setLlmModel(providerModels[0].id);
                            }
                            if (newProvider === 'ollama') {
                              setLlmBaseURL('http://localhost:11434');
                            } else {
                              setLlmBaseURL('');
                            }
                            setLlmSaveStatus('idle');
                          }}
                          className="w-full px-3 py-2 rounded-lg bg-surface-3 border border-surface-border text-text-main focus:outline-none focus:ring-2 focus:ring-brand"
                        >
                          {llmProviders.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}{!p.requiresKey && !/no api key/i.test(p.name) ? ' — no API key required' : ''}
                            </option>
                          ))}
                        </select>
                      </div>

                      {/* Model Select / Freeform */}
                      <div>
                        <label className="block text-xs font-medium text-text-subtle uppercase tracking-wider mb-1">
                          Model
                        </label>
                        {llmProviders.find(p => p.id === llmProvider)?.freeformModel ? (
                          <div>
                            <TextInput
                              aria-label="AI model"
                              value={llmModel}
                              onChange={(e) => {
                                setLlmModel(e.target.value);
                                setLlmSaveStatus('idle');
                              }}
                              placeholder="e.g., llama3.2:8b, qwen3:4b, mistral:7b"
                              className="w-full bg-surface-3"
                            />
                          </div>
                        ) : (
                          <select
                            aria-label="AI model"
                            value={llmModel}
                            onChange={(e) => {
                              setLlmModel(e.target.value);
                              setLlmSaveStatus('idle');
                            }}
                            className="w-full px-3 py-2 rounded-lg bg-surface-3 border border-surface-border text-text-main focus:outline-none focus:ring-2 focus:ring-brand"
                          >
                            {(llmModels[llmProvider] || []).map((m) => (
                              <option key={m.id} value={m.id}>
                                {m.name}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>
                    </div>

                    {/* API Key */}
                    {llmProviders.find(p => p.id === llmProvider)?.requiresKey && (
                      <div>
                        <label className="block text-xs font-medium text-text-subtle uppercase tracking-wider mb-1">
                          API Key
                        </label>
                        <TextInput
                          type="password"
                          aria-label="AI provider API key"
                          value={llmApiKey}
                          onChange={(e) => {
                            setLlmApiKey(e.target.value);
                            setLlmSaveStatus('idle');
                          }}
                          placeholder={llmApiKey.startsWith('****') ? 'API Key Saved (Hidden)' : 'Enter your API Key'}
                          className="w-full bg-surface-3"
                        />
                      </div>
                    )}

                    {/* Base URL */}
                    {llmProvider === 'ollama' && (
                      <div>
                        <label className="block text-xs font-medium text-text-subtle uppercase tracking-wider mb-1">
                          Ollama Server URL
                        </label>
                        <TextInput
                          aria-label="Ollama server URL"
                          value={llmBaseURL}
                          onChange={(e) => {
                            setLlmBaseURL(e.target.value);
                            setLlmSaveStatus('idle');
                          }}
                          placeholder="http://localhost:11434"
                          className="w-full bg-surface-3"
                        />
                        <p className="text-xs text-text-subtle mt-1">
                          Default: http://localhost:11434. Install Ollama from <a href="https://ollama.ai" target="_blank" rel="noreferrer" className="text-brand hover:underline">ollama.ai</a>
                        </p>
                      </div>
                    )}

                    {/* Action Buttons */}
                    <div className="flex gap-2 flex-wrap">
                      <Button
                        variant="primary"
                        onClick={async () => {
                          try {
                            setLlmSaveStatus('saving');
                            await api.updateLLMSettings({
                              provider: llmProvider,
                              model: llmModel,
                              apiKey: llmApiKey.startsWith('****') ? '' : llmApiKey,
                              baseURL: llmBaseURL,
                            });
                            if (llmProvider === 'openrouter') {
                              const settings = await api.getLLMSettings();
                              setLlmModels(settings.models || {});
                            }
                            setLlmSaveStatus('saved');
                            setTimeout(() => setLlmSaveStatus('idle'), 3000);
                          } catch (e) {
                            console.error('Failed to save LLM settings:', e);
                            setLlmSaveStatus('error');
                          }
                        }}
                        disabled={llmSaveStatus === 'saving'}
                        leftIcon={llmSaveStatus === 'saving' ? <Loader2 size={16} className="animate-spin" /> : undefined}
                        className="text-sm font-bold"
                      >
                        {llmSaveStatus === 'saved' ? 'Saved!' : llmSaveStatus === 'saving' ? 'Saving...' : 'Save Settings'}
                      </Button>

                      <Button
                        variant="secondary"
                        onClick={async () => {
                          try {
                            setLlmTestStatus('testing');
                            setLlmTestMessage('');
                            const result = await api.testLLMConnection();
                            setLlmTestStatus(result.success ? 'success' : 'error');
                            setLlmTestMessage(result.message);
                            setTimeout(() => setLlmTestStatus('idle'), 5000);
                          } catch (e) {
                            console.error('Failed to test LLM connection:', e);
                            setLlmTestStatus('error');
                            setLlmTestMessage(e instanceof Error ? e.message : 'Unknown error');
                          }
                        }}
                        disabled={llmTestStatus === 'testing'}
                        leftIcon={llmTestStatus === 'testing' ? <Loader2 size={16} className="animate-spin" /> : undefined}
                        className="text-sm font-bold"
                      >
                        {llmTestStatus === 'testing' ? 'Testing...' : 'Test Connection'}
                      </Button>
                    </div>

                    {llmTestStatus !== 'idle' && llmTestStatus !== 'testing' && llmTestMessage && (
                      <div className={`text-sm p-2 rounded ${llmTestStatus === 'success' ? 'bg-success/20 text-success' : 'bg-error/20 text-error'}`}>
                        {llmTestMessage}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Semantic Retrieval Index */}
              <div className="bg-surface-1 rounded-xl p-5 border border-surface-highlight">
                <div className="flex items-start justify-between gap-4 mb-4">
                  <div>
                    <h3 className="text-base font-semibold text-text-main mb-1">Smart Playlist Library</h3>
                    <p className="text-text-subtle text-sm">
                      Music matching runs locally and works with any supported AI provider.
                    </p>
                  </div>
                  {(() => {
                    const state = semanticStatus?.state;
                    const pending = semanticStatus?.documentsByStatus?.pending || 0;
                    const complete = state === 'ready' || (state === 'indexing' && pending === 0 && (semanticStatus?.progress || 0) >= 1);
                    const label = semanticStatus?.state ? (complete ? 'Ready' : state) : 'Loading';
                    return (
                      <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold ${complete ? 'bg-success/20 text-success' : state === 'error' ? 'bg-error/20 text-error' : 'bg-surface-3 text-text-subtle'}`}>
                        {label}
                      </span>
                    );
                  })()}
                </div>

                {semanticLoading ? (
                  <div className="flex items-center gap-2 text-text-subtle text-sm">
                    <Loader2 size={16} className="animate-spin" />
                    Loading Smart Playlist status...
                  </div>
                ) : (
                  <div className="space-y-4">
                    <p className="text-sm text-text-subtle">
                      ViiB prepares meaning-based music matching automatically on this device. Switching your AI model keeps the index ready.
                      Initial setup downloads about 31 MB once; indexing and search then work offline. Your selected AI provider handles playlist reasoning; cloud AI receives your prompt and candidate track metadata.
                    </p>

                    {(semanticStatus?.reason || semanticStatus?.lastError) && (
                      <div className="rounded bg-warning/10 p-2 text-sm text-warning">
                        {semanticStatus.reason || semanticStatus.lastError}
                      </div>
                    )}

                    {semanticStatus && Object.keys(semanticStatus.documentsByStatus).length > 0 && (
                      <div className="text-xs text-text-subtle">
                        Documents: {semanticStatus.documentsByStatus.ready || 0} ready, {semanticStatus.documentsByStatus.pending || 0} pending, {semanticStatus.documentsByStatus.error || 0} errors
                        {semanticStatus.state === 'indexing' && ` (${Math.round(semanticStatus.progress * 100)}% ready)`}
                      </div>
                    )}

                    <div className="flex flex-wrap gap-2">
                      <Button
                        variant="secondary"
                        onClick={async () => {
                          try {
                            setSemanticActionStatus('working');
                            await api.rebuildSemanticIndex();
                            setSemanticActionStatus('success');
                            setSemanticActionMessage('Library matching update started in the background.');
                            await refreshSemanticStatus();
                          } catch (e) {
                            setSemanticActionStatus('error');
                            setSemanticActionMessage(e instanceof Error ? e.message : 'Could not update library matching.');
                          }
                        }}
                        disabled={semanticActionStatus === 'working' || semanticStatus?.state === 'preparing'}
                        leftIcon={<RefreshCw size={16} />}
                        className="text-sm font-bold"
                      >
                        Rebuild Index
                      </Button>

                      <Button
                        variant="secondary"
                        onClick={async () => {
                          try {
                            setSemanticActionStatus('working');
                            await api.retrySemanticErrors();
                            setSemanticActionStatus('success');
                            setSemanticActionMessage('Library matching preparation will retry.');
                            await refreshSemanticStatus();
                          } catch (e) {
                            setSemanticActionStatus('error');
                            setSemanticActionMessage(e instanceof Error ? e.message : 'Could not retry library matching.');
                          }
                        }}
                        disabled={semanticActionStatus === 'working' || (semanticStatus?.state !== 'error' && (semanticStatus?.documentsByStatus.error || 0) === 0)}
                        className="text-sm font-bold"
                      >
                        Retry Errors
                      </Button>
                    </div>

                    {semanticActionStatus !== 'idle' && semanticActionStatus !== 'working' && semanticActionMessage && (
                      <div className={`text-sm p-2 rounded ${semanticActionStatus === 'success' ? 'bg-success/20 text-success' : 'bg-error/20 text-error'}`}>
                        {semanticActionMessage}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Enrichment Source Selection */}
              <div className="bg-surface-1 rounded-xl p-5 border border-surface-highlight">
                <h3 className="text-base font-semibold text-text-main mb-2">Metadata Enrichment Source</h3>
                <p className="text-text-subtle text-sm mb-4">
                  Choose which system to use for automatic metadata enrichment during library scans.
                  AI Smart Mix features will still use the configured AI provider regardless of this setting. Configure Last.FM credentials in Integrations &amp; Spotify before selecting a Last.FM option.
                </p>
                
                <div className="space-y-3">
                  <label className="flex items-start gap-3 p-3 rounded-lg border border-surface-border hover:border-brand/50 cursor-pointer transition-colors">
                    <input
                      type="radio"
                      name="enrichment-source"
                      value="ai"
                      checked={enrichmentSource === 'ai'}
                      onChange={() => {
                        setEnrichmentSource('ai');
                        api.saveLastFMSettings({ enrichmentSource: 'ai' }).catch(console.error);
                      }}
                      className="mt-1 text-brand focus:ring-brand"
                    />
                    <div className="flex-1">
                      <div className="flex items-center gap-2">
                        <Sparkles size={16} className="text-brand" />
                        <span className="font-medium text-text-main">AI Enrichment</span>
                        {enrichmentSource === 'ai' && (
                          <span className="text-xs bg-brand/20 text-brand px-2 py-0.5 rounded-full">Active</span>
                        )}
                      </div>
                      <p className="text-xs text-text-subtle mt-1">
                        Uses configured LLM provider for genre, mood, energy, and tempo analysis.
                      </p>
                    </div>
                  </label>

                  <label className={`flex items-start gap-3 p-3 rounded-lg border border-surface-border hover:border-brand/50 cursor-pointer transition-colors ${!lastfmConfigured ? 'opacity-50' : ''}`}>
                    <input
                      type="radio"
                      name="enrichment-source"
                      value="lastfm"
                      checked={enrichmentSource === 'lastfm'}
                      onChange={() => {
                        if (lastfmConfigured) {
                          setEnrichmentSource('lastfm');
                          api.saveLastFMSettings({ enrichmentSource: 'lastfm' }).catch(console.error);
                        }
                      }}
                      disabled={!lastfmConfigured}
                      className="mt-1 text-brand focus:ring-brand"
                    />
                    <div className="flex-1">
                      <div className="flex items-center gap-2">
                        <Music size={16} className="text-[#d51007]" />
                        <span className="font-medium text-text-main">Last.FM Enrichment</span>
                        {enrichmentSource === 'lastfm' && (
                          <span className="text-xs bg-brand/20 text-brand px-2 py-0.5 rounded-full">Active</span>
                        )}
                      </div>
                      <p className="text-xs text-text-subtle mt-1">
                        Uses Last.FM's community-sourced tags and metadata. Free, no API costs.
                      </p>
                    </div>
                  </label>

                  <label className={`flex items-start gap-3 p-3 rounded-lg border border-surface-border hover:border-brand/50 cursor-pointer transition-colors ${!lastfmConfigured ? 'opacity-50' : ''}`}>
                    <input
                      type="radio"
                      name="enrichment-source"
                      value="hybrid"
                      checked={enrichmentSource === 'hybrid'}
                      onChange={() => {
                        if (lastfmConfigured) {
                          setEnrichmentSource('hybrid');
                          api.saveLastFMSettings({ enrichmentSource: 'hybrid' }).catch(console.error);
                        }
                      }}
                      disabled={!lastfmConfigured}
                      className="mt-1 text-brand focus:ring-brand"
                    />
                    <div className="flex-1">
                      <div className="flex items-center gap-2">
                        <Zap size={16} className="text-warning" aria-hidden="true" />
                        <span className="font-medium text-text-main">Hybrid Mode</span>
                        {enrichmentSource === 'hybrid' && (
                          <span className="text-xs bg-brand/20 text-brand px-2 py-0.5 rounded-full">Active</span>
                        )}
                      </div>
                      <p className="text-xs text-text-subtle mt-1">
                        Uses Last.FM first for free metadata, falls back to AI for missing tracks.
                      </p>
                    </div>
                  </label>
                </div>
              </div>
            </div>
          </section>
        </div>
      )}

      {/* TAB: APPEARANCE & NOW PLAYING */}
      {activeTab === 'appearance' && (
        <div className="space-y-6 animate-in fade-in duration-200">
          <section className="bg-surface-2 rounded-xl p-6 border border-surface-3">
            <div className="flex items-center gap-3 mb-6 text-brand">
                <Sparkles size={20} aria-hidden="true" />
                <h2 className="text-lg font-bold text-text-main">Home & Now Playing Appearance</h2>
            </div>
            
            <div className="space-y-6">
              <div>
                <div className="mb-3">
                    <h3 className="text-base font-semibold text-text-main">Home Layout</h3>
                    <p className="text-sm text-text-subtle">Choose the Home screen experience.</p>
                </div>
                <div className="grid gap-3 md:grid-cols-3" role="radiogroup" aria-label="Home layout">
                  {HOME_LAYOUT_OPTIONS.map((option) => {
                    const selected = homeLayoutVariant === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => setHomeLayoutVariant(option.value)}
                        className={`text-left rounded-lg border p-4 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 focus-visible:ring-offset-2 focus-visible:ring-offset-surface-2 ${
                          selected
                            ? 'border-brand bg-brand/10 ring-1 ring-brand/50'
                            : 'border-surface-border bg-surface-1 hover:border-white/20 hover:bg-surface-hover'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-3">
                          <span className="font-semibold text-text-main">{option.label}</span>
                          {selected && <span className="text-xs font-semibold uppercase tracking-wide text-brand">Selected</span>}
                        </div>
                        <p className="mt-2 text-sm text-text-subtle">{option.description}</p>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex items-center justify-between gap-3 border-t border-surface-hover pt-6">
                <div>
                    <h3 className="text-base font-semibold text-text-main">Show Smart Mixes</h3>
                    <p className="text-sm text-text-subtle">Display auto-generated mixes on the Home screen</p>
                </div>
                <ToggleSwitch
                    checked={showSmartMixes}
                    onChange={setShowSmartMixes}
                    aria-label="Show Smart Mixes"
                />
              </div>
              {!isBrowserRuntime && (
                <div className="border-t border-surface-hover pt-6">
                  <div className="flex items-center justify-between gap-4">
                    <h3 className="text-base font-semibold text-text-main">Close Window</h3>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => void closeNativeWindow('quit')}
                    >
                      Quit now
                    </Button>
                  </div>
                  <p className="mt-1 text-sm text-text-subtle">
                    {isMacDesktopApp
                      ? 'This macOS build uses the Dock for minimised windows and closes the app normally.'
                      : 'Choose what the title-bar close button and native close action do. Native close actions update after restarting the app.'}
                  </p>
                  {!isMacDesktopApp && (
                    <div className="mt-3 grid gap-3 md:grid-cols-2" role="radiogroup" aria-label="Close window behavior">
                      {([
                        ['hide', 'Hide to system tray', 'Keep ViiB running in the background.'],
                        ['quit', 'Quit ViiB MediaHub', 'Close the app and stop background playback.'],
                      ] as const).map(([action, label, description]) => {
                        const selected = windowCloseAction === action;
                        return (
                          <button
                            key={action}
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            onClick={() => {
                              setWindowCloseAction(action);
                              void persistNativeWindowCloseAction(action);
                            }}
                            className={`rounded-lg border p-4 text-left transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 ${selected ? 'border-brand bg-brand/10 ring-1 ring-brand/50' : 'border-surface-border bg-surface-1 hover:border-white/20 hover:bg-surface-hover'}`}
                          >
                            <span className="font-semibold text-text-main">{label}</span>
                            <p className="mt-1 text-sm text-text-subtle">{description}</p>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          </section>
        </div>
      )}

      {/* TAB: NAVIGATION */}
      {activeTab === 'navigation' && <SidebarNavigationSettings />}

      {/* TAB: SYSTEM & LOGS */}
      {activeTab === 'system' && (
        <div className="space-y-6 animate-in fade-in duration-200">
          {/* Server Info */}
          <section className="bg-surface-2 rounded-xl p-6 border border-surface-3">
            <div className="flex items-center gap-3 mb-4 text-brand">
                <Server size={20} />
                <h2 className="text-lg font-bold text-text-main">System Environment</h2>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="p-4 rounded-lg bg-surface-1 border border-surface-border flex items-center justify-between">
                <div>
                  <span className="text-text-subtle uppercase font-bold block mb-1">Architecture</span>
                  <span className="font-mono text-sm text-text-main">{isBrowserRuntime ? (backendAvailable ? 'Browser UI + Go API' : 'Browser Standalone') : 'Native Wails (Go Backend)'}</span>
                </div>
                {backendAvailable ? (
                  <span className="p-2 rounded-full bg-success/20 text-success"><Server size={18} /></span>
                ) : (
                  <span className="p-2 rounded-full bg-warning/20 text-warning"><MonitorOff size={18} /></span>
                )}
              </div>

              <div className="p-4 rounded-lg bg-surface-1 border border-surface-border flex items-center justify-between">
                <div>
                  <span className="text-text-subtle uppercase font-bold block mb-1">API Connection</span>
                  <span className={`font-mono text-sm ${backendAvailable ? 'text-success' : 'text-warning'}`}>{backendAvailable ? 'Connected' : 'Unavailable'}</span>
                </div>
                {backendAvailable ? <Server size={18} className="text-success" /> : <MonitorOff size={18} className="text-warning" />}
              </div>

              <div className="p-4 rounded-lg bg-surface-1 border border-surface-border flex items-center justify-between">
                <div>
                  <span className="text-text-subtle uppercase font-bold block mb-1">Active Folders</span>
                  <span className="font-mono text-sm text-text-main">{scanFolders.length} Configured Folder{scanFolders.length !== 1 ? 's' : ''}</span>
                </div>
                <FolderOpen size={18} className="text-brand" />
              </div>
            </div>
          </section>

          {/* Support Bundle */}
          <section className="bg-surface-2 rounded-xl p-6 border border-surface-3">
            <div className="flex items-center gap-3 mb-3 text-brand">
              <FileArchive size={20} />
              <h2 className="text-lg font-bold text-text-main">Support Bundle</h2>
            </div>
            <p className="text-sm text-text-subtle mb-4">
              Create a ZIP file to email to the developer when reporting an error. It contains version and platform information plus bounded diagnostic records for supported operations.
            </p>
            <div className="rounded-lg bg-surface-1 border border-surface-border p-4 mb-4 text-xs text-text-subtle space-y-1">
              <p className="font-bold text-text-main">Privacy</p>
              <p>The bundle excludes your media database, music, artwork, playlists, scan-folder list, and credential values. Free-form log messages, track details, paths and stacks are omitted. Only recognized diagnostic fields are included; unrecognized entries are dropped. You can review the ZIP before sending it.</p>
            </div>
            <Button
              variant="primary"
              onClick={createSupportBundle}
              disabled={!backendAvailable || supportBundleStatus === 'working'}
              leftIcon={supportBundleStatus === 'working' ? <Loader2 size={16} className="animate-spin" /> : <FileArchive size={16} />}
              className="text-sm font-bold"
            >
              {supportBundleStatus === 'working' ? 'Creating Bundle...' : 'Create Support Bundle'}
            </Button>
            {!backendAvailable && <p className="mt-3 text-xs text-warning">The Go backend must be connected to create a support bundle.</p>}
            {supportBundleMessage && (
              <p className={`mt-3 text-xs break-all ${supportBundleStatus === 'error' ? 'text-error' : 'text-success'}`}>
                {supportBundleMessage}
              </p>
            )}
          </section>

          {/* Debug Console */}
          <section className="bg-surface-2 rounded-xl p-6 border border-surface-3">
              <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-3 text-brand">
                      <Terminal size={20} />
                      <h2 className="text-lg font-bold text-text-main">Debug Console</h2>
                  </div>
                  <Button
                    variant="ghost"
                    onClick={clearLogs}
                    leftIcon={<XCircle size={14} />}
                    className="px-0 py-0 text-xs text-text-secondary hover:text-text-main"
                  >
                      Clear Logs
                  </Button>
              </div>
              
              <div className="bg-surface-1 border border-surface-border rounded-lg p-4 h-64 overflow-y-auto font-mono text-xs">
                  {logs.length === 0 ? (
                      <div className="text-surface-slider text-center italic mt-10">No in-app events recorded yet. Backend connection and request failures are shown where they occur.</div>
                  ) : (
                      logs.map((log) => (
                          <div key={log.id} className="mb-2 last:mb-0 border-b border-surface-3 pb-2 last:border-0 last:pb-0">
                              <div className="flex items-start gap-2">
                                  <span className="text-surface-slider whitespace-nowrap">{new Date(log.timestamp).toLocaleTimeString()}</span>
                                  <span className={`font-bold uppercase w-16 ${getLogColor(log.level)}`}>[{log.level}]</span>
                                  <span className="text-text-subtle break-all">{log.message}</span>
                              </div>
                              {log.details && (
                                  <div className="ml-24 mt-1 text-text-subtle break-all">
                                      {JSON.stringify(log.details)}
                                  </div>
                              )}
                          </div>
                      ))
                  )}
              </div>
              <p className="text-[10px] text-surface-slider mt-2">Logs capture in-app enrichment progress, Spotify activity, and app events. Connection failures are shown where they occur.</p>
          </section>
        </div>
      )}

      </div>

      {/* Add Folder Browser Modal */}
      {showFolderBrowser && (
          <div className="fixed inset-0 z-[300] flex items-center justify-center bg-black/80 backdrop-blur-sm animate-in fade-in duration-200">
              <div
                  role="dialog"
                  aria-modal="true"
                  aria-labelledby="settings-folder-browser-title"
                  className="bg-surface-2 border border-surface-border rounded-xl p-6 max-w-2xl w-full mx-4 shadow-2xl max-h-[80vh] flex flex-col"
              >
                  <div className="flex items-center justify-between mb-4">
                      <h2 id="settings-folder-browser-title" className="text-xl font-bold text-white">
                          {folderBrowserPurpose === 'downloads' ? 'Select Download Folder'
                              : folderBrowserPurpose === 'music' ? 'Select Music Folder' : 'Select Stem Library Folder'}
                      </h2>
                      <Button
                          variant="ghost"
                          onClick={closeFolderBrowser}
                          disabled={savingDownloadPath}
                          className="p-2"
                          aria-label="Close folder browser"
                      >
                          <X size={20} />
                      </Button>
                  </div>

                  <div className="bg-surface-1 border border-surface-border rounded-lg p-3 mb-4 font-mono text-sm text-text-main truncate">
                      {browserPath || (loadingBrowser ? 'Loading…' : 'No folder selected')}
                  </div>

                  {browserError && <p role="alert" className="mb-3 text-sm text-error">{browserError}</p>}
                  {folderBrowserPurpose === 'downloads' && downloadPathError && (
                      <p role="alert" className="mb-3 text-sm text-error">{downloadPathError}</p>
                  )}
                  <div className="flex-1 overflow-y-auto bg-surface-1 border border-surface-border rounded-lg mb-4 min-h-[300px]">
                      {loadingBrowser ? (
                          <div className="flex items-center justify-center gap-2 h-full text-text-subtle" role="status">
                              <Loader2 size={24} className="animate-spin text-brand" />
                              <span>Loading folders…</span>
                          </div>
                      ) : (
                          <div className="divide-y divide-surface-border">
                              {browserEntries.map((entry, idx) => {
                                  const isRoot = isDriveLetter(entry.name);
                                  return (
                                      <Button
                                          variant="ghost"
                                          key={`${entry.path}-${idx}`}
                                          onClick={() => navigateFolder(entry.path)}
                                          disabled={savingDownloadPath}
                                          className="w-full justify-start gap-3 p-3 hover:bg-surface-hover transition-colors text-left"
                                          aria-label={isRoot ? `${entry.name} drive` : entry.name}
                                      >
                                          {isRoot ? (
                                              <HardDrive size={18} className="text-brand flex-shrink-0" />
                                          ) : (
                                              <FolderOpen size={18} className="text-brand flex-shrink-0" />
                                          )}
                                          <span className="text-text-main truncate font-medium">{entry.name}</span>
                                          {isRoot && <span className="text-xs text-text-subtle ml-auto">Drive</span>}
                                      </Button>
                                  );
                              })}
                              {browserEntries.length === 0 && !browserError && (
                                  <div className="p-4 text-center text-text-subtle">No subfolders found</div>
                              )}
                          </div>
                      )}
                  </div>

                  <div className="flex items-center justify-end gap-3">
                      <Button variant="ghost" onClick={closeFolderBrowser} disabled={savingDownloadPath}>
                          Cancel
                      </Button>
                      <Button
                          variant="primary"
                          accent="brand"
                          onClick={selectCurrentFolder}
                          disabled={!browserPath || browserPath === 'Drives' || loadingBrowser || savingStemLocations || savingDownloadPath}
                          leftIcon={folderBrowserPurpose === 'downloads' ? <FolderOpen size={16} /> : <Plus size={16} />}
                          className="px-6 py-2 font-bold"
                      >
                          {folderBrowserPurpose === 'downloads' ? (savingDownloadPath ? 'Saving…' : 'Select This Folder')
                              : folderBrowserPurpose === 'music' ? 'Add This Folder' : 'Use This Folder'}
                      </Button>
                  </div>
              </div>
          </div>
      )}

      {/* Custom Confirmation Modal */}
      {showResetConfirm && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm animate-in fade-in duration-200" onClick={() => { if (!isResetting) setShowResetConfirm(false); }}>
              <div ref={resetDialogRef} role="dialog" aria-modal="true" aria-labelledby="reset-library-dialog-title" tabIndex={-1} onClick={(e) => e.stopPropagation()} className="bg-surface-2 border border-surface-border rounded-xl p-6 max-w-md w-full shadow-2xl scale-100">
                  <div className="flex items-center gap-4 text-error mb-4">
                      <AlertTriangle size={32} />
                      <h2 id="reset-library-dialog-title" className="text-xl font-bold text-white">Reset Library?</h2>
                  </div>
                  <p className="text-text-secondary mb-6 leading-relaxed">
                      Are you sure you want to delete your entire music library? This will remove all songs, playlists, and cached metadata from the database. <br/><br/>
                      <span className="text-error font-bold">This action cannot be undone.</span>
                  </p>
                  
                  <div className="flex items-center justify-end gap-3">
                      <Button
                          variant="ghost"
                          onClick={() => setShowResetConfirm(false)}
                          disabled={isResetting}
                      >
                          Cancel
                      </Button>
                      <Button
                          variant="primary"
                          accent="destructive"
                          onClick={confirmResetLibrary}
                          disabled={isResetting}
                          leftIcon={isResetting ? <Loader2 size={16} className="animate-spin" /> : undefined}
                          className="px-6 py-2 font-bold text-white"
                      >
                          {isResetting ? 'Resetting...' : 'Yes, Delete Everything'}
                      </Button>
                  </div>
              </div>
          </div>
      )}
    </Page>
  );
};
