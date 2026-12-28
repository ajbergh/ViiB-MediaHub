/**
 * ViiB MediaHub - Player Component
 * 
 * Main audio player interface displayed at the bottom of the screen.
 * Provides playback controls, progress bar, volume, and quick access to features.
 * 
 * Features:
 * - Dual audio elements for crossfade transitions
 * - Album artwork with Now Playing expansion
 * - Play/pause, next/previous, shuffle, repeat controls
 * - Seekable progress bar with time display
 * - Volume slider with mute toggle
 * - Queue and equalizer panel toggles
 * - Sleep timer with volume fade
 * - Visualizer display (when enabled)
 * - Skinny player mode with optional native always-on-top pinning
 * - Responsive layout: stacks controls on narrow screens
 * - Hidden secondary controls on mobile (shuffle, repeat, EQ)
 * - Windows SMTC integration via Media Session API
 * 
 * Keyboard shortcuts are handled by useKeyboardNavigation hook in Layout.
 * Integrates with useAudioPlayer hook for audio state management.
 * Uses useMediaSession hook for Windows media controls integration.
 * 
 * @module Player
 */

import React, { lazy, Suspense, useRef, useState } from 'react';
import { useStore } from '../store';
import { useAudioPlayer } from '../hooks/useAudioPlayer';
import { podcastsAPI, type PodcastGlobalPlaybackSettings, type PodcastShowPlaybackSettings } from '../services/podcasts';
import { Play, Pause, SkipBack, SkipForward, Repeat, Repeat1, Shuffle, Volume2, ListMusic, Maximize2, Minimize2, Pin, PinOff, SlidersHorizontal, Loader2, AlertCircle, RefreshCw, Wifi, Moon, Info, Bookmark } from 'lucide-react';
import { formatTime, generateGradient, getAudioFormatInfo } from '../utils';
import { ContextMenuType, Song } from '../types';
import { Visualizer } from './Visualizer';
import { EqualizerPanel } from './Equalizer';
import { SleepTimer, useSleepTimer } from './SleepTimer';
import { useMediaSession } from '../hooks/useMediaSession';
import { Button } from './ui/Button';
import { VIIB_COLOR_VALUES } from './ui/tokens';
import { isNativeWindowRuntimeAvailable } from '../services/skinnyWindowService';

const NowPlaying = lazy(() => import('./NowPlaying').then(module => ({ default: module.NowPlaying })));

const skinnyDragStyle = { '--wails-draggable': 'drag' } as React.CSSProperties;
const skinnyNoDragStyle = { '--wails-draggable': 'no-drag' } as React.CSSProperties;

type SkinnyPlayerProps = {
  currentSong: Song | null;
  currentTime: number;
  duration: number;
  isPlaying: boolean;
  isBuffering: boolean;
  volume: number;
  isVisualizerEnabled: boolean;
  lowPowerVisuals?: boolean;
  isAlwaysOnTop: boolean;
  skipBackSeconds: number;
  skipForwardSeconds: number;
  onPrevious: () => void;
  onTogglePlay: () => void;
  onNext: () => void;
  onSeek: (time: number) => void;
  onVolumeChange: (volume: number) => void;
  onAlwaysOnTopChange: (enabled: boolean) => void;
  onExit: () => void;
};

