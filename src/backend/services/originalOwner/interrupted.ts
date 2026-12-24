import { closeSteps, isUncertain } from './record';
import { mutateOriginalOwnerBook, readOriginalOwnerBook } from './store';

/** Tasks whose last run was stopped or lost, so that what it had already done is not certain. No new run starts until a person decides. */
export async function interruptedTasks(personaId: string, taskIds: readonly string[]): Promise<Set<string>> {
  const interrupted = new Set<string>();
  if (!(await readOriginalOwnerBook(null)).accounts.length) return interrupted;
  for (const taskId of taskIds) {
    if ((await readOriginalOwnerBook({ personaId, taskId })).steps.some(isUncertain)) interrupted.add(taskId);
  }
  return interrupted;
}
export async function isTaskInterrupted(personaId: string, taskId: string): Promise<boolean> {
  return (await interruptedTasks(personaId, [taskId])).has(taskId);
}

/** A person decided: the uncertain steps stay counted as used, and the task may run again. */
export async function releaseInterruptedTask(personaId: string, taskId: string): Promise<void> {
  await mutateOriginalOwnerBook({ personaId, taskId }, async book => closeSteps(book, isUncertain));
}
