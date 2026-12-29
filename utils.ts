/**
 * ViiB MediaHub - Utility Functions
 * 
 * Collection of helper functions used throughout the application:
 * 
 * Time/Formatting:
 * - formatTime: Converts seconds to MM:SS format
 * - generateId: Creates random alphanumeric IDs
 * 
 * Styling:
 * - generateGradient: Creates HSL gradients from seed strings
 * - cssUrl: Escapes URLs for CSS url() usage
 * - coverBackground: Returns cover image or gradient fallback
 * 
 * Audio:
 * - EQ_FREQUENCIES: 10-band equalizer center frequencies (32Hz-16kHz)
 * - EQ_PRESETS: Named equalizer presets (Flat, Rock, Jazz, etc.)
 * 
 * @module utils
 */

import { EqPreset } from "./types";

/**
 * Formats seconds into MM:SS display format.
 * Returns '0:00' for invalid input.
 */
export const formatTime = (seconds: number): string => {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
};

/** Formats a count with locale grouping separators. */
export const formatCount = (value: number): string => {
  if (!Number.isFinite(value)) return '0';
  return Math.round(value).toLocaleString();
};

/** Returns "1 song" / "12 songs" with a grouped number. */
export const pluralize = (count: number, singular: string, plural = `${singular}s`): string => (
  `${formatCount(count)} ${Math.abs(count) === 1 ? singular : plural}`
);

/** Formats aggregate durations such as playlists/genres without huge minute counts. */
export const formatLongDuration = (seconds: number): string => {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0 min';
  const totalMinutes = Math.floor(seconds / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0) return `${hours} hr ${minutes} min`;
  if (totalMinutes > 0) return `${totalMinutes} min`;
  return `${Math.max(1, Math.round(seconds))} sec`;
};

export const generateGradient = (seed: string) => {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = seed.charCodeAt(i) + ((hash << 5) - hash);
  }
  const c1 = `hsl(${hash % 360}, 60%, 40%)`;
  const c2 = `hsl(${(hash + 40) % 360}, 60%, 20%)`;
  return `linear-gradient(135deg, ${c1}, ${c2})`;
};

/**
 * Returns a new array shuffled with a uniform Fisher-Yates pass.
 * `sort(() => Math.random() - 0.5)` is biased and can leave the first track
 * unchanged far more often than chance, so shuffle buttons use this instead.
 */
export const shuffleArray = <T>(items: readonly T[]): T[] => {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
};

/**
 * Generates a short, collision-resistant ID.
 * Uses rejection sampling so every character is uniformly distributed
 * (avoids the modulo bias of `Math.random() * 36 | 0`) and `crypto` when available.
 */
export const generateId = (): string => {
  const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const cryptoObj = globalThis.crypto;
  if (cryptoObj?.getRandomValues) {
    const bytes = new Uint8Array(9);
    for (let attempt = 0; attempt < 32; attempt++) {
      cryptoObj.getRandomValues(bytes);
      let id = '';
      let rejected = false;
      for (const byte of bytes) {
        // 252 is the largest multiple of 36 below 256; reject the biased tail.
        if (byte >= 252) { rejected = true; break; }
        id += ALPHABET[byte % 36];
      }
      if (!rejected) return id;
    }
  }
  let id = '';
  for (let i = 0; i < 9; i++) id += ALPHABET[Math.floor(Math.random() * 36)];
  return id;
};

/**
 * Returns audio format badge metadata based on track URL / file path.
 */
export const getAudioFormatInfo = (song: { path?: string; url?: string; isStreaming?: boolean; spotifyId?: string }) => {
  if (song.isStreaming || song.spotifyId) {
    return { label: 'SPOTIFY', isLossless: false, colorClass: 'bg-spotify/20 text-spotify ring-spotify/30' };
  }
  const rawPath = song.path || song.url || '';
  const cleanPath = rawPath.split('?')[0].split('#')[0].toLowerCase();

  if (cleanPath.endsWith('.flac')) {
    return { label: 'FLAC', isLossless: true, colorClass: 'bg-accent-green/20 text-accent-green ring-accent-green/30' };
  }
  if (cleanPath.endsWith('.wav') || cleanPath.endsWith('.aiff') || cleanPath.endsWith('.aif')) {
    return { label: 'WAV', isLossless: true, colorClass: 'bg-accent-blue/20 text-accent-blue ring-accent-blue/30' };
  }
  if (cleanPath.endsWith('.m4a') || cleanPath.endsWith('.aac') || cleanPath.endsWith('.alac')) {
    return { label: 'AAC', isLossless: false, colorClass: 'bg-purple-500/20 text-purple-300 ring-purple-500/30' };
  }
  if (cleanPath.endsWith('.ogg') || cleanPath.endsWith('.opus') || cleanPath.endsWith('.oga')) {
    return { label: 'OGG', isLossless: false, colorClass: 'bg-amber-500/20 text-amber-300 ring-amber-500/30' };
  }
  if (cleanPath.endsWith('.mp3')) {
    return { label: 'MP3', isLossless: false, colorClass: 'bg-brand/20 text-brand ring-brand/30' };
  }
  if (cleanPath.endsWith('.wma')) {
    return { label: 'WMA', isLossless: false, colorClass: 'bg-blue-500/20 text-blue-300 ring-blue-500/30' };
  }
  return { label: 'AUDIO', isLossless: false, colorClass: 'bg-surface-3 text-text-secondary ring-surface-border' };
};

/**
 * Escapes a URL for use in CSS url() function.
 * Wraps the URL in quotes and escapes special characters.
 */
