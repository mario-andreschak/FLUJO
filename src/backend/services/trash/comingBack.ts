import type { DeletableKind } from '@/shared/types/deletion';
import { getCurrentWorkspace } from '@/utils/workspace';

/** Undo shows a thing at once, also while its deletion still ends. A change to it waits until it is really there. */
export async function onceItIsBack(kind: DeletableKind, id: string): Promise<void> {
  const works = await Promise.all(globalThis.__flujoDeletions?.get(getCurrentWorkspace())?.values() ?? []);
  const comingBack = works.filter(({ things, undo }) => undo?.isDone === false && things.some(thing => thing.kind === kind && thing.id === id));
  await Promise.all(comingBack.map(({ ended }) => ended));
}
