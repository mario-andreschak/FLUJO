/**
 * Waits for a lock that the windows of this browser share and holds it until the returned function is called. The
 * browser gives it back by itself when the window goes away.
 */
export function holdLock(name: string, mode: LockMode, whileHeld: () => (() => void) | void): () => void {
  const over = new AbortController();
  void navigator.locks.request(name, { mode, signal: over.signal }, () => {
    const end = whileHeld();
    return new Promise<void>((resolve) => {
      over.signal.addEventListener('abort', () => {
        end?.();
        resolve();
      });
    });
  }).catch(() => undefined);
  return () => over.abort();
}
