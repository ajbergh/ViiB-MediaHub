/**
 * ViiB MediaHub - Sleep Timer Component
 * 
 * Floating dialog for setting a sleep timer with volume fade.
 * 
 * Features:
 * - Preset time options (15, 30, 45, 60, 90, 120 minutes)
 * - Custom time input
 * - "End of current song" option
 * - "After X songs" option
 * - Gradual volume fade before stopping (last 30 seconds)
 * - Cancel/extend active timer
 * 
 * @module SleepTimer
 */

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { X, Moon, Clock, Music, Timer, Plus, Minus } from 'lucide-react';
import { useStore } from '../store';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { VIIB } from './ui/tokens';

interface SleepTimerProps {
    isOpen: boolean;
    onClose: () => void;
}

export type SleepTimerMode = 'off' | 'time' | 'songs' | 'endOfSong';

export interface SleepTimerState {
    mode: SleepTimerMode;
    endTime: number | null; // timestamp when timer ends
    songsRemaining: number | null;
    fadeStarted: boolean;
    originalVolume: number | null;
}

/**
 * useSleepTimer - React hook to manage the sleep timer lifecycle.
 *
 * Returns:
 *  - timerState: SleepTimerState - Current state of the sleep timer
 *  - setTimer(minutes): void - Set a time-based sleep timer
 *  - setTimerBySongs(count): void - Set a song-count based sleep timer
 *  - setTimerEndOfSong(): void - Stop playback at the end of the current song
 *  - cancelTimer(): void - Cancel any active timers and restore volume
 *  - onSongEnd(): boolean - To be invoked when a song ends; returns true to stop playback if timer completes
 *  - getRemainingTime(): number | null - Remaining seconds for time-based timer
 */
