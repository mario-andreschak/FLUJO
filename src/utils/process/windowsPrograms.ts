import { performance } from 'node:perf_hooks';
import { endWindowsTree, windowsPrograms, windowsTime, type WindowsProgram } from '../../../bin/process-tree.mjs';
import { createLogger } from '@/utils/logger';

/**
 * Windows has no process groups: a program names only the program that started it, also when that one is gone.
 * So what a program left behind is found by its number and by when it ran.
 */

const log = createLogger('utils/process/windowsPrograms');

/** The programs `parent` started, without the console window Windows itself opens for it. */
export async function windowsProgramsOf(parent: number, timeoutMs?: number): Promise<WindowsProgram[]> {
  return (await windowsPrograms({ parent, timeoutMs })).filter(({ name }) => name !== 'conhost.exe');
}

/** What still runs of `programs`: the program itself, or what it started when it is gone itself. */
export function leftOf<T extends Pick<WindowsProgram, 'pid' | 'parent' | 'started'>>(
  programs: readonly Pick<WindowsProgram, 'pid' | 'started'>[], running: readonly T[],
): T[] {
  return programs.flatMap((program) => {
    const now = running.find(({ pid }) => pid === program.pid);
    if (now?.started === program.started) return [now];
    return running.filter(({ parent, started }) => parent === program.pid && started >= program.started && started < (now?.started ?? Infinity));
  });
}

/**
 * Ends what an ended program left running, with everything started from there, and waits until it is gone. `life` is
 * when the program ran, on this computer's clock: Windows may give its number to another program afterwards.
 * Resolves false (logged) when something still runs after `patienceMs`.
 */
export async function endWindowsOrphans(parent: number, life: { startedAt: number; endedAt: number }, patienceMs: number): Promise<boolean> {
  const deadline = performance.now() + patienceMs;
  const [from, until] = [windowsTime(life.startedAt), windowsTime(life.endedAt + 1)];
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
