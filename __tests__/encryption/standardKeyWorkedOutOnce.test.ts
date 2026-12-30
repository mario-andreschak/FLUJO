import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StorageKey } from '@/shared/types/storage';
import type { EncryptionMetadata } from '@/utils/encryption/format';

jest.mock('@/utils/encryption/format', () => {
  const actual = jest.requireActual('@/utils/encryption/format');
  return { ...actual, unwrapKeyring: jest.fn(actual.unwrapKeyring) };
});
jest.mock('@/utils/encryption/systemKeyStore', () => ({
  ...jest.requireActual('@/utils/encryption/systemKeyStore'),
  detectSystemKeyStore: jest.fn(async () => null),
}));

import * as secure from '@/utils/encryption/secure';
import { newKeyring, unwrapKeyring, wrapKeyring, DEFAULT_PASSWORD } from '@/utils/encryption/format';
import { loadItem, saveItem } from '@/utils/storage/backend';
import { runWithWorkspace } from '@/utils/workspace';

jest.setTimeout(60_000);
const workedOut = jest.mocked(unwrapKeyring);
let root: string;
let saved: Record<string, string | undefined>;

beforeEach(async () => {
  saved = Object.fromEntries(['FLUJO_DATA_DIR', 'FLUJO_PARENT_DATA_DIR', 'FLUJO_ENCRYPTION_SECRET_FILE', 'FLUJO_WORKER_MODE']
    .map(key => [key, process.env[key]]));
  for (const key of Object.keys(saved)) delete process.env[key];
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-standard-key-'));
  process.env.FLUJO_DATA_DIR = root;
  await secure.initializeDefaultEncryption();
  workedOut.mockClear();
});

afterEach(async () => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const metadata = async () => (await loadItem<EncryptionMetadata | null>(StorageKey.ENCRYPTION_KEY, null))!;

test('the standard key is worked out once for a hundred saved values read at the same time', async () => {
  const stored = (await secure.encryptWithPassword('app-key'))!;
  const read = await Promise.all(Array.from({ length: 100 }, () => secure.decryptWithPassword(stored)));
  expect(new Set(read)).toEqual(new Set(['app-key']));
  expect(workedOut).toHaveBeenCalledTimes(1);
});

test('another key file is worked out again and never opened with the key of the old one', async () => {
  const stored = (await secure.encryptWithPassword('app-key'))!;
  const before = await metadata();
  await saveItem(StorageKey.ENCRYPTION_KEY, await wrapKeyring(newKeyring(), 'default', DEFAULT_PASSWORD));
  expect(await secure.decryptWithPassword(stored)).toBeNull();
  await saveItem(StorageKey.ENCRYPTION_KEY, { ...before, data_encryption_salt: '00'.repeat(16) });
  expect(await secure.decryptWithPassword(stored)).toBeNull();
  await saveItem(StorageKey.ENCRYPTION_KEY, before);
  expect(await secure.decryptWithPassword(stored)).toBe('app-key');
  expect(workedOut).toHaveBeenCalledTimes(4);
});

test('two workspaces keep their own key', async () => {
  const here = (await secure.encryptWithPassword('here'))!;
  const there = (await runWithWorkspace('other', () => secure.encryptWithPassword('there')))!;
  workedOut.mockClear();
  for (let turn = 0; turn < 5; turn++) {
    expect(await secure.decryptWithPassword(here)).toBe('here');
    expect(await runWithWorkspace('other', () => secure.decryptWithPassword(there))).toBe('there');
    expect(await runWithWorkspace('other', () => secure.decryptWithPassword(here))).toBeNull();
  }
  expect(workedOut).not.toHaveBeenCalled();
});
