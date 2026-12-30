/** A missing or damaged key file comes back from FLUJO's own copies. Real crypto and files, a system store in memory. */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StorageKey } from '@/shared/types/storage';
import type { EncryptionMetadata, Keyring } from '@/utils/encryption/format';
import type { SystemKeyStore } from '@/utils/encryption/systemKeyStore';
import { seedLegacyDefault } from './fixtures/legacyDefault';

jest.setTimeout(120_000);

const PASSWORD = 'a password of the person';
const environmentKeys = ['FLUJO_DATA_DIR', 'FLUJO_PARENT_DATA_DIR', 'FLUJO_ENCRYPTION_SECRET_FILE', 'FLUJO_WORKER_MODE'] as const;
let root: string;
let saved: Array<string | undefined>;

function systemStore() {
  const entries = new Map<string, string>();
  const answers = { now: true };
  const store: SystemKeyStore = {
    kind: 'linux',
    async save(id, secret) { entries.set(id, secret); return undefined; },
    async load(id) {
      if (!answers.now) throw new Error('the store does not answer');
      return entries.get(id) ?? null;
    },
  };
  return { store, answers };
}

function forgetEverything() {
  global.__flujo_server_dek = undefined;
  global.__flujo_encryption_sessions = undefined;
  global.__flujo_server_deks_by_workspace = undefined;
  global.__flujo_encryption_sessions_by_workspace = undefined;
  global.__flujo_encryption_metadata_locks = undefined;
  global.__flujo_key_file_repairs = undefined;
  global.__flujo_key_file_copies = undefined;
  global.__flujo_key_file_copies_that_do_not_fit = undefined;
  global.__flujo_system_key = undefined;
  global.__flujo_system_key_moves = undefined;
  global.__flujo_system_key_store_detected = undefined;
  global.__flujo_stored_ciphertext_checks = undefined;
}

/** FLUJO starts anew. Without a store this computer has no place of its own for a key. */
async function start(store: SystemKeyStore | null) {
  forgetEverything();
  jest.resetModules();
  (await import('@/utils/encryption/systemKeyStore')).setSystemKeyStoreForTests(store);
  return {
    ...await import('@/utils/encryption/secure'),
    ...await import('@/utils/encryption/keyFileCopies'),
    ...await import('@/backend/services/workspace/credentialMigration'),
    systemKey: await import('@/utils/encryption/systemKey'),
    format: await import('@/utils/encryption/format'),
    storage: await import('@/utils/storage/backend'),
  };
}
type Flujo = Awaited<ReturnType<typeof start>>;

const db = (name = '') => path.join(root, 'workspaces', 'default-workspace', 'db', name);
const copies = async (name = 'key-files') => (await fs.readdir(path.join(root, 'keys', name)).catch(() => [])).map(file => path.join(root, 'keys', name, file));
const keyFile = () => fs.readFile(db('encryption_key.json'), 'utf8');
/** The key file, whatever its line breaks. */
const keys = async (text: string | Promise<string> = keyFile()): Promise<EncryptionMetadata> => JSON.parse(await text);
const setAside = async () => (await fs.readdir(db())).filter(name => name.startsWith('encryption_key.json.corrupted.'));
const happened = async () => (await import('@/backend/services/fleet/events')).recentFleetEvents().flatMap(({ keys }) => keys ?? []);

async function saveModel(flujo: Flujo, secret: string): Promise<string> {
  const ciphertext = (await flujo.encryptWithPassword(secret))!;
  await flujo.storage.saveItem(StorageKey.MODELS, [{ id: 'model', ApiKey: `encrypted:${ciphertext}` }]);
  return ciphertext;
}

/** The key file of somebody else, as the newest copy under this workspace's name. */
async function addNewerCopy(format: Flujo['format'], ring: Keyring, password: string, type: 'default' | 'user' = 'default') {
  const metadata = await format.wrapKeyring(ring, type, password, type === 'user' ? 'passphrase' : undefined);
  const file = path.join(root, 'keys', 'key-files', `default-workspace-${metadata.key_id!.slice(0, 16)}.json`);
  await fs.writeFile(file, JSON.stringify(metadata));
  await fs.utimes(file, new Date(), new Date(Date.now() + 60_000));
}

