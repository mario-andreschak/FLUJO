/** Whoever holds the right to work for an agent with memory reads each of its files once (#2132), and never answers with something old. */
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { recallUnderKeptLock, withPersonaRuntimeLock, withWorkspaceProcessSnapshot } from '@/backend/services/enduringAgents/runtimeLock';
import { knownOfPersona } from '@/backend/services/enduringAgents/filesOfPersona';
import { loadCollectionItem, saveCollectionItem } from '@/utils/storage/backend';
import { getWorkspaceDbDir } from '@/utils/workspace';
import { waitUntil } from '../helpers/waitFor';

const JIM = 'persona_jim';
const before = { data: process.env.FLUJO_DATA_DIR, idle: process.env.FLUJO_WRITER_LEASE_IDLE_MS };
let data: string;
const file = () => path.join(getWorkspaceDbDir(), 'personas', `${JIM}.json`);
const locks = () => path.join(getWorkspaceDbDir(), '.runtime-locks', 'enduring-agents');
const lockFile = () => path.join(locks(), `${JIM}.lock`);
const saysNow = async () => (await loadCollectionItem<{ says: string } | null>('personas', JIM, null))?.says;
const ask = () => withPersonaRuntimeLock(JIM, saysNow);
/** Another FLUJO that got the right to work changes it: this one is not told. */
const isChangedElsewhere = (says: string) => fs.writeFile(file(), JSON.stringify({ says }));

async function readsOf(task: () => Promise<unknown>): Promise<number> {
  const reads = jest.spyOn(fs, 'readFile');
  try {
    await task();
    return reads.mock.calls.filter(([asked]) => asked === file()).length;
  } finally { reads.mockRestore(); }
}

beforeEach(async () => {
  data = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-known-'));
  process.env.FLUJO_DATA_DIR = data;
  delete process.env.FLUJO_WRITER_LEASE_IDLE_MS;
  await saveCollectionItem('personas', JIM, { says: 'one' });
});
afterEach(async () => {
  await withWorkspaceProcessSnapshot(async () => undefined);
  for (const [name, value] of [['FLUJO_DATA_DIR', before.data], ['FLUJO_WRITER_LEASE_IDLE_MS', before.idle]] as const) {
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
  await fs.rm(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

it('is read once however often it is asked for, also by the next one who gets the same lock', async () => {
  expect(await readsOf(() => withPersonaRuntimeLock(JIM, async () => {
    for (let time = 0; time < 5; time += 1) expect(await saysNow()).toBe('one');
  }))).toBe(1);
  expect(await readsOf(ask)).toBe(0);
  expect(await readsOf(saysNow)).toBe(1);
});

it('is read anew after another FLUJO had the right to work', async () => {
  expect(await ask()).toBe('one');
  await fs.writeFile(`${lockFile()}.wanted`, '');
  await waitUntil(async () => { await ask(); return !existsSync(lockFile()); }, { waitingFor: 'the lock to go to the other one' });
  await isChangedElsewhere('two');
  expect(await ask()).toBe('two');
});

it('is read anew when the lock was taken away', async () => {
  expect(await ask()).toBe('one');
  const owner = JSON.parse(await fs.readFile(lockFile(), 'utf8')) as object;
  await fs.writeFile(lockFile(), JSON.stringify({ ...owner, ownerId: '00000000-0000-4000-8000-000000000321', processInstanceId: 'another-one' }));
  await isChangedElsewhere('two');
  const asked = ask();
  await waitUntil(() => existsSync(`${lockFile()}.wanted`), { waitingFor: 'the wish for the lock' });
  await fs.unlink(lockFile());
  expect(await asked).toBe('two');
});

it('is read anew after a backup was put back', async () => {
  expect(await ask()).toBe('one');
  await withWorkspaceProcessSnapshot(() => isChangedElsewhere('from the backup'));
  expect(await ask()).toBe('from the backup');
});

it('follows what somebody else in this FLUJO saves meanwhile', async () => {
  await withPersonaRuntimeLock(JIM, async () => {
    expect(await saysNow()).toBe('one');
    await new Promise<void>((resolve, reject) => {
      setImmediate(() => saveCollectionItem('personas', JIM, { says: 'two' }).then(resolve, reject));
    });
    expect(await saysNow()).toBe('two');
  });
});

it('remembers what was worked out from the files until one of them changes', async () => {
  const think = jest.fn(async () => `Jim says ${await saysNow()}`);
  const work = () => withPersonaRuntimeLock(JIM, async () => (
    knownOfPersona(JIM)!.concluded<string>('what') ?? knownOfPersona(JIM)!.conclude('what', think)));
  expect([await work(), await work()]).toEqual(['Jim says one', 'Jim says one']);
  expect(think).toHaveBeenCalledTimes(1);
  await withPersonaRuntimeLock(JIM, () => saveCollectionItem('personas', JIM, { says: 'two' }));
  expect(await work()).toBe('Jim says two');
});

it('is recalled without taking the lock only while the lock and the right to write are kept', async () => {
  const recall = () => recallUnderKeptLock(JIM, files => files.known(file()) ?? undefined);
  expect(await recall()).toBeUndefined();
  await ask();
  expect(await recall()).toBe(await fs.readFile(file(), 'utf8'));

  const [registration] = (await fs.readdir(locks())).filter(name => name.startsWith('.workspace-capture-writer-'));
  const text = await fs.readFile(path.join(locks(), registration), 'utf8');
  await fs.writeFile(path.join(locks(), registration), JSON.stringify({ ...JSON.parse(text) as object, ownerId: '00000000-0000-4000-8000-000000000322' }));
  expect(await recall()).toBeUndefined();
  await fs.writeFile(path.join(locks(), registration), text);
  expect(await recall()).toBeDefined();

  await withWorkspaceProcessSnapshot(async () => undefined);
  expect(await recall()).toBeUndefined();
});
