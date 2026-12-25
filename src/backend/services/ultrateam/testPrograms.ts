import { endProcessTree, endWindowsTree, windowsPrograms, type WindowsProgram } from '../../../../bin/process-tree.mjs';
import { leftOf, windowsProgramsOf } from '@/utils/process/windowsPrograms';

/**
 * What a test left running although it ended by itself, such as a server. FACTORY ends that with the test, except on
 * Windows, where helpers name just their parent: when that is gone nothing else says whose they were.
 */

/** The programs the runner started, once there are any. Windows only. */
export async function programsOfRunner(runner: number): Promise<WindowsProgram[]> {
  return process.platform === 'win32' ? windowsProgramsOf(runner) : [];
}

export async function endLeftPrograms(programs: readonly WindowsProgram[]): Promise<void> {
  if (programs.length === 0) return;
  await Promise.all(leftOf(programs, await windowsPrograms()).map(({ pid }) => endWindowsTree(pid)));
}

/** Ends a runner together with its test. Elsewhere than on Windows the test runs in a process group of its own. */
export async function endRunner(runner: number): Promise<void> {
  if (process.platform === 'win32') await endWindowsTree(runner);
  else await endProcessTree(runner);
}
