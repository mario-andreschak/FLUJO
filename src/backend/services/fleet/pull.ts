import { randomBytes } from 'node:crypto';
import { isBufferedRoute } from './addressKinds';
import { hasNoBody, recordToHeaders } from './wire';

/**
 * Streams through a route that holds every answer until it is complete (a Cloudflare quick tunnel). The caller marks
 * its request with `x-flujo-fleet-pull: 1`; the listener of the other FLUJO answers at once with a pull id and then
 * hands out the answer in pieces: each `GET /api/fleet/protocol/pull?id=<id>&offset=<bytes read>` ends as soon as
 * there is something new (or after 20 seconds), so every piece arrives while the answer is still being produced.
 * The offset makes a repeated poll safe: pieces stay until the next poll says they arrived.
 */

export const PULL_HEADER = 'x-flujo-fleet-pull';
export const PULL_PATH = '/api/fleet/protocol/pull';
export const PULL_FIELDS = {
  id: 'x-flujo-fleet-pull-id',
  offset: 'x-flujo-fleet-pull-offset',
  status: 'x-flujo-fleet-pull-status',
  headers: 'x-flujo-fleet-pull-headers',
  done: 'x-flujo-fleet-pull-done',
  error: 'x-flujo-fleet-pull-error',
} as const;

export const PULL_WAIT_MS = 20_000;
const PULL_IDLE_MS = 60_000;
const PULL_BUFFER_BYTES = 8 * 1024 * 1024;
const POLL_EXTRA_MS = 20_000;
const POLL_RETRY_DELAYS_MS = [250, 1000, 3000];

// ---------- The side that holds the answer (the listener) ----------

export interface PullHead {
  status: number;
  headers: Record<string, string>;
}

export interface PullPiece {
  head?: PullHead;
  /** Where `bytes` start in the whole answer. */
  offset: number;
  bytes: Buffer;
  done: boolean;
  error?: string;
}

interface PullSession {
  id: string;
  head?: PullHead;
  chunks: Buffer[];
  /** Bytes before `chunks[0]` that the caller already confirmed. */
  baseOffset: number;
  total: number;
  ended: boolean;
  error?: string;
  lastPolledAt: number;
  headSent: boolean;
  wake?: () => void;
  resume?: () => void;
  abort: () => void;
}

/** The answers a listener holds for pulling callers. Sessions nobody polls for a minute are stopped. */
export class PullSessions {
  private readonly sessions = new Map<string, PullSession>();

  constructor(private readonly now: () => number = Date.now) {}

  get size(): number {
    return this.sessions.size;
  }

  open(abort: () => void): string {
    this.sweep();
    const id = randomBytes(24).toString('base64url');
    this.sessions.set(id, { id, chunks: [], baseOffset: 0, total: 0, ended: false, lastPolledAt: this.now(), headSent: false, abort });
    return id;
  }

  head(id: string, head: PullHead): void {
    const session = this.sessions.get(id);
    if (!session) return;
    session.head = head;
    this.nudge(session);
  }

  /** False when the caller is far behind: the producer should pause until `onRoom` calls it back. */
  data(id: string, chunk: Buffer, onRoom: () => void): boolean {
    const session = this.sessions.get(id);
    if (!session) return true;
    session.chunks.push(chunk);
    session.total += chunk.byteLength;
    this.nudge(session);
    if (session.total - session.baseOffset > PULL_BUFFER_BYTES) {
      session.resume = onRoom;
      return false;
    }
    return true;
  }

  end(id: string, error?: string): void {
    const session = this.sessions.get(id);
    if (!session) return;
    session.ended = true;
    session.error = error;
    this.nudge(session);
  }

  cancel(id: string): boolean {
    const session = this.sessions.get(id);
    if (!session) return false;
    this.sessions.delete(id);
    session.abort();
    this.nudge(session);
    return true;
  }

