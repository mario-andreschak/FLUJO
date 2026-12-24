import type { SaveProblem, WaitingSave, WaitingSaveKind } from '@/shared/types/waitingSave';
import { createLogger } from '@/utils/logger';
import { fileErrorCode, isTransientFileError, retryTransientFileOperation } from '@/utils/transientFileRetry';
import { workspaceCacheKey } from '@/utils/workspace';
import { tellChange } from '@/utils/workspaceChanges';

const log = createLogger('utils/durableSave');

/** Errors of the disk or folder, which a person or time can clear up. A mistake in the data never clears up. */
export function isStorageError(error: unknown): boolean {
  const code = fileErrorCode(error);
  if (code === undefined || code === 'ENAMETOOLONG' || code === 'EINVAL') return false;
  return code === 'UNKNOWN' || /^E[A-Z0-9]+$/.test(code);
}

function saveProblem(error: unknown): SaveProblem {
  const code = fileErrorCode(error);
  if (code === 'ENOSPC' || code === 'EDQUOT') return 'full';
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return 'permission';
  return isTransientFileError(error) ? 'busy' : 'unavailable';
}

const host = globalThis as typeof globalThis & { __flujoWaitingSaves?: Map<symbol, WaitingSave & { workspace: string }> };
const waiting = host.__flujoWaitingSaves ??= new Map();
const workspaceKey = () => workspaceCacheKey('waiting-saves');

/** What this workspace could not store yet, and why. */
export function waitingSaves(): WaitingSave[] {
  const workspace = workspaceKey();
  return [...waiting.values()].filter(save => save.workspace === workspace).map(({ kind, id, problem }) => ({ kind, id, problem }));
}

export function saveProblemOf(kind: WaitingSaveKind, id: string): SaveProblem | undefined {
  return waitingSaves().find(save => save.kind === kind && save.id === id)?.problem;
}

/**
 * Tries a save again, with growing pauses, until the storage takes it, and shows it as waiting meanwhile. Any other
 * error is thrown at once. It can take as long as the storage is broken: never await it while holding a shared lock,
 * or where a person waits for Stop, Pause or Delete.
 */
export async function saveUntilStored<T>(
  operation: () => T | Promise<T>,
  options: { kind: WaitingSaveKind; id: string; signal?: AbortSignal; afterFailure?: unknown },
): Promise<T> {
  const entry = Symbol(options.id);
  const workspace = workspaceKey();
  try {
    return await retryTransientFileOperation(operation, {
      label: `${options.kind}-save`,
      signal: options.signal,
      ...(options.afterFailure === undefined ? {} : { afterFailure: options.afterFailure }),
      isTransient: isStorageError,
      delaysMs: failures => Math.min(30_000, 50 * 2 ** Math.min(failures - 1, 10)),
      jitterMs: 50,
      onRetry: error => {
        if (!waiting.has(entry)) log.warn('Could not store something yet; trying again until it is stored', { kind: options.kind, id: options.id, error });
        const problem = saveProblem(error);
        const known = waiting.get(entry)?.problem === problem;
        waiting.set(entry, { kind: options.kind, id: options.id, problem, workspace });
        if (!known) tellChange('saving');
      },
    });
  } finally {
    if (waiting.delete(entry)) {
      tellChange('saving');
      log.info('Stopped waiting for the storage', { kind: options.kind, id: options.id });
    }
  }
}
