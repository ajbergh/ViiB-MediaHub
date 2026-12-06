/** Parses HTTP Retry-After headers into a positive whole number of seconds. */

/**
 * `Retry-After` is either a delay in seconds or an HTTP-date. Anything
 * unparseable, negative or zero yields `fallbackSeconds` so callers never
 * propagate `NaN` into user-facing countdowns or backoff math.
 */
export function parseRetryAfterSeconds(header: string | null | undefined, fallbackSeconds = 60): number {
  const raw = header?.trim();
  if (raw) {
    const seconds = Number(raw);
    if (Number.isFinite(seconds) && seconds > 0) return Math.ceil(seconds);
    const dateMs = Date.parse(raw);
    if (Number.isFinite(dateMs)) {
      const fromDate = Math.ceil((dateMs - Date.now()) / 1000);
      if (fromDate > 0) return fromDate;
    }
  }
  return fallbackSeconds;
}