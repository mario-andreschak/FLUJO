import { endWindowsTree, ProcessTree, windowsPrograms } from '../../../bin/process-tree.mjs';
import { endProcessGroup } from './killProcessTree';
import { leftOf } from './windowsPrograms';

/** A program FLUJO started. The computer may give its number to another one later; that one started at another time. */
export interface StartedProgram {
  pid: number;
  started: string;
}

/**
 * Looks at a program and everything it started. `used` is another one each time as long as any of them works.
 */
export function programAtWork(root: number): () => Promise<{ program?: StartedProgram; used: string }> {
  const tree = new ProcessTree(root);
  return async () => {
    const programs = await tree.look();
    const started = programs.find(({ pid }) => pid === root)?.started;
    return {
      program: started === undefined ? undefined : { pid: root, started: String(started) },
      used: programs.map(({ pid, used }) => `${pid}:${used}`).join(),
    };
  };
}

/** Ends what a FLUJO that is gone left running, with everything it started. Mac and Linux: it must have led a process group. */
export async function endLeftOverProgram({ pid, started }: StartedProgram): Promise<void> {
  if (process.platform === 'win32') {
    await Promise.all(leftOf([{ pid, started: Number(started) }], await windowsPrograms()).map(program => endWindowsTree(program.pid)));
    return;
  }
  const { program } = await programAtWork(pid)();
  if (program && program.started !== started) return;
  await endProcessGroup(pid);
}
