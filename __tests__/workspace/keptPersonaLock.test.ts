/** One lock serves many questions in a row (#2132), and still belongs to nobody longer than it is used. */
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PersonaRuntimeLockLostError, withPersonaRuntimeLock, withWorkspaceProcessSnapshot } from '@/backend/services/enduringAgents/runtimeLock';
import { getWorkspaceDbDir } from '@/utils/workspace';
import { waitUntil } from '../helpers/waitFor';

const before = { data: process.env.FLUJO_DATA_DIR, idle: process.env.FLUJO_WRITER_LEASE_IDLE_MS };
let data: string;
const lockFile = () => path.join(getWorkspaceDbDir(), '.runtime-locks', 'enduring-agents', 'persona_jim.lock');
const wish = () => `${lockFile()}.wanted`;
const work = () => withPersonaRuntimeLock('persona_jim', async lock => { await lock.assertOwned(); return 'worked'; });
const ownerOf = async () => JSON.parse(await fs.readFile(lockFile(), 'utf8')) as { ownerId: string };

beforeEach(async () => {
  data = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-kept-lock-'));
  process.env.FLUJO_DATA_DIR = data;
  delete process.env.FLUJO_WRITER_LEASE_IDLE_MS;
});
afterEach(async () => {
  await withWorkspaceProcessSnapshot(async () => undefined);
  for (const [name, value] of [['FLUJO_DATA_DIR', before.data], ['FLUJO_WRITER_LEASE_IDLE_MS', before.idle]] as const) {
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
  await fs.rm(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

it('serves the next one who asks, and goes when nobody asks for a moment', async () => {
  process.env.FLUJO_WRITER_LEASE_IDLE_MS = '300';
  const links = jest.spyOn(fs, 'link');
  for (let time = 0; time < 5; time += 1) expect(await work()).toBe('worked');
  expect(links.mock.calls.filter(([, target]) => target === lockFile())).toHaveLength(1);
  links.mockRestore();
  expect(existsSync(lockFile())).toBe(true);
  await waitUntil(() => !existsSync(lockFile()), { waitingFor: 'the lock to go' });
  expect(await work()).toBe('worked');
});

it('goes at once when another process asks for it', async () => {
  await work();
  await fs.writeFile(wish(), '');
  await waitUntil(async () => { await work(); return !existsSync(lockFile()); }, { waitingFor: 'the lock to go' });
  expect(existsSync(wish())).toBe(false);
});

it('is gone while a backup reads the files', async () => {
  await work();
  expect(await withWorkspaceProcessSnapshot(async () => existsSync(lockFile()))).toBe(false);
});

it('serves nobody any more once it belongs to somebody else', async () => {
  await work();
  const foreign = { ...await ownerOf(), ownerId: '00000000-0000-4000-8000-000000000301', processInstanceId: 'another-one' };
  await fs.writeFile(lockFile(), JSON.stringify(foreign));
  const asked = work();
  await waitUntil(() => existsSync(wish()), { waitingFor: 'the wish for the lock' });
  expect((await ownerOf()).ownerId).toBe(foreign.ownerId);
  await fs.unlink(lockFile());
  expect(await asked).toBe('worked');
});

it('tells the one who works with it when it was taken away', async () => {
  await work();
  await expect(withPersonaRuntimeLock('persona_jim', async () => {
    await fs.writeFile(lockFile(), JSON.stringify({ ...await ownerOf(), ownerId: '00000000-0000-4000-8000-000000000302' }));
  })).rejects.toBeInstanceOf(PersonaRuntimeLockLostError);
  await fs.unlink(lockFile());
  expect(await work()).toBe('worked');
});

it('does not stay with nobody when its file cannot be read for a while', async () => {
  const read = fs.readFile;
  const reads = jest.spyOn(fs, 'readFile');
  let isBusy = true;
  await expect(withPersonaRuntimeLock('persona_jim', async () => {
    reads.mockImplementation((async (...asked: Parameters<typeof read>) => {
      if (isBusy && asked[0] === lockFile()) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      return read(...asked);
    }) as typeof read);
  })).rejects.toMatchObject({ code: 'EBUSY' });
  isBusy = false;
  expect(await work()).toBe('worked');
  reads.mockRestore();
});
