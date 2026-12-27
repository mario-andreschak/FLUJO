import { RequestError } from '@/frontend/utils/request';
import type { ChatProblem } from './state';

/** The answer to a request may still come, but nobody waits for it: the connection it went over is gone. */
class ConnectionRenewed extends Error {}

const FIRST_PAUSE_MS = 500;
const LONGEST_PAUSE_MS = 30_000;
/** Answers that mean "not now". */
const notNow = new Set([401, 408, 423, 425, 429, 502, 503, 504]);

export function statusOf(error: unknown): number | undefined {
  const status = (error as { status?: unknown } | undefined)?.status;
  return typeof status === 'number' ? status : undefined;
}

/** The server got the request and said no. Without an answer, or while it restarts, nobody said no. */
export function isRefusal(error: unknown): boolean {
  const status = statusOf(error);
  return status !== undefined && !notNow.has(status);
}

/** No to a question. A server that broke while it looked for the answer may have it the next time. */
export function isNoAnswer(error: unknown): boolean {
  return isRefusal(error) && statusOf(error)! < 500;
}

export function isGone(error: unknown): boolean {
  const status = statusOf(error);
  return status === 404 || status === 410;
}

/** Why, without what the status already says in `problemOf`. */
export function detailOf(error: unknown): string | undefined {
  if (error instanceof RequestError) return error.told ? error.message : error.words;
  return error instanceof Error ? error.message : undefined;
}

/** The words for an error nobody has better ones for. */
export function problemOf(error: unknown): ChatProblem {
  const status = statusOf(error);
  const isUnanswered = error instanceof TypeError || (status !== undefined && !isRefusal(error));
  return {
    key: status === 423 ? 'keys.locked.goesOn'
      : isUnanswered ? 'chat.page.notReached'
        : error instanceof RequestError && error.told ? 'chat.page.didNotWork'
          : isGone(error) ? 'chat.page.notThereAnyMore'
            : status === 409 ? 'chat.page.changedMeanwhile' : 'chat.page.didNotWork',
    detail: detailOf(error),
  };
}

export interface AskOptions {
  /** Which errors end the asking. */
  isFinal: (error: unknown) => boolean;
  /** Called with every error that is followed by another try, and without one when a later try got an answer. */
  onTrouble?: (error?: unknown) => void;
  /** Nobody wants it any more: the asking ends. An answer that is on its way is still waited for. */
  signal?: AbortSignal;
}

/** How somebody waits for something that is asked for until there is an answer. */
export type Waiting = Pick<AskOptions, 'onTrouble' | 'signal'>;

/**
 * Asks the server until there is an answer, with longer and longer pauses. Everything the page asks for may be asked
 * twice: the server gives the same answer again.
 */
export function createAsking() {
  const sleeping = new Set<() => void>();
  const waiting = new Set<(reason: ConnectionRenewed) => void>();

  /** The network or the person is back: whoever pauses tries again at once. */
  const wake = () => {
    for (const goOn of [...sleeping]) goOn();
  };

  const pause = (attempt: number, signal?: AbortSignal) => new Promise<void>(resolve => {
    const goOn = () => {
      clearTimeout(timer);
      sleeping.delete(goOn);
      signal?.removeEventListener('abort', goOn);
      resolve();
    };
    const length = Math.min(LONGEST_PAUSE_MS, FIRST_PAUSE_MS * 2 ** attempt);
    const timer = setTimeout(goOn, length * (0.75 + Math.random() / 2));
    sleeping.add(goOn);
    signal?.addEventListener('abort', goOn);
  });

  const once = <Value>(request: (signal: AbortSignal) => Promise<Value>) => new Promise<Value>((resolve, reject) => {
    const end = new AbortController();
    const renew = (reason: ConnectionRenewed) => {
      end.abort(reason);
      reject(reason);
    };
    waiting.add(renew);
    request(end.signal).then(resolve, reject).finally(() => waiting.delete(renew));
  });

  const until = async <Value>(request: (signal: AbortSignal) => Promise<Value>, { isFinal, onTrouble, signal }: AskOptions): Promise<Value> => {
    let troubled = false;
    for (let attempt = 0; ; attempt += 1) {
      signal?.throwIfAborted();
      try {
        const answer = await once(request);
        if (troubled) onTrouble?.();
        return answer;
      } catch (error) {
        if (error instanceof ConnectionRenewed) continue;
        if (signal?.aborted || isFinal(error)) throw error;
        troubled = true;
        onTrouble?.(error);
        await pause(attempt, signal);
      }
    }
  };

  return {
    until,
    /** Asks for something a part of a page shows, until there is an answer or a no. */
    ask: <Value>(request: () => Promise<Value>, waiting: Waiting = {}) => until(request, { isFinal: isNoAnswer, ...waiting }),
    pause,
    wake,
    /** The connection broke and is back. A request from before may never be answered, so it is asked again. */
    renew() {
      wake();
      for (const giveUp of [...waiting]) giveUp(new ConnectionRenewed());
    },
  };
}

export type Asking = ReturnType<typeof createAsking>;
