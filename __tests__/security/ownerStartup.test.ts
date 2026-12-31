import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { assertWorkerStartup, isSignInSetUp } from '@/backend/services/security/ownerStartup';
import { issueOwnerCredential, type OwnerPolicy } from '@/backend/services/security/ownerCredentials';
import { initializeNodeRuntime } from '@/instrumentation-node';
import { proxy } from '@/proxy';
import { refusalIn } from '../helpers/refusals';

const mockLayout = jest.fn(async () => undefined);
jest.mock('@/backend/services/workspace/migration', () => ({ migrateWorkspaceLayout: () => mockLayout() }));
jest.mock('@/backend/mcpApps/sandboxServer', () => ({ startSandboxServer: jest.fn() }));
jest.mock('@/backend/init', () => ({ ensureAllWorkspacesInitialized: jest.fn(async () => undefined) }));
const keys = ['FLUJO_OWNER_AUTH_FILE', 'FLUJO_EXPOSURE_MODE', 'FLUJO_EXTRA_LOCAL_HOSTS',
  'FLUJO_MCP_APP_SANDBOX_PUBLIC_URL', 'FLUJO_MCP_APP_HOST_ORIGINS', 'FLUJO_WORKER_MODE',
  'FLUJO_SNAPSHOT_CONTROL_TOKEN', 'FLUJO_EXPOSURE_HELD_BACK', 'FLUJO_DATA_DIR'] as const;
let saved: Record<string, string | undefined>;
let directory: string;
let filename: string;
let policy: OwnerPolicy;
beforeEach(() => {
  saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  for (const key of keys) delete process.env[key];
  mockLayout.mockClear();
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'flujo-owner-startup-'));
  filename = path.join(directory, 'policy.json');
  const issued = issueOwnerCredential(['openai:read'], 10_000, 1000);
  policy = { schemaVersion: 1, ownerId: 'owner', credentials: [issued.record] };
  persist();
  process.env.FLUJO_DATA_DIR = path.join(directory, 'data');
});
afterEach(() => {
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});
function persist() { fs.writeFileSync(filename, JSON.stringify(policy), { mode: 0o600 }); }
const ask = (headers: Record<string, string> = {}) =>
  proxy(new NextRequest('http://localhost:4200/v1/models', { headers: { host: 'localhost:4200', ...headers } }));

test.each(['localhost', 'network', 'public'])('%s: whatever is missing, FLUJO starts, and says to the page what helps', async mode => {
  process.env.FLUJO_EXPOSURE_MODE = mode;
  await expect(initializeNodeRuntime()).resolves.toBeUndefined();
  process.env.FLUJO_OWNER_AUTH_FILE = path.join(directory, 'missing.json');
  await expect(initializeNodeRuntime()).resolves.toBeUndefined();
  expect(mockLayout).toHaveBeenCalledTimes(2);
  const broken = await ask();
  expect([broken.status, (await broken.json()).code]).toEqual([503, 'OWNER_AUTH_UNAVAILABLE']);
  delete process.env.FLUJO_OWNER_AUTH_FILE;
  const open = await ask();
  if (mode === 'localhost') expect(open.status).toBe(200);
  else {
    expect(open.status).toBe(503);
    expect(await refusalIn(open)).toEqual({ code: 'SIGN_IN_NOT_SET_UP', installMode: 'git', error: expect.stringContaining('"npm run users -- init <name>"') });
  }
});

test('a FLUJO that was meant for others answers only this computer, not what a server in front of it passes on', async () => {
  process.env.FLUJO_EXPOSURE_MODE = 'localhost';
  const passedOn = { 'x-forwarded-for': '203.0.113.7' };
  process.env.FLUJO_EXPOSURE_HELD_BACK = 'public';
  expect((await ask()).status).toBe(200);
  expect((await ask(passedOn)).status).toBe(503);
});

test('knows the earlier sign-in file, and nothing that is no longer valid in it', async () => {
  expect(await isSignInSetUp(2000)).toBe(false);
  process.env.FLUJO_OWNER_AUTH_FILE = filename;
  expect(await isSignInSetUp(2000)).toBe(true);
  expect(await isSignInSetUp(10_000)).toBe(false);
  expect(await isSignInSetUp(999)).toBe(false);
  policy.credentials[0].revokedAt = 1500;
  persist();
  expect(await isSignInSetUp(2000)).toBe(false);
  fs.writeFileSync(filename, 'not a policy');
  expect(await isSignInSetUp(2000)).toBe(false);
});

test('worker startup requires its distinct bearer and does not inherit owner authority', () => {
  process.env.FLUJO_WORKER_MODE = '1';
  process.env.FLUJO_OWNER_AUTH_FILE = filename;
  expect(assertWorkerStartup).toThrow('Worker startup requires');
  process.env.FLUJO_SNAPSHOT_CONTROL_TOKEN = 'synthetic-worker-bearer';
  expect(assertWorkerStartup).not.toThrow();
});
