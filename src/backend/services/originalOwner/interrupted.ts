import { runWithConcurrency } from '@/backend/services/mcp/utils/boundedConcurrency';
import { isUncertain } from './record';
import { FILES_AT_ONCE, originalOwnerFilename, originalOwnerTaskFilename, readable, readOriginalOwnerBook, readTask } from './store';

/** Tasks whose last run was stopped or lost, or whose record nobody can read, so that what was already done is not certain. No new run starts until a person decides. */
export async function interruptedTasks(personaId: string, taskIds: readonly string[]): Promise<Set<string>> {
  const interrupted = new Set<string>();
  const book = await readable(originalOwnerFilename(), () => readOriginalOwnerBook(null));
  if (book && !book.accounts.length) return interrupted;
  await runWithConcurrency(taskIds, FILES_AT_ONCE, async taskId => {
    const filename = originalOwnerTaskFilename({ personaId, taskId }), task = await readable(filename, () => readTask(filename));
    if (!task || task.steps.some(isUncertain)) interrupted.add(taskId);
  });
  return interrupted;
}
export async function isTaskInterrupted(personaId: string, taskId: string): Promise<boolean> {
  return (await interruptedTasks(personaId, [taskId])).has(taskId);
}