  /** The next piece after `offset`, waiting up to `waitMs` for one; null when the id is unknown or the offset is wrong. */
  async take(id: string, offset: number, waitMs = PULL_WAIT_MS, signal?: AbortSignal): Promise<PullPiece | null> {
    const session = this.sessions.get(id);
    if (!session || !Number.isSafeInteger(offset) || offset < session.baseOffset || offset > session.total) return null;
    session.lastPolledAt = this.now();
    this.confirm(session, offset);
    if (!this.ready(session, offset)) {
      await new Promise<void>(resolve => {
        const timer = setTimeout(done, waitMs);
        timer.unref?.();
        function done() {
          clearTimeout(timer);
          signal?.removeEventListener('abort', done);
          resolve();
        }
        session.wake = done;
        signal?.addEventListener('abort', done, { once: true });
      });
      session.wake = undefined;
      session.lastPolledAt = this.now();
    }
    const bytes = Buffer.concat(session.chunks);
    const piece: PullPiece = {
      ...(session.head ? { head: session.head } : {}),
      offset,
      bytes: bytes.subarray(offset - session.baseOffset),
      done: session.ended && session.total === offset + (bytes.byteLength - (offset - session.baseOffset)),
      ...(session.error ? { error: session.error } : {}),
    };
    if (piece.head) session.headSent = true;
    if (piece.done) this.sessions.delete(id);
    return piece;
  }

  /** Stops sessions nobody polled for a minute. */
  sweep(): void {
    const now = this.now();
    for (const session of [...this.sessions.values()]) {
      if (now - session.lastPolledAt > PULL_IDLE_MS) this.cancel(session.id);
    }
  }

  cancelAll(): void {
    for (const id of [...this.sessions.keys()]) this.cancel(id);
  }

  private ready(session: PullSession, offset: number): boolean {
    return session.ended || session.total > offset || (Boolean(session.head) && !session.headSent);
  }

  private confirm(session: PullSession, offset: number): void {
    let drop = offset - session.baseOffset;
    while (drop > 0 && session.chunks.length > 0) {
      const first = session.chunks[0];
      if (first.byteLength <= drop) {
        session.chunks.shift();
        drop -= first.byteLength;
        session.baseOffset += first.byteLength;
      } else {
        session.chunks[0] = first.subarray(drop);
        session.baseOffset += drop;
        drop = 0;
      }
    }
    if (session.resume && session.total - session.baseOffset <= PULL_BUFFER_BYTES) {
      const resume = session.resume;
      session.resume = undefined;
      resume();
    }
  }

  private nudge(session: PullSession): void {
    const wake = session.wake;
    session.wake = undefined;
    wake?.();
  }
}

/** The response headers that carry a piece (the body is the piece's bytes). */
export function pieceHeaders(id: string, piece: PullPiece): Record<string, string> {
  return {
    'content-type': 'application/octet-stream',
    'cache-control': 'no-store',
    [PULL_FIELDS.id]: id,
    [PULL_FIELDS.offset]: String(piece.offset),
    ...(piece.head ? {
      [PULL_FIELDS.status]: String(piece.head.status),
      [PULL_FIELDS.headers]: Buffer.from(JSON.stringify(piece.head.headers), 'utf8').toString('base64url'),
    } : {}),
    ...(piece.done ? { [PULL_FIELDS.done]: '1' } : {}),
    ...(piece.error ? { [PULL_FIELDS.error]: encodeURIComponent(piece.error.slice(0, 500)) } : {}),
  };
}

// ---------- The calling side ----------

class PullBroken extends Error {}

function urlOf(input: string | URL | Request): URL | null {
  if (input instanceof Request) return null;
  try {
    return new URL(String(input));
  } catch {
    return null;
  }
}

function readHead(response: Response): PullHead | undefined {
  const status = Number(response.headers.get(PULL_FIELDS.status));
  const encoded = response.headers.get(PULL_FIELDS.headers);
  if (!Number.isInteger(status) || status < 100 || status > 599 || !encoded) return undefined;
  try {
    const headers = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Record<string, string>;
    return { status, headers };
  } catch {
    return undefined;
  }
}

