/** @jest-environment node */
import fs from 'node:fs/promises';
import path from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { runWithAccountPrincipal } from '@/backend/services/accounts/context';
import {
  deletionSoon, resumeInterruptedDeletions, runningDeletions, startDeletion, undoDeletion, type Hands,
} from '@/backend/services/trash/deletions';
import type { AccountPrincipal } from '@/shared/types/accounts';
import type { ThingToDelete } from '@/shared/types/deletion';
import { StorageKey } from '@/shared/types/storage';
import { loadCollectionItem, saveCollectionItem } from '@/utils/storage/backend';
import { waitUntil } from '../helpers/waitFor';
import { useTemporaryDataDir } from '../accounts/helpers';

const things = (count: number, kind: ThingToDelete['kind'] = 'automation'): ThingToDelete[] =>
  Array.from({ length: count }, (_, index) => ({ kind, id: `a${index}`, name: `Thing ${index}` }));
const trashIdOf = ({ id }: Pick<ThingToDelete, 'id'>) => `trash-${id}`;
const never = async () => { throw new Error('This ran twice.'); };
const agentsTogether: Hands['agentsTogether'] = (work) => work();
const nothing: Hands = { remove: never, restore: never, agentsTogether };

/** A list and its trash. `pace`: how many steps it takes before the disk stands still. */
function disk(count: number, pace = Infinity) {
  const here = things(count).map(({ id }) => id);
  const trash: string[] = [];
  let standsStill = () => {};
  const isAtRest = new Promise<void>((resolve) => { standsStill = resolve; });
  const step = () => {
    if (pace-- > 0) return Promise.resolve();
    standsStill();
    return new Promise<never>(() => {});
  };
  const hands: Hands = {
    agentsTogether,
    async remove(thing) {
      await step();
      if (!here.includes(thing.id)) return {};
      here.splice(here.indexOf(thing.id), 1);
      trash.push(trashIdOf(thing));
      return { deleted: { trashId: trashIdOf(thing) } };
    },
    async restore(trashId) {
      await step();
      if (!trash.includes(trashId)) return { error: 'Deleted item not found', code: 'trash-gone' };
      trash.splice(trash.indexOf(trashId), 1);
      here.push(trashId.replace('trash-', ''));
      return undefined;
    },
  };
  return { here, trash, hands, isAtRest, goesOn() { pace = Infinity; } };
}

/** What was at work is gone. What lies on the disk stays. */
const restart = () => { globalThis.__flujoDeletions = undefined; };
const areWrittenDown = (id: string, steps: number) => waitUntil(async () =>
  (await loadCollectionItem<{ through: string[] } | null>(StorageKey.DELETIONS, id, null))?.through.length === steps);
async function untilOver(id: string) {
  for (;;) {
    const now = await deletionSoon(id);
    if (now.isDone && now.undo?.isDone !== false) return now;
  }
}

let restore: () => Promise<void>;
beforeEach(async () => {
  const folder = await useTemporaryDataDir();
  restore = folder.restore;
  await fs.mkdir(path.join(folder.dir, 'workspaces', 'default-workspace', 'db'), { recursive: true });
});
afterEach(async () => {
  restart();
  await restore();
});

it('goes to the end without anybody who waits, and says what stays', async () => {
  await startDeletion('all', things(4), {
    ...nothing,
    async remove({ id }) {
      if (id === 'a1') return { reason: { error: 'It is needed.', code: 'agent-already' } };
      if (id === 'a2') throw new Error('The disk does not answer.');
      return id === 'a3' ? {} : { deleted: { trashId: `trash-${id}` } };
    },
  });
  expect(await untilOver('all')).toMatchObject({
    done: 4, isDone: true, deleted: [{ trashId: 'trash-a0' }],
    kept: [{ id: 'a1', reason: { error: 'It is needed.', code: 'agent-already' } }, { id: 'a2', reason: { error: 'The disk does not answer.' } }],
  });
  expect(await runningDeletions()).toEqual([]);
});

