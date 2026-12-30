/** What belongs together is saved in one go (#2132), and stays as safe as if each file were saved for itself. */
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ENDURING_AGENT_COLLECTIONS } from '@/backend/services/enduringAgents/collections';
import { personaIndexFile } from '@/backend/services/enduringAgents/filesOfPersona';
import { getWorkItemIndex, saveIndexedCollectionItem, type IndexedCollection, type IndexedRecord } from '@/backend/services/enduringAgents/indexing';
import { PersonaRuntimeLockLostError, withPersonaRuntimeLock, withWorkspaceProcessSnapshot } from '@/backend/services/enduringAgents/runtimeLock';
import { isRoomMissing } from '@/utils/diskRoom';
import { FILES_AT_ONCE_WHEN_SOMEBODY_WAITS } from '@/utils/inParallel';
import { deleteCollectionItem, loadCollectionItem, saveApart, saveCollectionItem, saveTogether } from '@/utils/storage/backend';
import { getCurrentWorkspace, getWorkspaceDbDir } from '@/utils/workspace';
import { forgetCachedWorkspace } from '@/utils/workspaceCaches';

const JIM = 'persona_jim';
const before = { data: process.env.FLUJO_DATA_DIR, idle: process.env.FLUJO_WRITER_LEASE_IDLE_MS };
let data: string;
const lockFile = () => path.join(getWorkspaceDbDir(), '.runtime-locks', 'enduring-agents', `${JIM}.lock`);
const folderOf = (collection: string) => path.join(getWorkspaceDbDir(), collection);
const save = (collection: string, says: string) => saveCollectionItem(collection, JIM, { says });
const saysNow = async (collection: string) => (await loadCollectionItem<{ says: string } | null>(collection, JIM, null))?.says;
const onDisk = async (...collections: string[]) => Promise.all(collections.map(async collection => (
  JSON.parse(await fs.readFile(path.join(folderOf(collection), `${JIM}.json`), 'utf8').catch(() => 'null')) as { says: string } | null)?.says));
const leftovers = async (...collections: string[]) => (await Promise.all(collections.map(one => fs.readdir(folderOf(one)).catch(() => [])))).flat().filter(name => name.includes('.tmp.'));
const failing = (code: string) => Object.assign(new Error(code), { code });

async function anotherFlujoTakesTheLock(): Promise<void> {
  const owner = JSON.parse(await fs.readFile(lockFile(), 'utf8')) as object;
  await fs.writeFile(lockFile(), JSON.stringify({ ...owner, ownerId: '00000000-0000-4000-8000-000000000311', processInstanceId: 'another-one' }));
}

