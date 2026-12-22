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
  // Longer than the 25 seconds bin/flujo.mjs gives the server before it ends it.
  stopMs: 30_000,
});

/** Whether FLUJO answers at this address. Sign-in and lock screens count; a server still starting does not. */
export async function answers(url, request = fetch) {
  try {
    const response = await request(url, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    await response.body?.cancel();
    return response.status < 500;
  } catch { return false; }
}

function isPosixGroupAlive(pid) {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

/** group: the process was started detached and leads a group of its own (macOS and Linux). */
export async function endTree(child, { group = false } = {}) {
  if (child?.pid === undefined) return;
  if (process.platform !== 'win32') {
    try { process.kill(group ? -child.pid : child.pid, 'SIGKILL'); } catch { /* It ended in the meantime. */ }
    if (group) {
      const deadline = Date.now() + 2_000;
      while (isPosixGroupAlive(child.pid) && Date.now() < deadline) await delay(10);
    }
    return;
  }
  await new Promise((resolve) => {
    execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => resolve());
  });
}

/**
 * Emits 'state' with one of:
 *   { name: 'starting' }
 *   { name: 'ready', url, shared }   shared: another FLUJO that was already running with the same data
 *   { name: 'restarting', attempt }  it ended by itself and is started again after a short wait
 *   { name: 'failed', code }         it kept ending; start() tries again
 *   { name: 'stopped' }
 */
export class FlujoServer extends EventEmitter {
  #options;
  #timing;
  #child = null;
  #closed = null;
  #round = 0;
  #failures = 0;
  #readyAt = 0;
  #logStarted = false;
  state = { name: 'stopped' };

  constructor({ node, launcher, environment, logFile, timing = {}, request = fetch }) {
    super();
    this.#options = { node, launcher, environment, logFile, request };
    this.#timing = { ...TIMING, ...timing };
  }

  #set(state) {
    this.state = state;
    this.emit('state', state);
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
      stdio: ['ignore', log, log, 'ipc'],
      env: environment,
      detached: process.platform !== 'win32',
      windowsHide: true,
    });
    closeSync(log);
    this.#child = child;
    const closed = new Promise((resolve) => {
      child.once('close', () => {
        if (this.#closed === closed) this.#closed = null;
        resolve();
      });
    });
    this.#closed = closed;
    let shared = false;
    const ended = (code) => {
      if (this.#child === child) this.#child = null;
      if (current() && !shared) this.#endedByItself(code);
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
      } else if (message?.type === 'flujo:starting') void this.#waitUntilReady(round, message.url, false);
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

  #endedByItself(code) {
    const round = ++this.#round;
    if (this.#readyAt && Date.now() - this.#readyAt >= this.#timing.stableMs) this.#failures = 0;
    this.#readyAt = 0;
    const wait = this.#timing.restartWaitsMs[this.#failures];
    this.#failures += 1;
    if (wait === undefined) {
      this.#failures = 0;
      this.#set({ name: 'failed', code });
      return;
    }
    this.#set({ name: 'restarting', attempt: this.#failures });
    setTimeout(() => { if (round === this.#round) this.start(); }, wait);
  }

  /** Ends only the FLUJO this app started, and waits until it and its tool servers are gone. */
  async stop() {
    this.#round += 1;
    const child = this.#child;
    const closed = this.#closed;
    if (child && ((child.exitCode === null && child.signalCode === null) || closed)) {
      const gone = closed ?? new Promise((resolve) => { child.once('close', resolve); });
      let forced = null;
      let force = null;
      if (child.exitCode === null && child.signalCode === null) {
        if (child.connected) child.send({ type: 'flujo:stop' }, () => {});
        force = setTimeout(() => { forced = endTree(child, { group: true }); }, this.#timing.stopMs);
      }
      await gone;
      if (force) clearTimeout(force);
      await forced;
    }
    this.#child = null;
    this.#closed = null;
    this.#set({ name: 'stopped' });
  }
}