/** Compact player used when the desktop app is reduced to a slim control strip. */
const SkinnyPlayer: React.FC<SkinnyPlayerProps> = ({
  currentSong,
  currentTime,
  duration,
  isPlaying,
  isBuffering,
  volume,
  isVisualizerEnabled,
  lowPowerVisuals,
  isAlwaysOnTop,
  skipBackSeconds,
  skipForwardSeconds,
  onPrevious,
  onTogglePlay,
  onNext,
  onSeek,
  onVolumeChange,
  onAlwaysOnTopChange,
  onExit,
}) => {
  const hasSong = Boolean(currentSong);
  const hasNativeWindowControls = isNativeWindowRuntimeAvailable();

  return (
    <div
      className="h-[108px] min-h-[108px] border-y border-surface-3 bg-surface-1 shadow-lg shadow-black/20"
      style={hasNativeWindowControls ? skinnyDragStyle : undefined}
    >
      <div className="flex h-full w-full min-w-0 items-center gap-3 px-3 sm:px-4">
        <div
          className="h-16 w-16 flex-shrink-0 overflow-hidden rounded-md bg-surface-2 shadow-md"
          style={{ background: !currentSong?.coverUrl ? generateGradient(currentSong?.album || '') : undefined }}
        >
          {currentSong?.coverUrl ? (
            <img src={currentSong.coverUrl} alt={`Cover for ${currentSong.album}`} className="h-full w-full object-cover" />
          ) : (
            <div className="h-full w-full bg-surface-0/20" aria-hidden="true" />
          )}
        </div>

        <div className="min-w-[8rem] flex-1 overflow-hidden">
          <p className="truncate text-sm font-semibold text-text-main">
            {currentSong?.title || 'Nothing playing'}
          </p>
          <p className="truncate text-xs text-text-secondary">
            {currentSong ? `${currentSong.artist} · ${currentSong.album}` : 'Choose a song to start listening'}
          </p>
        </div>

        <div className="flex flex-shrink-0 items-center gap-1 sm:gap-2" style={skinnyNoDragStyle}>
          <Button
            onClick={onPrevious}
            disabled={!hasSong}
            variant="ghost"
            className="h-9 w-9 rounded-full p-0"
            aria-label="Previous track"
            title="Previous track"
          >
            <SkipBack size={19} className="fill-current" />
          </Button>
          {currentSong?.source === 'podcast' && <Button
            onClick={() => onSeek(Math.max(0, currentTime - skipBackSeconds))}
            disabled={!duration}
            variant="ghost"
            className="h-9 rounded-full px-1 text-xs font-semibold"
            aria-label={`Back ${skipBackSeconds} seconds`}
            title={`Back ${skipBackSeconds} seconds`}
          >−{skipBackSeconds}s</Button>}
          <Button
            onClick={onTogglePlay}
            disabled={!hasSong}
            variant="primary"
            accent="playback"
            className="h-10 w-10 rounded-full p-0"
            aria-label={isPlaying ? 'Pause' : 'Play'}
            title={isPlaying ? 'Pause' : 'Play'}
          >
            {isBuffering && currentSong?.isStreaming ? (
              <Loader2 size={19} className="animate-spin text-surface-0/70" />
            ) : isPlaying ? (
              <Pause size={19} className="fill-current" />
            ) : (
              <Play size={19} className="ml-0.5 fill-current" />
            )}
          </Button>
          {currentSong?.source === 'podcast' && <Button
            onClick={() => onSeek(Math.min(duration, currentTime + skipForwardSeconds))}
            disabled={!duration}
            variant="ghost"
            className="h-9 rounded-full px-1 text-xs font-semibold"
            aria-label={`Forward ${skipForwardSeconds} seconds`}
            title={`Forward ${skipForwardSeconds} seconds`}
          >+{skipForwardSeconds}s</Button>}
          <Button
            onClick={onNext}
            disabled={!hasSong}
            variant="ghost"
            className="h-9 w-9 rounded-full p-0"
            aria-label="Next track"
            title="Next track"
          >
            <SkipForward size={19} className="fill-current" />
          </Button>
        </div>

        <div className="hidden min-w-[180px] flex-[1.4] items-center gap-2 text-[11px] text-text-secondary md:flex" style={skinnyNoDragStyle}>
          <span className="w-9 text-right font-mono">{formatTime(currentTime)}</span>
          <div className="relative flex-1 h-6 flex items-center">
            <div className="w-full h-1 rounded-lg bg-surface-slider pointer-events-none" />
            <input
              type="range"
              min="0"
              max={duration || 100}
              value={currentTime}
              disabled={!hasSong}
              onChange={(event) => onSeek(Number(event.target.value))}
              aria-label="Seek position"
              aria-valuetext={`${formatTime(currentTime)} of ${formatTime(duration)}`}
              className="absolute inset-0 h-6 w-full cursor-pointer appearance-none bg-transparent disabled:cursor-default [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-text-main"
            />
          </div>
          <span className="w-9 font-mono">{formatTime(duration)}</span>
        </div>

        <div className="hidden min-w-[64px] w-24 lg:w-28 flex-shrink-0 items-center gap-2 sm:flex" style={skinnyNoDragStyle}>
          <Volume2 size={17} className="text-text-secondary shrink-0" aria-hidden="true" />
          <div className="relative flex-1 h-6 flex items-center">
            <div className="w-full h-1 rounded-lg bg-surface-slider pointer-events-none" />
            <input
              type="range"
              min="0"
              max="1"
              step="0.05"
              value={volume}
              onChange={(event) => onVolumeChange(Number(event.target.value))}
              aria-label="Volume"
              aria-valuetext={`${Math.round(volume * 100)} percent`}
              className="absolute inset-0 h-6 w-full cursor-pointer appearance-none bg-transparent [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-text-main"
            />
          </div>
        </div>

        <div className="hidden h-8 w-20 flex-shrink-0 items-end pb-1 xl:flex" title="Spectrum Analyzer">
          {isVisualizerEnabled && (
            <Visualizer mode="SPECTRUM" active={isPlaying} lowPower={lowPowerVisuals} barColor={VIIB_COLOR_VALUES.playbackGreen} />
          )}
        </div>

        <div className="flex flex-shrink-0 items-center gap-1 border-l border-surface-3 pl-2" style={skinnyNoDragStyle}>
          <Button
            onClick={() => onAlwaysOnTopChange(!isAlwaysOnTop)}
            disabled={!hasNativeWindowControls}
            variant="ghost"
            className={`h-9 w-9 rounded-lg p-0 ${
              isAlwaysOnTop
                ? 'bg-accent-green text-surface-0 shadow-md shadow-accent-green/20 ring-1 ring-accent-green'
                : 'text-text-secondary hover:bg-surface-2 hover:text-text-main'
            }`}
            aria-label={isAlwaysOnTop ? 'Disable always on top' : 'Keep window always on top'}
            aria-pressed={isAlwaysOnTop}
            title={hasNativeWindowControls ? (isAlwaysOnTop ? 'Disable always on top' : 'Keep window always on top') : 'Always on top is available in the desktop app'}
          >
            {isAlwaysOnTop ? (
              <Pin size={17} fill="currentColor" strokeWidth={2.5} aria-hidden="true" />
            ) : (
              <PinOff size={17} strokeWidth={2} aria-hidden="true" />
            )}
          </Button>
          <Button
            onClick={onExit}
            variant="ghost"
            className="h-9 w-9 rounded-full p-0"
            aria-label="Exit skinny player mode"
            title="Exit skinny player mode"
          >
            <Maximize2 size={17} aria-hidden="true" />
          </Button>
        </div>
      </div>
    </div>
  );
};

