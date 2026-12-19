import path from 'node:path';
import { realpathSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { createLogger, killProcessTree, killProcessTreeAndWait } from '@flujo-ai/mcp-shared';
import { COMMAND_MARK_VARIABLE, SEARCH_SCRIPT, SEARCH_SOURCE } from './windowsProgramSearch.js';

/**
 * Ends a shell command together with every program it started.
 *
 * On POSIX a command leads its own process group and one signal reaches all of
 * it. Windows has no such group, and following parent links (`taskkill /T`)
 * loses programs: Git Bash runs `npm` by starting it in a new process and
 * ending the old one, and `start /b` or `Start-Process` leave programs behind
 * whose parent is gone. So on Windows every command carries a mark in its
 * environment, which each program it starts inherits, and ending the command
 * looks for that mark (see windowsProgramSearch.ts).
 */

const log = createLogger('mcp-bash/commandPrograms');

export interface RunningProgram {
  pid: number;
  name: string;
}

export interface CommandEnding {
  pid?: number;
  /** The command is closed and none of the programs it started is known to run. */
  ended: boolean;
  /** Programs of the command that are still running. */
  stillRunning: RunningProgram[];
  /** False when Windows did not let FLUJO look for programs the command left behind, or not in time. */
  checked: boolean;
  durationMs: number;
}

type Search = Pick<CommandEnding, 'stillRunning' | 'checked'>;

interface CommandMark {
  id: string;
  since: number;
  unixShell: () => string | null;
}

const onWindows = process.platform === 'win32';
const marks = new WeakMap<ChildProcess, CommandMark>();

/** Clock corrections may put a program's start slightly before its command's. */
const CLOCK_SLACK_MS = 60_000;
/** A search takes about two seconds; an overloaded PC needs far longer to start one. */
const SEARCH_TIMEOUT_MS = 60_000;
const SEARCH_ATTEMPTS = 2;
/** How long a caller waits for the answer. The search itself goes on after that. */
const ANSWER_WITHIN_MS = 25_000;
const CLOSE_AFTER_SEARCH_MS = 2_000;

/** Start a command whose programs can all be found again. */
export function spawnCommand(
  file: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; windowsVerbatimArguments?: boolean },
  unixShell: () => string | null,
): ChildProcess {
  // POSIX: detached makes the command the leader of its own process group.
  if (!onWindows) return spawn(file, args, { ...options, shell: false, detached: true });
  const mark: CommandMark = { id: randomUUID(), since: Date.now() - CLOCK_SLACK_MS, unixShell };
  // A command run by another FLUJO command keeps that one's mark as well.
  const outer = options.env[COMMAND_MARK_VARIABLE];
  const child = spawn(file, args, {
    ...options,
    shell: false,
    env: { ...options.env, [COMMAND_MARK_VARIABLE]: outer ? `${outer} ${mark.id}` : mark.id },
  });
  if (child.pid !== undefined) marks.set(child, mark);
  return child;
}

/** End a command without waiting. The returned function cancels POSIX's pending SIGKILL. */
export function endCommand(child: ChildProcess): () => void {
  const cancelEscalation = killProcessTree(child);
  void endMarkedPrograms(child);
  return cancelEscalation;
}

/** End a command and wait until it and every program it started are gone. */
export async function endCommandAndWait(child: ChildProcess): Promise<CommandEnding> {
  const startedAt = Date.now();
  const search = within(ANSWER_WITHIN_MS, endMarkedPrograms(child));
  const closed = new Promise<boolean>((resolve) => { child.once('close', () => resolve(true)); });
  const [tree, { stillRunning, checked }] = await Promise.all([killProcessTreeAndWait(child), search]);
  // A search that took longer than the tree wait lets the command close only now.
  const exited = tree.exited || (marks.has(child) && await Promise.race([closed, pause(CLOSE_AFTER_SEARCH_MS).then(() => false)]));
  return {
    pid: child.pid,
    ended: exited && stillRunning.length === 0,
    stillRunning,
    checked,
    durationMs: Date.now() - startedAt,
  };
}

/** End what a command that already finished left running. POSIX keeps such programs, as a terminal does. */
export async function endLeftPrograms(child: ChildProcess): Promise<CommandEnding> {
  const startedAt = Date.now();
  const { stillRunning, checked } = await within(ANSWER_WITHIN_MS, endMarkedPrograms(child));
  return { pid: child.pid, ended: stillRunning.length === 0, stillRunning, checked, durationMs: Date.now() - startedAt };
}

const pause = (milliseconds: number) => new Promise<void>((resolve) => { setTimeout(resolve, milliseconds); });

async function within(milliseconds: number, search: Promise<Search>): Promise<Search> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<Search>((resolve) => {
    timer = setTimeout(() => resolve({ stillRunning: [], checked: false }), milliseconds);
  });
  try {
    return await Promise.race([search, late]);
  } finally {
    clearTimeout(timer);
  }
}

