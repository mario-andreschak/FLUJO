/** @jest-environment node */
import { deletionSoon, runningDeletions, startDeletion, undoDeletion } from '@/backend/services/trash/deletions';
import type { ThingToDelete } from '@/shared/types/deletion';

const things = (count: number): ThingToDelete[] => Array.from({ length: count }, (_, index) => ({ kind: 'agent', id: `a${index}`, name: `Agent ${index}` }));
const trashIdOf = ({ id }: Pick<ThingToDelete, 'id'>) => `trash-${id}`;

/** Deletes one thing each time it is let go on. */
function slowServer() {
  let goOn = () => {};
  const took: string[] = [];
  return {
    took,
    next: async () => {
      goOn();
      await new Promise(setImmediate);
    },
    take: (thing: ThingToDelete) => new Promise<{ deleted: { trashId: string } }>((resolve) => {
      goOn = () => {
        took.push(thing.id);
        resolve({ deleted: { trashId: trashIdOf(thing) } });
      };
    }),
  };
}

it('goes to the end without anybody who waits, and says what stays', async () => {
  startDeletion('all', things(4), async ({ id }) => {
    if (id === 'a1') return { reason: 'It is needed.' };
    if (id === 'a2') throw new Error('The disk does not answer.');
    return id === 'a3' ? {} : { deleted: { trashId: `trash-${id}` } };
  });
  expect(await deletionSoon('all')).toMatchObject({
    done: 4, isDone: true, deleted: [{ trashId: 'trash-a0' }],
    kept: [{ id: 'a1', reason: 'It is needed.' }, { id: 'a2', reason: 'The disk does not answer.' }],
  });
  expect(runningDeletions()).toEqual([]);
});

it('says to a page that is opened anew what is still going on, and never begins the same deletion twice', async () => {
  const server = slowServer();
  startDeletion('twice', things(2), server.take);
  startDeletion('twice', things(2), async () => { throw new Error('This ran twice.'); });
  await server.next();
  expect(runningDeletions()).toMatchObject([{ id: 'twice', done: 1, isDone: false }]);
  await server.next();
  expect(await deletionSoon('twice')).toMatchObject({ isDone: true, kept: [] });
});

it('ends where it is when it is undone, and brings back the last one first', async () => {
  const server = slowServer();
  startDeletion('undone', things(5), server.take);
  await server.next();
  await server.next();
  const back: string[] = [];
  const failed = undoDeletion('undone', [], async (trashId) => { back.push(trashId); });
  await server.next();
  expect(await failed).toEqual([]);
  expect([server.took, back]).toEqual([['a0', 'a1', 'a2'], ['trash-a2', 'trash-a1', 'trash-a0']]);
  expect(await undoDeletion('undone', [], async () => { throw new Error('This ran twice.'); })).toEqual([]);
  expect(await deletionSoon('undone')).toMatchObject({ isDone: true, deleted: [] });
});

it('brings back what the page knows of when FLUJO has started anew since, and does not begin it again', async () => {
  const back: string[] = [];
  expect(await undoDeletion('unknown', ['one', 'two'], async (trashId) => {
    if (trashId === 'two') throw new Error('It is gone.');
    back.push(trashId);
  })).toEqual(['It is gone.']);
  expect(back).toEqual(['one']);
  startDeletion('unknown', things(1), async () => { throw new Error('This ran after Undo.'); });
  expect(await deletionSoon('unknown')).toMatchObject({ isDone: true, kept: [] });
});
