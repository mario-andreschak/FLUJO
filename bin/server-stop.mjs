import { ProcessTree, endWindowsListings } from './process-tree.mjs';

/** Longer than the 20 seconds the server gives its tool servers to close (src/backend/init.ts). Docker waits longer still (docker-compose.yml). */
export const STOP_GRACE_MS = 25_000;

/** One press of Ctrl+C arrives several times: from the terminal, from npm and from the keeper. */
const ONE_PRESS_MS = 1_000;

const SIGNALS = /** @type {const} */ (['SIGINT', 'SIGTERM', 'SIGHUP']);

/** What a server is started with that leaves Ctrl+C to its launcher and says over its message channel what is not saved yet. */
export const HAS_LAUNCHER = Object.freeze({ FLUJO_LAUNCHER: '1' });

/**
 * Passes every way to end a launcher on to the server it started. A server that needs longer than `graceMs` is ended
 * with everything it started. While something is not saved yet, the first Ctrl+C only says so: FLUJO closes once it is saved, and at
 * once with the next Ctrl+C. Every other way to end it, such as the computer shutting down, does not wait.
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

  function stop() {
    onStop();
    if (child.exitCode !== null || child.signalCode !== null) return;
    // Windows ends a process at once when it is sent a signal, so there its server is always asked with a message.
    if (child.connected && parent.platform === 'win32') child.send({ type: 'flujo:stop' }, () => {});
    else child.kill('SIGTERM');
    if (patience) return;
    // What runs now stays known when the program that started it ends.
    void tree?.look();
    patience = setTimeout(() => { ending = tree?.kill(); }, graceMs);
  }

  /** @type {string[] | undefined} */
  let notSaved;
  /** @type {number | undefined} */
  let toldAt;
  child.on('message', (/** @type {{ type?: unknown, texts?: string[] } | null} */ message) => {
    if (message?.type !== 'flujo:notSaved') return;
    notSaved = message.texts;
    if (!notSaved && toldAt !== undefined) stop();
  });

  /** @param {NodeJS.Signals} signal */
  function signalled(signal) {
    askedBy ??= signal;
    if (signal !== 'SIGINT' || !notSaved || (toldAt !== undefined && performance.now() - toldAt > ONE_PRESS_MS)) {
      stop();
    } else if (toldAt === undefined) {
      toldAt = performance.now();
      console.error(`[FLUJO] ${notSaved[0]} FLUJO closes by itself once this is saved. Press Ctrl+C again to close it now and lose this.`);
    }
  }

  for (const signal of SIGNALS) parent.on(signal, () => signalled(signal));
  if (hearsMessages) {
    parent.on('message', (/** @type {{ type?: unknown, signal?: NodeJS.Signals } | null} */ message) => {
      if (message?.type === 'flujo:stop') {
        if (message.signal) signalled(message.signal);
        else stop();
      }
      if (message?.type === 'flujo:saveNow' && child.connected) child.send(message, () => {});
    });
    parent.once('disconnect', stop);
  }

  return {
    /** The signal that ended the launcher, if one did. */
    askedBy: () => askedBy,
    /** Settles once nothing is left of a server that had to be ended by force, nor of the look at what it started. */
    ended: async () => { await ending; await endWindowsListings(); },
  };
}
