import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mockLocked = jest.fn(async (): Promise<Response | null> => null);
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: () => mockLocked() }));
const mockMayStart = jest.fn(async () => true);
jest.mock('@/backend/services/accounts/hostAccess', () => ({ mayStartHostProgram: () => mockMayStart() }));

import { DELETE, GET, PUT } from '@/app/api/permissions/route';
import { runWithAccountPrincipal } from '@/backend/services/accounts/context';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { saveConversationFile } from '@/backend/execution/flow/conversationFiles';
import { allowForGood } from '@/backend/services/approvals/permissions';

let dataDir: string;
let previousDataDir: string | undefined;
beforeEach(async () => {
  jest.clearAllMocks();
  previousDataDir = process.env.FLUJO_DATA_DIR;
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-permissions-'));
  process.env.FLUJO_DATA_DIR = dataDir;
  await fs.mkdir(path.join(dataDir, 'workspaces', 'default-workspace', 'db'), { recursive: true });
});
afterEach(async () => {
  if (previousDataDir === undefined) delete process.env.FLUJO_DATA_DIR;
  else process.env.FLUJO_DATA_DIR = previousDataDir;
  await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
});

const request = (method: string, query = '', body?: unknown, host = 'localhost') => new Request(`http://${host}/api/permissions${query}`, {
  method, headers: { host, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
}) as never;
const push = { app: 'bash', tool: 'run', reason: 'publish', only: 'git push', place: { folder: '/home/anna/shop' } } as const;

it('lists what was allowed for good, and takes one back', async () => {
  await allowForGood(push);
  await allowForGood({ ...push, only: 'npm publish' });
  const { permissions, atLeast, mayChangeAtLeast } = await (await GET(request('GET'))).json();
  expect({ atLeast, mayChangeAtLeast }).toEqual({ atLeast: 'never', mayChangeAtLeast: true });
  expect(permissions.map(({ only }: { only: string }) => only).sort()).toEqual(['git push', 'npm publish']);
  const { id } = permissions.find(({ only }: { only: string }) => only === 'git push');
  const left = await (await DELETE(request('DELETE', `?id=${id}`))).json();
  expect(left.permissions).toEqual([expect.objectContaining({ only: 'npm publish' })]);
  expect((await DELETE(request('DELETE'))).status).toBe(400);
});

it('shows and removes only the permissions of the signed-in person', async () => {
  const as = <T,>(userId: string, task: () => Promise<T>) => runWithAccountPrincipal({ kind: 'user', userId } as never, task);
  await as('anna', () => allowForGood(push));
  const seen = async (userId: string) => as(userId, async () => (await (await GET(request('GET'))).json()).permissions);
  const [{ id }] = await seen('anna');
  expect(await seen('ben')).toEqual([]);
  await as('ben', () => DELETE(request('DELETE', `?id=${id}`)));
  expect(await seen('anna')).toHaveLength(1);
});

it('sets how often this computer asks at least, only for someone who may start programs on it', async () => {
  expect(await (await PUT(request('PUT', '', { atLeast: 'matters' }))).json()).toMatchObject({ atLeast: 'matters' });
  expect((await PUT(request('PUT', '', { atLeast: 'sometimes' }))).status).toBe(400);
  mockMayStart.mockResolvedValue(false);
  expect((await PUT(request('PUT', '', { atLeast: 'never' }))).status).toBe(403);
  expect(await (await GET(request('GET'))).json()).toMatchObject({ atLeast: 'matters', mayChangeAtLeast: false });
  mockMayStart.mockResolvedValue(true);
});

it('tells the windows that show a chat how often this computer asks from now on', async () => {
  const chat = (conversationId: string) => ({ conversationId, status: 'completed', messages: [], createdAt: 1, updatedAt: 1, requireApproval: false }) as never;
  await Promise.all(['shown', 'closed'].map((id) => saveConversationFile(id, chat(id))));
  const heard: unknown[] = [];
  const stop = executionEventBus.follow('shown', (event) => heard.push(event));
  await PUT(request('PUT', '', { atLeast: 'ask' }));
  stop();
  expect(heard).toEqual([expect.objectContaining({ type: 'setup', conversationId: 'shown', setup: expect.objectContaining({ level: 'never', atLeast: 'ask' }) })]);
  expect(executionEventBus.followedChats()).toEqual([]);
});

it.each([['GET', GET], ['DELETE', DELETE], ['PUT', PUT]])('%s is closed to other websites and while FLUJO is locked', async (method, handler) => {
  expect((await handler(request(method, '?id=x', method === 'PUT' ? { atLeast: 'never' } : undefined, 'evil.example'))).status).toBe(403);
  mockLocked.mockResolvedValue(new Response(null, { status: 423 }));
  expect((await handler(request(method, '?id=x', method === 'PUT' ? { atLeast: 'never' } : undefined))).status).toBe(423);
  mockLocked.mockResolvedValue(null);
});
