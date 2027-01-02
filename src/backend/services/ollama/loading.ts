import { busyRetryDelayMs, planAutomaticRetry, waitForRetryWindow } from '@/backend/execution/flow/retryAfter';
import { createLogger } from '@/utils/logger';
import type { LocalAiLoading } from '@/shared/types/model/localAis';
import { pull, type OllamaPullProgress } from './index';

const log = createLogger('backend/services/ollama/loading');

/** How Ollama itself says that it did not reach its library, or lost it. */
const LOST_CONNECTION = /no such host|no route to host|network is unreachable|time-?out|EOF|without a success status/i;
const mayPass = (error: unknown) => LOST_CONNECTION.test(String(error)) || planAutomaticRetry(error) !== undefined;
/** So often in a row without a byte in between, a good minute in all. Then the person hears why, and can load it again. */
const TRIES_WITHOUT_PROGRESS = 4;

type Listener = (now: LocalAiLoading, line: OllamaPullProgress) => void;

interface Loading {
  now: LocalAiLoading;
  listeners: Set<Listener>;
  isDone: Promise<void>;
  stop: () => void;
}

const host = globalThis as typeof globalThis & { __flujoLocalAiLoadings?: Map<string, Loading>; __flujoLocalAiParts?: Map<string, number> };
const loadings = host.__flujoLocalAiLoadings ??= new Map();
const parts = host.__flujoLocalAiParts ??= new Map();

export const loadingNow = (): LocalAiLoading[] => [...loadings.values()].map(({ now }) => now);

/** What Ollama has of an AI whose loading broke off or was stopped. */
export const loadedBefore = (model: string): number => parts.get(model) ?? 0;

export const stopLoading = (model: string): void => loadings.get(model)?.stop();

async function load({ now, listeners }: Pick<Loading, 'now' | 'listeners'>, signal: AbortSignal): Promise<void> {
  const layers = new Map<string, { total: number; completed: number }>();
  const sum = (part: 'total' | 'completed') => [...layers.values()].reduce((all, layer) => all + layer[part], 0);
  const loadOnce = async () => {
    let refusal: string | undefined;
    await pull(now.model, line => {
      refusal ??= line.error;
      if (line.digest && line.total) layers.set(line.digest, { total: line.total, completed: line.completed ?? 0 });
      now.loadedBytes = sum('completed');
      now.totalBytes = sum('total');
      listeners.forEach(listener => listener(now, line));
    }, signal);
    if (refusal) throw new Error(refusal);
  };
  let tries = 0;
  for (;;) {
    const before = now.loadedBytes;
    try {
      return await loadOnce();
    } catch (error) {
      if (now.loadedBytes > before) tries = 0;
      else if (tries === TRIES_WITHOUT_PROGRESS || !mayPass(error)) throw error;
      else await waitForRetryWindow(busyRetryDelayMs(tries++), { signal });
      if (signal.aborted) throw error;
      log.warn(`Loading ${now.model} broke off and goes on`, error);
    }
  }
}

/**
 * Loads an AI in Ollama, once however many people wait for it. It goes on without them, and after a broken connection:
 * Ollama keeps what it has. Somebody who leaves ends only their own waiting. `connect` makes it an AI of FLUJO at
 * the end, whoever is still there.
 */
export async function loadLocalAi(
  model: string, connect: (model: string) => Promise<unknown>, listener: Listener, signal?: AbortSignal,
): Promise<void> {
  let loading = loadings.get(model);
  if (!loading) {
    const stopped = new AbortController();
    const begun = { now: { model, loadedBytes: 0, totalBytes: 0 }, listeners: new Set([listener]) };
    const isDone = load(begun, stopped.signal).then(async () => {
      parts.delete(model);
      await connect(model).catch(error => log.warn(`${model} is loaded and could not be connected`, error));
    }, error => {
      parts.set(model, Math.max(loadedBefore(model), begun.now.loadedBytes));
      throw error;
    }).finally(() => loadings.delete(model));
    loading = { ...begun, isDone, stop: () => stopped.abort() };
    loadings.set(model, loading);
  }
  const { listeners, isDone } = loading;
  listeners.add(listener);
  const left = new Promise<void>(resolve => signal?.addEventListener('abort', () => resolve(), { once: true }));
  try {
    await Promise.race([isDone, left]);
  } finally {
    listeners.delete(listener);
  }
}