beforeEach(async () => {
  saved = environmentKeys.map(key => process.env[key]);
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-key-copies-'));
  process.env.FLUJO_DATA_DIR = root;
  delete process.env.FLUJO_PARENT_DATA_DIR;
  delete process.env.FLUJO_ENCRYPTION_SECRET_FILE;
  delete process.env.FLUJO_WORKER_MODE;
  (globalThis as { __flujoFleetEvents?: unknown }).__flujoFleetEvents = undefined;
});

afterEach(async () => {
  jest.restoreAllMocks();
  (await import('@/utils/encryption/systemKeyStore')).setSystemKeyStoreForTests(undefined);
  forgetEverything();
  environmentKeys.forEach((key, index) => {
    if (saved[index] === undefined) delete process.env[key]; else process.env[key] = saved[index];
  });
  await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const DAMAGES: Array<[string, (whole: string) => string | null]> = [
  ['cut off', whole => whole.slice(0, 80)],
  ['empty', () => ''],
  ['full of zeros', whole => '\0'.repeat(whole.length)],
  ['no key file any more', () => '{}'],
  ['missing', () => null],
];

async function damage(to: (whole: string) => string | null): Promise<string> {
  const whole = await keyFile();
  const rest = to(whole);
  if (rest === null) await fs.rm(db('encryption_key.json'));
  else await fs.writeFile(db('encryption_key.json'), rest);
  return whole;
}

describe.each(DAMAGES)('a key file that is %s', (name, to) => {
  const isKept = name === 'missing' ? 0 : 1;

  it.each([['the key of the computer', systemStore().store], ['the standard protection', null]])('comes back by itself with %s', async (_protection, store) => {
    const ciphertext = await saveModel(await start(store), 'sk-saved');
    const whole = await damage(to);

    const flujo = await start(store);
    expect(await flujo.getEncryptionStatus()).toMatchObject({ initialized: true, locked: false });
    expect(await flujo.getEncryptionStatus()).not.toHaveProperty('lostKeys');
    expect(await flujo.decryptWithPassword(ciphertext)).toBe('sk-saved');
    expect(await keys()).toEqual(await keys(whole));
    expect(await setAside()).toHaveLength(isKept);
    expect(await happened()).toEqual(['restored']);
  });

  it('comes back with the password of the person, the newest one', async () => {
    const before = await start(systemStore().store);
    expect(await before.initializeEncryption('the first password')).toBe(true);
    expect((await before.verifyPassword('the first password')).valid).toBe(true);
    const ciphertext = await saveModel(before, 'sk-saved');
    expect(await before.changeEncryptionPassword('the first password', PASSWORD)).toBe(true);
    const whole = await damage(to);

    const flujo = await start(systemStore().store);
    expect(await flujo.getEncryptionStatus()).toMatchObject({ initialized: true, locked: true, protection: 'passphrase' });
    await expect(flujo.encryptWithPassword('not before the password')).rejects.toThrow(/locked/);
    expect((await flujo.verifyPassword('the first password')).valid).toBe(false);
    expect(await happened()).toEqual([]);
    expect((await flujo.verifyPassword(PASSWORD)).valid).toBe(true);
    expect(await flujo.decryptWithPassword(ciphertext)).toBe('sk-saved');
    expect(await keys()).toEqual(await keys(whole));
    expect(await setAside()).toHaveLength(isKept);
    expect(await happened()).toEqual(['restored']);
  });
});

it('comes back without the password while FLUJO is still unlocked', async () => {
  const flujo = await start(null);
  await flujo.initializeEncryption(PASSWORD);
  await flujo.verifyPassword(PASSWORD);
  const ciphertext = await saveModel(flujo, 'sk-saved');
  await damage(() => '');
  expect(await flujo.isEncryptionLocked()).toBe(false);
  expect(await flujo.decryptWithPassword(ciphertext)).toBe('sk-saved');
  expect(await happened()).toEqual(['restored']);
});

it('comes back after a stop between setting the damaged file aside and putting the copy in place', async () => {
  const ciphertext = await saveModel(await start(null), 'sk-saved');
  const whole = await damage(() => '{');
  const stopped = await start(null);
  const link = fs.link.bind(fs);
  jest.spyOn(fs, 'link').mockImplementation(async (from, to) => {
    if (String(to).endsWith('encryption_key.json')) throw new Error('the computer went off');
    return link(from, to);
  });
  await expect(stopped.isEncryptionLocked()).rejects.toThrow('went off');
  await expect(keyFile()).rejects.toThrow('ENOENT');
  jest.restoreAllMocks();

  const flujo = await start(null);
  expect(await flujo.decryptWithPassword(ciphertext)).toBe('sk-saved');
  expect(await keys()).toEqual(await keys(whole));
  expect(await setAside()).toHaveLength(1);
});

it('leaves a file alone that another FLUJO has written anew in the last moment', async () => {
  const ciphertext = await saveModel(await start(null), 'sk-saved');
  const whole = await damage(() => '');
  const flujo = await start(null);
  const rename = fs.rename.bind(fs);
  jest.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (String(from).endsWith('encryption_key.json')) await fs.writeFile(from, `${whole}\n`);
    return rename(from, to);
  });
  expect(await flujo.decryptWithPassword(ciphertext)).toBe('sk-saved');
  expect(await keyFile()).toBe(`${whole}\n`);
  expect(await setAside()).toEqual([]);
});

