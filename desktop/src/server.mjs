// Starts, watches and stops the FLUJO server the desktop app shows. Knows nothing about Electron, so it is tested alone.
import { execFile, spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { closeSync, mkdirSync, openSync, renameSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export const TIMING = Object.freeze({
  pollMs: 300,
  watchMs: 5_000,
  watchMisses: 3,
  restartWaitsMs: [1_000, 5_000, 15_000],
  stableMs: 10 * 60_000,
  // Longer than the 25 seconds bin/server-stop.mjs gives the server before it ends it.
  stopMs: 30_000,
  // A disk that does not answer must not keep the question away that offers to close anyway.
  tryMs: 5_000,
});

/** Whether FLUJO answers at this address. Sign-in and lock screens count; a server still starting does not. */
export async function answers(url, request = fetch) {
  try {
    const response = await request(url, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    await response.body?.cancel();
    return response.status < 500;
  } catch { return false; }
}

/**
 * group: the process was started detached and leads a group of its own (macOS and Linux).
 * @returns {Promise<void>} settles once the system was told to end all of it
 */
export async function endTree(child, { group = false } = {}) {
  if (process.platform !== 'win32') {
    try { process.kill(group ? -child.pid : child.pid, 'SIGKILL'); } catch { /* It ended in the meantime. */ }
    return;
  }
  await new Promise((resolve) => { execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, resolve); });
}

/**
 * Emits 'state' with one of:
 *   { name: 'starting' }
 *   { name: 'ready', url, shared }   shared: another FLUJO that was already running with the same data
 *   { name: 'restarting', attempt }  it ended by itself and is started again after a short wait
 *   { name: 'failed', code, broken }  it kept ending; start() tries again. broken: the link to its data that leads nowhere
 *   { name: 'stopped' }
 * Emits 'saving' each time FLUJO says what it could not save yet, and when that is over.
 */
export class FlujoServer extends EventEmitter {
  #options;
  #timing;
  #child = null;
  #round = 0;
  #failures = 0;
  #readyAt = 0;
  #logStarted = false;
  state = { name: 'stopped' };
  /** What is not saved yet and why, one text for each language, in the order of text.mjs. @type {string[] | undefined} */
  notSaved;

  /** `startWithComputer` changes whether the app starts together with the computer when it is told to, and says how it is. */
  constructor({ node, launcher, environment, logFile, startWithComputer, timing = {}, request = fetch }) {
    super();
    this.#options = { node, launcher, environment, logFile, startWithComputer, request };
    this.#timing = { ...TIMING, ...timing };
  }

  #set(state) {
    this.state = state;
    this.emit('state', state);
  }

  #setNotSaved(texts) {
    if (!texts && !this.notSaved) return;
    this.notSaved = texts;
    this.emit('saving');
  }

  #openLog() {
    const { logFile } = this.#options;
    mkdirSync(path.dirname(logFile), { recursive: true });
    if (!this.#logStarted) {
      try { renameSync(logFile, logFile.replace(/(\.\w+)?$/, '.previous$1')); } catch { /* There is no earlier log, or it is open in a viewer. */ }
      this.#logStarted = true;
    }
    return openSync(logFile, 'a');
  }

  start() {
    const round = ++this.#round;
    const current = () => round === this.#round;
    this.#set({ name: 'starting' });
    const { node, launcher, environment } = this.#options;
    const log = this.#openLog();
    const child = spawn(node, [launcher, '--no-open'], {
      stdio: ['ignore', log, log, 'ipc'], env: environment, windowsHide: true, detached: process.platform !== 'win32',
    });
    closeSync(log);
    this.#child = child;
    let shared = false;
    let broken;
    const ended = (code) => {
      if (this.#child === child) {
        this.#child = null;
        this.#setNotSaved(undefined);
      }
      if (current() && !shared) this.#endedByItself(code, broken);
    };
    child.once('error', () => ended(null));
    // What it said last, such as "already running", can still be on its way when the exit is seen.
    child.once('exit', async (code) => {
      if (child.connected) await Promise.race([once(child, 'disconnect'), delay(2_000)]);
      ended(code);
    });
    child.on('message', (message) => {
      if (!current()) return;
      if (message?.type === 'flujo:running') {
        shared = true;
        void this.#waitUntilReady(round, message.url, true);
      } else if (message?.type === 'flujo:linkToNowhere') broken = { link: message.link, target: message.target };
      else if (message?.type === 'flujo:notSaved') this.#setNotSaved(message.texts);
      else if (message?.type === 'flujo:startWithComputer') child.send({ type: 'flujo:startsWithComputer', starts: this.#options.startWithComputer?.(message.wanted) ?? null }, () => {});
      else if (message?.type === 'flujo:starting') void this.#waitUntilReady(round, message.url, false);
    });
  }

  async #waitUntilReady(round, url, shared) {
    while (round === this.#round && !(await answers(url, this.#options.request))) await delay(this.#timing.pollMs);
    if (round !== this.#round) return;
    this.#readyAt = Date.now();
    this.#set({ name: 'ready', url, shared });
    if (shared) await this.#watchShared(round, url);
  }

  /** A FLUJO someone else started can be closed there; the app then starts its own. */
  async #watchShared(round, url) {
    for (let misses = 0; misses < this.#timing.watchMisses;) {
      await delay(this.#timing.watchMs);
      if (round !== this.#round) return;
      misses = (await answers(url, this.#options.request)) ? 0 : misses + 1;
    }
    if (round === this.#round) this.start();
  }

  #endedByItself(code, broken) {
    const round = ++this.#round;
    if (this.#readyAt && Date.now() - this.#readyAt >= this.#timing.stableMs) this.#failures = 0;
    this.#readyAt = 0;
    const wait = this.#timing.restartWaitsMs[this.#failures];
    this.#failures += 1;
    if (wait === undefined) {
      this.#failures = 0;
      this.#set({ name: 'failed', code, ...(broken && { broken }) });
      return;
    }
    this.#set({ name: 'restarting', attempt: this.#failures });
    setTimeout(() => { if (round === this.#round) this.start(); }, wait);
  }

  /** Lets FLUJO try again now, and waits until it says how that went or is gone. */
  async saveNow() {
    if (!this.notSaved || !this.#child?.connected) return;
    const tried = once(this, 'saving');
    this.#child.send({ type: 'flujo:saveNow' }, () => {});
    await Promise.race([tried, delay(this.#timing.tryMs)]);
  }

  /** Ends only the FLUJO this app started, and waits until it and its tool servers are gone. */
  async stop() {
    this.#round += 1;
    this.#setNotSaved(undefined);
    const child = this.#child;
    if (child && child.exitCode === null && child.signalCode === null) {
      const gone = new Promise((resolve) => { child.once('exit', resolve); });
      if (child.connected) child.send({ type: 'flujo:stop' }, () => {});
      let forced;
      const force = setTimeout(() => { forced = endTree(child, { group: true }); }, this.#timing.stopMs);
      await gone;
      clearTimeout(force);
      await forced;
    }
    this.#child = null;
    this.#set({ name: 'stopped' });
  }
}
