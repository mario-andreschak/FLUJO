import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => null }));
jest.mock('@/backend/mcpApps/sandboxServer', () => ({ getSandboxPort: () => 4201, SANDBOX_PUBLIC_URL_ENV: 'FLUJO_MCP_APP_SANDBOX_PUBLIC_URL' }));

const mockStart: { isPossible: boolean; choose?: () => Promise<void> } = { isPossible: true };
jest.mock('@/backend/services/newVersions', () => ({
  startAnew: async (_onceAnswered: unknown, choose: () => Promise<void>) => {
    if (mockStart.isPossible) mockStart.choose = choose;
    return mockStart.isPossible;
  },
}));

import { POST as turnSignIn } from '@/app/api/accounts/mode/route';
import { GET, PATCH } from '@/app/api/network-exposure/route';
import { StorageKey, type Settings } from '@/shared/types/storage';
import { loadItem, saveItem } from '@/utils/storage/backend';
import { runWithWorkspace } from '@/utils/workspace';
import { loadAccountsState } from '@/backend/services/accounts/store';
import { createAccountSession, sessionCookieHeader } from '@/backend/services/accounts/sessions';
import { followWorkspaceChanges } from '@/utils/workspaceChanges';
import { accountsFixture } from '../accounts/fixtures';

const keys = ['FLUJO_DATA_DIR', 'FLUJO_EXPOSURE_MODE', 'FLUJO_EXPOSURE_HELD_BACK', 'FLUJO_OWNER_AUTH_FILE', 'FLUJO_EXPOSURE_MODE_SOURCE', 'FLUJO_RUNTIME_ENV_DIR'] as const;
let saved: Record<string, string | undefined>;
let dataDir: string;

beforeEach(async () => {
  saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  for (const key of keys) delete process.env[key];
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-network-exposure-'));
  process.env.FLUJO_DATA_DIR = dataDir;
  process.env.FLUJO_RUNTIME_ENV_DIR = dataDir;
  mockStart.isPossible = true;
  mockStart.choose = undefined;
});

afterEach(async () => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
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

describe('while other computers can open FLUJO', () => {
  const turnOff = async () => {
    const state = await loadAccountsState();
    if (state.mode !== 'on') throw new Error('Nobody signs in');
    const admin = state.accounts.users.find(({ role }) => role === 'admin')!;
    const { token } = await createAccountSession(admin, null);
    const url = 'http://localhost/api/accounts/mode';
    const cookie = sessionCookieHeader(new Request(url), token).split(';')[0];
    return turnSignIn(new Request(url, { method: 'POST', headers: { host: 'localhost', cookie }, body: JSON.stringify({ enabled: false }) }));
  };
  const isOn = async () => (await loadAccountsState()).mode === 'on';
  beforeEach(async () => {
    await signInIsOn();
    process.env.FLUJO_EXPOSURE_MODE = 'network';
  });

  it('turning sign-in off closes FLUJO for them with the same start, so the person in front of it is never shut out', async () => {
    const answer = await turnOff();
    expect(await answer.json()).toEqual({ mode: 'on', off: 'starting' });
    expect(await isOn()).toBe(true);
    const heard: string[] = [];
    const stop = runWithWorkspace('default-workspace', () => followWorkspaceChanges((topic) => heard.push(topic)));
    await mockStart.choose!();
    stop();
    expect(await isOn()).toBe(false);
    expect((await settingsOf('default-workspace'))?.network?.exposure).toBe('localhost');
    expect(heard).toContain('closed');
  });

  it('sign-in stays on until somebody starts FLUJO again where it cannot do that itself', async () => {
    mockStart.isPossible = false;
    expect(await (await turnOff()).json()).toEqual({ mode: 'on', off: 'after-start' });
    expect(await isOn()).toBe(true);
    expect((await settingsOf('default-workspace'))?.network?.exposure).toBe('localhost');
  });

  it('sign-in stays on when FLUJO is opened from outside of its settings', async () => {
    process.env.FLUJO_EXPOSURE_MODE_SOURCE = 'runtime';
    const answer = await turnOff();
    expect([answer.status, (await answer.json()).code]).toEqual([409, 'REACH_GIVEN_OUTSIDE']);
    expect(await isOn()).toBe(true);
  });

  it('a mode typed in the list of start values gives way to the choice', async () => {
    process.env.FLUJO_EXPOSURE_MODE_SOURCE = 'runtime';
    await fs.writeFile(path.join(dataDir, '.env.local'), '# --- FLUJO managed runtime environment ---\nFLUJO_EXPOSURE_MODE="network"\n# --- end FLUJO managed runtime environment ---\n');
    expect(await (await turnOff()).json()).toEqual({ mode: 'on', off: 'starting' });
    await mockStart.choose!();
    expect(await fs.readFile(path.join(dataDir, '.env.local'), 'utf8')).not.toContain('FLUJO_EXPOSURE_MODE');
  });

  it('opening and closing need one step only', async () => {
    await choose({ chosen: 'localhost', startAgain: true });
    expect(mockStart.choose).toBeDefined();
    expect(await settingsOf('default-workspace')).toBeNull();
    await mockStart.choose!();
    expect((await settingsOf('default-workspace'))?.network?.exposure).toBe('localhost');
  });
});

it('turning sign-in off before the start that would have opened FLUJO takes that choice back too', async () => {
  await signInIsOn();
  await choose({ chosen: 'network' });
  process.env.FLUJO_EXPOSURE_MODE = 'localhost';
  const { turnSignInOff } = await import('@/backend/services/security/networkExposure');
  expect(await turnSignInOff(null)).toBe('now');
  expect(await (await GET()).json()).toMatchObject({ chosen: 'localhost', isSignInSetUp: false });
});