export function useSleepTimer() {
    const isPlaying = useStore(state => state.isPlaying);
    const volume = useStore(state => state.volume);
    const setVolume = useStore(state => state.setVolume);
    const currentSong = useStore(state => state.currentSong);
    const showToast = useStore(state => state.showToast);
    const restoreTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const pendingRestoreVolumeRef = useRef<number | null>(null);

    const consumePendingRestore = useCallback((): number | null => {
        const pending = pendingRestoreVolumeRef.current;
        if (pending === null) return null;
        pendingRestoreVolumeRef.current = null;
        if (restoreTimeoutRef.current) {
            clearTimeout(restoreTimeoutRef.current);
            restoreTimeoutRef.current = null;
        }
        setVolume(pending);
        return pending;
    }, [setVolume]);
    const [timerState, setTimerState] = useState<SleepTimerState>({
        mode: 'off',
        endTime: null,
        songsRemaining: null,
        fadeStarted: false,
        originalVolume: null
    });

    // Calculate remaining time in seconds
    const getRemainingTime = useCallback(() => {
        if (timerState.mode !== 'time' || !timerState.endTime) return null;
        const remaining = Math.max(0, timerState.endTime - Date.now());
        return Math.ceil(remaining / 1000);
    }, [timerState.mode, timerState.endTime]);

    const preFadeVolume = () => {
        const restored = consumePendingRestore();
        if (restored !== null) return restored;
        return timerState.fadeStarted && timerState.originalVolume !== null ? timerState.originalVolume : volume;
    };

    // Set timer by minutes
    const setTimer = useCallback((minutes: number) => {
        const endTime = Date.now() + minutes * 60 * 1000;
        setTimerState({
            mode: 'time',
            endTime,
            songsRemaining: null,
            fadeStarted: false,
            originalVolume: preFadeVolume()
        });
        showToast({ 
            type: 'info', 
            message: `Sleep timer set for ${minutes} minutes`,
            duration: 3000
        });
    }, [volume, showToast, timerState.fadeStarted, timerState.originalVolume, consumePendingRestore]);

    // Set timer by song count
    const setTimerBySongs = useCallback((count: number) => {
        const unit = currentSong?.source === 'podcast' ? 'episode' : 'song';
        setTimerState({
            mode: 'songs',
            endTime: null,
            songsRemaining: count,
            fadeStarted: false,
            originalVolume: preFadeVolume()
        });
        showToast({ 
            type: 'info', 
            message: `Sleep timer set for ${count} more ${unit}${count > 1 ? 's' : ''}`,
            duration: 3000
        });
    }, [volume, currentSong?.source, showToast, timerState.fadeStarted, timerState.originalVolume, consumePendingRestore]);

    // Set timer to end of current song
    const setTimerEndOfSong = useCallback(() => {
        const unit = currentSong?.source === 'podcast' ? 'episode' : 'song';
        setTimerState({
            mode: 'endOfSong',
            endTime: null,
            songsRemaining: 1,
            fadeStarted: false,
            originalVolume: preFadeVolume()
        });
        showToast({ 
            type: 'info', 
            message: `Playback will stop at the end of this ${unit}`,
            duration: 3000
        });
    }, [volume, currentSong?.source, showToast, timerState.fadeStarted, timerState.originalVolume, consumePendingRestore]);

    // Cancel timer
    const cancelTimer = useCallback(() => {
        // Restore volume if we were fading
        if (timerState.originalVolume !== null && timerState.fadeStarted) {
            setVolume(timerState.originalVolume);
        }
        setTimerState({
            mode: 'off',
            endTime: null,
            songsRemaining: null,
            fadeStarted: false,
            originalVolume: null
        });
        showToast({ 
            type: 'info', 
            message: 'Sleep timer cancelled',
            duration: 2000
        });
    }, [timerState.originalVolume, timerState.fadeStarted, setVolume, showToast]);

    // Handle song end - decrement counter for song-based timer
    const onSongEnd = useCallback(() => {
        if (timerState.mode === 'songs' || timerState.mode === 'endOfSong') {
            const remaining = (timerState.songsRemaining || 1) - 1;
            if (remaining <= 0) {
                // Timer complete
                setTimerState({
                    mode: 'off',
                    endTime: null,
                    songsRemaining: null,
                    fadeStarted: false,
                    originalVolume: null
                });
                showToast({
                    type: 'success',
                    message: 'Sleep timer: Playback stopped',
                    duration: 4000
                });
                return true; // Signal to stop playback
            }
            setTimerState(prev => ({ ...prev, songsRemaining: remaining }));
        }
        return false;
    }, [timerState.mode, timerState.songsRemaining, showToast]);

    // Timer tick effect for time-based timer
    // `fadeStarted` is intentionally read from a ref: including it in the deps
    // restarted the interval (and reset the 1s cadence) mid-fade.
    const fadeStartedRef = useRef(timerState.fadeStarted);
    fadeStartedRef.current = timerState.fadeStarted;

    useEffect(() => {
        if (timerState.mode !== 'time' || !timerState.endTime || !isPlaying) return;

        const interval = setInterval(() => {
            const remaining = timerState.endTime! - Date.now();
            const originalVolume = timerState.originalVolume;

            // Last 30 seconds - start fading
            if (remaining <= 30000 && remaining > 0 && !fadeStartedRef.current) {
                fadeStartedRef.current = true;
                setTimerState(prev => ({ ...prev, fadeStarted: true }));
            }

            // Fade volume
            if (remaining <= 30000 && remaining > 0 && originalVolume !== null) {
                const fadeProgress = remaining / 30000; // 1 -> 0 over 30 seconds
                const newVolume = originalVolume * fadeProgress;
                setVolume(Math.max(0, newVolume));
            }

            // Timer complete
            if (remaining <= 0) {
                setVolume(0);
                // Signal to pause playback
                const { togglePlay, isPlaying: stillPlaying } = useStore.getState();
                if (stillPlaying) {
                    togglePlay();
                }
                // Restore original volume for next play
                if (originalVolume !== null) {
                    consumePendingRestore();
                    pendingRestoreVolumeRef.current = originalVolume;
                    restoreTimeoutRef.current = setTimeout(() => {
                        restoreTimeoutRef.current = null;
                        pendingRestoreVolumeRef.current = null;
                        setVolume(originalVolume);
                    }, 500);
                }
                setTimerState({
                    mode: 'off',
                    endTime: null,
                    songsRemaining: null,
                    fadeStarted: false,
                    originalVolume: null
                });
                showToast({ 
                    type: 'success', 
                    message: 'Sleep timer: Playback stopped',
                    duration: 4000
                });
            }
        }, 1000);

        return () => clearInterval(interval);
    }, [timerState.mode, timerState.endTime, timerState.originalVolume, isPlaying, setVolume, showToast]);

    useEffect(() => () => {
        if (restoreTimeoutRef.current) {
            clearTimeout(restoreTimeoutRef.current);
            restoreTimeoutRef.current = null;
        }
        if (pendingRestoreVolumeRef.current !== null) {
            setVolume(pendingRestoreVolumeRef.current);
            pendingRestoreVolumeRef.current = null;
        }
    }, [setVolume]);

    return {
        timerState,
        setTimer,
        setTimerBySongs,
        setTimerEndOfSong,
        cancelTimer,
        onSongEnd,
        getRemainingTime
    };
}

