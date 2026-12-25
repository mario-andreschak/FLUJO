import { endProcessTree, endWindowsTree, windowsPrograms, type WindowsProgram } from '../../../../bin/process-tree.mjs';
import { endProcessGroup } from '@/utils/process/killProcessTree';
import { leftOf, windowsProgramsOf } from '@/utils/process/windowsPrograms';

/**
 * Ends what a test started and left behind, such as a server. FACTORY's runner ends a test with everything it started at
 * its time limit; on Windows it leaves alone what a test that ended by itself left running.
 */

/**
 * The programs the runner started, once there are any. Windows only: its helpers name just their parent, so when that
 * is gone nothing else says whose they were. Elsewhere they stay in the runner's process group (null).
 */
export async function programsOfRunner(runner: number): Promise<WindowsProgram[] | null> {
  if (process.platform !== 'win32') return null;
  return windowsProgramsOf(runner);
}

/** Ends everything of a run that still goes on. Elsewhere than on Windows that includes the runner itself. */
export async function endTestPrograms(runner: number, programs: readonly WindowsProgram[] | null): Promise<void> {
  if (process.platform !== 'win32') { await endProcessGroup(runner); return; }
  if (!programs?.length) return;
  await Promise.all(leftOf(programs, await windowsPrograms()).map(({ pid }) => endWindowsTree(pid)));
}

/** Ends a runner together with its test. Elsewhere than on Windows the test runs in a process group of its own. */
export async function endRunner(runner: number): Promise<void> {
  if (process.platform === 'win32') await endWindowsTree(runner);
  else await endProcessTree(runner);
}
