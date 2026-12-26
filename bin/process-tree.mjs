import { execFile } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import path from 'node:path';

/**
 * Every program FLUJO starts inherits this variable with the number of the FLUJO it belongs to, and so does everything
 * that one starts. The bash app adds a number for each command (mcp-servers/bash/src/windowsProgramSearch.ts).
 */
export const OWN_MARK = 'FLUJO_COMMAND';

/**
 * Without a start time nothing is known about the program just now, only that it may still run.
 * `used` is the processor time it needed so far, only to be compared with an earlier one.
 * `started` is a number only on Windows, where it tells which of two programs started first.
 * @typedef {{ pid: number, parent?: number, group?: number, started?: string | number, used?: string | number }} Program
 * @typedef {{ pid: number, parent: number, started: number, used: number, name: string, hasWindow: boolean }} WindowsProgram
 */

const MS_FROM_1601_TO_1970 = 11_644_473_600_000;
/** A time of this computer in the unit of `WindowsProgram.started`. @param {number} milliseconds */
export const windowsTime = (milliseconds) => (milliseconds + MS_FROM_1601_TO_1970) * 10_000;

const WINDOWS_LISTING = String.raw`$env:PSModulePath = "$PSHOME\Modules"; $windows = @{}; foreach ($p in Get-Process) { if ($p.MainWindowHandle -ne 0) { $windows[$p.Id] = 1 } }
Get-CimInstance Win32_Process FILTER -ErrorAction Stop | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $(if ($_.CreationDate) { $_.CreationDate.ToFileTimeUtc() } else { 0 }) $($_.KernelModeTime + $_.UserModeTime) $(if ($windows[[int]$_.ProcessId]) { 1 } else { 0 }) $($_.Name)" }`;

/** The programs that list for `windowsPrograms` just now. @type {Set<import('node:child_process').ChildProcess>} */
const listers = new Set();

/** Ends the listings that still run. For a program that is about to end, so that none of them is left behind. */
export async function endWindowsListings() {
  await Promise.all([...listers].map((lister) => new Promise((resolve) => { lister.once('close', resolve); lister.kill(); })));
}

/**
 * What runs on this Windows computer, or only what one program started. Windows says of every program which one
 * started it, also when that one is gone.
 * @param {{ parent?: number, timeoutMs?: number }} [which] @returns {Promise<WindowsProgram[]>}
 */
export async function windowsPrograms({ parent, timeoutMs = 0 } = {}) {
  const system = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  const listing = WINDOWS_LISTING.replace('FILTER', parent === undefined ? '' : `-Filter "ParentProcessId=${Math.trunc(parent)}"`);
  /** @type {string} */
  const listed = await new Promise((resolve, reject) => {
    // Windows lets nobody remove or replace the folder a program works in, so this one never works in FLUJO's.
    const lister = execFile(path.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', listing],
      { cwd: system, windowsHide: true, maxBuffer: Infinity, timeout: timeoutMs },
      (error, stdout) => { listers.delete(lister); if (error) reject(error); else resolve(stdout); });
    listers.add(lister);
  });
  return listed.split(/\r?\n/).filter(Boolean).map((line) => {
    const [pid, from, started, used, hasWindow, ...name] = line.split(' ');
    return { pid: Number(pid), parent: Number(from), started: Number(started), used: Number(used), hasWindow: hasWindow === '1', name: name.join(' ') };
  });
}

/** Ends a program with everything Windows still finds behind it. @param {number} pid @returns {Promise<void>} */
export const endWindowsTree = (pid) => new Promise((resolve) => {
  execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 10_000 }, () => resolve());
});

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

/** After that long Windows does not say what runs, and the known programs have to do. */
const WINDOWS_PATIENCE_MS = 20_000;

/** A program with a window of its own, such as the person's browser, stands for a group like the one it would lead elsewhere. */
const programsFromWindows = async () => (await windowsPrograms({ timeoutMs: WINDOWS_PATIENCE_MS }))
  .map(({ pid, parent, started, used, hasWindow }) => ({ pid, parent, started, used, group: hasWindow ? pid : undefined }));

export const listPrograms = process.platform === 'win32' ? programsFromWindows : process.platform === 'linux' ? programsFromProc : programsFromPs;