it('says to a page that is opened anew what is still going on, and never begins the same deletion twice', async () => {
  const { hands, isAtRest } = disk(2, 1);
  await startDeletion('twice', things(2), hands);
  await startDeletion('twice', things(2), nothing);
  await isAtRest;
  expect(await runningDeletions()).toMatchObject([{ id: 'twice', done: 1, isDone: false, kept: [] }]);
});

it('shows each person only what they delete themselves', async () => {
  const as = <T,>(userId: string, task: () => T) => runWithAccountPrincipal({ userId } as AccountPrincipal, task);
  await as('tom', () => startDeletion('of-tom', things(2), disk(2, 1).hands));
  expect(await as('sara', runningDeletions)).toEqual([]);
  expect(await as('tom', runningDeletions)).toMatchObject([{ id: 'of-tom' }]);
});

it('ends where it is when it is undone, brings back the last one first, and says how far it is', async () => {
  const back: string[] = [];
  let letGo = () => {};
  const hands: Hands = {
    agentsTogether,
    remove: async thing => {
      if (thing.id === 'a2') await undoDeletion('undone', hands);
      return { deleted: { trashId: trashIdOf(thing) } };
    },
    restore: async trashId => {
      if (trashId === 'trash-a0') await new Promise<void>((resolve) => { letGo = resolve; });
      back.push(trashId);
    },
  };
  await startDeletion('undone', things(5), hands);
  await deletionSoon('undone');
  expect(await deletionSoon('undone')).toMatchObject({ done: 3, isDone: true, undo: { done: 2, isDone: false } });
  expect(await runningDeletions()).toMatchObject([{ id: 'undone', undo: { done: 2 } }]);
  letGo();
  expect(await untilOver('undone')).toMatchObject({ undo: { done: 3, isDone: true, failed: [] } });
  expect(back).toEqual(['trash-a2', 'trash-a1', 'trash-a0']);
  await undoDeletion('undone', nothing);
  expect(await untilOver('undone')).toMatchObject({ undo: { failed: [] } });
});

it('brings back all of it when FLUJO started anew in the middle of the deletion', async () => {
  const { here, hands, isAtRest, goesOn } = disk(10, 5);
  await startDeletion('restarted', things(10), hands);
  await isAtRest;
  await areWrittenDown('restarted', 5);
  restart();
  goesOn();
  await startDeletion('restarted', things(10), hands);
  expect(await untilOver('restarted')).toMatchObject({ done: 10, deleted: things(10).map(thing => ({ trashId: trashIdOf(thing) })) });
  expect(here).toEqual([]);
  restart();
  await undoDeletion('restarted', hands);
  expect((await untilOver('restarted')).undo).toEqual({ done: 10, isDone: true, failed: [] });
  expect(here).toHaveLength(10);
});

it('goes on bringing back where it was when FLUJO started anew', async () => {
  const { here, hands, isAtRest, goesOn } = disk(10, 14);
  await startDeletion('coming-back', things(10), hands);
  await untilOver('coming-back');
  await undoDeletion('coming-back', hands);
  await isAtRest;
  expect(here).toHaveLength(4);
  restart();
  goesOn();
  await undoDeletion('coming-back', hands);
  expect((await untilOver('coming-back')).undo).toEqual({ done: 10, isDone: true, failed: [] });
  expect(here).toHaveLength(10);
});

it('never begins a deletion that was undone before FLUJO heard of it', async () => {
  await undoDeletion('unheard', nothing);
  await startDeletion('unheard', things(1), nothing);
  expect(await untilOver('unheard')).toMatchObject({ isDone: true, deleted: [], kept: [], undo: { isDone: true } });
});

it('says why something could not come back, and brings back the rest', async () => {
  const { here, trash, hands } = disk(3);
  await startDeletion('one-is-lost', things(3), hands);
  await untilOver('one-is-lost');
  trash.splice(1, 1);
  await undoDeletion('one-is-lost', hands);
  expect((await untilOver('one-is-lost')).undo?.failed).toEqual([{ error: 'Deleted item not found', code: 'trash-gone' }]);
  expect(here).toEqual(['a2', 'a0']);
});

