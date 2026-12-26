import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => null }));
jest.mock('@/backend/mcpApps/sandboxServer', () => ({ getSandboxPort: () => 4201, SANDBOX_PUBLIC_URL_ENV: 'FLUJO_MCP_APP_SANDBOX_PUBLIC_URL' }));

import { GET, PATCH } from '@/app/api/network-exposure/route';
import { StorageKey, type Settings } from '@/shared/types/storage';
import { loadItem, saveItem } from '@/utils/storage/backend';
import { runWithWorkspace } from '@/utils/workspace';
import { accountsFixture } from '../accounts/fixtures';

const keys = ['FLUJO_DATA_DIR', 'FLUJO_EXPOSURE_MODE', 'FLUJO_EXPOSURE_HELD_BACK', 'FLUJO_OWNER_AUTH_FILE'] as const;
let saved: Record<string, string | undefined>;
let dataDir: string;

beforeEach(async () => {
  saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  for (const key of keys) delete process.env[key];
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-network-exposure-'));
  process.env.FLUJO_DATA_DIR = dataDir;
});

afterEach(async () => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  await fs.rm(dataDir, { recursive: true, force: true });
});

const choose = (body: unknown) => PATCH(new Request('http://localhost/api/network-exposure', { method: 'PATCH', body: JSON.stringify(body) }));
const settingsOf = (workspace: string) => runWithWorkspace(workspace, () => loadItem<Settings | null>(StorageKey.SPEECH_SETTINGS, null));

async function signInIsOn() {
  await fs.mkdir(path.join(dataDir, 'accounts'), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'accounts', 'accounts.json'), JSON.stringify(accountsFixture()));
}

it('saves nothing that would lock everybody out: other computers need a sign-in first', async () => {
  const refused = await choose({ chosen: 'network' });
  expect([refused.status, (await refused.json()).code]).toEqual([409, 'SIGN_IN_NOT_SET_UP']);
  expect(await settingsOf('default-workspace')).toBeNull();
});

it('saves the choice where the next start reads it, whichever workspace the person is in, and keeps the other settings', async () => {
  await signInIsOn();
  await runWithWorkspace('default-workspace', () => saveItem(StorageKey.SPEECH_SETTINGS, { speech: { enabled: false } }));
  const answer = await runWithWorkspace('elsewhere', () => choose({ chosen: 'network' }));
  expect(await answer.json()).toMatchObject({ active: 'localhost', chosen: 'network', isSignInSetUp: true });
  await choose({ acceptsAllPages: true });
  expect(await settingsOf('default-workspace')).toMatchObject({ speech: { enabled: false }, network: { exposure: 'network', allowAllMcpAppContent: true } });
  expect(await settingsOf('elsewhere')).toBeNull();
});

it('says that a wider choice waits for a sign-in, also when it was not made in Settings', async () => {
  process.env.FLUJO_EXPOSURE_MODE = 'localhost';
  process.env.FLUJO_EXPOSURE_HELD_BACK = 'public';
  expect(await (await GET()).json()).toMatchObject({ active: 'localhost', chosen: 'public', isHeldBack: true, isSignInSetUp: false });
  expect((await choose({ chosen: 'localhost' })).status).toBe(200);
  expect(await (await GET()).json()).toMatchObject({ chosen: 'localhost' });
});

it('refuses what is not a choice', async () => {
  expect((await choose({ chosen: 'everybody' })).status).toBe(400);
  expect((await choose({ acceptsAllPages: 'yes' })).status).toBe(400);
});
