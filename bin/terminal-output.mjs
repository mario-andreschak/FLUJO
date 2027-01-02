import process from 'node:process';
import { Worker } from 'node:worker_threads';

/** What the last lines may take when a process ends. A terminal that holds them up must not keep it from ending. */
const LAST_LINES_MS = 1_000;

const PRINTER = `
const { parentPort, workerData: waiting } = require('node:worker_threads');
const { WriteStream } = require('node:tty');
const terminals = {};
parentPort.on('message', ({ fd, text, encoding }) => {
  (terminals[fd] ??= new WriteStream(fd).on('error', () => {})).write(text, encoding);
  Atomics.sub(waiting, 0, 1);
  Atomics.notify(waiting, 0);
});
`;

/** How much of what was said is not in the terminal yet. */
const waiting = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));

/** @typedef {(error?: Error | null) => void} Done */

/**
 * A terminal can hold up whoever prints to it: Windows while somebody marks text in its window, every other one after Ctrl+S or
 * while the connection to it stands still. FLUJO does its work on one thread, so what it says in a terminal is printed by another.
 */
export function printBesideTheWork() {
  const terminals = [process.stdout, process.stderr].filter(({ isTTY }) => isTTY);
  if (!terminals.length) return;
  const printer = new Worker(PRINTER, { eval: true, execArgv: [], workerData: waiting });
  printer.unref();
  for (const terminal of terminals) {
    const { fd, write } = terminal;
    printer.once('error', () => { terminal.write = write; });
    terminal.write = (/** @type {string | Uint8Array} */ text, /** @type {BufferEncoding | Done} */ how = undefined, /** @type {Done} */ done = undefined) => {
      const [encoding, isDone] = typeof how === 'function' ? [undefined, how] : [how, done];
      Atomics.add(waiting, 0, 1);
      printer.postMessage({ fd, text, encoding });
      if (isDone) process.nextTick(isDone);
      return true;
    };
  }
  process.once('exit', untilPrinted);
}

/** For whoever ends this process in a way that gives no "exit": until then the last lines may still be on their way. */
export function untilPrinted() {
  const until = performance.now() + LAST_LINES_MS;
  for (let left = Atomics.load(waiting, 0); left > 0 && performance.now() < until; left = Atomics.load(waiting, 0)) {
    Atomics.wait(waiting, 0, left, until - performance.now());
  }
}
