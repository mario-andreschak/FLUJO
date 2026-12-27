import { currentAccountPrincipal } from '@/backend/services/accounts/context';
import { refusalOf, type Refusal } from '@/shared/refusal';
import type { Deletion, ThingToDelete } from '@/shared/types/deletion';
import { StorageKey } from '@/shared/types/storage';
import type { DeletedAnswer } from '@/shared/types/trash';
import { createLogger } from '@/utils/logger';
import { deleteCollectionItem, listCollectionItems, loadCollectionItem, saveCollectionItem } from '@/utils/storage/backend';
import { getCurrentWorkspace } from '@/utils/workspace';
import { TRASH_RETENTION_MS } from './index';

const log = createLogger('backend/services/trash/deletions');

const ANSWER_AFTER_MS = 1000;

/** Written down after each thing while the next one goes, so a FLUJO that starts anew goes on and Undo still knows all that went. */
interface Saved extends Deletion {
  startedAt: number;
  /** Who deletes, in a FLUJO with several people. */
  by?: string;
}

interface Work extends Saved {
  ended: Promise<void>;
}

/** What became of one thing. Neither: it was gone already. */
export interface ThingOutcome {
  deleted?: DeletedAnswer;
  reason?: Refusal;
}

/** How this caller deletes a thing, and brings one back. */
export interface Hands {
  remove: (thing: ThingToDelete) => Promise<ThingOutcome>;
  /** Answers why it is still in the trash. */
  restore: (trashId: string) => Promise<Refusal | undefined>;
}

declare global {
  var __flujoDeletions: Map<string, Map<string, Promise<Work>>> | undefined;
}

function worksHere(): Map<string, Promise<Work>> {
  const all = globalThis.__flujoDeletions ??= new Map();
  const workspace = getCurrentWorkspace();
  const works = all.get(workspace) ?? new Map<string, Promise<Work>>();
  all.set(workspace, works);
  return works;
}

const isOver = ({ isDone, undo }: Deletion) => isDone && undo?.isDone !== false;
const shown = ({ id, things, done, isDone, deleted, kept, undo }: Deletion): Deletion => ({ id, things, done, isDone, deleted, kept, undo });

/** A disk that takes no file never stops the work. */
async function save({ startedAt, by, ...on }: Work): Promise<void> {
  const saved: Saved = { ...shown(on), startedAt, by };
  await (on.undo?.isDone ? deleteCollectionItem(StorageKey.DELETIONS, on.id) : saveCollectionItem(StorageKey.DELETIONS, on.id, saved))
    .catch((error: unknown) => log.warn('Could not write down how far a deletion is.', error));
}

async function deleteThem(on: Work, remove: Hands['remove']): Promise<void> {
  let saved: Promise<void> | undefined;
  for (const thing of on.things.slice(on.done)) {
    if (on.undo) break;
    const { deleted, reason } = await remove(thing).catch((error: unknown): ThingOutcome => ({ reason: refusalOf(error) }));
    if (deleted) on.deleted.push(deleted);
    if (reason) on.kept.push({ id: thing.id, reason });
    on.done += 1;
    on.isDone = on.done === on.things.length;
    await saved;
    saved = save(on);
  }
  on.isDone = true;
  await saved;
}

/** The last one first, so each finds its place. */
async function bringThemBack(on: Work, undo: NonNullable<Deletion['undo']>, restore: Hands['restore']): Promise<void> {
  on.isDone = true;
  let saved: Promise<void> | undefined;
  for (const { trashId } of on.deleted.toReversed().slice(undo.done)) {
    const reason = await restore(trashId).catch(refusalOf);
    if (reason) {
      log.warn(`Could not bring back ${trashId}`, reason);
      undo.failed.push(reason);
    }
    undo.done += 1;
    await saved;
    saved = save(on);
  }
  undo.isDone = true;
  await saved;
  await save(on);
}

function goOn(on: Work, { remove, restore }: Hands): void {
  on.ended = on.ended.then(() => on.undo ? bringThemBack(on, on.undo, restore) : deleteThem(on, remove));
}

const notBackYet = (): Deletion['undo'] => ({ done: 0, isDone: false, failed: [] });

async function forgetOldOnes(): Promise<void> {
  const works = worksHere();
  const isOld = (on: Saved) => Date.now() - on.startedAt > TRASH_RETENTION_MS;
  for (const on of await Promise.all(works.values())) if (isOld(on)) works.delete(on.id);
  for (const saved of await listCollectionItems<Saved>(StorageKey.DELETIONS)) {
    if (isOld(saved)) await deleteCollectionItem(StorageKey.DELETIONS, saved.id);
  }
}

async function open(id: string, things: readonly ThingToDelete[], hands: Hands, isUndone: boolean): Promise<Work> {
  const works = worksHere();
  const known = works.get(id);
  const opened = known ?? loadCollectionItem<Saved | undefined>(StorageKey.DELETIONS, id, undefined)
    .catch((error: unknown) => void log.warn('Could not read how far a deletion was.', error))
    .then((saved): Work => ({
      id, things, done: 0, isDone: false, deleted: [], kept: [], startedAt: Date.now(), by: currentAccountPrincipal()?.userId, ...saved, ended: Promise.resolve(),
    }));
  works.set(id, opened);
  const on = await opened;
  const isUndoneNow = isUndone && !on.undo;
  if (isUndoneNow) on.undo = notBackYet();
  if (!known || isUndoneNow) goOn(on, hands);
  return on;
}

/** Deletes these things one after the other, to the end. The same id again changes nothing, or goes on after a restart. */
export async function startDeletion(id: string, things: readonly ThingToDelete[], hands: Hands): Promise<void> {
  if (!worksHere().has(id)) void forgetOldOnes().catch((error: unknown) => log.warn('Could not clear old deletions yet.', error));
  await open(id, things, hands, false);
}

/** Ends the deletion where it is and brings back all that went. The same id again changes nothing, or goes on after a restart. */
export async function undoDeletion(id: string, hands: Hands): Promise<void> {
  await open(id, [], hands, true);
}

/** What this person deletes or brings back right now. */
export async function runningDeletions(): Promise<Deletion[]> {
  const by = currentAccountPrincipal()?.userId;
  return (await Promise.all(worksHere().values())).filter(on => on.by === by && !isOver(on)).map(shown);
}

/** How far it is: at its end, or after a moment. */
export async function deletionSoon(id: string): Promise<Deletion> {
  const asked = (await worksHere().get(id))!;
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([asked.ended, new Promise((resolve) => { timer = setTimeout(resolve, ANSWER_AFTER_MS); })]);
  clearTimeout(timer);
  return shown(asked);
}
