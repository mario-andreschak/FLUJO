import { EventEmitter, once } from 'node:events';
import type { SaveProblem, WaitingSave, WaitingSaveKind } from '@/shared/types/waitingSave';
import { createLogger } from '@/utils/logger';
import { diskErrorCode, isDiskFull, retryTransientFileOperation, TRANSIENT_FILE_ERROR_CODES } from '@/utils/transientFileRetry';
import { getCurrentWorkspace, isWorkspaceGone, workspaceCacheKey } from '@/utils/workspace';
import { tellChange } from '@/utils/workspaceChanges';

const log = createLogger('utils/durableSave');

/** Errors of the disk or folder, which a person or time can clear up. A mistake in the data never clears up. */
export function isStorageError(error: unknown): boolean {
  const code = diskErrorCode(error);
  return code !== undefined && code !== 'ENAMETOOLONG' && code !== 'EINVAL';
}

export function storageProblem(error: unknown): SaveProblem {
  if (isDiskFull(error)) return 'full';
  const code = diskErrorCode(error) ?? '';
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return 'permission';
  return TRANSIENT_FILE_ERROR_CODES.has(code) ? 'busy' : 'unavailable';
}

interface Waiting extends WaitingSave { workspace: string; tryNow?: () => void }

const host = globalThis as typeof globalThis & { __flujoWaitingSaves?: Map<symbol, Waiting>; __flujoSaveTries?: EventEmitter };
const waiting = host.__flujoWaitingSaves ??= new Map();
/** 'tried' after each try to store something that waits, with its entry, whether it worked or not. */
const tries = host.__flujoSaveTries ??= new EventEmitter().setMaxListeners(0);
const workspaceKey = () => workspaceCacheKey('waiting-saves');
const described = (saves: Waiting[]): WaitingSave[] => saves.map(({ kind, id, problem }) => ({ kind, id, problem }));

/** What this workspace could not store yet, and why. */
export function waitingSaves(): WaitingSave[] {
  const workspace = workspaceKey();
  return described([...waiting.values()].filter(save => save.workspace === workspace));
}

/** The same for the whole FLUJO. */
export const allWaitingSaves = (): WaitingSave[] => described([...waiting.values()]);

/** Hears each try to store something that waits, whether it worked or not. */
export function onSaveTried(listener: () => void): void { tries.on('tried', listener); }

/** Tries everything that waits again without its pause, and resolves once each has been tried. */
export async function tryWaitingSavesNow(): Promise<void> {
  const untried = new Set(waiting.keys());
  if (!untried.size) return;
  await new Promise<void>(resolve => {
    const onTried = (entry: symbol) => {
      untried.delete(entry);
      if (untried.size) return;
      tries.off('tried', onTried);
      resolve();
    };
    tries.on('tried', onTried);
    for (const { tryNow } of [...waiting.values()]) tryNow?.();
  });
}

/** Resolves once nothing waits any more. `stillWaiting` hears what does, at once and after each try. */
export async function everythingSaved({ stillWaiting, signal }: { stillWaiting?: (saves: WaitingSave[]) => void; signal?: AbortSignal } = {}): Promise<void> {
  while (waiting.size) {
    stillWaiting?.(allWaitingSaves());
    await once(tries, 'tried', { signal }).catch(error => { throw signal?.aborted ? signal.reason : error; });
  }
}

export function saveProblemOf(kind: WaitingSaveKind, id: string): SaveProblem | undefined {
  return waitingSaves().find(save => save.kind === kind && save.id === id)?.problem;
}

/**
 * Tries a save again, with growing pauses, until the storage takes it, and shows it as waiting meanwhile. Any other
 * error is thrown at once. It can take as long as the storage is broken: never await it while holding a shared lock,
 * or where a person waits for Stop, Pause or Delete. Once the workspace is removed for good, it is tried no more.
 */
export async function saveUntilStored<T>(
  operation: () => T | Promise<T>,
  options: { kind: WaitingSaveKind; id: string; signal?: AbortSignal; afterFailure?: unknown },
): Promise<T> {
  const entry = Symbol(options.id);
  const workspace = workspaceKey();
  const folder = getCurrentWorkspace();
  const pause = async (delayMs: number) => {
    await new Promise<void>(resolve => {
      const goOn = () => { clearTimeout(timer); options.signal?.removeEventListener('abort', goOn); resolve(); };
      const timer = setTimeout(goOn, delayMs);
      options.signal?.addEventListener('abort', goOn, { once: true });
      const save = waiting.get(entry);
      if (save) save.tryNow = goOn;
    });
    if (isWorkspaceGone(folder)) throw new Error('What waited for the storage is not saved: its workspace was removed for good.');
  };
  try {
    return await retryTransientFileOperation(operation, {
      label: `${options.kind}-save`,
      signal: options.signal,
      ...(options.afterFailure === undefined ? {} : { afterFailure: options.afterFailure }),
      isTransient: isStorageError,
      delaysMs: failures => Math.min(30_000, 50 * 2 ** Math.min(failures - 1, 10)),
      jitterMs: 50,
      sleep: pause,
      onRetry: error => {
        if (!waiting.has(entry)) log.warn('Could not store something yet; trying again until it is stored', { kind: options.kind, id: options.id, error });
        const problem = storageProblem(error);
        const known = waiting.get(entry)?.problem === problem;
        waiting.set(entry, { kind: options.kind, id: options.id, problem, workspace });
        if (!known) tellChange('saving');
        tries.emit('tried', entry);
      },
    });
  } finally {
    if (waiting.delete(entry)) {
      tries.emit('tried', entry);
      tellChange('saving');
      log.info('Stopped waiting for the storage', { kind: options.kind, id: options.id });
    }
  }
}
