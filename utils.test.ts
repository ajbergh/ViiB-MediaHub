/** Tests shared formatting and ID helpers. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { coverBackground, cssUrl, formatTime, generateId, getAudioFormatInfo, shuffleArray } from './utils';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('formatTime', () => {
  it('formats non-negative finite seconds as M:SS', () => {
    expect(formatTime(0)).toBe('0:00');
    expect(formatTime(9)).toBe('0:09');
    expect(formatTime(75)).toBe('1:15');
    expect(formatTime(3599)).toBe('59:59');
    expect(formatTime(3600)).toBe('60:00');
  });

  it('floors fractional seconds instead of rounding up', () => {
    expect(formatTime(59.9)).toBe('0:59');
    expect(formatTime(0.4)).toBe('0:00');
  });

  it('returns 0:00 for NaN, Infinity and negative input', () => {
    expect(formatTime(NaN)).toBe('0:00');
    expect(formatTime(Infinity)).toBe('0:00');
    expect(formatTime(-Infinity)).toBe('0:00');
    expect(formatTime(-30)).toBe('0:00');
  });
});

describe('generateId', () => {
  it('always returns nine lowercase alphanumeric characters', () => {
    for (let i = 0; i < 200; i++) {
      expect(generateId()).toMatch(/^[a-z0-9]{9}$/);
    }
  });

  it('does not repeat an id across a large batch', () => {
    const ids = new Set(Array.from({ length: 5000 }, () => generateId()));
    expect(ids.size).toBe(5000);
  });
});

describe('shuffleArray', () => {
  it('returns a permutation without mutating the input', () => {
    const input = Array.from({ length: 20 }, (_, i) => i);
    const copy = [...input];
    const shuffled = shuffleArray(input);
    expect(input).toEqual(copy);
    expect([...shuffled].sort((a, b) => a - b)).toEqual(copy);
    expect(shuffled).not.toBe(input);
  });

  it('handles empty and single-item arrays', () => {
    expect(shuffleArray([])).toEqual([]);
    expect(shuffleArray(['a'])).toEqual(['a']);
  });

  it('moves the original first element away from index 0 most of the time', () => {
    const input = Array.from({ length: 8 }, (_, i) => i);
    let firstStayed = 0;
    for (let i = 0; i < 400; i++) {
      if (shuffleArray(input)[0] === 0) firstStayed++;
    }
    // A biased sort-based shuffle leaves index 0 untouched far more often.
    expect(firstStayed).toBeLessThan(100);
  });
});

describe('cssUrl and coverBackground', () => {
  it('escapes backslashes and quotes', () => {
    expect(cssUrl('C:\\music\\a"b.png')).toBe('url("C:\\\\music\\\\a\\"b.png")');
    expect(cssUrl('')).toBe('');
  });

  it('falls back to a gradient when no cover is available', () => {
    expect(coverBackground(undefined, 'seed')).toContain('linear-gradient');
    expect(coverBackground('/api/cover/1.jpg', 'seed')).toContain('url("/api/cover/1.jpg")');
  });
});

describe('getAudioFormatInfo', () => {
  it('detects lossless and lossy containers from the path', () => {
    expect(getAudioFormatInfo({ path: '/music/a.flac' }).isLossless).toBe(true);
    expect(getAudioFormatInfo({ path: '/music/a.wav' }).label).toBe('WAV');
    expect(getAudioFormatInfo({ path: '/music/a.OPUS' }).label).toBe('OGG');
    expect(getAudioFormatInfo({ path: '/music/a.mp3?token=1' }).label).toBe('MP3');
    expect(getAudioFormatInfo({ path: '/music/a.unknown' }).label).toBe('AUDIO');
  });

  it('prefers the streaming badge over the file extension', () => {
    expect(getAudioFormatInfo({ path: '/music/a.flac', spotifyId: 'id' }).label).toBe('SPOTIFY');
  });
});