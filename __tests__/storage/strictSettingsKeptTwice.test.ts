import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadMcpFolderAccess } from '@/backend/services/mcp/roots';
import { permissionsFor } from '@/backend/services/approvals/permissions';
import { isDirectModelCallsEnabled } from '@/backend/services/workspace/modelAccess';
import { StorageKey } from '@/shared/types/storage';
import { clearItem, loadItem, loadItemForBackup, saveItem, verifyStorage } from '@/utils/storage/backend';
import { getWorkspaceDbDir } from '@/utils/workspace';

/** Losing the file with a stricter choice never quietly allows more than that choice did. */

let root: string;
const environment = { FLUJO_DATA_DIR: process.env.FLUJO_DATA_DIR, FLUJO_PARENT_DATA_DIR: process.env.FLUJO_PARENT_DATA_DIR };
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-kept-twice-'));
  process.env.FLUJO_DATA_DIR = root;
  delete process.env.FLUJO_PARENT_DATA_DIR;
});
afterEach(async () => {
  for (const [key, value] of Object.entries(environment)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const fileOf = (key: StorageKey) => path.join(getWorkspaceDbDir(), `${key}.json`);
const strict = { mcp: { folderAccess: 'always' }, modelAccess: { directModelCalls: false } };
const lose = (key: StorageKey) => fs.rm(fileOf(key));
const damage = (key: StorageKey) => fs.writeFile(fileOf(key), '{ "mcp": ');
const empty = (key: StorageKey) => fs.writeFile(fileOf(key), '');

it.each([['missing', lose], ['damaged', damage], ['empty', empty]] as const)('goes on with the stricter settings while their file is %s, and brings it back', async (_state, change) => {
  await saveItem(StorageKey.SPEECH_SETTINGS, strict);
  await change(StorageKey.SPEECH_SETTINGS);
  expect(await loadMcpFolderAccess()).toBe('always');
  expect(await isDirectModelCallsEnabled()).toBe(false);
  expect(await loadItemForBackup(StorageKey.SPEECH_SETTINGS, null)).toMatchObject(strict);

  await verifyStorage();
  expect(JSON.parse(await fs.readFile(fileOf(StorageKey.SPEECH_SETTINGS), 'utf8'))).toMatchObject(strict);
});

it('still asks for every action of an app when the file that says so is gone', async () => {
  await saveItem(StorageKey.TOOL_PERMISSIONS, { permissions: [], atLeast: 'ask' });
  await lose(StorageKey.TOOL_PERMISSIONS);
  expect((await permissionsFor({ app: 'files', tool: 'write', place: { kind: 'chat', id: 'a' } as never })).atLeast).toBe('ask');
});

it('still waits for a yes about the places of a shared value when the file with what was agreed is gone', async () => {
  await saveItem(StorageKey.SHARED_VALUE_PLACES, [{ value: 'KEY', agreed: [], waiting: [] }]);
  await lose(StorageKey.SHARED_VALUE_PLACES);
  expect(await loadItem(StorageKey.SHARED_VALUE_PLACES, null)).toEqual([{ value: 'KEY', agreed: [], waiting: [] }]);
});

it('makes the copy at the first start after an update, and follows a file changed by hand', async () => {
  await saveItem(StorageKey.SPEECH_SETTINGS, strict);
  const copy = `${fileOf(StorageKey.SPEECH_SETTINGS)}.bak`;
  await fs.rm(copy);
  await verifyStorage();
  expect(JSON.parse(await fs.readFile(copy, 'utf8'))).toMatchObject(strict);

  await fs.writeFile(fileOf(StorageKey.SPEECH_SETTINGS), JSON.stringify({ mcp: { folderAccess: 'off' } }));
  expect(await loadMcpFolderAccess()).toBe('off');
  await verifyStorage();
  await lose(StorageKey.SPEECH_SETTINGS);
  expect(await loadMcpFolderAccess()).toBe('off');
});

it('uses only the configured folders while neither the settings nor their copy can be read', async () => {
  await saveItem(StorageKey.SPEECH_SETTINGS, { mcp: { folderAccess: 'off' } });
  for (const file of [fileOf(StorageKey.SPEECH_SETTINGS), `${fileOf(StorageKey.SPEECH_SETTINGS)}.bak`]) await fs.writeFile(file, '{');
  expect(await loadMcpFolderAccess()).toBe('always');
});

it('forgets both when a person puts everything back to how it comes', async () => {
  await saveItem(StorageKey.SPEECH_SETTINGS, strict);
  await clearItem(StorageKey.SPEECH_SETTINGS);
  expect(await loadItem(StorageKey.SPEECH_SETTINGS, null)).toBeNull();
});

it('keeps no copy of anything else', async () => {
  await saveItem(StorageKey.MODELS, []);
  await verifyStorage();
  expect((await fs.readdir(getWorkspaceDbDir())).filter(name => name.endsWith('.bak'))).toEqual([]);
});
