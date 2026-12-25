import { ProcessTree } from './process-tree.mjs';

/** Longer than the 20 seconds the server gives its tool servers to close (src/backend/init.ts). Docker waits longer still (docker-compose.yml). */
export const STOP_GRACE_MS = 25_000;

/**
 * Passes every way to end a launcher on to the server it started. A server that needs longer than `graceMs` is ended
 * with everything it started.
 *
 * @param {import('node:child_process').ChildProcess} child
 * @param {{
 *   startedAt: number,
 *   hearsMessages: boolean,
 *   onStop: () => void,
 *   parent?: NodeJS.Process,
 *   graceMs?: number,
 * }} options `startedAt` is a time right before the server started. `hearsMessages`: whoever started the launcher tells it over the message channel when to end.
 */
export function stopServerWithLauncher(child, { startedAt, hearsMessages, onStop, parent = process, graceMs = STOP_GRACE_MS }) {
  const tree = child.pid ? new ProcessTree(child.pid, { startedAt }) : undefined;
  /** @type {NodeJS.Signals | undefined} */
  let askedBy;
  /** @type {NodeJS.Timeout | undefined} */
  let patience;
  /** @type {Promise<void> | undefined} */
  let ending;
  child.once('exit', () => { tree?.rootHasEnded(); clearTimeout(patience); });

  /** @param {NodeJS.Signals} [signal] */
  function stop(signal) {
    onStop();
    if (child.exitCode !== null || child.signalCode !== null) return;
    // Windows ends a process at once when it is sent a signal, so there its server is always asked with a message.
    if (child.connected && (!signal || parent.platform === 'win32')) child.send({ type: 'flujo:stop' }, () => {});
    else child.kill(signal ?? 'SIGTERM');
    if (patience) return;
    // What runs now stays known when the program that started it ends.
    void tree?.look();
    patience = setTimeout(() => { ending = tree?.kill(); }, graceMs);
  }

  for (const signal of /** @type {const} */ (['SIGINT', 'SIGTERM', 'SIGHUP'])) {
    parent.on(signal, () => { askedBy ??= signal; stop(signal); });
  }
  if (hearsMessages) {
    parent.on('message', (/** @type {{ type?: unknown } | null} */ message) => { if (message?.type === 'flujo:stop') stop(); });
    parent.once('disconnect', () => stop());
  }

  return {
    /** The signal that ended the launcher, if one did. */
    askedBy: () => askedBy,
    /** Settles once nothing of a server that had to be ended by force is left. */
    ended: () => ending ?? Promise.resolve(),
  };
}
