import { deleteCollection, listCollectionItemIds, loadCollectionItem, saveCollectionItem } from '@/utils/storage/backend';
import { normalizeHarnessTask, type HarnessLesson, type HarnessRun } from '@/shared/types/harness';
import { harnessDigest } from './executionScope';
import { listOlderHarnessRuns } from './runStore';

const TASKS = 'harness-task-ledger';
export const LESSONS = 'harness-lessons';
export const lessonId = (run: Pick<HarnessRun, 'id' | 'createdAt'>) => `${String(run.createdAt).padStart(15, '0')}-${run.id}`;

export async function hasSeenHarnessTask(input: string): Promise<boolean> {
  return (await loadCollectionItem(TASKS, harnessDigest(normalizeHarnessTask(input)), null)) !== null;
}
/** Written before the test is created: after a crash an example may count as seen, never as new again. */
export async function reserveHarnessTasks(run: Pick<HarnessRun, 'id' | 'input'>) {
  for (const item of run.input.cases) {
    const id = harnessDigest(normalizeHarnessTask(item.input));
    if (!(await loadCollectionItem(TASKS, id, null))) await saveCollectionItem(TASKS, id, { experimentId: run.id });
  }
}

/** Lessons of versions that are in use, by the agent and the AI they were learned with. */
export async function keepHarnessLesson(run: HarnessRun) {
  if (!run.lesson || !run.lessonScope || !run.promotedPromptHash) return;
  await saveCollectionItem(`${LESSONS}/${run.lessonScope}`, lessonId(run),
    { sourceId: run.id, domain: run.input.domain, text: run.lesson } satisfies HarnessLesson);
}
export async function harnessLessons(scope: string): Promise<HarnessLesson[]> {
  const newest = (await listCollectionItemIds(`${LESSONS}/${scope}`)).slice(-5).reverse();
  return (await Promise.all(newest.map(id => loadCollectionItem<HarnessLesson | null>(`${LESSONS}/${scope}`, id, null))))
    .filter((lesson): lesson is HarnessLesson => lesson !== null);
}

/** Called under `harness-create`. Tests of earlier versions of FLUJO are taken over once. */
export async function initializeHarnessHistory() {
  const ready = await loadCollectionItem<{ version: number } | null>('harness-index-state', 'ready', null);
  if ((ready?.version ?? 0) >= 2) return;
  await listOlderHarnessRuns(async run => {
    await reserveHarnessTasks(run);
    await keepHarnessLesson(run);
  });
  await deleteCollection('harness-run-index');
  await saveCollectionItem('harness-index-state', 'ready', { version: 2 });
}
