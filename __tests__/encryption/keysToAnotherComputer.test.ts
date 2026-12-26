import fs from 'node:fs/promises';
import { NextRequest } from 'next/server';
import { POST as openFile } from '@/app/api/credential-transfer/restore/route';
import { POST as turnOnPeople } from '@/app/api/accounts/mode/route';
import { loadAccountsState } from '@/backend/services/accounts/store';
import { loadServerConfigs } from '@/backend/services/mcp/config';
import { createShippedServerConfig, runtimeEnvironmentKeys, SHIPPED_MCP_SERVERS } from '@/backend/services/mcp/shippedServers';
import { exportCredentialTransfer } from '@/backend/services/workspace/credentialTransfer';
import { StorageKey } from '@/shared/types/storage';
import { openRecipientTransfer, sealRecipientTransfer } from '@/utils/encryption/recipientTransfer';
import { authenticate } from '@/utils/encryption/secure';
import { loadItem, saveItem } from '@/utils/storage/backend';
import { getWorkspaceDir, runWithWorkspace } from '@/utils/workspace';
import { useTemporaryDataDir } from '../accounts/helpers';

jest.setTimeout(60_000);
const FILE_PASSWORD = 'the password of the file';
const NEW_PASSWORD = 'the password of the workspace';
const shippedApps = Object.fromEntries(SHIPPED_MCP_SERVERS.map(app => createShippedServerConfig(app)).map(({ name, ...app }) => [name, app]));

let data: Awaited<ReturnType<typeof useTemporaryDataDir>>;
let exposure: string | undefined;
beforeEach(async () => {
  exposure = process.env.FLUJO_EXPOSURE_MODE;
  process.env.FLUJO_EXPOSURE_MODE = 'localhost';
  data = await useTemporaryDataDir();
  await fs.mkdir(getWorkspaceDir('default-workspace'), { recursive: true });
  await runWithWorkspace('default-workspace', () => saveItem(StorageKey.MCP_SERVERS, shippedApps));
});
afterEach(async () => {
  global.__flujo_server_dek = undefined;
  global.__flujo_server_deks_by_workspace = undefined;
  if (exposure === undefined) delete process.env.FLUJO_EXPOSURE_MODE; else process.env.FLUJO_EXPOSURE_MODE = exposure;
  await data.restore();
});

const save = (workspace: string) => runWithWorkspace(workspace, () => exportCredentialTransfer(FILE_PASSWORD));

function open(file: Uint8Array, { workspace = 'arrived', password = FILE_PASSWORD, cookie }: { workspace?: string; password?: string; cookie?: string } = {}) {
  const form = new FormData();
  form.set('file', new File([new Uint8Array(file)], 'keys.flujo-transfer'));
  for (const [name, value] of Object.entries({ recipientPassphrase: password, localPassphrase: NEW_PASSWORD, workspace, confirmCredentialTransfer: 'true' })) form.set(name, value);
  return openFile(new NextRequest('http://localhost/api/credential-transfer/restore', {
    method: 'POST', body: form, headers: { host: 'localhost', ...(cookie ? { cookie } : {}) },
  }));
}

const appsOf = (workspace: string) => runWithWorkspace(workspace, async () => {
  const apps = await loadServerConfigs();
  if (!Array.isArray(apps)) throw new Error(apps.error);
  return apps.map(({ name, disabled }) => [name, disabled]);
});

it('leaves the folders of this computer out of the apps every new workspace has', async () => {
  const own = { transport: 'stdio', command: 'node', args: [], disabled: false, env: { PLAYWRIGHT_BROWSERS_PATH: '/mine' } };
  await runWithWorkspace('default-workspace', () => saveItem(StorageKey.MCP_SERVERS, { ...shippedApps, own }));
  expect((await open(await save('default-workspace'))).status).toBe(200);
  const apps = await runWithWorkspace('arrived', () => loadItem<Record<string, { env: Record<string, unknown> }>>(StorageKey.MCP_SERVERS, {}));
  expect(Object.keys(shippedApps).flatMap(name => Object.keys(apps[name].env).filter(key => runtimeEnvironmentKeys.has(key)))).toEqual([]);
  expect(apps.browser.env.FLUJO_BROWSER_ALLOW_PRIVATE_HOSTS).toBeDefined();
  expect(apps.own.env.PLAYWRIGHT_BROWSERS_PATH).toBeDefined();
});

it('brings the apps every new workspace has to another workspace and back', async () => {
  expect((await open(await save('default-workspace'))).status).toBe(200);
  const names = Object.keys(shippedApps);
  expect(await appsOf('arrived')).toEqual(names.map(name => [name, true]));
  await runWithWorkspace('arrived', () => authenticate(NEW_PASSWORD));
  expect((await open(await save('arrived'), { workspace: 'back' })).status).toBe(200);
  expect(await appsOf('back')).toEqual(names.map(name => [name, true]));
});

it('says for each reason why a file does not open', async () => {
  const file = await save('default-workspace');
  const made = async (hoursAgo: number) => {
    const payload = JSON.parse(String(await openRecipientTransfer(file, FILE_PASSWORD)));
    for (const time of ['createdAt', 'expiresAt']) payload[time] -= hoursAgo * 60 * 60 * 1000;
    return sealRecipientTransfer(Buffer.from(JSON.stringify(payload)), FILE_PASSWORD);
  };
  const reasonOf = async (response: Promise<Response>) => (await (await response).json()).code;
  expect(await reasonOf(open(file, { password: 'another long password' }))).toBe('wrong-password');
  expect(await reasonOf(open(Buffer.from('a picture of a cat, which is not a transfer at all, but long enough')))).toBe('other-file');
  expect(await reasonOf(open(file.subarray(0, -10)))).toBe('other-file');
  expect(await reasonOf(open(await made(25)))).toBe('too-old');
  expect(await reasonOf(open(await made(-2)))).toBe('other-clock');
  expect(await reasonOf(open(file, { workspace: 'Default-Workspace' }))).toBe('name-taken');
});

it('makes the new workspace the one of the person who brought it', async () => {
  const signedIn = await turnOnPeople(new NextRequest('http://localhost/api/accounts/mode', {
    method: 'POST', headers: { host: 'localhost', 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: true, name: 'Anna', password: 'a long enough admin passphrase' }),
  }));
  const [cookie] = signedIn.headers.get('set-cookie')!.split(';');
  const file = await save('default-workspace');
  const { rename } = fs;
  const full = jest.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (/accounts[^/\\]*\.json$/.test(String(to))) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    return rename(from, to);
  });
  expect((await open(file, { cookie })).status).toBe(400);
  full.mockRestore();
  expect((await open(file, { cookie })).status).toBe(200);
  const { accounts } = await loadAccountsState();
  expect(accounts!.workspaces.arrived).toMatchObject({ ownerType: 'user', ownerId: accounts!.users[0].id });
});
