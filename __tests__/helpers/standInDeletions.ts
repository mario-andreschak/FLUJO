import cloneDeep from 'lodash/cloneDeep';
import { deletionsService } from '@/frontend/services/deletions';
import { trashService } from '@/frontend/services/trash';
import type { Deletion, ThingToDelete } from '@/shared/types/deletion';

/** A server that deletes things in one step, and brings them back. */
export function standInDeletions({ take, putBack, running = [] }: {
  /** Takes one away. Its trash id is `trash-` and its id. */
  take: (thing: ThingToDelete) => Partial<Deletion['deleted'][number]> | void;
  putBack: (trashId: string) => unknown;
  /** What a page before this one began. */
  running?: Deletion[];
}) {
  const works = new Map<string, Deletion>(running.map(work => [work.id, work]));
  const undone = new Set<string>();
  const server = {
    /** How many things it still deletes before it waits. */
    pace: Infinity,
    remove: jest.spyOn(deletionsService, 'delete').mockImplementation(async function* (id, things) {
      const work = works.get(id) ?? { id, things, done: 0, isDone: false, deleted: [], kept: [] };
      works.set(id, work);
      while (!work.isDone) {
        await new Promise(resolve => { setTimeout(resolve, 0); });
        while (server.pace > 0 && work.done < things.length && !undone.has(id)) {
          const thing = things[work.done++];
          server.pace -= 1;
          work.deleted.push({ trashId: `trash-${thing.id}`, ...take(thing) });
        }
        work.isDone = work.done === things.length || undone.has(id);
        if (work.isDone || work.done > 0) yield cloneDeep(work);
      }
    }),
    undo: jest.spyOn(deletionsService, 'undo').mockImplementation(async function* (id) {
      undone.add(id);
      const { things = [], deleted = [], done = 0 } = works.get(id) ?? {};
      for (const { trashId } of deleted.toReversed()) putBack(trashId);
      yield { id, things, done, isDone: true, deleted, kept: [], undo: { done: deleted.length, isDone: true, failed: [] } };
    }),
  };
  jest.spyOn(deletionsService, 'running').mockImplementation(async () => cloneDeep(running));
  jest.spyOn(trashService, 'restore').mockImplementation(async trashId => { putBack(trashId); });
  return server;
}
