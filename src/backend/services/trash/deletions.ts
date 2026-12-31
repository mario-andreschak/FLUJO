import { currentAccountPrincipal } from '@/backend/services/accounts/context';
import {
  getRuntimeProcessIdentity, isRuntimeProcessIdentityAlive, withWorkspaceRuntimeLock, type RuntimeProcessIdentity,
} from '@/backend/services/enduringAgents/runtimeLock';
import takeWhile from 'lodash/takeWhile';
import { refusalOf, type Refusal } from '@/shared/refusal';
import type { Deletion, ThingToDelete } from '@/shared/types/deletion';
import { StorageKey } from '@/shared/types/storage';
import type { DeletedAnswer } from '@/shared/types/trash';
import { createLogger } from '@/utils/logger';
import { sharedFreshCheck } from '@/utils/sharedFreshCheck';
import { deleteCollectionItem, listCollectionItems, loadCollectionItem, saveCollectionItem } from '@/utils/storage/backend';
import { getCurrentWorkspace } from '@/utils/workspace';
import { TRASH_RETENTION_MS } from './index';

const log = createLogger('backend/services/trash/deletions');

const ANSWER_AFTER_MS = 1000;
/** So many agents go in one turn, and whoever wants to save an agent gets the next one. */
const AGENTS_IN_ONE_TURN = 64;

/** Written down while the next ones go, so a FLUJO that starts anew goes on and Undo still knows all that went. */
interface Saved extends Deletion {
  startedAt: number;
  /** The keys of all steps that are through, of the deletion and of its undo. */
  through: string[];
  /** Which of `deleted` are agents. */
  agents: string[];
  /** Who deletes, in a FLUJO with several people. */
  by?: string;
  /** Which FLUJO process works on it, so another one on the same data folder leaves it alone while alive. */
  worker?: RuntimeProcessIdentity;
}

