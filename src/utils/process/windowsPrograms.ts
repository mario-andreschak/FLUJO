import { execFile } from 'node:child_process';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { promisify } from 'node:util';
import { createLogger } from '@/utils/logger';

/**
 * Windows has no process groups: a program names only the program that started it, also when that one is gone.
 * So what a program left behind is found by its number and by when it ran.
 */

const log = createLogger('utils/process/windowsPrograms');
const run = promisify(execFile);

export interface RunningProgram { pid: number; parent: number; started: number; name: string; /** The processor time it needed so far. */ used: number }

const PRINT = 'ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $(if ($_.CreationDate) { $_.CreationDate.ToFileTimeUtc() } else { 0 }) $($_.KernelModeTime + $_.UserModeTime) $($_.Name)" }';
const FILETIME_OF_1970_MS = 11_644_473_600_000;
/** A time of this computer in the unit of `RunningProgram.started`. */
const fileTime = (milliseconds: number): number => (milliseconds + FILETIME_OF_1970_MS) * 10_000;

async function list(which: string, timeoutMs = 0): Promise<RunningProgram[]> {
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const { stdout } = await run(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `Get-CimInstance Win32_Process${which} -ErrorAction Stop | ${PRINT}`],
    { windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: timeoutMs });
  return stdout.split(/\r?\n/).filter(Boolean).map((line) => {
    const [pid, parent, started, used, ...name] = line.split(' ');
    return { pid: Number(pid), parent: Number(parent), started: Number(started), used: Number(used), name: name.join(' ') };
  });
}

export const windowsPrograms = (): Promise<RunningProgram[]> => list('');

/** The programs `parent` started, without the console window Windows itself opens for it. */
export async function windowsProgramsOf(parent: number, timeoutMs?: number): Promise<RunningProgram[]> {
  return (await list(` -Filter "ParentProcessId=${Math.trunc(parent)}"`, timeoutMs)).filter(({ name }) => name !== 'conhost.exe');
}

/** What still runs of `programs`: the program itself, or what it started when it is gone itself. */
export function leftOf(programs: readonly Pick<RunningProgram, 'pid' | 'started'>[], running: readonly RunningProgram[]): RunningProgram[] {
  return programs.flatMap((program) => {
    const now = running.find(({ pid }) => pid === program.pid);
    if (now?.started === program.started) return [now];
    return running.filter(({ parent, started }) => parent === program.pid && started >= program.started && started < (now?.started ?? Infinity));
  });
}

export async function endWindowsTree(pid: number): Promise<void> {
  await run('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true })
    .catch((error) => log.debug('A program was already gone', { pid, error }));
}

/**
 * Ends what an ended program left running, with everything started from there, and waits until it is gone. `life` is
 * when the program ran, on this computer's clock: Windows may give its number to another program afterwards.
 * Resolves false (logged) when something still runs after `patienceMs`.
 */
export async function endWindowsOrphans(parent: number, life: { startedAt: number; endedAt: number }, patienceMs: number): Promise<boolean> {
  const deadline = performance.now() + patienceMs;
  const [from, until] = [fileTime(life.startedAt), fileTime(life.endedAt + 1)];
  for (let pauseMs = 100; ; pauseMs = Math.min(pauseMs * 2, 2_000)) {
    let problem: unknown;
    try {
      const left = (await windowsProgramsOf(parent, patienceMs)).filter(({ started }) => started >= from && started <= until);
      if (!left.length) return true;
      await Promise.all(left.map(({ pid }) => endWindowsTree(pid)));
      problem = left.map(({ pid, name }) => `${name} (${pid})`).join(', ');
    } catch (error) {
      problem = error;
    }
    if (performance.now() >= deadline) {
      log.warn(`Could not end everything that program ${parent} left running within ${Math.round(patienceMs / 1000)} s.`, { problem });
      return false;
    }
    await new Promise((resolve) => setTimeout(resolve, pauseMs));
  }
}
