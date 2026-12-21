import { FleetError } from '../errors';

/**
 * HTTP calls to provider APIs: bounded by a timeout, retried on transient failures (network errors, 429, 5xx) when
 * a retry is safe, and never repeated when a change may already have happened at the provider.
 */

export interface ProviderHttpRequest {
  method?: string;
  url: string;
  headers?: Record<string, string>;
  /** Sent as JSON. */
  json?: unknown;
  /** Each attempt's limit. */
  timeoutMs?: number;
  /**
   * True when sending the request twice does no harm: reads, deletes, and creates that carry an idempotency key.
   * Only these are retried after the request may have reached the provider.
   */
  idempotent?: boolean;
  /** Retries after the first attempt. */
  retries?: number;
  signal?: AbortSignal;
}

export interface ProviderHttpResponse {
  status: number;
  headers: Headers;
  text: string;
  json: unknown;
}

const unknownOutcome = new WeakSet<object>();

/** True for a failure after which the provider may or may not have done what was asked. */
export function isUnknownOutcome(error: unknown): boolean {
  return typeof error === 'object' && error !== null && unknownOutcome.has(error);
}

export function markUnknownOutcome<T extends object>(error: T): T {
  unknownOutcome.add(error);
  return error;
}

export function waitFor(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason ?? new Error('Cancelled')); return; }
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    timer.unref?.();
    function onAbort() { clearTimeout(timer); reject(signal?.reason ?? new Error('Cancelled')); }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function retryAfterMs(headers: Headers, attempt: number): number {
  const header = headers.get('retry-after');
  const seconds = header === null ? Number.NaN : Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(30_000, seconds * 1000);
  const date = header === null ? Number.NaN : Date.parse(header);
  if (Number.isFinite(date)) return Math.min(30_000, Math.max(0, date - Date.now()));
  return Math.min(8_000, 500 * 2 ** attempt);
}

function hostOf(url: string): string {
  try { return new URL(url).host; } catch { return url; }
}

function causeText(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = (error as Error & { cause?: unknown }).cause;
  const code = cause && typeof cause === 'object' && 'code' in cause ? String((cause as { code: unknown }).code) : '';
  return [error.message, code].filter(Boolean).join(' ');
}

/** True when the failure happened before anything was sent (the host could not be found or reached). */
function failedBeforeSending(error: unknown): boolean {
  return /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|CERT_|certificate/i.test(causeText(error));
}

export async function providerHttp(request: ProviderHttpRequest): Promise<ProviderHttpResponse> {
  const method = request.method ?? 'GET';
  const idempotent = request.idempotent ?? (method === 'GET' || method === 'HEAD' || method === 'DELETE');
  const retries = request.retries ?? 3;
  const timeoutMs = request.timeoutMs ?? 30_000;
  const headers: Record<string, string> = { accept: 'application/json', ...request.headers };
  if (request.json !== undefined) headers['content-type'] = 'application/json';
  for (let attempt = 0; ; attempt += 1) {
    const signal = request.signal ? AbortSignal.any([request.signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
    let response: Response;
    try {
      response = await fetch(request.url, {
        method, headers, signal,
        body: request.json === undefined ? undefined : JSON.stringify(request.json),
      });
    } catch (error) {
      if (request.signal?.aborted) throw error;
      const safeToRepeat = idempotent || failedBeforeSending(error);
      if (safeToRepeat && attempt < retries) { await waitFor(Math.min(8_000, 500 * 2 ** attempt), request.signal); continue; }
      const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      const problem = FleetError.of('PROVIDER_UNAVAILABLE', `${hostOf(request.url)} did not answer${timedOut ? ' in time' : ''}.`, {
        detail: causeText(error),
        action: 'Check the internet connection and try again in a minute.',
      });
      throw safeToRepeat ? problem : markUnknownOutcome(problem);
    }
    const text = await response.text().catch(() => '');
    const transient = response.status === 429 || response.status === 502 || response.status === 503 || response.status === 504
      || (response.status >= 500 && idempotent);
    if (transient && attempt < retries && (idempotent || response.status === 429)) {
      await waitFor(retryAfterMs(response.headers, attempt), request.signal);
      continue;
    }
    let json: unknown = undefined;
    if (text) { try { json = JSON.parse(text); } catch { json = undefined; } }
    return { status: response.status, headers: response.headers, text, json };
  }
}

/** The provider's own sentence from a JSON error body, or the start of the text. */
export function providerWords(response: ProviderHttpResponse): string {
  const body = response.json;
  if (body && typeof body === 'object') {
    const record = body as Record<string, unknown>;
    const parts = [record.detail, record.error, record.message, record.title]
      .map((value) => (typeof value === 'string' ? value : value && typeof value === 'object' && 'message' in value ? String((value as { message: unknown }).message) : ''))
      .filter((value) => value.length > 0);
    const errors = Array.isArray(record.errors)
      ? record.errors.map((item) => (typeof item === 'string' ? item : item && typeof item === 'object' && 'message' in item ? String((item as { message: unknown }).message) : '')).filter(Boolean)
      : [];
    const words = [...new Set([...parts, ...errors])].join(' ');
    if (words) return `${words} (HTTP ${response.status})`;
  }
  const trimmed = response.text.replace(/\s+/g, ' ').trim().slice(0, 400);
  return trimmed ? `${trimmed} (HTTP ${response.status})` : `HTTP ${response.status}`;
}