it('passes over newer copies of another workspace and of an older key', async () => {
  const before = await start(null);
  const ciphertext = await saveModel(before, 'sk-saved');
  await addNewerCopy(before.format, before.format.newKeyring(), before.format.DEFAULT_PASSWORD);
  const whole = await damage(() => '');
  const flujo = await start(null);
  expect(await flujo.decryptWithPassword(ciphertext)).toBe('sk-saved');
  expect(await keys()).toEqual(await keys(whole));
});

it('takes the copy the password opens and that fits, also when a newer one opens with it too', async () => {
  const before = await start(null);
  await before.initializeEncryption(PASSWORD);
  await before.verifyPassword(PASSWORD);
  const ciphertext = await saveModel(before, 'sk-saved');
  await addNewerCopy(before.format, before.format.newKeyring(), PASSWORD, 'user');
  const whole = await damage(() => '');
  const flujo = await start(null);
  expect((await flujo.verifyPassword(PASSWORD)).valid).toBe(true);
  expect(await flujo.decryptWithPassword(ciphertext)).toBe('sk-saved');
  expect(await keys()).toEqual(await keys(whole));
});

describe('when no copy fits', () => {
  it('says what is lost, keeps the damaged file and works on with a new key', async () => {
    await saveModel(await start(null), 'sk-lost');
    for (const file of await copies()) await fs.rm(file);
    await damage(() => '{ damaged');

    const flujo = await start(null);
    expect(await flujo.getEncryptionStatus()).toEqual({ initialized: false, locked: false, protection: 'uninitialized', lostKeys: true });
    expect(await keyFile()).toBe('{ damaged');
    const other = (await flujo.encryptWithPassword('sk-new'))!;
    expect(await flujo.decryptWithPassword(other)).toBe('sk-new');
    expect(await setAside()).toHaveLength(1);
    expect(await flujo.getEncryptionStatus()).toMatchObject({ initialized: true, lostKeys: true });
    expect(await happened()).toEqual(['lost']);

    await saveModel(flujo, 'sk-typed-again');
    expect(await flujo.getEncryptionStatus()).not.toHaveProperty('lostKeys');
    expect(await happened()).toEqual(['lost']);
  });

  it('keeps the password of the person when its copy does not open what is saved', async () => {
    const before = await start(null);
    await before.initializeEncryption(PASSWORD);
    await before.verifyPassword(PASSWORD);
    await saveModel(before, 'sk-lost');
    for (const file of await copies()) await fs.rm(file);
    await addNewerCopy(before.format, before.format.newKeyring(), PASSWORD, 'user');
    await damage(() => null);

    const flujo = await start(null);
    expect((await flujo.verifyPassword(PASSWORD)).valid).toBe(true);
    expect(await flujo.getEncryptionStatus()).toMatchObject({ protection: 'passphrase', locked: false, lostKeys: true });
    expect(await happened()).toEqual(['lost']);
  });
});

it('waits for the key of the computer instead of making a new one', async () => {
  const { store, answers } = systemStore();
  const ciphertext = await saveModel(await start(store), 'sk-saved');
  await damage(() => '');
  answers.now = false;
  const flujo = await start(store);
  expect(await flujo.getEncryptionStatus()).toMatchObject({ initialized: true, locked: true, protection: 'os-store' });
  await expect(flujo.encryptWithPassword('not now')).rejects.toThrow(/recovery key/);
  expect(await keyFile()).toBe('');

  answers.now = true;
  const later = Date.now() + 61_000;
  jest.spyOn(Date, 'now').mockReturnValue(later);
  expect(await flujo.decryptWithPassword(ciphertext)).toBe('sk-saved');
});