// Format seconds to MM:SS
function formatTime(seconds: number): string {
    if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
    const total = Math.floor(seconds);
    const mins = Math.floor(total / 60);
    const secs = total % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export const SleepTimer: React.FC<SleepTimerProps & { 
    timerState: SleepTimerState;
    setTimer: (minutes: number) => void;
    setTimerBySongs: (count: number) => void;
    setTimerEndOfSong: () => void;
    cancelTimer: () => void;
    getRemainingTime: () => number | null;
}> = ({ 
    isOpen, 
    onClose, 
    timerState, 
    setTimer, 
    setTimerBySongs, 
    setTimerEndOfSong, 
    cancelTimer,
    getRemainingTime 
}) => {
    const currentSong = useStore(state => state.currentSong);
    const isPodcast = currentSong?.source === 'podcast';
    const [customMinutes, setCustomMinutes] = useState(30);
    const [songCount, setSongCount] = useState(3);
    const [activeTab, setActiveTab] = useState<'time' | 'songs'>('time');
    const dialogRef = useFocusTrap<HTMLDivElement>(isOpen, onClose);
    const tabRefs = useRef<Record<'time' | 'songs', HTMLButtonElement | null>>({ time: null, songs: null });

    const selectTab = (tab: 'time' | 'songs') => setActiveTab(tab);
    const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, current: 'time' | 'songs') => {
        const order: Array<'time' | 'songs'> = ['time', 'songs'];
        const index = order.indexOf(current);
        let nextIndex: number | null = null;
        if (event.key === 'ArrowRight') nextIndex = (index + 1) % order.length;
        else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + order.length) % order.length;
        else if (event.key === 'Home') nextIndex = 0;
        else if (event.key === 'End') nextIndex = order.length - 1;
        if (nextIndex === null) return;
        event.preventDefault();
        const nextTab = order[nextIndex];
        selectTab(nextTab);
        tabRefs.current[nextTab]?.focus();
    };

    if (!isOpen) return null;

    const remainingSeconds = getRemainingTime();
    const isActive = timerState.mode !== 'off';

    const presetTimes = [15, 30, 45, 60, 90, 120];

    return (
        <div
            className={`fixed inset-0 ${VIIB.zIndex.popover} flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-in fade-in duration-200 motion-reduce:animate-none motion-reduce:transition-none`}
            onClick={onClose}
        >
            <div
                ref={dialogRef}
                role="dialog"
                aria-modal="true"
                aria-labelledby="sleep-timer-dialog-title"
                tabIndex={-1}
                onClick={(e) => e.stopPropagation()}
                className="w-full max-w-md bg-surface-1 border border-surface-border rounded-2xl shadow-2xl overflow-hidden outline-none"
            >
                {/* Header */}
                <div className="h-14 border-b border-surface-3 bg-surface-2 px-5 flex items-center justify-between">
                    <div className="flex items-center gap-3">
                        <Moon size={20} aria-hidden="true" className="text-brand" />
                        <h2 id="sleep-timer-dialog-title" className="text-lg font-bold text-text-main">Sleep Timer</h2>
                    </div>
                    <button
                        onClick={onClose}
                        aria-label="Close sleep timer"
                        className="p-2 text-text-subtle hover:text-text-main transition-colors rounded-full hover:bg-surface-3"
                    >
                        <X size={20} aria-hidden="true" />
                    </button>
                </div>

                <div className="p-5">
                    {/* Active Timer Display */}
                    {isActive && (
                        <div className="mb-5 p-4 bg-brand/10 border border-brand/30 rounded-xl">
                            <div className="flex items-center justify-between">
                                <div className="flex items-center gap-3">
                                    <div className="w-10 h-10 bg-brand/20 rounded-full flex items-center justify-center">
                                        <Timer size={20} className="text-brand" />
                                    </div>
                                    <div>
                                        <p className="text-sm text-text-secondary">Timer Active</p>
                                        {timerState.mode === 'time' && remainingSeconds !== null && (
                                            <p className="text-xl font-bold text-white">{formatTime(remainingSeconds)}</p>
                                        )}
                                        {timerState.mode === 'songs' && (
                                            <p className="text-xl font-bold text-text-main">
                                                {timerState.songsRemaining} {isPodcast ? 'episode' : 'song'}{timerState.songsRemaining !== 1 ? 's' : ''} left
                                            </p>
                                        )}
                                        {timerState.mode === 'endOfSong' && (
                                            <p className="text-xl font-bold text-text-main">
                                                {isPodcast ? 'End of this episode' : 'End of this song'}
                                            </p>
                                        )}
                                    </div>
                                </div>
                                <button
                                    onClick={cancelTimer}
                                    className="px-4 py-2 bg-error text-surface-0 rounded-lg text-sm font-semibold hover:brightness-110 transition-all"
                                >
                                    Cancel
                                </button>
                            </div>
                            {timerState.fadeStarted && (
                                <p className="text-xs text-text-secondary mt-2">Volume fading...</p>
                            )}
                        </div>
                    )}

                    {/* Tab Selector */}
                    <div role="tablist" aria-label="Sleep timer mode" className="flex gap-2 mb-3 p-1 bg-surface-3 rounded-lg">
                        <button
                            ref={el => { tabRefs.current.time = el; }}
                            id="sleep-timer-tab-time"
                            type="button"
                            role="tab"
                            aria-selected={activeTab === 'time'}
                            aria-controls="sleep-timer-panel"
                            tabIndex={activeTab === 'time' ? 0 : -1}
                            onClick={() => selectTab('time')}
                            onKeyDown={event => handleTabKeyDown(event, 'time')}
                            className={`flex-1 flex items-center justify-center gap-2 py-2 px-4 rounded-md text-sm font-medium transition-colors ${
                                activeTab === 'time' 
                                    ? 'bg-surface-1 text-white shadow' 
                                    : 'text-text-secondary hover:text-white'
                            }`}
                        >
                            <Clock size={16} />
                            By Time
                        </button>
                        <button
                            ref={el => { tabRefs.current.songs = el; }}
                            id="sleep-timer-tab-songs"
                            type="button"
                            role="tab"
                            aria-selected={activeTab === 'songs'}
                            aria-controls="sleep-timer-panel"
                            tabIndex={activeTab === 'songs' ? 0 : -1}
                            onClick={() => selectTab('songs')}
                            onKeyDown={event => handleTabKeyDown(event, 'songs')}
                            className={`flex-1 flex items-center justify-center gap-2 py-2 px-4 rounded-md text-sm font-medium transition-colors ${
                                activeTab === 'songs' 
                                    ? 'bg-surface-1 text-white shadow' 
                                    : 'text-text-secondary hover:text-white'
                            }`}
                        >
                            <Music size={16} />
                            {isPodcast ? 'By Episodes' : 'By Songs'}
                        </button>
                    </div>
                    <button
                        type="button"
                        onClick={() => { setTimerEndOfSong(); onClose(); }}
                        className="mb-5 w-full py-3 px-4 bg-surface-3 hover:bg-surface-hover text-white rounded-lg text-sm font-medium transition-colors flex items-center justify-center gap-2"
                    >
                        <Music size={16} />
                        {isPodcast ? 'Stop at end of this episode' : 'Stop at end of this song'}
                    </button>

                    <div
                        role="tabpanel"
                        id="sleep-timer-panel"
                        aria-labelledby={`sleep-timer-tab-${activeTab}`}
                        tabIndex={0}
                        className="focus-visible:outline-none"
                    >
                    {/* Time-based Options */}
                    {activeTab === 'time' && (
                        <div className="space-y-4">
                            {/* Preset Times */}
                            <div className="grid grid-cols-3 gap-2">
                                {presetTimes.map((mins) => (
                                    <button
                                        key={mins}
                                        onClick={() => { setTimer(mins); onClose(); }}
                                        className="py-3 px-4 bg-surface-3 hover:bg-surface-hover text-white rounded-lg text-sm font-medium transition-colors"
                                    >
                                        {mins >= 60 ? `${mins / 60}h` : `${mins}m`}
                                    </button>
                                ))}
                            </div>

                            {/* Custom Time */}
                            <div className="flex items-center gap-3 p-3 bg-surface-3 rounded-lg">
                                <span className="text-sm text-text-secondary flex-shrink-0">Custom:</span>
                                <div className="flex items-center gap-2 flex-1">
                                    <button
                                        type="button"
                                        aria-label="Decrease custom minutes by 5"
                                        onClick={() => setCustomMinutes(value => Math.max(1, value - 5))}
                                        className="p-2 bg-surface-2 hover:bg-surface-hover rounded-lg transition-colors"
                                    >
                                        <Minus size={16} />
                                    </button>
                                    <input
                                        type="number"
                                        min={1}
                                        max={480}
                                        aria-label="Custom timer minutes"
                                        value={customMinutes}
                                        onChange={(e) => {
                                            const parsed = parseInt(e.target.value, 10);
                                            setCustomMinutes(Number.isFinite(parsed) ? Math.min(480, Math.max(1, parsed)) : 1);
                                        }}
                                        className="w-16 text-center bg-surface-2 rounded-lg py-2 text-white font-medium outline-none focus:ring-2 focus:ring-brand"
                                    />
                                    <span className="text-sm text-text-secondary">min</span>
                                    <button
                                        type="button"
                                        aria-label="Increase custom minutes by 5"
                                        onClick={() => setCustomMinutes(value => Math.min(480, value + 5))}
                                        className="p-2 bg-surface-2 hover:bg-surface-hover rounded-lg transition-colors"
                                    >
                                        <Plus size={16} />
                                    </button>
                                </div>
                                <button
                                    onClick={() => { setTimer(customMinutes); onClose(); }}
                                    className="px-4 py-2 bg-brand hover:bg-brand-hover text-black font-medium rounded-lg transition-colors"
                                >
                                    Set
                                </button>
                            </div>
                        </div>
                    )}

                    {/* Song-based Options */}
                    {activeTab === 'songs' && (
                        <div className="space-y-4">
                            {/* Song Count */}
                            <div className="flex items-center gap-3 p-3 bg-surface-3 rounded-lg">
                                <span className="text-sm text-text-secondary flex-shrink-0">After:</span>
                                <div className="flex items-center gap-2 flex-1">
                                    <button
                                        type="button"
                                        aria-label={isPodcast ? 'Decrease episode count' : 'Decrease song count'}
                                        onClick={() => setSongCount(count => Math.max(1, count - 1))}
                                        className="p-2 bg-surface-2 hover:bg-surface-hover rounded-lg transition-colors"
                                    >
                                        <Minus size={16} />
                                    </button>
                                    <input
                                        type="number"
                                        min={1}
                                        max={99}
                                        aria-label={isPodcast ? 'Timer episode count' : 'Timer song count'}
                                        value={songCount}
                                        onChange={(e) => {
                                            const parsed = parseInt(e.target.value, 10);
                                            setSongCount(Number.isFinite(parsed) ? Math.min(99, Math.max(1, parsed)) : 1);
                                        }}
                                        className="w-16 text-center bg-surface-2 rounded-lg py-2 text-white font-medium outline-none focus:ring-2 focus:ring-brand"
                                    />
                                    <span className="text-sm text-text-secondary">
                                        {isPodcast ? 'episodes' : 'songs'}
                                    </span>
                                    <button
                                        type="button"
                                        aria-label={isPodcast ? 'Increase episode count' : 'Increase song count'}
                                        onClick={() => setSongCount(count => Math.min(99, count + 1))}
                                        className="p-2 bg-surface-2 hover:bg-surface-hover rounded-lg transition-colors"
                                    >
                                        <Plus size={16} />
                                    </button>
                                </div>
                                <button
                                    onClick={() => { setTimerBySongs(songCount); onClose(); }}
                                    className="px-4 py-2 bg-brand hover:bg-brand-hover text-black font-medium rounded-lg transition-colors"
                                >
                                    Set
                                </button>
                            </div>
                        </div>
                    )}
                    </div>

                    {/* Info */}
                    <p className="mt-5 text-xs text-text-subtle text-center">
                        Volume will gradually fade in the last 30 seconds
                    </p>
                </div>
            </div>
        </div>
    );
};

export default SleepTimer;
