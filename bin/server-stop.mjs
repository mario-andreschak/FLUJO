import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import process from 'node:process';
import { endProgramsOf } from './end-programs.mjs';
import { endWindowsListings, groupOf, OWN_MARK, ProcessTree } from './process-tree.mjs';
import { removeNote } from './running-notes.mjs';
import { watchServer } from './server-watch.mjs';
import { languageOfComputer, terminalText } from './terminal-texts.mjs';
import { START_AGAIN } from './versions.mjs';

/** Longer than the 20 seconds the server gives its tool servers to close (src/backend/init.ts). Docker waits longer still (docker-compose.yml). */
export const STOP_GRACE_MS = 25_000;

/** One press of Ctrl+C arrives several times: from the terminal, from npm and from the keeper. */
const ONE_PRESS_MS = 1_000;

const SIGNALS = /** @type {const} */ (['SIGINT', 'SIGTERM', 'SIGHUP']);

/**
 * What a server is started with that leaves Ctrl+C to its launcher and says over its message channel what is not saved yet.
 * The number marks everything that server starts. A FLUJO started in turn by one of these programs sees that this is not its launcher.
 */
export const withLauncher = () => ({ FLUJO_LAUNCHER: String(process.pid), [OWN_MARK]: randomUUID() });

/** @typedef {import('node:net').Socket} Socket */

/**
 * Windows has no signal with which another program asks one to end. Its setup asks here (Stop-FlujoOnceSaved in
 * scripts/installer-functions.ps1), at an address with the number of the launcher, and stays until FLUJO is gone. Every
 * account of the computer may listen there, but only the one that started FLUJO may write, so what counts is a written line.
 * @param {(asker: Socket) => void} onAsked
 */
function whenSetupAsks(onAsked) {
  const door = createServer((asker) => {
    asker.on('error', () => {});
    asker.once('data', () => onAsked(asker));
  });
  door.on('error', () => {});
  door.listen(`\\\\.\\pipe\\flujo-stop-${process.pid}`);
  door.unref();
  return door;
}

/** What cannot be ended now is tried again at the next start (src/backend/ownPrograms.ts). @param {string | undefined} run @param {string} [dataRoot] */
async function endLeft(run, dataRoot) {
  if (!run) return;
  const isNothingLeft = await endProgramsOf([run], { groups: [await groupOf(process.pid)] }).catch(() => false);
  if (isNothingLeft && dataRoot) await removeNote(dataRoot, run);
}

/**
 * Passes every way to end a launcher on to the server it started. A server that needs longer than `graceMs` is ended
 * with everything it started. While something is not saved yet, the first Ctrl+C only says so: FLUJO closes once it is saved, and at
 * once with the next Ctrl+C. The Windows setup waits in the same way, and is told what for. Every other way to end it, such as
 * the computer shutting down, does not wait.
 * A server that was not asked or does not end with 0 could not end its programs, so they are ended here. That is also one
 * whose window was closed, before or after Ctrl+C: Windows gives it no time for that.
 * One that stands still is killed, so its tools notice that and its programs end in the same way. `stoodStill` tells whoever can start it again.
 *
 * @param {import('node:child_process').ChildProcess} child
 * @param {{
 *   startedAt: number,
 *   run?: string,
 *   dataRoot?: string,
 *   hearsMessages: boolean,
 *   onStop: () => void,
 *   parent?: NodeJS.Process,
 *   graceMs?: number,
 * }} options `startedAt` is a time right before the server started, `run` the number that marks its programs, `dataRoot` the folder with its note. `hearsMessages`: whoever started the launcher tells it over the message channel when to end.
 */
export function stopServerWithLauncher(child, { startedAt, run, dataRoot, hearsMessages, onStop, parent = process, graceMs = STOP_GRACE_MS }) {
  const tree = child.pid ? new ProcessTree(child.pid, { startedAt }) : undefined;
  /** @type {NodeJS.Signals | undefined} */
  let askedBy;
  /** @type {NodeJS.Timeout | undefined} */
  let patience;
  /** @type {Promise<void> | undefined} */
  let ending;
  let wasAsked = false;
  let stoodStill = false;
  const hasEnded = () => child.exitCode !== null || child.signalCode !== null;
  const startsAgain = () => child.exitCode === START_AGAIN || (stoodStill && !wasAsked && hasEnded());
  const endWatch = watchServer(child, () => {
    if (toldAt !== undefined) {
      stop();
      return;
    }
    stoodStill = true;
    console.error(terminalText('stoodStill'));
    child.kill('SIGKILL');
  });
  child.once('exit', (code) => {
    endWatch();
    tree?.rootHasEnded();
    clearTimeout(patience);
    if (startsAgain()) {
      door?.close();
      askers.forEach((asker) => asker.destroy());
    }
    if (code !== START_AGAIN && (code !== 0 || !wasAsked)) ending = Promise.resolve(ending).then(() => endLeft(run, dataRoot));
  });

  function stop() {
    // The FLUJO that started again in its place is told by whoever started it, and says so itself.
    if (startsAgain()) return;
    if (!wasAsked) console.log(terminalText('closing'));
    wasAsked = true;
    endWatch();
    onStop();
    if (hasEnded()) return;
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
  /** @type {Set<Socket>} */
  const askers = new Set();
  const tell = (/** @type {Socket} */ asker) => asker.write(`${notSaved?.[languageOfComputer()] ?? ''}\n`);
  child.on('message', (/** @type {{ type?: unknown, texts?: string[] } | null} */ message) => {
    if (message?.type !== 'flujo:notSaved') return;
    notSaved = message.texts;
    askers.forEach(tell);
    if (!notSaved && toldAt !== undefined) stop();
  });

  function stopOnceSaved() {
    if (!notSaved) stop();
    else if (toldAt === undefined) {
      toldAt = performance.now();
      console.error(`${notSaved[languageOfComputer()]} ${terminalText('closesOnceSaved')}`);
    }
  }

  /** @param {NodeJS.Signals} signal */
  function signalled(signal) {
    askedBy ??= signal;
    if (signal !== 'SIGINT' || (toldAt !== undefined && performance.now() - toldAt > ONE_PRESS_MS)) stop();
    else stopOnceSaved();
  }

  const door = parent.platform === 'win32' ? whenSetupAsks((asker) => {
    askers.add(asker);
    asker.on('close', () => askers.delete(asker));
    tell(asker);
    stopOnceSaved();
  }) : undefined;

  for (const signal of SIGNALS) parent.on(signal, () => signalled(signal));
  if (hearsMessages) {
    parent.on('message', (/** @type {{ type?: unknown, signal?: NodeJS.Signals } | null} */ message) => {
      if (message?.type === 'flujo:stop') {
        if (message.signal) signalled(message.signal);
        else stop();
      }
      if ((message?.type === 'flujo:saveNow' || message?.type === 'flujo:startsWithComputer') && child.connected) child.send(message, () => {});
    });
    parent.once('disconnect', stop);
  }

  return {
    /** The signal that ended the launcher, if one did. */
    askedBy: () => askedBy,
    wasAsked: () => wasAsked,
    stoodStill: () => stoodStill && !wasAsked,
    /** Settles once nothing is left of a server that had to be ended by force or ended by itself, nor of the look at what it started. */
    ended: async () => {
      await ending;
      await endWindowsListings();
      if (wasAsked) console.log(terminalText('closed'));
    },
  };
}
