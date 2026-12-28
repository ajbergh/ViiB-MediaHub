/**
 * Shared v2 HTTP transport. It carries caller cancellation through to fetch,
 * applies a default timeout, and retries only safe read methods once.
 */
export interface APIErrorPayload {
  code: string;
  message: string;
  retryable: boolean;
  requestId?: string;
  diagnosticToken?: string;
  details?: Record<string, unknown>;
}

export class APIError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly requestId?: string;
  readonly diagnosticToken?: string;
  readonly details?: Record<string, unknown>;
  readonly status: number;

  constructor(status: number, payload: APIErrorPayload) {
    super(payload.message);
    this.name = 'APIError';
    this.status = status;
    this.code = payload.code;
    this.retryable = payload.retryable;
    this.requestId = payload.requestId;
    this.diagnosticToken = typeof payload.diagnosticToken === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(payload.diagnosticToken) ? payload.diagnosticToken : undefined;
    this.details = payload.details;
  }
}

export interface RequestOptions extends RequestInit {
  timeoutMs?: number;
  retry?: boolean;
}

function combineAbortSignal(parent: AbortSignal | null | undefined, timeoutMs: number) {
  const controller = new AbortController();
  if (parent?.aborted) controller.abort(parent.reason);
  const timer = window.setTimeout(() => controller.abort(new DOMException('Request timed out', 'TimeoutError')), timeoutMs);
  const abort = () => controller.abort(parent?.reason);
  if (!parent?.aborted) parent?.addEventListener('abort', abort, { once: true });
  return {
    signal: controller.signal,
    cleanup: () => {
      window.clearTimeout(timer);
      parent?.removeEventListener('abort', abort);
    },
  };
}

function waitForRetryDelay(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException('The operation was aborted.', 'AbortError'));
      return;
    }
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(signal?.reason ?? new DOMException('The operation was aborted.', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function parseError(response: Response): Promise<APIError> {
  const body = await response.json().catch(() => null) as { error?: APIErrorPayload } | null;
  const requestId = response.headers.get('X-Request-ID') || undefined;
  return new APIError(response.status, body?.error || {
    code: `http_${response.status}`,
    message: response.statusText || `HTTP ${response.status}`,
    retryable: response.status >= 500 || response.status === 429,
    requestId,
    diagnosticToken: response.headers.get('X-ViiB-Diagnostic-Token') || undefined,
  });
}

/**
 * requestJSON decodes successful JSON responses and converts structured v2
 * errors into APIError. Mutating requests are never retried automatically.
 */
export async function requestJSON<T>(url: string, options: RequestOptions = {}): Promise<T> {
  const method = (options.method || 'GET').toUpperCase();
  const retryAllowed = options.retry !== false && ['GET', 'HEAD', 'OPTIONS'].includes(method);
  const attempts = retryAllowed ? 2 : 1;
  let lastError: unknown;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const { signal, cleanup } = combineAbortSignal(options.signal, options.timeoutMs ?? 15_000);
    try {
      const response = await fetch(url, {
        ...options,
        signal,
        headers: { Accept: 'application/json', ...options.headers },
      });
      if (!response.ok) throw await parseError(response);
      if (response.status === 204) return undefined as T;
      return await response.json() as T;
    } catch (error) {
      lastError = error;
      const retryable = error instanceof APIError ? error.retryable : !(error instanceof DOMException && error.name === 'AbortError');
      if (attempt + 1 >= attempts || !retryable || options.signal?.aborted) throw error;
      await waitForRetryDelay(250 * (attempt + 1), options.signal);
    } finally {
      cleanup();
    }
  }
  throw lastError;
}