/** The process group a program runs in; Windows has none. @param {number} pid */
export const groupOf = async (pid) => process.platform === 'win32' ? undefined : (await listPrograms()).find((program) => program.pid === pid)?.group;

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
 * A program and everything it started. What was seen once stays in the tree when the program that started it
 * ends, and is told from a later program that got the same id by its start time.
 */
export class ProcessTree {
  /** @type {Map<number, Program>} */
  #members;
  /** When each program was last known to run. @type {Map<number, number>} */
  #seen = new Map();
  /** @type {number | undefined} */
  #rootStarted;
  /** @type {number | undefined} */
  #rootEnded;
  #isListed = false;
  #list;
  /** @type {Promise<Program[]>} */
  #looking = Promise.resolve([]);

  /** @param {number} root @param {{ list?: () => Promise<Program[]>, startedAt?: number }} [options] startedAt: a time right before the root was started */
  constructor(root, { list = runningPrograms, startedAt } = {}) {
    this.root = root;
    /** The process group the root runs in. @type {number | undefined} */
    this.group = undefined;
    this.#members = new Map([[root, { pid: root }]]);
    this.#list = list;
    this.#rootStarted = startedAt && windowsTime(startedAt);
  }

  /** To be called as soon as Node.js says so: until then no other program can have the id of the root. */
  rootHasEnded() { this.#rootEnded ??= windowsTime(Date.now()); }

  /** What of the tree runs now. A computer too busy to list its programs changes nothing. */
  look() {
    const asked = windowsTime(Date.now());
    return this.#looking = Promise.all([this.#list(), this.#looking]).then(([listed]) => this.#refresh(listed, asked));
  }

  /** @param {Program[]} listed @param {number} asked */
  #refresh(listed, asked) {
    const programs = new Map(listed.map((program) => [program.pid, program]));
    this.#isListed = programs.size > 0;
    if (this.#isListed) {
      /** @param {Program} parent @param {number} [until] */
      const addStartedBy = (parent, until = Infinity) => {
        for (const program of programs.values()) {
          if (program.parent !== parent.pid) continue;
          if (typeof program.started === 'number' && !(program.started >= Number(parent.started) && program.started <= until)) continue;
          this.#members.set(program.pid, { ...program, group: program.group ?? parent.group });
          this.#seen.set(program.pid, asked);
        }
      };
      for (const [pid, known] of this.#members) {
        const now = programs.get(pid);
        if (now && this.#isStill(known, now)) {
          this.#seen.set(pid, asked);
          if (now.started) this.#members.set(pid, now);
          continue;
        }
        this.#members.delete(pid);
        // Only Windows still says what an ended program started, so all of that is in this very listing.
        const started = known.started ?? this.#rootStarted;
        const until = (pid === this.root && this.#rootEnded) || this.#seen.get(pid);
        if (typeof listed[0].started === 'number' && started && until) addStartedBy({ ...known, started }, until);
      }
      for (const member of this.#members.values()) addStartedBy(member);
      this.group ??= this.#members.get(this.root)?.group;
    }
    return [...this.#members.values()].filter(({ pid }) => pid !== this.root || !this.#rootEnded);
  }

  /** @param {Program} known @param {Program} now */
  #isStill(known, now) {
    if (now.started && known.started) return now.started === known.started;
    return !(known.pid === this.root && this.#rootEnded && now.started);
  }

  /** Ends the whole tree at once, or only its programs that count. @param {(program: Program) => boolean} [counts] */
  async kill(counts = () => true) {
    const isWindows = process.platform === 'win32';
    // A halted program starts nothing new, so once a look finds only halted ones, none is missed.
    const reached = new Set();
    const next = async () => (await this.look()).filter((program) => !reached.has(program.pid) && counts(program));
    for (let found = await next(); found.length > 0; found = await next()) {
      if (isWindows && !this.#isListed) return this.#rootEnded ? undefined : endWindowsTree(this.root);
      for (const { pid } of found) {
        signalProgram(pid, isWindows ? 'SIGKILL' : 'SIGSTOP');
        this.#seen.set(pid, windowsTime(Date.now()));
        reached.add(pid);
      }
    }
    if (!isWindows) for (const pid of reached) signalProgram(pid, 'SIGKILL');
  }
}

/** Ends a process and everything it started at once, also what runs in a process group of its own. @param {number} root */
export const endProcessTree = (root) => new ProcessTree(root).kill();