it('uses the sealed copy from before the move where an earlier FLUJO kept no other', async () => {
  const plain = await start(null);
  await seedLegacyDefault();
  const ciphertext = await saveModel(plain, 'sk-saved');
  const { store } = systemStore();
  for (const file of await copies()) await fs.rm(file);
  await fs.rmdir(path.join(root, 'keys', 'key-files'));
  await fs.writeFile(path.join(root, 'keys', 'key-files'), 'no folder');
  expect((await (await start(store)).getEncryptionStatus()).protection).toBe('os-store');
  await fs.rm(path.join(root, 'keys', 'key-files'));
  expect(await copies('before-system-key')).toHaveLength(1);
  await damage(() => null);

  const flujo = await start(store);
  expect(await flujo.decryptWithPassword(ciphertext)).toBe('sk-saved');
  expect(await keys()).toMatchObject({ key_protection: 'os-store' });
});

describe('a password set after the move to the key of the computer', () => {
  const ways: Array<[string, boolean]> = [['', false], [', also when the sealed copy from before the move is still there', true]];

  it.each(ways)('is asked for after a repair%s', async (_name, isSealedCopyThere) => {
    const plain = await start(null);
    await seedLegacyDefault();
    const ciphertext = await saveModel(plain, 'sk-saved');
    const beforeMove = await fs.readFile(db('encryption_key.json'));
    const { store } = systemStore();
    const moved = await start(store);
    expect((await moved.getEncryptionStatus()).protection).toBe('os-store');
    expect(await copies('before-system-key')).toEqual([]);

    const options = { recoveryPassphrase: PASSWORD };
    await moved.migrateCredentials(options, (await moved.preflightCredentialMigration(options)).planToken);
    if (isSealedCopyThere) await moved.systemKey.backupKeyFileBeforeMove('default-workspace', beforeMove, (await moved.systemKey.getSystemSecret())!);
    const whole = await damage(() => '');

    const flujo = await start(store);
    expect(await flujo.getEncryptionStatus()).toMatchObject({ locked: true, protection: 'passphrase' });
    await expect(flujo.decryptWithPassword(ciphertext)).rejects.toThrow(/locked/);
    expect((await flujo.verifyPassword('a wrong password')).valid).toBe(false);
    expect(await keyFile()).toBe('');
    expect((await flujo.verifyPassword(PASSWORD)).valid).toBe(true);
    expect(await flujo.decryptWithPassword(ciphertext)).toBe('sk-saved');
    expect(await keys()).toEqual(await keys(whole));
  });
});

it('does not read what is saved again at every lock check while no copy fits, and looks again later', async () => {
  const before = await start(null);
  await saveModel(before, 'sk-lost');
  for (const file of await copies()) await fs.rm(file);
  await addNewerCopy(before.format, before.format.newKeyring(), before.format.DEFAULT_PASSWORD);
  await damage(() => '');

  const flujo = await start(null);
  let time = Date.now();
  jest.spyOn(Date, 'now').mockImplementation(() => time);
  const { readFile } = fs;
  const read = jest.spyOn(fs, 'readFile').mockImplementation(((...asked: Parameters<typeof readFile>) => { time += 100; return readFile(...asked); }) as typeof readFile);
  const timesRead = () => read.mock.calls.filter(([file]) => String(file).endsWith('models.json')).length;
  expect(await flujo.isEncryptionLocked()).toBe(false);
  const first = timesRead();
  expect(first).toBeGreaterThan(0);
  await Promise.all([flujo.isEncryptionLocked(), flujo.isEncryptionLocked(), flujo.isEncryptionLocked()]);
  expect(timesRead()).toBe(first);

  time += 24 * 60 * 60_000;
  await flujo.isEncryptionLocked();
  expect(timesRead()).toBeGreaterThan(first);
});