beforeEach(async () => {
  data = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-saved-together-'));
  process.env.FLUJO_DATA_DIR = data;
  delete process.env.FLUJO_WRITER_LEASE_IDLE_MS;
});
afterEach(async () => {
  jest.restoreAllMocks();
  await withWorkspaceProcessSnapshot(async () => undefined);
  for (const [name, value] of [['FLUJO_DATA_DIR', before.data], ['FLUJO_WRITER_LEASE_IDLE_MS', before.idle]] as const) {
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
  await fs.rm(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

it('is seen by the work itself at once, and by the others when it is through', async () => {
  await save('personas', 'before');
  await withPersonaRuntimeLock(JIM, () => saveTogether(async () => {
    await save('personas', 'after');
    await saveTogether(() => save('persona-leases', 'after'));
    expect([await saysNow('personas'), await saysNow('persona-leases')]).toEqual(['after', 'after']);
    expect(await onDisk('personas', 'persona-leases')).toEqual(['before', undefined]);
  }));
  expect(await onDisk('personas', 'persona-leases')).toEqual(['after', 'after']);
});

it('saves nothing of a work that fails, except what had to be saved anyway', async () => {
  await save('personas', 'before');
  await expect(withPersonaRuntimeLock(JIM, () => saveTogether(async () => {
    await save('personas', 'after');
    await saveApart(() => save('persona-leases', 'anyway'));
    throw new Error('It does not work.');
  }))).rejects.toThrow('It does not work.');
  expect(await onDisk('personas', 'persona-leases')).toEqual(['before', 'anyway']);
  expect(await withPersonaRuntimeLock(JIM, () => saysNow('personas'))).toBe('before');
});

it('counts as saves somebody waits for, so that a running backup gives way to them', async () => {
  const { __flujoSavesUnderWay: underWay } = globalThis as unknown as { __flujoSavesUnderWay: { now: Set<unknown> } };
  await withPersonaRuntimeLock(JIM, async () => {
    const noted = jest.spyOn(underWay.now, 'add');
    await saveTogether(async () => { await save('personas', 'now'); await save('persona-leases', 'now'); });
    expect(noted).toHaveBeenCalledTimes(2);
  });
});

it('writes what is saved twice once, at its last place', async () => {
  const named: string[] = [];
  const rename = fs.rename.bind(fs);
  jest.spyOn(fs, 'rename').mockImplementation(async (from, to) => { named.push(path.basename(path.dirname(String(to)))); await rename(from, to); });
  await saveTogether(async () => {
    await save('personas', 'first');
    await save('persona-leases', 'only');
    await save('personas', 'last');
  });
  expect(named).toEqual(['persona-leases', 'personas']);
  expect(await onDisk('persona-leases', 'personas')).toEqual(['only', 'last']);
});

it.each([0, 1, 2])('leaves the first ones in their order when it ends after %i of them', async (done) => {
  const rename = fs.rename.bind(fs);
  let named = 0;
  jest.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (named === done) throw failing('EIO');
    named += 1;
    await rename(from, to);
  });
  const order = ['persona-leases', 'personas', 'persona-flow-dispatches'];
  await expect(withPersonaRuntimeLock(JIM, () => saveTogether(async () => {
    for (const collection of order) await save(collection, 'after');
  }))).rejects.toMatchObject({ code: 'EIO' });
  expect(await onDisk(...order)).toEqual(order.map((_, index) => index < done ? 'after' : undefined));
  expect(await leftovers(...order)).toEqual([]);
  jest.restoreAllMocks();
  expect(await withPersonaRuntimeLock(JIM, () => Promise.all(order.map(saysNow)))).toEqual(await onDisk(...order));
});

it('changes nothing on a full disk, and works again when there is room', async () => {
  await save('personas', 'before');
  const open = fs.open.bind(fs);
  const opened = jest.spyOn(fs, 'open').mockImplementation(async (...asked) => {
    if (String(asked[0]).includes(`${path.sep}persona-leases${path.sep}`)) throw failing('ENOSPC');
    return open(...asked);
  });
  const both = () => withPersonaRuntimeLock(JIM, () => saveTogether(async () => {
    await save('personas', 'after');
    await save('persona-leases', 'after');
  }));
  expect(isRoomMissing()).toBe(false);
  await expect(both()).rejects.toMatchObject({ code: 'ENOSPC' });
  expect(isRoomMissing()).toBe(true);
  expect(await onDisk('personas', 'persona-leases')).toEqual(['before', undefined]);
  expect(await leftovers('personas', 'persona-leases')).toEqual([]);
  opened.mockRestore();
  await both();
  expect(await onDisk('personas', 'persona-leases')).toEqual(['after', 'after']);
});

it('writes nothing for whoever lost the right to work meanwhile', async () => {
  await save('personas', 'before');
  await expect(withPersonaRuntimeLock(JIM, () => saveTogether(async () => {
    await save('personas', 'after');
    await save('persona-flow-dispatches', 'after');
    await anotherFlujoTakesTheLock();
  }))).rejects.toBeInstanceOf(PersonaRuntimeLockLostError);
  expect(await onDisk('personas', 'persona-flow-dispatches')).toEqual(['before', undefined]);
  expect(await leftovers('personas', 'persona-flow-dispatches')).toEqual([]);
  await fs.unlink(lockFile());
});

describe('the list of what there is of an agent', () => {
  const { workItems, memoryItems } = ENDURING_AGENT_COLLECTIONS;
  const recordOf = (id: string) => ({ id, personaId: JIM, updatedAt: 1, status: 'active' });
  const saveRecord = (id: string, collection: IndexedCollection = workItems) => saveIndexedCollectionItem(collection, recordOf(id) as unknown as IndexedRecord);
  const listedAfterRestart = async () => {
    forgetCachedWorkspace(getCurrentWorkspace());
    return (await getWorkItemIndex(JIM)).entries.map(({ id }) => id);
  };

  async function anotherFlujoSaves(id: string): Promise<void> {
    await fs.appendFile(personaIndexFile(JIM), `${JSON.stringify([{ collection: workItems, saved: [recordOf(id)], removed: [] }])}\n`);
    await fs.writeFile(path.join(folderOf(workItems), JIM, `${id}.json`), JSON.stringify(recordOf(id)));
  }

  it('is left alone by whoever lost the right to work meanwhile', async () => {
    await withPersonaRuntimeLock(JIM, () => saveRecord('first'));
    let left = '';
    await expect(withPersonaRuntimeLock(JIM, () => saveTogether(async () => {
      await saveRecord('mine');
      await anotherFlujoTakesTheLock();
      await anotherFlujoSaves('of_the_other');
      left = await fs.readFile(personaIndexFile(JIM), 'utf8');
    }))).rejects.toBeInstanceOf(PersonaRuntimeLockLostError);
    expect(await fs.readFile(personaIndexFile(JIM), 'utf8')).toBe(left);
    expect(await listedAfterRestart()).toEqual(['first', 'of_the_other']);
    await fs.unlink(lockFile());
  });

  it.each([['adds a line', workItems], ['writes it anew', memoryItems]] as const)('keeps what another FLUJO wrote since the last look when this one %s', async (_how, collection) => {
    await withPersonaRuntimeLock(JIM, async () => {
      await saveRecord('first');
      await anotherFlujoSaves('of_the_other');
      await saveRecord('mine', collection);
    });
    expect(await listedAfterRestart()).toEqual(['first', ...collection === workItems ? ['mine'] : [], 'of_the_other']);
  });
});

it('opens only a few files at once, however many it saves', async () => {
  const open = fs.open.bind(fs);
  let [now, most] = [0, 0];
  jest.spyOn(fs, 'open').mockImplementation(async (...asked) => {
    const handle = await open(...asked);
    const close = handle.close.bind(handle);
    most = Math.max(most, now += 1);
    handle.close = () => close().finally(() => { now -= 1; });
    return handle;
  });
  const many = Array.from({ length: 4 * FILES_AT_ONCE_WHEN_SOMEBODY_WAITS }, (_, at) => `persona_${at}`);
  await saveTogether(async () => { for (const id of many) await saveCollectionItem('personas', id, { says: id }); });
  expect(await fs.readdir(folderOf('personas'))).toHaveLength(many.length);
  expect(most).toBeLessThanOrEqual(FILES_AT_ONCE_WHEN_SOMEBODY_WAITS);
});

it('looks again when its folder was replaced since the last save, and never writes through a link', async () => {
  const [folder, elsewhere] = [folderOf('personas'), path.join(data, 'elsewhere')];
  await withPersonaRuntimeLock(JIM, async () => {
    await save('personas', 'first');
    await fs.rename(folder, `${folder}-old`);
    await fs.mkdir(folder);
    await save('personas', 'second');
    expect(await onDisk('personas')).toEqual(['second']);

    await fs.rename(folder, elsewhere);
    await fs.symlink(elsewhere, folder, 'junction');
    await expect(save('personas', 'third')).rejects.toThrow();
  });
  expect(JSON.parse(await fs.readFile(path.join(elsewhere, `${JIM}.json`), 'utf8'))).toEqual({ says: 'second' });
  await fs.unlink(folder);
});

it('forgets what was deleted', async () => {
  await withPersonaRuntimeLock(JIM, async () => {
    await save('personas', 'here');
    expect(await saysNow('personas')).toBe('here');
    await deleteCollectionItem('personas', JIM);
    expect(await saysNow('personas')).toBeUndefined();
    expect(existsSync(path.join(folderOf('personas'), `${JIM}.json`))).toBe(false);
  });
});
