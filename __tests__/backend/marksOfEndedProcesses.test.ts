import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { getRuntimeProcessIdentity, isRuntimeProcessIdentityAlive } from '@/backend/services/enduringAgents/runtimeLock';
import { acquireDurableClaudeSession, sessionValueHash } from '@/backend/services/model/adapters/claudeSessionPersistence';
import { _resetWorkspaceMigrationState, migrateWorkspaceLayout } from '@/backend/services/workspace/migration';
import { getWorkspaceDataDir, getWorkspacesDir } from '@/utils/workspace';
import { useTemporaryDataDir } from '../accounts/helpers';

let data: Awaited<ReturnType<typeof useTemporaryDataDir>>;
beforeEach(async () => {
  data = await useTemporaryDataDir();
  process.env.FLUJO_TEST_CLAUDE_SESSION_DIR = getWorkspaceDataDir();
});
afterEach(async () => {
  delete process.env.FLUJO_TEST_CLAUDE_SESSION_DIR;
  await data.restore();
});

/** What FLUJO had left behind when its container was ended hard: its number is ours again. */
const marks = async () => {
  const self = await getRuntimeProcessIdentity();
  const birth = self.processBirthMarkerV2?.replace(/\d(?=\D*$)/, digit => String((Number(digit) + 1) % 10));
  return { 'an earlier version': { pid: process.pid }, 'this version': { pid: process.pid, processInstanceId: randomUUID(), processBirthMarkerV2: birth } };
};

it('tells our own mark from the mark of a process that had our number', async () => {
  const self = await getRuntimeProcessIdentity();
  expect(await isRuntimeProcessIdentityAlive(self)).toBe(true);
  expect(await isRuntimeProcessIdentityAlive({ ...self, processInstanceId: randomUUID() })).toBe(true);
  for (const mark of Object.values(await marks())) expect(await isRuntimeProcessIdentityAlive(mark)).toBe(false);
});

it('opens the workspace folders although an ended start left its mark', async () => {
  const lock = path.join(getWorkspacesDir(), '.workspace-layout.lock');
  for (const mark of Object.values(await marks())) {
    await fs.mkdir(lock, { recursive: true });
    await fs.writeFile(path.join(lock, 'pid'), `${mark.pid}${'processInstanceId' in mark ? `\n${JSON.stringify(mark)}` : ''}`);
    _resetWorkspaceMigrationState();
    await migrateWorkspaceLayout();
    await expect(fs.access(lock)).rejects.toMatchObject({ code: 'ENOENT' });
  }
});

it('keeps the same workspace migration lock directory while its owner mark is still being published', async () => {
  const lock = path.join(getWorkspacesDir(), '.workspace-layout.lock');
  const owner = path.join(lock, 'pid');
  await fs.mkdir(lock, { recursive: true });
  const before = await fs.lstat(lock);
  const self = await getRuntimeProcessIdentity();
  const readFile = fs.readFile.bind(fs);
  const ownerRead = Promise.withResolvers<void>();
  const readOwner = Promise.withResolvers<void>();
  const ownerReadFinished = Promise.withResolvers<void>();
  let firstRead = true;
  const reading = jest.spyOn(fs, 'readFile').mockImplementation((async (file, ...rest: []) => {
    if (String(file) === owner && firstRead) {
      firstRead = false;
      ownerRead.resolve();
      await readOwner.promise;
      try {
        return await readFile(file, ...rest);
      } finally {
        ownerReadFinished.resolve();
      }
    }
    return readFile(file, ...rest);
  }) as typeof fs.readFile);

  _resetWorkspaceMigrationState();
  const migration = migrateWorkspaceLayout();
  await ownerRead.promise;
  const during = await fs.lstat(lock);
  const sameDirectory = during.dev === before.dev && during.ino === before.ino;
  await fs.writeFile(owner, `${self.pid}\n${JSON.stringify(self)}`);
  readOwner.resolve();
  await ownerReadFinished.promise;
  await fs.rm(lock, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await migration;
  reading.mockRestore();
  expect(sameDirectory).toBe(true);
});

it.each([
  ['before it wrote its name', undefined, -60_000],
  ['while it wrote its name', '', -60_000],
  ['with the power, so its name is only zeros', '\0\0\0\0', -60_000],
  ['before the clock was set back', undefined, 3_600_000],
])('opens the workspace folders although a start ended %s', async (_when, name, age) => {
  const lock = path.join(getWorkspacesDir(), '.workspace-layout.lock');
  await fs.mkdir(lock, { recursive: true });
  if (name !== undefined) await fs.writeFile(path.join(lock, 'pid'), name);
  const then = new Date(Date.now() + age);
  await fs.utimes(lock, then, then);

  _resetWorkspaceMigrationState();
  await migrateWorkspaceLayout();

  await expect(fs.access(lock)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('goes on with a chat whose answer was cut by a hard end', async () => {
  for (const [name, mark] of Object.entries(await marks())) {
    const lease = path.join(getWorkspaceDataDir(), 'db', 'claude-sessions-v2', 'leases', `${sessionValueHash(name)}.lock`);
    const nonce = randomUUID();
    await fs.mkdir(lease, { recursive: true });
    await fs.writeFile(path.join(lease, `${process.pid}.${nonce}.json`), JSON.stringify({ ...mark, nonce }));
    const release = await acquireDurableClaudeSession(name, AbortSignal.timeout(5_000));
    await release();
  }
});

it('waits for a chat that is being answered, also when the mark cannot be read for a moment', async () => {
  const release = await acquireDurableClaudeSession('busy');
  const read = fs.readFile;
  jest.spyOn(fs, 'readFile').mockImplementation(((file: string, ...rest: []) => String(file).includes(`${path.sep}leases${path.sep}`)
    ? Promise.reject(Object.assign(new Error('too many open files'), { code: 'EMFILE' })) : read(file, ...rest)) as never);
  await expect(acquireDurableClaudeSession('busy', AbortSignal.timeout(300))).rejects.toThrow('cancelled');
  jest.restoreAllMocks();
  await release();
});
