import { execFile, spawnSync } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';

/**
 * Without a start time nothing is known about the program just now, only that it may still run.
 * `used` is the processor time it needed so far, only to be compared with an earlier one.
 * @typedef {{ pid: number, parent?: number, group?: number, started?: string, used?: string }} Program
 */

/** Programs that have ended and only wait to be collected are left out. */
const running = (/** @type {string} */ state) => !/^[ZX]/.test(state);

/** @param {number} pid @returns {Promise<Program[]>} */
async function programFromProc(pid) {
  try {
    // "pid (name) state parent group ... used-by-itself used-by-the-system ... started ..."; the name may contain spaces and brackets.
    const stat = await readFile(`/proc/${pid}/stat`, 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return running(fields[0]) ? [{ pid, parent: Number(fields[1]), group: Number(fields[2]), started: fields[19], used: `${fields[11]} ${fields[12]}` }] : [];
  } catch (error) {
    const { code } = /** @type {NodeJS.ErrnoException} */ (error);
    return code === 'ENOENT' || code === 'ESRCH' ? [] : [{ pid }];
  }
}

async function programsFromProc() {
  /** @type {Program[]} */
  const programs = [];
  const pids = (await readdir('/proc')).filter((entry) => /^\d+$/.test(entry)).values();
  await Promise.all(Array.from({ length: availableParallelism() }, async () => {
    for (const pid of pids) programs.push(...await programFromProc(Number(pid)));
  }));
  return programs;
}

/** @returns {Promise<Program[]>} */
function programsFromPs() {
  return new Promise((resolve, reject) => {
    // The start time is compared as text, so it must not change with the time zone or language of the computer.
    const env = { ...process.env, TZ: 'UTC', LC_ALL: 'C' };
    execFile('/bin/ps', ['-A', '-o', 'pid=,ppid=,pgid=,stat=,time=,lstart='], { env, maxBuffer: Infinity }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout.split('\n').filter(Boolean).flatMap((line) => {
        const [pid, parent, group, state, used, ...started] = line.trim().split(/\s+/);
        return running(state) ? [{ pid: Number(pid), parent: Number(parent), group: Number(group), started: started.join(' '), used }] : [];
      }));
    });
  });
}

const listPrograms = process.platform === 'linux' ? programsFromProc : programsFromPs;

/** @type {Promise<Program[]>} */
let latestListing = Promise.resolve([]);
/** @type {Promise<Program[]> | undefined} */
let waitingListing;

/**
 * What runs on this computer, or nothing when it is too busy to tell. All trees share one listing at a time,
 * and nobody gets one that began before they asked.
 */
function runningPrograms() {
  return waitingListing ??= latestListing = latestListing.then(() => {
    waitingListing = undefined;
    return listPrograms();
  }).catch(() => []);
}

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
    return this.#looking = Promise.all([this.#list(), this.#looking]).then(([listed]) => this.#refresh(listed));
  }

  /** @param {Program[]} listed */
  #refresh(listed) {
    const programs = new Map(listed.map((program) => [program.pid, program]));
    if (programs.size > 0) {
      for (const [pid, known] of this.#members) {
        const now = programs.get(pid);
        if (!now || (now.started && known.started && now.started !== known.started)) this.#members.delete(pid);
        else if (now.started) this.#members.set(pid, now);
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