interface WaitingSearch {
  mark: CommandMark;
  answer: Promise<Search>;
  resolve: (search: Search) => void;
}

const waiting = new Map<string, WaitingSearch>();
let searching = false;

/** Commands ended together, such as all of a stopped chat's, share one search. */
function endMarkedPrograms(child: ChildProcess): Promise<Search> {
  const mark = marks.get(child);
  if (!mark) return Promise.resolve({ stillRunning: [], checked: true });
  let entry = waiting.get(mark.id);
  if (!entry) {
    let resolve!: (search: Search) => void;
    const answer = new Promise<Search>((settle) => { resolve = settle; });
    entry = { mark, answer, resolve };
    waiting.set(mark.id, entry);
  }
  if (!searching) queueMicrotask(() => { if (!searching) startWaitingSearches(); });
  return entry.answer;
}

/**
 * Start the search for every command waiting for one. Called directly only when
 * the server exits, where nothing that is still queued would run; the search
 * outlives the server.
 */
export function startWaitingSearches(): void {
  const batch = Array.from(waiting.values());
  if (batch.length === 0) return;
  waiting.clear();
  searching = true;
  void search(batch.map((entry) => entry.mark)).catch((error): FoundPrograms => {
    log.warn('Looking for a command\'s programs failed', error);
    return { stillRunning: new Map(), checked: false };
  }).then((found) => {
    for (const { mark, resolve } of batch) resolve({ checked: found.checked, stillRunning: found.stillRunning.get(mark.id) ?? [] });
    searching = false;
    startWaitingSearches();
  });
}

interface FoundPrograms {
  stillRunning: Map<string, RunningProgram[]>;
  checked: boolean;
}

async function search(commands: CommandMark[]): Promise<FoundPrograms> {
  let found: FoundPrograms = { stillRunning: new Map(), checked: false };
  for (let attempt = 0; attempt < SEARCH_ATTEMPTS && !found.checked; attempt++) found = await runSearch(commands);
  if (!found.checked) log.warn('Could not look for programs that ended commands left running.');
  return found;
}

/** The real location, as Windows reports it for running programs, also behind a link such as Scoop's. */
function realLocation(file: string): string {
  try {
    return realpathSync.native(file);
  } catch {
    return file;
  }
}

function runSearch(commands: CommandMark[]): Promise<FoundPrograms> {
  const windows = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  const system = path.join(windows, 'System32');
  const powershell = path.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const foundShell = commands[0].unixShell();
  const unixShell = foundShell ? realLocation(foundShell) : '';
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    FLUJO_SEARCH_SOURCE: SEARCH_SOURCE,
    FLUJO_SEARCH_MARKS: commands.map((mark) => mark.id).join(','),
    FLUJO_SEARCH_SINCE: String(Math.min(...commands.map((mark) => mark.since))),
    FLUJO_SEARCH_UNIX_SHELL: unixShell,
    // Git for Windows has its bash.exe in both <root>\bin and <root>\usr\bin.
    FLUJO_SEARCH_UNIX_ROOT: unixShell && `${path.dirname(unixShell).replace(/(?:[\\/]usr)?[\\/]bin$/i, '')}${path.sep}`,
  };
  delete env[COMMAND_MARK_VARIABLE];
  return new Promise((resolve) => {
    let output = '';
    let problem = '';
    // Windows ends a server's own children with the server, but not their children.
    // Going through cmd lets a search finish after the server stopped.
    const helper = spawn(
      path.join(system, 'cmd.exe'),
      ['/d', '/s', '/c', `""${powershell}" -NoLogo -NoProfile -NonInteractive -Command "${SEARCH_SCRIPT}""`],
      { windowsHide: true, windowsVerbatimArguments: true, stdio: ['ignore', 'pipe', 'pipe'], env },
    );
    const timer = setTimeout(() => {
      killProcessTree(helper);
      finish();
    }, SEARCH_TIMEOUT_MS);
    helper.stdout.on('data', (chunk: Buffer) => { output += chunk; });
    helper.stderr.on('data', (chunk: Buffer) => { problem += chunk; });
    const finish = () => {
      clearTimeout(timer);
      if (problem.trim()) log.warn('Looking for a command\'s programs reported a problem', problem.trim().slice(0, 2_000));
      const stillRunning = new Map<string, RunningProgram[]>();
      for (const [, mark, pid, name] of output.matchAll(/^left (\S+) (\d+) (.*?)\r?$/gm)) {
        stillRunning.set(mark, [...stillRunning.get(mark) ?? [], { pid: Number(pid), name }]);
      }
      resolve({ stillRunning, checked: /^looked\r?$/m.test(output) });
    };
    helper.once('error', (error) => {
      problem += error.message;
      finish();
    });
    helper.once('close', finish);
  });
}
