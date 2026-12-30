/**
 * A new FLUJO creates its key file with the first secret it stores. A request that read the key file just before
 * another request created it must read it again, not answer that the key file is broken (#1954 real check: the
 * "Use here" dialog of a fresh FLUJO showed an error 500 once). A key file that really is empty counts as damaged, and
 * reading it changes nothing (keyFileCopies.test.ts has what FLUJO does about it).
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StorageKey } from '@/shared/types/storage';
import * as backend from '@/utils/storage/backend';
import { getWorkspaceDbDir, runWithWorkspace } from '@/utils/workspace';
import { encryptWithPassword, getEncryptionType } from '@/utils/encryption/secure';
import { lockServer } from '@/utils/encryption/session';

jest.mock('@/utils/storage/backend', () => {
  const actual = jest.requireActual<typeof import('@/utils/storage/backend')>('@/utils/storage/backend');
  return { ...actual, loadItem: jest.fn(actual.loadItem) };
});

jest.setTimeout(60_000);

const actualLoadItem = jest.requireActual<typeof import('@/utils/storage/backend')>('@/utils/storage/backend').loadItem;
const loadItem = backend.loadItem as jest.MockedFunction<typeof backend.loadItem>;

const workspace = 'key-file-created-meanwhile';
const environmentKeys = ['FLUJO_DATA_DIR', 'FLUJO_PARENT_DATA_DIR', 'FLUJO_ENCRYPTION_SECRET_FILE', 'FLUJO_WORKER_MODE'] as const;
let root: string;
let saved: Array<string | undefined>;

beforeEach(async () => {
  saved = environmentKeys.map(key => process.env[key]);
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-key-meanwhile-'));
  process.env.FLUJO_DATA_DIR = root;
  delete process.env.FLUJO_PARENT_DATA_DIR;
  delete process.env.FLUJO_ENCRYPTION_SECRET_FILE;
  delete process.env.FLUJO_WORKER_MODE;
});

afterEach(async () => {
  loadItem.mockImplementation(actualLoadItem);
  await runWithWorkspace(workspace, async () => lockServer());
  environmentKeys.forEach((key, index) => {
    if (saved[index] === undefined) delete process.env[key]; else process.env[key] = saved[index];
  });
  await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** The next read of the key file happens just before another request creates it: it finds nothing. */
function nextKeyReadFindsNothing() {
  let missed = false;
  loadItem.mockClear();
  loadItem.mockImplementation(async (key, fallback) => {
    if (key === StorageKey.ENCRYPTION_KEY && !missed) {
      missed = true;
      return fallback;
    }
    return actualLoadItem(key, fallback);
  });
  return loadItem;
}

test('a key file created by another request after this one read it is read again', async () => {
  await runWithWorkspace(workspace, async () => {
    await encryptWithPassword('first secret');
    const read = nextKeyReadFindsNothing();

    await expect(getEncryptionType()).resolves.not.toBeNull();
    expect(read.mock.calls.filter(([key]) => key === StorageKey.ENCRYPTION_KEY)).toHaveLength(2);
  });
});

test('a key file that is still empty when read again is no key file, and stays as it is', async () => {
  await runWithWorkspace(workspace, async () => {
    await fs.mkdir(getWorkspaceDbDir(), { recursive: true });
    const file = path.join(getWorkspaceDbDir(), `${StorageKey.ENCRYPTION_KEY}.json`);
    await fs.writeFile(file, '');

    await expect(getEncryptionType()).resolves.toBeNull();
    expect(await fs.readFile(file, 'utf8')).toBe('');
  });
});