function abortableDelay(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise(resolve => {
    const timer = setTimeout(done, ms);
    timer.unref?.();
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });
}

/**
 * `fetcher`, except that calls to a buffering route (a Cloudflare quick tunnel) are read in pieces, so streamed
 * answers (chat streams, the open line, team turns) arrive while they are produced. Everything else passes through.
 */
export function pullingFetch(fetcher: typeof fetch): typeof fetch {
  return (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = urlOf(input);
    if (!url || !isBufferedRoute(url.origin)) return fetcher(input, init);
    const headers = new Headers(init.headers);
    headers.set(PULL_HEADER, '1');
    const first = await fetcher(url.href, { ...init, headers });
    const id = first.headers.get(PULL_FIELDS.id);
    if (!id) return first;
    return readPulled(fetcher, url.origin, id, first, init.signal ?? undefined);
  }) as typeof fetch;
}

async function readPulled(fetcher: typeof fetch, origin: string, id: string, first: Response, signal?: AbortSignal): Promise<Response> {
  let offset = 0;
  let head: PullHead | undefined;
  let done = false;
  const waiting: Uint8Array[] = [];

  const absorb = async (response: Response): Promise<void> => {
    if (!response.ok || response.headers.get(PULL_FIELDS.id) !== id) {
      throw new PullBroken(`The tunnel lost the answer (${response.status}).`);
    }
    if (Number(response.headers.get(PULL_FIELDS.offset)) !== offset) throw new PullBroken('The tunnel sent a piece out of order.');
    head ??= readHead(response);
    const bytes = new Uint8Array(await response.arrayBuffer());
    offset += bytes.byteLength;
    if (bytes.byteLength > 0) waiting.push(bytes);
    const error = response.headers.get(PULL_FIELDS.error);
    done = response.headers.get(PULL_FIELDS.done) === '1';
    if (error) throw new PullBroken(decodeURIComponent(error));
  };

  const poll = async (): Promise<void> => {
    let lastError: unknown;
    for (let attempt = 0; attempt <= POLL_RETRY_DELAYS_MS.length; attempt += 1) {
      if (attempt > 0) await abortableDelay(POLL_RETRY_DELAYS_MS[attempt - 1], signal);
      if (signal?.aborted) throw new PullBroken('The call was cancelled.');
      const timeout = AbortSignal.timeout(PULL_WAIT_MS + POLL_EXTRA_MS);
      try {
        const response = await fetcher(`${origin}${PULL_PATH}?id=${encodeURIComponent(id)}&offset=${offset}`, {
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout, cache: 'no-store',
        });
        await absorb(response);
        return;
      } catch (error) {
        if (error instanceof PullBroken) throw error;
        lastError = error;
      }
    }
    throw new PullBroken(`The tunnel stopped answering: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
  };

  const cancel = () => {
    void fetcher(`${origin}${PULL_PATH}?id=${encodeURIComponent(id)}&cancel=1`, { signal: AbortSignal.timeout(10_000), cache: 'no-store' })
      .then(response => response.body?.cancel())
      .catch(() => undefined);
  };

  try {
    await absorb(first);
    while (!head) {
      if (done) throw new PullBroken('The answer ended before it started.');
      await poll();
    }
  } catch (error) {
    cancel();
    throw error;
  }
  const status = head.status;
  const headers = recordToHeaders(head.headers);
  headers.delete('content-length');
  headers.delete('transfer-encoding');
  headers.delete('connection');
  if (hasNoBody(status)) {
    if (!done) cancel();
    return new Response(null, { status, headers });
  }
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        while (waiting.length === 0 && !done) await poll();
      } catch (error) {
        controller.error(error);
        cancel();
        return;
      }
      const next = waiting.shift();
      if (next) controller.enqueue(next);
      else controller.close();
    },
    cancel() {
      if (!done) cancel();
    },
  });
  return new Response(body, { status, headers });
}
