/** @jest-environment node */
import fs from 'node:fs/promises';
import path from 'node:path';
import { runWithAccountPrincipal } from '@/backend/services/accounts/context';
import { deletionSoon, runningDeletions, startDeletion, undoDeletion, type Hands } from '@/backend/services/trash/deletions';
import type { AccountPrincipal } from '@/shared/types/accounts';
import type { ThingToDelete } from '@/shared/types/deletion';
import { useTemporaryDataDir } from '../accounts/helpers';

const things = (count: number): ThingToDelete[] => Array.from({ length: count }, (_, index) => ({ kind: 'agent', id: `a${index}`, name: `Agent ${index}` }));
const trashIdOf = ({ id }: Pick<ThingToDelete, 'id'>) => `trash-${id}`;
const never = async () => { throw new Error('This ran twice.'); };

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
    async remove(thing) {
      await step();
      if (!here.includes(thing.id)) return {};
      here.splice(here.indexOf(thing.id), 1);
      trash.push(trashIdOf(thing));
      return { deleted: { trashId: trashIdOf(thing) } };
    },
    async restore(trashId) {
      await step();
      if (!trash.includes(trashId)) throw new Error('Deleted item not found');
      trash.splice(trash.indexOf(trashId), 1);
      here.push(trashId.replace('trash-', ''));
      return undefined;
    },
  };
  return { here, trash, hands, isAtRest, goesOn() { pace = Infinity; } };
}

/** What was at work is gone. What lies on the disk stays. */
const restart = () => { globalThis.__flujoDeletions = undefined; };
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
    restore: never,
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
  await startDeletion('twice', things(2), { remove: never, restore: never });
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
  await undoDeletion('undone', { remove: never, restore: never });
  expect(await untilOver('undone')).toMatchObject({ undo: { failed: [] } });
});

it('brings back all of it when FLUJO started anew in the middle of the deletion', async () => {
  const { here, hands, isAtRest, goesOn } = disk(10, 5);
  await startDeletion('restarted', things(10), hands);
  await isAtRest;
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
  await undoDeletion('unheard', { remove: never, restore: never });
  await startDeletion('unheard', things(1), { remove: never, restore: never });
  expect(await untilOver('unheard')).toMatchObject({ isDone: true, deleted: [], kept: [], undo: { isDone: true } });
});

it('says why something could not come back, and brings back the rest', async () => {
  const { here, trash, hands } = disk(3);
  await startDeletion('one-is-lost', things(3), hands);
  await untilOver('one-is-lost');
  trash.splice(1, 1);
  await undoDeletion('one-is-lost', hands);
  expect((await untilOver('one-is-lost')).undo?.failed).toEqual([{ error: 'Deleted item not found' }]);
  expect(here).toEqual(['a2', 'a0']);
});
