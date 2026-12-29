/** Configures master and headphone audio-output devices for DJ playback. */

import React, { useEffect, useState } from 'react';
import { AlertTriangle, Headphones, Lightbulb, Loader2, Speaker } from 'lucide-react';
import { useStore } from '../store';

/**
 * AudioOutputSettings - DJ Mode audio output device configuration
 *
 * Allows the user to select separate audio output devices for:
 * - Main/Live output (speakers/PA system)
 * - Headphone/Cue output (DJ headphones for previewing tracks)
 *
 * Uses the Web Audio API's setSinkId for device routing.
 */
export const AudioOutputSettings: React.FC = () => {
    const { audioSettings, setMainOutputDevice, setHeadphoneOutputDevice } = useStore();
    const [audioDevices, setAudioDevices] = useState<MediaDeviceInfo[]>([]);
    const [isLoading, setIsLoading] = useState(true);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [permissionError, setPermissionError] = useState<string | null>(null);
    const [permissionBusy, setPermissionBusy] = useState(false);
    const [refreshNonce, setRefreshNonce] = useState(0);

    // Enumerate available audio output devices without prompting for microphone access.
    useEffect(() => {
        const mediaDevices = navigator.mediaDevices;
        if (!mediaDevices?.enumerateDevices) {
            setAudioDevices([]);
            setLoadError('This browser or desktop runtime cannot enumerate audio output devices.');
            setIsLoading(false);
            return;
        }

        let cancelled = false;
        const loadDevices = async () => {
            try {
                setIsLoading(true);
                setLoadError(null);
                const timeout = new Promise<never>((_, reject) => {
                    window.setTimeout(() => reject(new Error('Timed out while loading audio devices')), 5000);
                });
                const devices = await Promise.race([mediaDevices.enumerateDevices(), timeout]);
                if (cancelled) return;
                setAudioDevices(devices.filter(d => d.kind === 'audiooutput'));
            } catch (error) {
                if (cancelled) return;
                console.error('Failed to enumerate audio devices:', error);
                setLoadError(error instanceof Error ? error.message : 'Unable to load audio devices.');
            } finally {
                if (!cancelled) setIsLoading(false);
            }
        };

        void loadDevices();

        // Listen for device changes (USB devices connected/disconnected)
        const handleDeviceChange = () => { void loadDevices(); };
        mediaDevices.addEventListener?.('devicechange', handleDeviceChange);
        return () => {
            cancelled = true;
            mediaDevices.removeEventListener?.('devicechange', handleDeviceChange);
        };
    }, [refreshNonce]);

    const outputDevices = audioDevices.filter((device, index, devices) => {
        if (!device.deviceId || device.deviceId === 'default') return false;
        return devices.findIndex(candidate => candidate.deviceId === device.deviceId) === index;
    });
    const needsDevicePermission = audioDevices.length === 0 || audioDevices.some(device => !device.label || !device.deviceId);

    // Request audio permission only from an explicit user action so the
    // initial settings view does not trigger a microphone prompt.
    const requestDeviceLabels = async () => {
        setPermissionError(null);
        if (!navigator.mediaDevices?.getUserMedia) {
            setPermissionError('This runtime cannot request audio permission to reveal device names.');
            return;
        }
        setPermissionBusy(true);
        try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            stream.getTracks().forEach(track => track.stop());
            setRefreshNonce(value => value + 1);
        } catch (error) {
            console.error('Failed to request audio device permission:', error);
            setPermissionError(error instanceof Error ? error.message : 'Audio access was denied.');
        } finally {
            setPermissionBusy(false);
        }
    };

    // Treat the browser's literal "default" device id as the System Default option.
    const normalizeDeviceId = (deviceId?: string) => (!deviceId || deviceId === 'default' ? '' : deviceId);
    const selectedMainOutput = normalizeDeviceId(audioSettings.mainOutputDevice);
    const selectedHeadphoneOutput = normalizeDeviceId(audioSettings.headphoneOutputDevice);

    // Check if selected device is still available
    const isDeviceAvailable = (deviceId: string) => {
        if (!deviceId || deviceId === 'default') return true; // Default device always available
        return audioDevices.some(d => d.deviceId === deviceId);
    };

    const getDeviceLabel = (deviceId: string) => {
        if (!deviceId) return 'System Default';
        const device = audioDevices.find(d => d.deviceId === deviceId);
        return device?.label || 'Unknown Device';
    };

    if (isLoading) {
        return (
            <div className="pt-4 mt-4 border-t border-surface-hover" role="status">
                <div className="flex items-center gap-3 text-text-subtle">
                    <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                    <span>Loading audio devices…</span>
                </div>
            </div>
        );
    }

    if (loadError) {
        return (
            <div className="pt-4 mt-4 border-t border-surface-hover">
                <div className="flex flex-wrap items-center gap-3 text-warning" role="status">
                    <AlertTriangle className="w-4 h-4" aria-hidden="true" />
                    <span className="text-sm">Audio output devices could not be loaded. {loadError}</span>
                    <button
                        type="button"
                        onClick={() => setRefreshNonce(value => value + 1)}
                        className="rounded-full border border-surface-border px-3 py-1 text-xs font-semibold text-text-main hover:bg-surface-hover"
                    >
                        Retry
                    </button>
                </div>
            </div>
        );
    }

    return (
        <div className="pt-4 mt-4 border-t border-surface-hover space-y-4">
            <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-brand">
                    <Headphones size={16} aria-hidden="true" />
                    <h3 className="text-base font-semibold text-text-main">DJ Mode Audio Output</h3>
                </div>
                <button
                    type="button"
                    onClick={() => setRefreshNonce(value => value + 1)}
                    className="rounded-full border border-surface-border px-3 py-1 text-xs font-semibold text-text-secondary hover:bg-surface-hover hover:text-text-main"
                >
                    Refresh devices
                </button>
            </div>
            <p className="text-sm text-text-subtle">
                Configure separate audio outputs for DJ Mode. Main output goes to your speakers/PA,
                headphone output allows previewing (cueing) tracks before mixing them live.
            </p>

            {needsDevicePermission && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-surface-border bg-surface-1 p-3 text-xs text-text-secondary">
                    <span>
                        {audioDevices.length === 0
                            ? 'Grant audio access to discover playback devices and enable separate DJ outputs.'
                            : 'Grant audio access to reveal device names and distinct outputs for DJ routing.'}
                    </span>
                    <button
                        type="button"
                        onClick={() => void requestDeviceLabels()}
                        disabled={permissionBusy}
                        className="inline-flex items-center gap-2 rounded-full border border-surface-border px-3 py-1 text-xs font-semibold text-text-main hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50"
                    >
                        {permissionBusy && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
                        {permissionBusy ? 'Requesting access…' : 'Allow audio access'}
                    </button>
                    {permissionError && (
                        <p role="alert" className="w-full text-warning">
                            Could not unlock audio devices: {permissionError}
                        </p>
                    )}
                </div>
            )}

            {audioDevices.length === 0 && !needsDevicePermission ? (
                <p className="text-sm text-amber-400">No audio output devices found</p>
            ) : (
                <div className="space-y-4">
                    {/* Main Output Device */}
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                            <div className="p-2 bg-surface-hover rounded-lg text-text-main shrink-0">
                                <Speaker size={18} aria-hidden="true" />
                            </div>
                            <div className="min-w-0">
                                <h4 className="font-medium text-text-main">Main Output (Live)</h4>
                                <p className="text-xs text-text-subtle">Speakers or PA system for the audience</p>
                            </div>
                        </div>
                        <select
                            aria-label="Main output device"
                            value={selectedMainOutput}
                            onChange={(e) => setMainOutputDevice(e.target.value)}
                            className="w-full sm:w-auto sm:max-w-[250px] max-w-full bg-surface-1 border border-surface-border rounded px-3 py-2 text-sm text-text-main focus:border-brand outline-none"
                        >
                            <option value="">System Default</option>
                            {selectedMainOutput && !outputDevices.some(device => device.deviceId === selectedMainOutput) && (
                                <option value={selectedMainOutput}>
                                    {needsDevicePermission ? 'Saved output — allow audio access to verify' : 'Saved output — unavailable'}
                                </option>
                            )}
                            {outputDevices.map((device, index) => (
                                <option key={device.deviceId} value={device.deviceId}>
                                    {device.label || `Audio output ${index + 1}`}
                                </option>
                            ))}
                        </select>
                    </div>

                    {/* Headphone Output Device */}
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                            <div className="p-2 bg-surface-hover rounded-lg text-text-main shrink-0">
                                <Headphones size={18} aria-hidden="true" />
                            </div>
                            <div className="min-w-0">
                                <h4 className="font-medium text-text-main">Headphone Output (Cue)</h4>
                                <p className="text-xs text-text-subtle">Preview next track while mixing</p>
                            </div>
                        </div>
                        <select
                            aria-label="Headphone output device"
                            value={selectedHeadphoneOutput}
                            onChange={(e) => setHeadphoneOutputDevice(e.target.value)}
                            className="w-full sm:w-auto sm:max-w-[250px] max-w-full bg-surface-1 border border-surface-border rounded px-3 py-2 text-sm text-text-main focus:border-brand outline-none"
                        >
                            <option value="">System Default</option>
                            {selectedHeadphoneOutput && !outputDevices.some(device => device.deviceId === selectedHeadphoneOutput) && (
                                <option value={selectedHeadphoneOutput}>
                                    {needsDevicePermission ? 'Saved output — allow audio access to verify' : 'Saved output — unavailable'}
                                </option>
                            )}
                            {outputDevices.map((device, index) => (
                                <option key={device.deviceId} value={device.deviceId}>
                                    {device.label || `Audio output ${index + 1}`}
                                </option>
                            ))}
                        </select>
                    </div>

                    {/* Warning if devices are the same */}
                    {selectedMainOutput === selectedHeadphoneOutput && (
                        <div className="flex items-center gap-2 text-amber-400 text-xs bg-amber-400/10 p-2 rounded">
                            <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
                            <span>
                                Main and headphone outputs are the same device.
                                For proper cueing, select different devices.
                            </span>
                        </div>
                    )}

                    {/* Warning if selected device no longer available */}
                    {!needsDevicePermission && audioSettings.mainOutputDevice && !isDeviceAvailable(audioSettings.mainOutputDevice) && (
                        <div className="flex items-center gap-2 text-red-400 text-xs bg-red-400/10 p-2 rounded">
                            <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
                            <span>Main output device no longer available. Please select a new device.</span>
                        </div>
                    )}
                    {!needsDevicePermission && audioSettings.headphoneOutputDevice && !isDeviceAvailable(audioSettings.headphoneOutputDevice) && (
                        <div className="flex items-center gap-2 text-red-400 text-xs bg-red-400/10 p-2 rounded">
                            <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
                            <span>Headphone output device no longer available. Please select a new device.</span>
                        </div>
                    )}

                    <p className="flex items-start gap-2 text-xs text-text-subtle italic">
                        <Lightbulb size={14} className="shrink-0 text-brand mt-0.5" aria-hidden="true" />
                        <span>
                            Tip: Connect a USB audio interface with multiple outputs for professional DJ setups.
                            Changes take effect in DJ Mode when audio is next loaded.
                        </span>
                    </p>
                </div>
            )}
        </div>
    );
};