it('says whose keys they are where there are several workspaces', async () => {
  const flujo = await start(null);
  const { runWithWorkspace } = await import('@/utils/workspace');
  await fs.mkdir(path.join(root, 'workspaces', 'default-workspace'), { recursive: true });
  await runWithWorkspace('other', async () => {
    const ciphertext = await saveModel(flujo, 'sk-other');
    await fs.rm(path.join(root, 'workspaces', 'other', 'db', 'encryption_key.json'));
    expect(await flujo.decryptWithPassword(ciphertext)).toBe('sk-other');
  });
  const [event] = (await import('@/backend/services/fleet/events')).recentFleetEvents();
  expect(event).toMatchObject({ kind: 'keys', keys: 'restored', workspace: 'other', text: expect.stringMatching(/^Workspace "other": The file/) });
});

it('never keeps a copy with the standard protection once the key of the computer protects the workspace', async () => {
  await saveModel(await start(null), 'sk-saved');
  expect(await keys(fs.readFile((await copies())[0], 'utf8'))).toMatchObject({ encryption_type: 'default' });
  expect(await (await start(systemStore().store)).isEncryptionLocked()).toBe(false);
  expect(await Promise.all((await copies()).map(file => keys(fs.readFile(file, 'utf8'))))).toEqual([await keys()]);
});

it('keeps the copy of the earlier key until the new key has opened something', async () => {
  const flujo = await start(null);
  await saveModel(flujo, 'sk-saved');
  const [earlier] = await copies();
  const other = await flujo.format.wrapKeyring(flujo.format.newKeyring(), 'default', flujo.format.DEFAULT_PASSWORD);
  await fs.writeFile(db('encryption_key.json'), JSON.stringify(other));

  const ciphertext = (await (await start(null)).encryptWithPassword('sk-new'))!;
  expect(await copies()).toHaveLength(2);
  await flujo.storage.saveItem(StorageKey.MODELS, [{ id: 'model', ApiKey: `encrypted:${ciphertext}` }]);
  expect(await (await start(null)).decryptWithPassword(ciphertext)).toBe('sk-new');
  expect(await copies()).toHaveLength(1);
  expect(await copies()).not.toContain(earlier);
});

it('keeps a copy later when it does not work just now, and never holds up a secret for it', async () => {
  const flujo = await start(null);
  await fs.writeFile(path.join(root, 'keys'), 'no folder');
  const ciphertext = await saveModel(flujo, 'sk-saved');
  await fs.rm(path.join(root, 'keys'));
  const later = Date.now() + 61_000;
  jest.spyOn(Date, 'now').mockReturnValue(later);
  expect(await flujo.decryptWithPassword(ciphertext)).toBe('sk-saved');
  expect(await copies()).toHaveLength(1);
});

it('begins anew without a word where nothing is saved, and never uses a file it can read', async () => {
  const flujo = await start(null);
  await flujo.encryptWithPassword('used once, never saved');
  const { key_id } = await keys(damage(() => null));
  expect(await flujo.isEncryptionInitialized()).toBe(false);
  await flujo.encryptWithPassword('another');
  expect((await keys()).key_id).not.toBe(key_id);

  const newer = JSON.stringify({ encryption_version: 3, made: 'by a newer FLUJO' });
  await damage(() => newer);
  await expect(flujo.getEncryptionType()).rejects.toThrow('Unsupported encryption metadata version');
  expect(await keyFile()).toBe(newer);
  expect(await happened()).toEqual([]);
});

it('still asks for the password of the person when the key file is missing and nothing is saved yet', async () => {
  const before = await start(null);
  expect(await before.initializeEncryption(PASSWORD)).toBe(true);
  const whole = await damage(() => null);

  const flujo = await start(null);
  expect(await flujo.getEncryptionStatus()).toMatchObject({ initialized: true, locked: true, protection: 'passphrase' });
  await expect(flujo.encryptWithPassword('not before the password')).rejects.toThrow(/locked/);
  expect((await flujo.verifyPassword(PASSWORD)).valid).toBe(true);
  expect(await keys()).toEqual(await keys(whole));
});

it('goes with its workspace, and only with that one', async () => {
  const flujo = await start(null);
  const { runWithWorkspace } = await import('@/utils/workspace');
  await saveModel(flujo, 'sk-default');
  await runWithWorkspace('other', () => saveModel(flujo, 'sk-other'));
  expect(await copies()).toHaveLength(2);
  await flujo.forgetKeyFileCopies('other');
  expect((await copies()).map(file => path.basename(file))).toEqual([expect.stringMatching(/^default-workspace-/)]);
});