export const cssUrl = (url: string): string => {
  if (!url) return '';
  // Escape backslashes and quotes, then wrap in quotes for CSS
  const escaped = url.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `url("${escaped}")`;
};

/**
 * Detects if the app is running in a Wails environment (native desktop).
 * Wails uses 'wails.localhost' as the hostname for the WebView.
 */
export const isWailsEnvironment = (): boolean => {
  const wailsWindow = window as Window & {
    runtime?: { BrowserOpenURL?: (url: string) => void };
    go?: unknown;
  };

  return window.location.hostname === 'wails.localhost'
    || window.location.hostname === 'wails'
    || window.location.protocol === 'wails:'
    || typeof wailsWindow.runtime?.BrowserOpenURL === 'function'
    || typeof wailsWindow.go !== 'undefined';
};

/**
 * Default redirect URI to register for desktop Spotify OAuth.
 * A custom backend port changes the actual redirect URI.
 */
export const SPOTIFY_DESKTOP_CALLBACK_URL = 'http://127.0.0.1:34115/callback';

/**
 * Gets the loopback callback URI displayed by desktop Spotify setup.
 * Outside Wails it returns a legacy browser callback URL on the page origin,
 * normalizing localhost to 127.0.0.1.
 */
export const getOAuthCallbackUrl = async (): Promise<string> => {
  if (isWailsEnvironment()) {
    // Try to get the server URL from Wails bindings
    try {
      // @ts-ignore - window.go is injected by Wails runtime
      if (window.go?.main?.App?.GetServerURL) {
        const serverUrl = await window.go.main.App.GetServerURL();
        return `${serverUrl}/callback`;
      }
    } catch (e) {
      console.error('Failed to get Wails server URL:', e);
    }
    // Fallback to the URI registered by the desktop app.
    return SPOTIFY_DESKTOP_CALLBACK_URL;
  }
  
  // Standard web build - use current origin
  let origin = window.location.origin;
  if (window.location.hostname === 'localhost') {
    // Spotify prefers 127.0.0.1 over localhost
    origin = origin.replace('localhost', '127.0.0.1');
  }
  return `${origin}/callback`;
};

/**
 * Generates a CSS background property with a cover image or gradient fallback.
 */
export const coverBackground = (coverUrl: string | undefined, fallbackSeed: string): string => {
  if (coverUrl) {
    return `${cssUrl(coverUrl)} center/cover no-repeat`;
  }
  return generateGradient(fallbackSeed);
};

// --- EQ Presets ---

export const EQ_FREQUENCIES = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];

export const EQ_PRESETS: EqPreset[] = [
  { id: 'flat', name: 'Flat', gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { id: 'acoustic', name: 'Acoustic', gains: [4, 4, 3, 1, 1, 1, 2, 3, 3, 2] },
  { id: 'bass-boost', name: 'Bass Boost', gains: [7, 6, 5, 3, 1, 0, 0, 0, 0, 0] },
  { id: 'bass-reducer', name: 'Bass Reducer', gains: [-7, -6, -5, -3, -1, 0, 0, 0, 0, 0] },
  { id: 'classical', name: 'Classical', gains: [5, 4, 3, 2, -1, -1, 0, 2, 3, 3] },
  { id: 'dance', name: 'Dance', gains: [4, 6, 5, 0, 1, 3, 5, 5, 4, 0] },
  { id: 'deep', name: 'Deep', gains: [5, 4, 2, 1, 0, 1, 0, -2, -4, -5] },
  { id: 'electronic', name: 'Electronic', gains: [5, 4, 1, 0, -2, 2, 1, 2, 5, 6] },
  { id: 'hip-hop', name: 'Hip-Hop', gains: [6, 5, 2, -1, -2, -1, 1, -1, 2, 3] },
  { id: 'jazz', name: 'Jazz', gains: [3, 3, 1, 2, 2, 2, 1, 2, 3, 4] },
  { id: 'latin', name: 'Latin', gains: [4, 3, 0, 0, -1, -1, -1, 0, 3, 5] },
  { id: 'loudness', name: 'Loudness', gains: [6, 4, 0, -2, -5, -1, 0, -4, 5, 2] },
  { id: 'lounge', name: 'Lounge', gains: [-3, -2, -1, 1, 3, 2, 0, -1, 2, 1] },
  { id: 'piano', name: 'Piano', gains: [2, 1, 0, 2, 3, 1, 2, 3, 1, 2] },
  { id: 'pop', name: 'Pop', gains: [-1, 1, 3, 4, 3, 1, -1, -1, 1, 1] },
  { id: 'r-n-b', name: 'R&B', gains: [3, 7, 5, 1, -2, -1, 1, 1, 2, 3] },
  { id: 'rock', name: 'Rock', gains: [5, 4, 3, 1, -1, -1, 1, 3, 4, 5] },
  { id: 'small-speakers', name: 'Small Speakers', gains: [7, 6, 5, 4, 2, 0, -2, -3, -4, -5] },
  { id: 'spoken-word', name: 'Spoken Word', gains: [-3, -1, 0, 1, 4, 5, 5, 4, 1, -2] },
  { id: 'treble-boost', name: 'Treble Booster', gains: [0, 0, 0, 0, 0, 1, 3, 5, 6, 8] },
  { id: 'treble-reducer', name: 'Treble Reducer', gains: [0, 0, 0, 0, 0, -1, -3, -5, -6, -8] },
  { id: 'vocal-boost', name: 'Vocal Booster', gains: [-2, -3, -1, 2, 4, 5, 4, 2, 0, -1] },
];
