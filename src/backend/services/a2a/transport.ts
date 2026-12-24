import { getHeapStatistics } from 'node:v8';
import { Agent, fetch as undiciFetch } from 'undici';

const A2A_TRANSPORT_TIMEOUTS = { headersTimeout: 0, bodyTimeout: 0 } as const;
type UndiciInput = Parameters<typeof undiciFetch>[0];
type UndiciInit = NonNullable<Parameters<typeof undiciFetch>[1]>;

interface A2ATransportGlobals { __flujoA2APatientAgent?: Agent }
const root = globalThis as typeof globalThis & A2ATransportGlobals;
const agent = (): Agent => (root.__flujoA2APatientAgent ??= new Agent(A2A_TRANSPORT_TIMEOUTS));

function isResponse(value: unknown): value is Response {
  return typeof value === 'object' && value !== null && 'status' in value && 'headers' in value && 'body' in value;
}

/** An agent may be quiet for longer than Undici's five-minute defaults; the caller's signal ends the call. */
export const patientA2AFetch: typeof fetch = async (input, init) => {
  const response: unknown = await undiciFetch(
    input as UndiciInput,
    { ...(init as UndiciInit), dispatcher: agent() },
  );
  if (!isResponse(response)) throw new TypeError('The A2A transport answered without a response.');
  return response;
};

/**
 * Why a call to an outside agent has no answer.
 *
 * - `not-delivered`: the agent never got the request, so sending it again is safe.
 * - `interrupted`: the connection or the agent's server failed for now; what it already works on may go on.
 * - `refused`: the agent's own last word.
 */
export type A2AFailure = 'not-delivered' | 'interrupted' | 'refused';

export class A2ACallError extends Error {
  constructor(message: string, readonly failure: A2AFailure = 'refused', readonly rpcCode?: number) {
    super(message);
    this.name = 'A2ACallError';
  }
}

const NEVER_CONNECTED = new Set([
  'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'ENETDOWN', 'EHOSTDOWN', 'EADDRNOTAVAIL',
  'UND_ERR_CONNECT_TIMEOUT',
]);
const UNTRUSTED_CERTIFICATE = /CERT|SELF_SIGNED|UNABLE_TO_VERIFY/;

function codesOf(error: unknown): string[] {
  const codes: string[] = [];
  for (let current = error, depth = 0; current && typeof current === 'object' && depth < 5; depth += 1) {
    const { code, cause, errors } = current as { code?: unknown; cause?: unknown; errors?: unknown };
    if (typeof code === 'string') codes.push(code);
    current = cause ?? (Array.isArray(errors) ? errors[0] : undefined);
  }
  return codes;
}

function failedConnection(url: string, error: unknown): A2ACallError {
  const { host } = new URL(url);
  const codes = codesOf(error);
  if (codes.some((code) => UNTRUSTED_CERTIFICATE.test(code))) {
    return new A2ACallError(`The certificate of ${host} is not valid, so FLUJO sent nothing. Whoever runs the agent has to renew it.`);
  }
  return codes.some((code) => NEVER_CONNECTED.has(code))
    ? new A2ACallError(`${host} cannot be reached right now.`, 'not-delivered')
    : new A2ACallError(`The connection to ${host} broke.`, 'interrupted');
}

const TRY_AGAIN_LATER = new Set([429, 503]);
const BROKEN_FOR_NOW = new Set([408, 425, 500, 502, 504, 520, 521, 522, 523, 524]);

/** The JSON-RPC error an agent sent together with an HTTP error. */
function ownError(text: string): A2ACallError | undefined {
  try {
    const { error } = JSON.parse(text) as { error?: { code?: unknown; message?: unknown } };
    return typeof error?.message === 'string' && typeof error.code === 'number'
      ? new A2ACallError(error.message, 'refused', error.code)
      : undefined;
  } catch {
    return undefined;
  }
}

async function refusedAnswer(url: string, response: Response): Promise<A2ACallError> {
  const { host } = new URL(url);
  const { status } = response;
  if (status >= 300 && status < 400) {
    await response.body?.cancel().catch(() => undefined);
    return new A2ACallError(`${host} sent FLUJO on to another address (${response.headers.get('location') ?? 'unnamed'}). Enter that address instead.`);
  }
  const text = (await readWhole(response).catch(() => '')).trim();
  if (status === 401 || status === 403) {
    return new A2ACallError(`${host} did not accept the access key. Enter the key of this agent again.`);
  }
  const own = ownError(text);
  if (own) return own;
  if (TRY_AGAIN_LATER.has(status)) return new A2ACallError(`${host} is busy right now.`, 'not-delivered');
  const said = text ? ` It said: ${text.slice(0, 500)}` : '';
  return BROKEN_FOR_NOW.has(status)
    ? new A2ACallError(`${host} has a problem right now (${status}).${said}`, 'interrupted')
    : new A2ACallError(`${host} did not take the request (${status}).${said}`);
}

/** One request to an outside agent. It never follows a redirect, because the access key belongs to this address. */
export async function a2aRequest(
  url: string,
  init: RequestInit,
  options: { authToken?: string; fetcher?: typeof fetch },
): Promise<Response> {
  const token = options.authToken?.trim();
  let response: Response;
  try {
    response = await (options.fetcher ?? patientA2AFetch)(url, {
      ...init,
      headers: {
        ...init.headers,
        ...(token ? { authorization: /^bearer /i.test(token) ? token : `Bearer ${token}` } : {}),
      },
      cache: 'no-store',
      redirect: 'manual',
    });
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw failedConnection(url, error);
  }
  if (!response.ok) throw await refusedAnswer(url, response);
  return response;
}

/** How much of one answer this computer can hold at once. */
function largestAnswerBytes(): number {
  return Math.floor(getHeapStatistics().heap_size_limit / 8);
}

/** The pieces of an answer as text, as they arrive. */
export async function* textPieces(response: Response): AsyncGenerator<string> {
  if (!response.body) return;
  const largest = largestAnswerBytes();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read().catch((error: unknown) => {
        throw new A2ACallError(`The connection broke while the answer arrived (${codesOf(error)[0] ?? 'closed'}).`, 'interrupted');
      });
      if (done) break;
      bytes += value.byteLength;
      if (bytes > largest) {
        throw new A2ACallError(`The answer is larger than ${Math.floor(largest / 1024 ** 2)} MB, more than this computer can take in at once.`);
      }
      yield decoder.decode(value, { stream: true });
    }
    yield decoder.decode();
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export async function readWhole(response: Response): Promise<string> {
  let text = '';
  for await (const piece of textPieces(response)) text += piece;
  return text;
}