it('lets many agents go and come back side by side, and lets others have their turn in between', async () => {
  const { here, hands } = disk(150);
  let inTurn = 0;
  const turns: number[] = [];
  const sideBySide = async <T,>(work: () => Promise<T>) => {
    inTurn += 1;
    turns[turns.length - 1] = Math.max(turns[turns.length - 1], inTurn);
    await nextTurn();
    return work().finally(() => { inTurn -= 1; });
  };
  const counted: Hands = {
    remove: thing => sideBySide(() => hands.remove(thing)),
    restore: trashId => sideBySide(() => hands.restore(trashId)),
    agentsTogether: async (work) => {
      turns.push(0);
      return work();
    },
  };
  await startDeletion('many', things(150, 'agent'), counted);
  expect(await untilOver('many')).toMatchObject({ done: 150, kept: [] });
  expect(here).toEqual([]);
  await undoDeletion('many', counted);
  expect((await untilOver('many')).undo).toEqual({ done: 150, isDone: true, failed: [] });
  expect(here).toHaveLength(150);
  expect(turns).toEqual([64, 64, 22, 64, 64, 22]);
});

it('never deletes an agent twice when FLUJO started anew while many went', async () => {
  const { hands, isAtRest, goesOn } = disk(100, 80);
  await startDeletion('many-restarted', things(100, 'agent'), hands);
  await isAtRest;
  await areWrittenDown('many-restarted', 80);
  restart();
  goesOn();
  await startDeletion('many-restarted', things(100, 'agent'), hands);
  const { done, deleted } = await untilOver('many-restarted');
  expect(done).toBe(100);
  expect(new Set(deleted.map(({ trashId }) => trashId)).size).toBe(100);
});

it('lets each agent go in a turn of its own when there is none for all of them', async () => {
  const { here, hands } = disk(5);
  await startDeletion('no-turn', things(5, 'agent'), { ...hands, agentsTogether: async () => { throw new Error('Somebody holds the lock.'); } });
  expect(await untilOver('no-turn')).toMatchObject({ done: 5, kept: [] });
  expect(here).toEqual([]);
});

it('counts from the start when an older FLUJO, which did not say what is through, was in the middle', async () => {
  const { hands } = disk(4);
  await saveCollectionItem(StorageKey.DELETIONS, 'older', {
    id: 'older', things: things(6), done: 3, isDone: false, deleted: [{ trashId: 'trash-gone' }], kept: [{ id: 'a9', reason: { error: 'In use' } }], startedAt: Date.now(),
  });
  await startDeletion('older', things(6), hands);
  expect(await untilOver('older')).toMatchObject({ done: 6, kept: [], deleted: expect.arrayContaining([{ trashId: 'trash-gone' }]) });
});

it('resumes an Undo that was interrupted before its first item came back, and leaves another live process alone', async () => {
  const { here, hands, isAtRest, goesOn } = disk(3, 3);
  await startDeletion('first-undo-step', things(3), hands);
  await untilOver('first-undo-step');
  expect(here).toEqual([]);
  await undoDeletion('first-undo-step', hands);
  await isAtRest;
  restart();
  goesOn();
  expect(await resumeInterruptedDeletions(hands)).toEqual({ resumed: 1 });
  expect((await untilOver('first-undo-step')).undo).toEqual({ done: 3, isDone: true, failed: [] });
  expect(here).toHaveLength(3);

  await saveCollectionItem(StorageKey.DELETIONS, 'elsewhere', {
    id: 'elsewhere', things: things(2), done: 1, isDone: false, deleted: [{ trashId: 'trash-a0' }], kept: [],
    through: ['automation:a0'], agents: [], startedAt: Date.now(),
    worker: { pid: process.pid, processInstanceId: 'another-live-flujo' },
  });
  expect(await resumeInterruptedDeletions(nothing)).toEqual({ resumed: 0 });
  expect(await runningDeletions(nothing)).toMatchObject([{ id: 'elsewhere', done: 1, isDone: false }]);
});

