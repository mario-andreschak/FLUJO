import type { Deletion, ThingToDelete } from '@/shared/types/deletion';
import type { DeletedAnswer } from '@/shared/types/trash';
import { createLogger } from '@/utils/logger';
import { getCurrentWorkspace } from '@/utils/workspace';
import { TRASH_RETENTION_MS } from './index';

const log = createLogger('backend/services/trash/deletions');

const ANSWER_AFTER_MS = 1000;

interface Work extends Deletion {
  startedAt: number;
  ended: Promise<void>;
  /** Undo ended it. */
  undone?: Promise<string[]>;
}

/** What became of one thing. Neither: it was gone already. */
export interface ThingOutcome {
  deleted?: DeletedAnswer;
  reason?: string;
}

declare global {
  var __flujoDeletions: Map<string, Map<string, Work>> | undefined;
}

function worksHere(): Map<string, Work> {
  const all = globalThis.__flujoDeletions ??= new Map();
  const workspace = getCurrentWorkspace();
  const works = all.get(workspace) ?? new Map<string, Work>();
  all.set(workspace, works);
  return works;
}

const reasonOf = (error: unknown) => error instanceof Error ? error.message : String(error);

const shown = ({ id, things, done, isDone, deleted, kept, undone }: Work): Deletion =>
  undone ? { id, things, done, isDone: true, deleted: [], kept: [] } : { id, things, done, isDone, deleted, kept };

async function work(on: Work, deleteThing: (thing: ThingToDelete) => Promise<ThingOutcome>): Promise<void> {
  for (const thing of on.things) {
    if (on.undone) break;
    const { deleted, reason } = await deleteThing(thing).catch((error: unknown): ThingOutcome => ({ reason: reasonOf(error) }));
    if (deleted) on.deleted.push(deleted);
    if (reason !== undefined) on.kept.push({ id: thing.id, reason });
    on.done += 1;
  }
  on.isDone = true;
}

/** Deletes these things one after the other, to the end. The same id again changes nothing. */
export function startDeletion(id: string, things: readonly ThingToDelete[], deleteThing: (thing: ThingToDelete) => Promise<ThingOutcome>): void {
  const works = worksHere();
  if (works.has(id)) return;
  const now = Date.now();
  for (const [known, { startedAt, isDone }] of works) if (isDone && now - startedAt > TRASH_RETENTION_MS) works.delete(known);
  const started: Work = { id, things, done: 0, isDone: false, deleted: [], kept: [], startedAt: now, ended: Promise.resolve() };
  works.set(id, started);
  started.ended = work(started, deleteThing);
}

export const runningDeletions = (): Deletion[] =>
  [...worksHere().values()].filter(({ isDone, undone }) => !isDone && !undone).map(shown);

/** How far it is: at its end, or after a moment. */
export async function deletionSoon(id: string): Promise<Deletion> {
  const asked = worksHere().get(id)!;
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([asked.ended, new Promise((resolve) => { timer = setTimeout(resolve, ANSWER_AFTER_MS); })]);
  clearTimeout(timer);
  return shown(asked);
}

type Restore = (trashId: string) => Promise<void>;

async function bringBack(trashIds: readonly string[], restore: Restore): Promise<string[]> {
  const failed: string[] = [];
  for (const trashId of trashIds.toReversed()) {
    await restore(trashId).catch((error: unknown) => {
      log.warn(`Could not bring back ${trashId}`, error);
      failed.push(reasonOf(error));
    });
  }
  return failed;
}

/**
 * Ends the deletion where it is and brings back what went, the last one first, so each finds its place. `known`: what the
 * page knows of it, for when FLUJO has started anew since. Answers why something could not come back.
 */
export function undoDeletion(id: string, known: readonly string[], restore: Restore): Promise<string[]> {
  const works = worksHere();
  const deletion: Work = works.get(id)
    ?? { id, things: [], done: 0, isDone: true, deleted: known.map((trashId) => ({ trashId })), kept: [], startedAt: Date.now(), ended: Promise.resolve() };
  works.set(id, deletion);
  deletion.undone ??= deletion.ended.then(() => bringBack(deletion.deleted.map(({ trashId }) => trashId), restore));
  return deletion.undone;
}