interface Work extends Saved {
  /** FLUJO started anew meanwhile. What went last may be through without being written down. */
  isResumed: boolean;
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
  /** Lets agents lie down or come back side by side in one turn. */
  agentsTogether: (work: () => Promise<unknown>) => Promise<unknown>;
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
async function save({ startedAt, by, through, agents, worker, ...on }: Work): Promise<void> {
  const saved: Saved = structuredClone({ ...shown(on), startedAt, by, through, agents, worker });
  await (on.undo?.isDone ? deleteCollectionItem(StorageKey.DELETIONS, on.id) : saveCollectionItem(StorageKey.DELETIONS, on.id, saved))
    .catch((error: unknown) => log.warn('Could not write down how far a deletion is.', error));
}

interface Step {
  key: string;
  isAgent: boolean;
  go: () => Promise<void>;
}

/** Agents lie side by side, so many of them go at once. Everything else goes one after the other, so each finds its place. */
async function goThrough(on: Work, progress: { done: number }, steps: readonly Step[], { agentsTogether }: Hands, isEnough = () => false): Promise<void> {
  const written = sharedFreshCheck(() => save(on));
  let left = steps;
  let saved: Promise<unknown> | undefined;
  while (left.length && !isEnough()) {
    const now = takeWhile(left, ({ isAgent }) => isAgent).slice(0, AGENTS_IN_ONE_TURN);
    const goAll = () => Promise.all((now.length ? now : left.slice(0, 1)).map(async ({ key, go }) => {
      if (isEnough() || on.through.includes(key)) return;
      await go();
      on.through.push(key);
      progress.done += 1;
      await saved;
      saved = written();
    }));
    if (now.length > 1) await agentsTogether(goAll).catch((error: unknown) => log.warn('These agents go each in a turn of their own.', error));
    await goAll();
    left = left.slice(now.length || 1);
  }
  await written();
}

async function deleteThem(on: Work, hands: Hands): Promise<void> {
  await goThrough(on, on, on.things.map((thing): Step => ({
    key: `${thing.kind}:${thing.id}`,
    isAgent: thing.kind === 'agent',
    async go() {
      const { deleted, reason } = await hands.remove(thing).catch((error: unknown): ThingOutcome => ({ reason: refusalOf(error) }));
      if (deleted) on.deleted.push(deleted);
      if (deleted && thing.kind === 'agent') on.agents.push(deleted.trashId);
      if (reason) on.kept.push({ id: thing.id, reason });
    },
  })), hands, () => on.undo !== undefined);
  on.isDone = true;
  await save(on);
}

/** The last one first, so each finds its place. */
async function bringThemBack(on: Work, undo: NonNullable<Deletion['undo']>, hands: Hands): Promise<void> {
  on.isDone = true;
  await goThrough(on, undo, on.deleted.toReversed().map(({ trashId }): Step => ({
    key: trashId,
    isAgent: on.agents.includes(trashId),
    async go() {
      const reason = await hands.restore(trashId).catch(refusalOf);
      if (reason && !(on.isResumed && reason.code === 'trash-gone')) {
        log.warn(`Could not bring back ${trashId}`, reason);
        undo.failed.push(reason);
      }
    },
  })), hands);
  undo.isDone = true;
  await save(on);
}

function goOn(on: Work, hands: Hands): void {
  on.ended = on.ended.then(() => on.undo ? bringThemBack(on, on.undo, hands) : deleteThem(on, hands));
}

const notBackYet = (): Deletion['undo'] => ({ done: 0, isDone: false, failed: [] });

/** An older FLUJO did not write down which steps are through, so all of them are gone through and counted again. */
const fromTheStart = ({ undo }: Saved): Partial<Saved> => ({ done: 0, kept: [], undo: undo && notBackYet() });

async function forgetOldOnes(): Promise<void> {
  const works = worksHere();
  const isOld = (on: Saved) => Date.now() - on.startedAt > TRASH_RETENTION_MS;
  for (const on of await Promise.all(works.values())) if (isOld(on)) works.delete(on.id);
  for (const saved of await listCollectionItems<Saved>(StorageKey.DELETIONS)) {
    if (isOld(saved)) await deleteCollectionItem(StorageKey.DELETIONS, saved.id);
  }
}

const currentWorker = async (): Promise<RuntimeProcessIdentity> =>
  globalThis.__flujoRunOwner ?? await getRuntimeProcessIdentity();

const isAtWorkElsewhere = async ({ worker }: Saved, here: RuntimeProcessIdentity): Promise<boolean> =>
  Boolean(worker && worker.processInstanceId !== here.processInstanceId && await isRuntimeProcessIdentityAlive(worker));

async function open(id: string, things: readonly ThingToDelete[], hands: Hands, isUndone: boolean): Promise<Work> {
  const works = worksHere();
  const known = works.get(id);
  const opened = known ?? Promise.all([
    loadCollectionItem<Saved | undefined>(StorageKey.DELETIONS, id, undefined)
      .catch((error: unknown) => void log.warn('Could not read how far a deletion was.', error)),
    currentWorker(),
  ]).then(([saved, worker]): Work => ({
    id, things, done: 0, isDone: false, deleted: [], kept: [], through: [], agents: [], startedAt: Date.now(), by: currentAccountPrincipal()?.userId,
    ...saved, ...(saved && !saved.through ? fromTheStart(saved) : {}), worker, isResumed: Boolean(saved), ended: Promise.resolve(),
  }));
  works.set(id, opened);
  const on = await opened;
  const isUndoneNow = isUndone && !on.undo;
  if (isUndoneNow) {
    on.undo = notBackYet();
    on.isResumed = false;
  }
  if (!known || isUndoneNow) {
    on.worker = await currentWorker();
    if (!isOver(on)) await save(on);
    goOn(on, hands);
  }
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

async function resumeSavedFor(by: string | undefined, hands: Hands): Promise<{ resumed: number; elsewhere: Deletion[] }> {
  const works = worksHere();
  const worker = await currentWorker();
  const candidates: Saved[] = [];
  const elsewhere: Deletion[] = [];
  for (const saved of await listCollectionItems<Saved>(StorageKey.DELETIONS)) {
    if (saved.by !== by || isOver(saved) || works.has(saved.id)) continue;
    if (await isAtWorkElsewhere(saved, worker)) elsewhere.push(shown(saved));
    else candidates.push(saved);
  }
  if (candidates.length === 0) return { resumed: 0, elsewhere };
  return withWorkspaceRuntimeLock('deletions', async () => {
    let resumed = 0;
    for (const { id } of candidates) {
      if (works.has(id)) continue;
      const fresh = await loadCollectionItem<Saved | undefined>(StorageKey.DELETIONS, id, undefined).catch(() => undefined);
      if (!fresh || fresh.by !== by || isOver(fresh)) continue;
      if (await isAtWorkElsewhere(fresh, worker)) {
        elsewhere.push(shown(fresh));
        continue;
      }
      await open(fresh.id, fresh.things, hands, Boolean(fresh.undo));
      resumed += 1;
    }
    return { resumed, elsewhere };
  });
}

/** What this person deletes or brings back right now. */
export async function runningDeletions(hands?: Hands): Promise<Deletion[]> {
  const by = currentAccountPrincipal()?.userId;
  const elsewhere = hands ? (await resumeSavedFor(by, hands)).elsewhere : [];
  const here = (await Promise.all(worksHere().values())).filter(on => on.by === by && !isOver(on)).map(shown);
  return [...here, ...elsewhere];
}

export async function resumeInterruptedDeletions(hands: Hands): Promise<{ resumed: number }> {
  const { resumed } = await resumeSavedFor(undefined, hands);
  return { resumed };
}

/** How far it is: at its end, or after a moment. */
export async function deletionSoon(id: string): Promise<Deletion> {
  const asked = (await worksHere().get(id))!;
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([asked.ended, new Promise((resolve) => { timer = setTimeout(resolve, ANSWER_AFTER_MS); })]);
  clearTimeout(timer);
  return shown(asked);
}
