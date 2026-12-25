import { ProcessTree } from '../../../bin/process-tree.mjs';
import { endProcessGroup } from './killProcessTree';
import { endWindowsTree, leftOf, windowsPrograms, type RunningProgram } from './windowsPrograms';

/** A program FLUJO started. The computer may give its number to another one later; that one started at another time. */
export interface StartedProgram {
  pid: number;
  started: string;
}

function withDescendants(root: number, running: readonly RunningProgram[]): RunningProgram[] {
  const tree = running.filter(({ pid }) => pid === root);
  for (const { pid } of tree) tree.push(...running.filter(program => program.parent === pid && !tree.includes(program)));
  return tree;
}

/**
 * Looks at a program and everything it started. `used` is another one each time as long as any of them works.
 * On Mac and Linux what was seen once stays part of it.
 */
export function programAtWork(root: number): () => Promise<{ program?: StartedProgram; used: string }> {
  const tree = new ProcessTree(root);
  return async () => {
    const programs = process.platform === 'win32' ? withDescendants(root, await windowsPrograms()) : await tree.look();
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
