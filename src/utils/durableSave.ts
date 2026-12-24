import { fileErrorCode, isTransientFileError, retryTransientFileOperation } from '@/utils/transientFileRetry';

export type SaveProblem = 'busy' | 'full' | 'permission' | 'unavailable';

export function saveProblem(error: unknown): SaveProblem {
  const code = fileErrorCode(error);
  if (code === 'ENOSPC' || code === 'EDQUOT') return 'full';
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return 'permission';
  if (isTransientFileError(error)) return 'busy';
  return 'unavailable';
}

export function saveUntilStored<T>(
  operation: () => T | Promise<T>,
  options: {
    label: string;
    signal?: AbortSignal;
    onProblem?: (problem: SaveProblem) => void;
    sleep?: (delayMs: number) => Promise<void>;
  },
): Promise<T> {
  return retryTransientFileOperation(operation, {
    label: options.label,
    signal: options.signal,
    isTransient: () => true,
    delaysMs: failures => Math.min(30_000, 50 * 2 ** Math.min(failures - 1, 10)),
    jitterMs: options.sleep ? undefined : 50,
    onRetry: error => options.onProblem?.(saveProblem(error)),
    sleep: options.sleep,
  });
}
