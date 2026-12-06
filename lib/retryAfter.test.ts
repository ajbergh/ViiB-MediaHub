/** Tests Retry-After parsing for delay-seconds, HTTP-date, and malformed headers. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseRetryAfterSeconds } from './retryAfter';

afterEach(() => {
  vi.useRealTimers();
});

describe('parseRetryAfterSeconds', () => {
  it('reads delay-seconds and rounds fractional values up', () => {
    expect(parseRetryAfterSeconds('28')).toBe(28);
    expect(parseRetryAfterSeconds(' 90 ')).toBe(90);
    expect(parseRetryAfterSeconds('1.2')).toBe(2);
  });

  it('converts an HTTP-date into remaining seconds', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-20T12:00:00Z'));
    expect(parseRetryAfterSeconds('Fri, 20 Nov 2026 12:01:30 GMT')).toBe(90);
  });

  it('falls back for missing, past, zero, and malformed values', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-20T12:00:00Z'));
    expect(parseRetryAfterSeconds(null)).toBe(60);
    expect(parseRetryAfterSeconds(undefined)).toBe(60);
    expect(parseRetryAfterSeconds('')).toBe(60);
    expect(parseRetryAfterSeconds('0')).toBe(60);
    expect(parseRetryAfterSeconds('-5')).toBe(60);
    expect(parseRetryAfterSeconds('soon')).toBe(60);
    expect(parseRetryAfterSeconds('Fri, 20 Nov 2026 11:00:00 GMT')).toBe(60);
    expect(parseRetryAfterSeconds('nope', 5)).toBe(5);
  });
});