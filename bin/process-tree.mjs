import { execFile, spawnSync } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';

/** @typedef {{ pid: number, parent?: number, group?: number, started?: string }} Program */

/** Programs that have ended and only wait to be collected are left out. */
const running = (/** @type {string} */ state) => !/^[ZX]/.test(state);

/** @returns {Promise<Program[]>} */
async function programsFromProc() {
  const pids = (await readdir('/proc').catch(() => /** @type {string[]} */ ([]))).filter((entry) => /^\d+$/.test(entry));
  const programs = await Promise.all(pids.map(async (pid) => {
    // "pid (name) state parent group ... started ..."; the name may contain spaces and brackets.
    const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => '');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return stat && running(fields[0])
      ? [{ pid: Number(pid), parent: Number(fields[1]), group: Number(fields[2]), started: fields[19] }] : [];
  }));
  return programs.flat();
}

/** @returns {Promise<Program[]>} */
function programsFromPs() {
  return new Promise((resolve) => {
    execFile('/bin/ps', ['-A', '-o', 'pid=,ppid=,pgid=,stat=,lstart='], { maxBuffer: Infinity }, (_error, stdout) => {
      resolve(stdout.split('\n').filter(Boolean).flatMap((line) => {
        const [pid, parent, group, state, ...started] = line.trim().split(/\s+/);
        return running(state) ? [{ pid: Number(pid), parent: Number(parent), group: Number(group), started: started.join(' ') }] : [];
      }));
    });
  });
}

const runningPrograms = process.platform === 'linux' ? programsFromProc : programsFromPs;

/** @param {number} pid @param {NodeJS.Signals} name */
export function signalProgram(pid, name) {
  try { process.kill(pid, name); } catch { /* It ended in the meantime. */ }
}

/**
 * A program and everything it started, on Mac and Linux. What was seen once stays in the tree when the
 * program that started it ends, and is told from a later program that got the same id by its start time.
 */
export class ProcessTree {
  /** @type {Map<number, Program>} */
  #members;
  #list;
  /** @type {Promise<Program[]>} */
  #looking = Promise.resolve([]);

  /** @param {number} root @param {() => Promise<Program[]>} list */
  constructor(root, list = runningPrograms) {
    this.root = root;
    /** The process group the root runs in. @type {number | undefined} */
    this.group = undefined;
    this.#members = new Map([[root, { pid: root }]]);
    this.#list = list;
  }

  /** What of the tree runs now. A computer too busy to list its programs changes nothing. */
  look() {
    return this.#looking = this.#looking.then(() => this.#refresh());
  }

  async #refresh() {
    const programs = new Map((await this.#list()).map((program) => [program.pid, program]));
    if (programs.size > 0) {
      for (const [pid, known] of this.#members) {
        const now = programs.get(pid);
        if (now && (known.started ?? now.started) === now.started) this.#members.set(pid, now);
        else this.#members.delete(pid);
      }
      for (const member of this.#members.keys()) {
        for (const program of programs.values()) if (program.parent === member) this.#members.set(program.pid, program);
      }
      this.group ??= this.#members.get(this.root)?.group;
    }
    return [...this.#members.values()];
  }

  /** Ends the whole tree at once. */
  async kill() {
    // A halted program starts nothing new, so once a look finds only halted ones, none is missed.
    const halted = new Set();
    for (let found = await this.look(); found.length > 0; found = (await this.look()).filter(({ pid }) => !halted.has(pid))) {
      for (const { pid } of found) { signalProgram(pid, 'SIGSTOP'); halted.add(pid); }
    }
    for (const pid of halted) signalProgram(pid, 'SIGKILL');
  }
}

/** Ends a process and everything it started at once, also what runs in a process group of its own. @param {number} root */
export async function endProcessTree(root) {
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(root), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 5_000 });
    return;
  }
  await new ProcessTree(root).kill();
}
