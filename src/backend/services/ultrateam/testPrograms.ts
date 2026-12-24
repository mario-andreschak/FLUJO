import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { createLogger } from '@/utils/logger';
import { endProcessGroup } from '@/utils/process/killProcessTree';

/**
 * Ends what a test started and left behind, such as a server. FACTORY's runner stops only the test's own program at
 * its time limit, and then waits for as long as a helper of that program keeps the output open.
 */

const log = createLogger('backend/services/ultrateam/testPrograms');
const run = promisify(execFile);

export interface RunningProgram { pid: number; parent: number; started: number; name: string }

const LIST = 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $(if ($_.CreationDate) { $_.CreationDate.ToFileTimeUtc() } else { 0 }) $($_.Name)" }';

async function windowsPrograms(): Promise<RunningProgram[]> {
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const { stdout } = await run(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', LIST], { windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  return stdout.split(/\r?\n/).filter(Boolean).map((line) => {
    const [pid, parent, started, ...name] = line.split(' ');
    return { pid: Number(pid), parent: Number(parent), started: Number(started), name: name.join(' ') };
  });
}

/**
 * The programs the runner started, once there are any. Windows only: its helpers name just their parent, so when that
 * is gone nothing else says whose they were. Elsewhere they stay in the runner's process group (null).
 */
export async function programsOfRunner(runner: number): Promise<RunningProgram[] | null> {
  if (process.platform !== 'win32') return null;
  return (await windowsPrograms()).filter((program) => program.parent === runner && program.name !== 'conhost.exe');
}

/** What still runs of `programs`: the program itself, or what it started when it is gone itself. */
export function leftOf(programs: readonly RunningProgram[], running: readonly RunningProgram[]): RunningProgram[] {
  return programs.flatMap((program) => {
    const now = running.find(({ pid }) => pid === program.pid);
    if (now?.started === program.started) return [now];
    return running.filter(({ parent, started }) => parent === program.pid && started >= program.started && started < (now?.started ?? Infinity));
  });
}

async function endWindowsTree(pid: number): Promise<void> {
  await run('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true })
    .catch((error) => log.debug('A program of a test was already gone', { pid, error }));
}

/** Ends everything of a run that still goes on. Elsewhere than on Windows that includes the runner itself. */
export async function endTestPrograms(runner: number, programs: readonly RunningProgram[] | null): Promise<void> {
  if (process.platform !== 'win32') { await endProcessGroup(runner); return; }
  if (!programs?.length) return;
  await Promise.all(leftOf(programs, await windowsPrograms()).map(({ pid }) => endWindowsTree(pid)));
}

/** Ends a runner that did not end by itself after the programs of its test were ended. */
export async function endRunner(runner: number): Promise<void> {
  if (process.platform === 'win32') await endWindowsTree(runner);
  else await endProcessGroup(runner);
}