export const Player: React.FC = () => {
  const currentSong = useStore(state => state.currentSong);
  const songs = useStore(state => state.songs);
  const isPlaying = useStore(state => state.isPlaying);
  const togglePlay = useStore(state => state.togglePlay);
  const nextSong = useStore(state => state.nextSong);
  const prevSong = useStore(state => state.prevSong);
  const shuffleEnabled = useStore(state => state.shuffleEnabled);
  const repeatMode = useStore(state => state.repeatMode);
  const toggleShuffle = useStore(state => state.toggleShuffle);
  const cycleRepeatMode = useStore(state => state.cycleRepeatMode);
  const volume = useStore(state => state.volume);
  const setVolume = useStore(state => state.setVolume);
  const isQueueOpen = useStore(state => state.isQueueOpen);
  const setQueueOpen = useStore(state => state.setQueueOpen);
  const queue = useStore(state => state.queue);
  const isNowPlayingOpen = useStore(state => state.isNowPlayingOpen);
  const setNowPlayingOpen = useStore(state => state.setNowPlayingOpen);
  const openContextMenu = useStore(state => state.openContextMenu);
  const audioSettings = useStore(state => state.audioSettings);
  const toggleEqPanel = useStore(state => state.toggleEqPanel);
  const isBuffering = useStore(state => state.isBuffering);
  const bufferProgress = useStore(state => state.bufferProgress);
  const streamError = useStore(state => state.streamError);
  const retryStream = useStore(state => state.retryStream);
  const clearStreamError = useStore(state => state.clearStreamError);
  const openSongInfoModal = useStore(state => state.openSongInfoModal);
  const isSkinnyMode = useStore(state => state.isSkinnyMode);
  const isSkinnyAlwaysOnTop = useStore(state => state.isSkinnyAlwaysOnTop);
  const setSkinnyMode = useStore(state => state.setSkinnyMode);
  const setSkinnyAlwaysOnTop = useStore(state => state.setSkinnyAlwaysOnTop);
  
  // Sleep timer state
  const [isSleepTimerOpen, setIsSleepTimerOpen] = useState(false);
  const sleepTimer = useSleepTimer();
  const sleepOnEndRef = useRef(sleepTimer.onSongEnd);
  sleepOnEndRef.current = sleepTimer.onSongEnd;

  const { 
      primaryRef, secondaryRef,
      currentTime, duration, handleTimeUpdate, handleLoadedMetadata, handlePause, handleEnded, seek 
  } = useAudioPlayer({
      onBeforeAdvance: () => sleepOnEndRef.current(),
  });

  // Podcast long-form controls share the existing dual HTMLAudio transport.
  // Music/Plex return to 1x while each show can override the global podcast speed.
  const isPodcast = currentSong?.source === 'podcast';
  const [isBookmarking, setIsBookmarking] = useState(false);
  const [globalPodcastSettings, setGlobalPodcastSettings] = useState<PodcastGlobalPlaybackSettings>({
    defaultSpeed: 1,
    skipBackSeconds: 15,
    skipForwardSeconds: 30,
  });
  const [podcastPlaybackRate, setPodcastPlaybackRate] = useState(1);
  const manualRateOverrideRef = useRef(false);

  React.useEffect(() => {
    const onPodcastSeek = (event: Event) => {
      const detail = (event as CustomEvent<{ episodeId?: string; seconds?: number }>).detail;
      if (!detail || typeof detail.seconds !== 'number' || !Number.isFinite(detail.seconds)) return;
      const active = useStore.getState().currentSong;
      if (active?.source !== 'podcast' || !active.podcastEpisodeId) return;
      if (detail.episodeId && detail.episodeId !== active.podcastEpisodeId) return;
      seek(Math.max(0, detail.seconds));
    };
    window.addEventListener('viib:podcast-seek', onPodcastSeek);
    return () => window.removeEventListener('viib:podcast-seek', onPodcastSeek);
  }, [seek]);

  const handleQuickBookmark = async () => {
    const active = useStore.getState().currentSong;
    if (active?.source !== 'podcast' || !active.podcastEpisodeId || isBookmarking) return;
    setIsBookmarking(true);
    const positionMs = Math.max(0, Math.round(currentTime * 1000));
    try {
      const { bookmark } = await podcastsAPI.createBookmark(active.podcastEpisodeId, positionMs, '');
      window.dispatchEvent(new CustomEvent('viib:podcast-bookmark-created', {
        detail: { episodeId: active.podcastEpisodeId, bookmark },
      }));
      useStore.getState().showToast({
        type: 'success',
        message: `Bookmarked at ${formatTime(positionMs / 1000)}`,
        duration: 2500,
      });
    } catch {
      useStore.getState().showToast({
        type: 'error',
        message: 'Failed to save bookmark',
      });
    } finally {
      setIsBookmarking(false);
    }
  };

  // Re-registers the listeners when the global default changes, which is cheap
  // and keeps `globalPodcastSettings.defaultSpeed` fresh without a stale closure.
  const globalPodcastDefaultsRef = useRef(globalPodcastSettings.defaultSpeed);
  globalPodcastDefaultsRef.current = globalPodcastSettings.defaultSpeed;

  React.useEffect(() => {
    const controller = new AbortController();
    void podcastsAPI.getGlobalSettings(controller.signal)
      .then(({ playback }) => {
        if (!controller.signal.aborted) setGlobalPodcastSettings(playback);
      })
      .catch(() => { /* Keep default podcast intervals when backend settings are unavailable. */ });
    const onGlobalChanged = (event: Event) => {
      const detail = (event as CustomEvent<PodcastGlobalPlaybackSettings>).detail;
      if (detail) setGlobalPodcastSettings(detail);
    };
    const onShowChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ feedId: string; settings: PodcastShowPlaybackSettings }>).detail;
      if (!detail) return;
      const active = useStore.getState().currentSong;
      if (active?.source === 'podcast' && active.podcastFeedId === detail.feedId && !manualRateOverrideRef.current) {
        setPodcastPlaybackRate(detail.settings.defaultSpeed > 0 ? detail.settings.defaultSpeed : globalPodcastDefaultsRef.current);
      }
    };
    window.addEventListener('viib:podcast-playback-settings-changed', onGlobalChanged);
    window.addEventListener('viib:podcast-show-settings-changed', onShowChanged);
    return () => {
      controller.abort();
      window.removeEventListener('viib:podcast-playback-settings-changed', onGlobalChanged);
      window.removeEventListener('viib:podcast-show-settings-changed', onShowChanged);
    };
  }, []);

  React.useEffect(() => {
    manualRateOverrideRef.current = false;
    if (currentSong?.source !== 'podcast') return;
    const showSpeed = currentSong.podcastDefaultSpeed;
    setPodcastPlaybackRate(showSpeed && showSpeed > 0 ? showSpeed : globalPodcastSettings.defaultSpeed);
  }, [currentSong?.id, currentSong?.source, currentSong?.podcastDefaultSpeed]);

  React.useEffect(() => {
    if (manualRateOverrideRef.current || currentSong?.source !== 'podcast') return;
    if (!(currentSong.podcastDefaultSpeed && currentSong.podcastDefaultSpeed > 0)) {
      setPodcastPlaybackRate(globalPodcastSettings.defaultSpeed);
    }
  }, [globalPodcastSettings.defaultSpeed, currentSong?.source, currentSong?.podcastDefaultSpeed]);

  const effectivePlaybackRate = isPodcast ? podcastPlaybackRate : 1;
  React.useEffect(() => {
    if (primaryRef.current) primaryRef.current.playbackRate = effectivePlaybackRate;
    if (secondaryRef.current) secondaryRef.current.playbackRate = effectivePlaybackRate;
  }, [effectivePlaybackRate, primaryRef, secondaryRef]);

  // Windows SMTC / Media Session API integration
  // Provides media key support and Windows media overlay controls
  useMediaSession(
    currentTime,
    duration,
    seek,
    effectivePlaybackRate,
    isPodcast ? globalPodcastSettings.skipBackSeconds : 10,
    isPodcast ? globalPodcastSettings.skipForwardSeconds : 10,
  );

  // Keep the media elements mounted while switching layouts so playback and
  // crossfade state are not interrupted by entering or leaving skinny mode.
  const audioElements = (
    <>
      <audio
        ref={primaryRef}
        onTimeUpdate={() => handleTimeUpdate(0)}
        onLoadedMetadata={() => handleLoadedMetadata(0)}
        onPause={() => handlePause(0)}
        onEnded={() => handleEnded(0)}
        crossOrigin="anonymous"
      />
      <audio
        ref={secondaryRef}
        onTimeUpdate={() => handleTimeUpdate(1)}
        onLoadedMetadata={() => handleLoadedMetadata(1)}
        onPause={() => handlePause(1)}
        onEnded={() => handleEnded(1)}
        crossOrigin="anonymous"
      />
    </>
  );

  if (isSkinnyMode) {
    return (
      <>
        {audioElements}
        <SkinnyPlayer
          currentSong={currentSong}
          currentTime={currentTime}
          duration={duration}
          isPlaying={isPlaying}
          isBuffering={isBuffering}
          volume={volume}
          isVisualizerEnabled={audioSettings.visualizerEnabled}
          lowPowerVisuals={audioSettings.lowPowerVisuals}
          isAlwaysOnTop={isSkinnyAlwaysOnTop}
          skipBackSeconds={globalPodcastSettings.skipBackSeconds}
          skipForwardSeconds={globalPodcastSettings.skipForwardSeconds}
          onPrevious={() => prevSong()}
          onTogglePlay={togglePlay}
          onNext={() => nextSong()}
          onSeek={seek}
          onVolumeChange={setVolume}
          onAlwaysOnTopChange={setSkinnyAlwaysOnTop}
          onExit={() => setSkinnyMode(false)}
        />
      </>
    );
  }

  if (!currentSong) {
      return (
          <>
            {audioElements}
            <div className="h-[84px] bg-surface-0 px-3 md:px-4 grid grid-cols-[1fr_auto] md:grid-cols-3 items-center z-50 relative gap-2 md:gap-4 select-none">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-12 h-12 rounded bg-surface-2 flex items-center justify-center flex-shrink-0 border border-surface-border">
                  <ListMusic size={18} className="text-text-subtle" aria-hidden="true" />
                </div>
                <span className="text-xs md:text-sm text-text-subtle truncate">Select a song to start listening</span>
              </div>

              <div className="flex items-center gap-2">
                <div className="flex flex-col items-center gap-1.5 opacity-45 pointer-events-none" aria-hidden="true">
                  <div className="flex items-center gap-3 md:gap-5">
                    <Shuffle size={16} className="hidden md:block text-text-subtle" />
                    <SkipBack size={18} className="text-text-subtle fill-current" />
                    <div className="w-8 h-8 rounded-full bg-text-secondary/40 text-surface-0 flex items-center justify-center">
                      <Play size={16} className="fill-current ml-0.5" />
                    </div>
                    <SkipForward size={18} className="text-text-subtle fill-current" />
                    <Repeat size={16} className="hidden md:block text-text-subtle" />
                  </div>
                  <div className="w-full max-w-md flex items-center justify-center gap-2 text-[11px] text-text-subtle font-mono">
                    <span>0:00</span>
                    <div className="h-1 w-20 sm:w-44 md:w-64 rounded-full bg-surface-3" />
                    <span>0:00</span>
                  </div>
                </div>
                <Button
                  onClick={() => setQueueOpen(!isQueueOpen)}
                  title="Queue"
                  aria-label={`Queue, ${queue.length} ${queue.length === 1 ? 'track' : 'tracks'}`}
                  aria-pressed={isQueueOpen}
                  aria-expanded={isQueueOpen}
                  variant="ghost"
                  className={`md:hidden relative overflow-visible rounded-full p-2 ${isQueueOpen ? 'text-brand bg-surface-2/60' : 'text-text-secondary hover:text-text-main'}`}
                >
                  <ListMusic size={18} aria-hidden="true" />
                  {queue.length > 0 && (
                    <div aria-hidden="true" className="absolute top-0 right-0 min-w-[16px] h-[16px] px-1 bg-brand text-surface-0 text-[9px] leading-none font-bold rounded-full flex items-center justify-center shadow-sm border border-surface-0">
                      {queue.length}
                    </div>
                  )}
                </Button>
              </div>

              <div className="hidden md:flex items-center justify-end gap-2">
                <Button
                  onClick={toggleEqPanel}
                  title="Equalizer"
                  aria-label={`Equalizer ${audioSettings.eqEnabled ? 'enabled' : 'disabled'}`}
                  aria-pressed={audioSettings.eqEnabled}
                  variant="ghost"
                  className={`rounded-full p-2 ${audioSettings.eqEnabled ? 'text-brand' : 'text-text-secondary hover:text-text-main'}`}
                >
                  <SlidersHorizontal size={17} />
                </Button>
                <Button
                  onClick={() => setQueueOpen(!isQueueOpen)}
                  title="Queue"
                  aria-label={`Queue, ${queue.length} ${queue.length === 1 ? 'track' : 'tracks'}`}
                  aria-pressed={isQueueOpen}
                  aria-expanded={isQueueOpen}
                  variant="ghost"
                  className={`relative overflow-visible rounded-full p-2 ${isQueueOpen ? 'text-brand' : 'text-text-secondary hover:text-text-main'}`}
                >
                  <ListMusic size={18} aria-hidden="true" />
                  {queue.length > 0 && (
                    <div aria-hidden="true" className="absolute top-0 right-0 min-w-[16px] h-[16px] px-1 bg-brand text-surface-0 text-[9px] leading-none font-bold rounded-full flex items-center justify-center shadow-sm border border-surface-0">
                      {queue.length}
                    </div>
                  )}
                </Button>
                <div className="flex items-center gap-2 min-w-[64px] w-24 lg:w-32 opacity-50 pointer-events-none" aria-hidden="true">
                  <Volume2 size={18} className="text-text-subtle shrink-0" />
                  <div className="h-1 w-full rounded-full bg-surface-3" />
                </div>
              </div>
            </div>
            <EqualizerPanel />
          </>
      )
  }

  return (
    <>
        {audioElements}
        <div className="h-[84px] bg-surface-0 px-3 md:px-4 grid grid-cols-[1fr_auto] md:grid-cols-3 items-center z-50 relative gap-2 md:gap-4">
        {/* Song Info */}
        <div className="flex items-center gap-3 min-w-0">
            <div 
                className="w-12 h-12 md:w-14 md:h-14 rounded-md overflow-hidden flex-shrink-0 shadow-md cursor-pointer group relative bg-surface-2"
                style={{ background: !currentSong.coverUrl ? generateGradient(currentSong.album) : undefined }}
                onClick={() => setNowPlayingOpen(true)}
                onContextMenu={(e) => openContextMenu(e, ContextMenuType.SONG, currentSong)}
            >
                {!currentSong.coverUrl && <div className="w-full h-full opacity-30"></div>}
                {currentSong.coverUrl && <img src={currentSong.coverUrl} alt="Cover" className="w-full h-full object-cover" />}
                
                <div className="absolute inset-0 bg-surface-0/60 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity">
                    <Maximize2 size={18} className="text-text-main" />
                </div>
            </div>
            <div className="flex flex-col min-w-0">
            <span 
                className="text-text-main font-semibold truncate text-xs md:text-sm hover:underline cursor-pointer"
                onClick={() => setNowPlayingOpen(true)}
                onContextMenu={(e) => openContextMenu(e, ContextMenuType.SONG, currentSong)}
            >
                {currentSong.title}
            </span>
            <span 
                className="text-text-secondary text-xs truncate hover:underline hover:text-text-main cursor-pointer hidden sm:block"
                onContextMenu={(e) => openContextMenu(e, ContextMenuType.ARTIST, {
                    name: currentSong.artist,
                    songCount: songs.filter(s => s.artist === currentSong.artist).length,
                })}
            >
                {currentSong.artist}
            </span>

            {/* Audio Quality & ReplayGain Badges */}
            <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
              {currentSong && (() => {
                const formatInfo = getAudioFormatInfo(currentSong);
                const hasReplayGain = currentSong.replayGainDb !== undefined || audioSettings.normalization;
                return (
                  <>
                    <span
                      className={`inline-flex items-center px-1.5 py-0.2 rounded text-[9px] font-mono font-bold ring-1 ${formatInfo.colorClass}`}
                      title={`Audio Format: ${formatInfo.label}`}
                    >
                      {formatInfo.label}
                    </span>
                    {hasReplayGain && (
                      <span
                        className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded text-[9px] font-mono font-bold bg-accent-blue/15 text-accent-blue ring-1 ring-accent-blue/30"
                        title={
                          currentSong.replayGainDb !== undefined
                            ? `ReplayGain Loudness: ${currentSong.replayGainDb > 0 ? '+' : ''}${currentSong.replayGainDb.toFixed(2)} dB (Peak: ${currentSong.replayPeak?.toFixed(2) || '1.0'})`
                            : 'Loudness Normalization Active'
                        }
                      >
                        <Volume2 size={9} />
                        {currentSong.replayGainDb !== undefined
                          ? `${currentSong.replayGainDb > 0 ? '+' : ''}${currentSong.replayGainDb.toFixed(1)}dB`
                          : 'RG'}
                      </span>
                    )}
                  </>
                );
              })()}
            </div>
            </div>
        </div>

        {/* Controls */}
        <div className="flex flex-col items-center gap-1.5">
            <div className="flex items-center gap-2 sm:gap-3 md:gap-5">
            <Button
                onClick={toggleShuffle}
                variant="ghost"
                aria-pressed={shuffleEnabled}
                className={`hidden md:inline-flex rounded-full p-1.5 ${shuffleEnabled ? 'text-accent-green bg-surface-2/60' : 'text-text-secondary hover:text-text-main'}`}
                title={shuffleEnabled ? 'Shuffle on' : 'Shuffle off'}
                aria-label={shuffleEnabled ? 'Shuffle on' : 'Shuffle off'}
            >
                <Shuffle size={16} />
            </Button>
            <Button onClick={() => prevSong()} variant="ghost" className="rounded-full p-1.5 text-text-secondary hover:text-text-main" aria-label="Previous track">
                <SkipBack size={19} className="fill-current" />
            </Button>
            {isPodcast && <Button onClick={() => seek(Math.max(0, currentTime - globalPodcastSettings.skipBackSeconds))}
                disabled={!duration} variant="ghost" aria-label={`Back ${globalPodcastSettings.skipBackSeconds} seconds`}
                title={`Back ${globalPodcastSettings.skipBackSeconds} seconds`} className="rounded-full px-1.5 py-1 text-xs font-semibold text-text-secondary hover:text-text-main">
                −{globalPodcastSettings.skipBackSeconds}s
            </Button>}
            
            <div className="relative">
                {/* Buffering indicator */}
                {isBuffering && currentSong.isStreaming && (
                    <div className="absolute inset-0 flex items-center justify-center">
                        <div className="w-10 h-10 rounded-full border-2 border-brand/30 border-t-brand animate-spin" />
                    </div>
                )}
                <button
                    type="button"
                    onClick={togglePlay}
                    className="w-8 h-8 md:w-9 md:h-9 rounded-full bg-text-main text-surface-0 flex items-center justify-center hover:scale-105 active:scale-95 transition-transform z-10 relative focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                    aria-label={isPlaying ? 'Pause' : 'Play'}
                >
                    {isBuffering && currentSong.isStreaming ? (
                        <Loader2 size={17} className="animate-spin text-surface-0/70" />
                    ) : isPlaying ? (
                        <Pause size={17} className="fill-current" />
                    ) : (
                        <Play size={17} className="fill-current ml-0.5" />
                    )}
                </button>
            </div>

            {isPodcast && <Button onClick={() => seek(Math.min(duration, currentTime + globalPodcastSettings.skipForwardSeconds))}
                disabled={!duration} variant="ghost" aria-label={`Forward ${globalPodcastSettings.skipForwardSeconds} seconds`}
                title={`Forward ${globalPodcastSettings.skipForwardSeconds} seconds`} className="rounded-full px-1.5 py-1 text-xs font-semibold text-text-secondary hover:text-text-main">
                +{globalPodcastSettings.skipForwardSeconds}s
            </Button>}
            <Button onClick={() => nextSong()} variant="ghost" className="rounded-full p-1.5 text-text-secondary hover:text-text-main" aria-label="Next track">
                <SkipForward size={19} className="fill-current" />
            </Button>
            {isPodcast && <label className="ml-1 text-xs text-text-secondary">
                <span className="sr-only">Podcast playback speed</span>
                <select aria-label="Podcast playback speed" value={podcastPlaybackRate}
                    onChange={event => {
                        manualRateOverrideRef.current = true;
                        setPodcastPlaybackRate(Number(event.target.value));
                    }}
                    className="rounded-md border border-surface-3 bg-surface-2 px-1.5 py-1 text-xs text-text-main">
                    <option value="0.75">0.75×</option>
                    <option value="1">1×</option>
                    <option value="1.25">1.25×</option>
                    <option value="1.5">1.5×</option>
                    <option value="1.75">1.75×</option>
                    <option value="2">2×</option>
                </select>
            </label>}
            <Button
                onClick={cycleRepeatMode}
                variant="ghost"
                aria-pressed={repeatMode !== 'off'}
                className={`hidden md:inline-flex rounded-full p-1.5 ${repeatMode !== 'off' ? 'text-accent-green bg-surface-2/60' : 'text-text-secondary hover:text-text-main'}`}
                title={repeatMode === 'one' ? 'Repeat one' : repeatMode === 'all' ? 'Repeat all' : 'Repeat off'}
                aria-label={repeatMode === 'one' ? 'Repeat one' : repeatMode === 'all' ? 'Repeat all' : 'Repeat off'}
            >
                {repeatMode === 'one' ? <Repeat1 size={16} /> : <Repeat size={16} />}
            </Button>
            <Button
                onClick={() => setQueueOpen(!isQueueOpen)}
                title="Queue"
                aria-label={`Queue, ${queue.length} ${queue.length === 1 ? 'track' : 'tracks'}`}
                aria-pressed={isQueueOpen}
                aria-expanded={isQueueOpen}
                variant="ghost"
                className={`md:hidden relative overflow-visible rounded-full p-2 ${isQueueOpen ? 'text-accent-green bg-surface-2/60' : 'text-text-secondary hover:text-text-main'}`}
            >
                <ListMusic size={18} aria-hidden="true" />
                {queue.length > 0 && (
                    <div aria-hidden="true" className="absolute top-0 right-0 min-w-[16px] h-[16px] px-1 bg-brand text-surface-0 text-[9px] leading-none font-bold rounded-full flex items-center justify-center shadow-sm border border-surface-0">
                        {queue.length}
                    </div>
                )}
            </Button>
            </div>
            
            {/* Progress bar with buffer indication */}
            <div className="w-full max-w-md flex items-center gap-2 text-xs text-text-secondary">
            <span className="w-10 text-right font-mono" aria-hidden="true">{formatTime(currentTime)}</span>
            
            {/* Error state - show error with retry */}
            {streamError && currentSong?.isStreaming ? (
                <div className="flex-1 flex items-center gap-2 px-2">
                    <AlertCircle size={14} className="text-accent-crimson flex-shrink-0" />
                    <span className="text-accent-crimson text-xs truncate">{streamError.message}</span>
                    {streamError.canRetry && (
                        <Button
                            onClick={() => retryStream()}
                            title="Retry playback"
                            variant="secondary"
                            className="h-7 px-2 py-0.5 text-xs rounded-md"
                            leftIcon={<RefreshCw size={12} aria-hidden="true" />}
                        >
                            Retry
                        </Button>
                    )}
                </div>
            ) : (
                <div className="flex-1 relative h-6 flex items-center">
                    <div className="w-full h-1 bg-surface-slider rounded-lg pointer-events-none" />
                    {/* Buffer progress background for streaming tracks */}
                    {currentSong?.isStreaming && bufferProgress < 100 && (
                        <div 
                            className="absolute top-1/2 -translate-y-1/2 left-0 h-1 bg-accent-green/20 rounded-lg transition-all duration-300 pointer-events-none"
                            style={{ width: `${bufferProgress}%` }}
                        />
                    )}
                    
                    {/* Main progress slider */}
                    <input
                        type="range"
                        min="0"
                        max={duration || 100}
                        value={currentTime}
                        onChange={(e) => seek(Number(e.target.value))}
                        aria-label="Seek position"
                        aria-valuemin={0}
                        aria-valuemax={duration || 100}
                        aria-valuenow={currentTime}
                        aria-valuetext={`${formatTime(currentTime)} of ${formatTime(duration)}`}
                        className="absolute inset-0 w-full h-6 bg-transparent appearance-none cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-text-main hover:[&::-webkit-slider-thumb]:scale-110 z-10"
                    />
                </div>
            )}
            
            <span className="w-10 font-mono" aria-hidden="true">{formatTime(duration)}</span>
            
            {/* Streaming indicator */}
            {currentSong?.isStreaming && !streamError && (
                <div className="flex items-center gap-1 text-accent-green" title={isBuffering ? 'Buffering...' : 'Streaming'}>
                    {isBuffering ? (
                        <Loader2 size={12} className="animate-spin" />
                    ) : (
                        <Wifi size={12} />
                    )}
                </div>
            )}
            </div>
        </div>

        {/* Volume & Extras - Hidden on mobile, shown on tablet+ */}
        <div className="hidden md:flex items-center justify-end gap-3">
            {isPodcast && currentSong.podcastEpisodeId && (
                <Button
                    onClick={() => void handleQuickBookmark()}
                    disabled={isBookmarking}
                    title="Bookmark current moment"
                    aria-label="Bookmark current moment"
                    variant="ghost"
                    className="rounded-full p-2 text-text-secondary hover:text-brand"
                >
                    {isBookmarking ? <Loader2 size={18} className="animate-spin" /> : <Bookmark size={18} />}
                </Button>
            )}

            {/* Song Info Properties */}
            <Button
                onClick={() => currentSong && openSongInfoModal(currentSong)}
                title="Song Information & Properties"
                aria-label="Song Information & Properties"
                variant="ghost"
                className="rounded-full p-2 text-text-secondary hover:text-text-main"
            >
                <Info size={18} />
            </Button>

            <Button
                onClick={() => setSkinnyMode(true)}
                title="Enter skinny player mode"
                aria-label="Enter skinny player mode"
                variant="ghost"
                className="rounded-full p-2 text-text-secondary hover:text-text-main"
            >
                <Minimize2 size={18} />
            </Button>

            {/* Sleep Timer Toggle */}
            <Button 
                onClick={() => setIsSleepTimerOpen(true)}
                title="Sleep Timer"
                aria-label={`Sleep Timer ${sleepTimer.timerState.mode !== 'off' ? 'active' : ''}`}
                variant="ghost"
                className={`rounded-full p-2 ${sleepTimer.timerState.mode !== 'off' ? 'text-accent-green bg-surface-2/60' : ''}`}
            >
                <Moon size={18} />
            </Button>

            {/* EQ Toggle */}
            <Button 
                onClick={toggleEqPanel}
                title="Equalizer"
                aria-label={`Equalizer ${audioSettings.eqEnabled ? 'enabled' : 'disabled'}`}
                aria-pressed={audioSettings.eqEnabled}
                variant="ghost"
                className={`rounded-full p-2 ${audioSettings.eqEnabled ? 'text-accent-green bg-surface-2/60' : ''}`}
            >
                <SlidersHorizontal size={18} />
            </Button>

            {/* Mini Visualizer - Hidden on smaller screens */}
            <div className="hidden lg:flex w-20 h-8 mx-1 items-end opacity-90 pb-1" title="Spectrum Analyzer">
                {audioSettings.visualizerEnabled && (
                    <Visualizer mode="SPECTRUM" active={isPlaying && !isNowPlayingOpen} lowPower={audioSettings.lowPowerVisuals} barColor={VIIB_COLOR_VALUES.playbackGreen} />
                )}
            </div>

            <Button
                onClick={() => setQueueOpen(!isQueueOpen)}
                title="Queue"
                aria-label={`Queue, ${queue.length} ${queue.length === 1 ? 'track' : 'tracks'}`}
                aria-pressed={isQueueOpen}
                aria-expanded={isQueueOpen}
                variant="ghost"
                className={`relative overflow-visible rounded-full p-2 ${isQueueOpen ? 'text-accent-green bg-surface-2/60' : ''}`}
            >
                <ListMusic size={20} aria-hidden="true" />
                {queue.length > 0 && (
                    <div aria-hidden="true" className="absolute top-0 right-0 min-w-[16px] h-[16px] px-1 bg-brand text-surface-0 text-[9px] leading-none font-bold rounded-full flex items-center justify-center shadow-sm border border-surface-0">
                        {queue.length}
                    </div>
                )}
            </Button>

            <div className="flex items-center gap-2 min-w-[64px] w-24 lg:w-32 group">
                <Volume2 size={20} aria-hidden="true" className="text-text-secondary group-hover:text-text-main shrink-0" />
                <div className="flex-1 relative h-6 flex items-center">
                    <div className="w-full h-1 bg-surface-slider rounded-lg pointer-events-none opacity-60 group-hover:opacity-100 transition-opacity" />
                    <input
                        type="range"
                        min="0"
                        max="1"
                        step="0.05"
                        value={volume}
                        onChange={(e) => setVolume(parseFloat(e.target.value))}
                        aria-label="Volume"
                        aria-valuetext={`${Math.round(volume * 100)} percent`}
                        className="absolute inset-0 w-full h-6 bg-transparent appearance-none cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-text-main opacity-60 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity"
                    />
                </div>
            </div>
        </div>
        </div>

        {isNowPlayingOpen && (
          <Suspense fallback={null}>
            <NowPlaying 
                currentTime={currentTime} 
                duration={duration} 
                onSeek={seek}
            />
          </Suspense>
        )}
        
        <EqualizerPanel />
        
        <SleepTimer 
            isOpen={isSleepTimerOpen}
            onClose={() => setIsSleepTimerOpen(false)}
            timerState={sleepTimer.timerState}
            setTimer={sleepTimer.setTimer}
            setTimerBySongs={sleepTimer.setTimerBySongs}
            setTimerEndOfSong={sleepTimer.setTimerEndOfSong}
            cancelTimer={sleepTimer.cancelTimer}
            getRemainingTime={sleepTimer.getRemainingTime}
        />
    </>
  );
};
