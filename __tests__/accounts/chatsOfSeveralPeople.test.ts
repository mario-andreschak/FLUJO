/** @jest-environment node */
/** Several people in one workspace: a chat says who began it and who wrote, and whoever may read it may read all of it. */
jest.mock('@/backend/services/workspace/layoutReadiness', () => ({
  waitForWorkspaceLayoutReady: async () => undefined,
  getWorkspaceLayoutStatus: () => 'ready',
}));

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { GET as LIST } from '@/app/v1/chat/conversations/list/route';
import { POST as FORK } from '@/app/v1/chat/conversations/[conversationId]/fork/route';
import { POST as SEND } from '@/app/v1/chat/conversations/[conversationId]/messages/route';
import { GET as OPEN } from '@/app/v1/chat/conversations/[conversationId]/open/route';
import { PATCH as MARK } from '@/app/v1/chat/conversations/marks/route';
import { hashPassword } from '@/backend/services/accounts/passwords';
import { createAccountSession } from '@/backend/services/accounts/sessions';
import { mutateAccounts } from '@/backend/services/accounts/store';
import type { AccountUser } from '@/shared/types/accounts';
import type { ChatSnapshot } from '@/shared/types/chatPage';
import { runWithWorkspace } from '@/utils/workspace';
import { ChatsWithAis } from '../helpers/chatsWithAis';
import { waitUntil } from '../helpers/waitFor';
import { TEST_LOG_N } from './helpers';

jest.setTimeout(60_000);

const HOST = 'localhost:4200';
const now = Date.now();
const cookies = new Map<AccountUser, string>();
let ais: ChatsWithAis;
let [admin, anna, ben, vera]: AccountUser[] = [];

beforeAll(async () => {
  ais = await ChatsWithAis.start();
  const passwordHash = await hashPassword('a long enough test passphrase', TEST_LOG_N);
  const person = (name: string, role: AccountUser['role'] = 'member'): AccountUser => ({
    id: `u_${name.padEnd(20, '0')}`, name, displayName: `${name[0].toUpperCase()}${name.slice(1)}`, passwordHash, role, hostAccess: false,
    disabled: false, generation: 1, createdAt: now - 1000,
  });
  [admin, anna, ben, vera] = [person('admin', 'admin'), person('anna'), person('ben'), person('vera')];
  for (const name of ['anna-ws', 'team-ws']) await fs.mkdir(path.join(process.env.FLUJO_DATA_DIR!, 'workspaces', name), { recursive: true });
  await runWithWorkspace('team-ws', () => ais.connectAi('one'));
  await runWithWorkspace('anna-ws', () => ais.connectAi('one'));
  await mutateAccounts(() => ({
    schemaVersion: 1, enabled: true, revision: 0, users: [admin, anna, ben, vera], apiTokens: [],
    teams: [{ id: 't_team0000000000000000', name: 'team', createdAt: now, generation: 1, members: [
      { userId: anna.id, role: 'member', state: 'member' }, { userId: ben.id, role: 'member', state: 'member' },
      { userId: vera.id, role: 'viewer', state: 'member' },
    ] }],
    workspaces: {
      'default-workspace': { ownerType: 'user', ownerId: admin.id, assignedAt: now },
      'anna-ws': { ownerType: 'user', ownerId: anna.id, assignedAt: now },
      'team-ws': { ownerType: 'team', ownerId: 't_team0000000000000000', assignedAt: now },
    },
  }) as never);
  for (const one of [admin, anna, ben, vera]) cookies.set(one, `flujo-session=${(await createAccountSession(one)).token}`);
});
afterAll(() => ais.stop());

type Route = (request: NextRequest, context: { params: Promise<never> }) => Promise<Response>;
async function call(who: AccountUser, route: unknown, method: string, address: string, { workspace = 'team-ws', body, chat }: {
  workspace?: string; body?: object; chat?: string;
} = {}) {
  const response = await (route as Route)(new NextRequest(`http://${HOST}${address}`, {
    method, headers: { host: HOST, origin: `http://${HOST}`, cookie: cookies.get(who)!, 'x-flujo-workspace': workspace },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }), { params: Promise.resolve({ conversationId: chat } as never) });
  return { status: response.status, body: await response.json().catch(() => undefined) };
}
const open = (who: AccountUser, chat: string, workspace?: string) => call(who, OPEN, 'GET', `/v1/chat/conversations/${chat}/open`, { chat, workspace });
const snapshot = async (who: AccountUser, chat: string): Promise<ChatSnapshot> => (await open(who, chat)).body;

async function say(who: AccountUser, chat: string, text: string, workspace?: string, isNew = false) {
  const setup = { answerer: { kind: 'ai', id: 'one', name: '' }, apps: [], level: 'matters' };
  const sent = await call(who, SEND, 'POST', `/v1/chat/conversations/${chat}/messages`, {
    chat, workspace, body: { clientId: randomUUID(), text, when: 'now', ...(isNew ? { setup } : {}) },
  });
  expect(sent.status).toBe(202);
  await waitUntil(async () => (await open(who, chat, workspace)).body.messages.filter(({ role }: { role: string }) => role === 'assistant').length > 0
    && (await open(who, chat, workspace)).body.row.status === 'completed', { waitingFor: 'the answer' });
  return sent.body;
}

it('says of every message and every chat which person it is from, by the name of that time', async () => {
  const { entry } = await say(anna, 'trip', 'To Rome', undefined, true);
  expect(entry.writtenBy).toEqual({ id: anna.id, name: 'Anna' });
  await say(ben, 'trip', 'By train');
  const { messages, row } = await snapshot(ben, 'trip');
  const fromPeople = messages.filter(({ role }) => role === 'user').map(({ content, writtenBy }) => [content, writtenBy?.name]);
  expect(fromPeople).toEqual([['To Rome', 'Anna'], ['By train', 'Ben']]);
  expect(row.beganBy).toEqual({ name: 'Anna' });
  expect((await snapshot(anna, 'trip')).row.beganBy).toEqual({ name: 'Anna', isMe: true });
  expect(ais.asked.map(({ said }) => said).join()).not.toMatch(/Anna|Ben/);

  const idsIn = async (who: AccountUser, source: string) => (await call(who, LIST, 'GET', `/v1/chat/conversations/list?source=${source}`)).body.rows.map(({ id }: { id: string }) => id);
  expect([await idsIn(anna, 'me'), await idsIn(anna, 'others')]).toEqual([['trip'], []]);
  expect([await idsIn(ben, 'me'), await idsIn(ben, 'others')]).toEqual([[], ['trip']]);
});

it('a branch is begun by whoever makes it, and a corrected message leaves the chat with who began it', async () => {
  await say(anna, 'soup', 'Which soup?', undefined, true);
  const messageId = (await snapshot(ben, 'soup')).messages[0].id;
  for (const [id, corrects] of [['soup-2', false], ['soup-b', true]] as const) {
    expect((await call(ben, FORK, 'POST', '/v1/chat/conversations/soup/fork', { chat: 'soup', body: { id, messageId, corrects } })).status).toBe(201);
  }
  expect((await snapshot(ben, 'soup-2')).row.beganBy).toEqual({ name: 'Ben', isMe: true });
  expect((await snapshot(ben, 'soup-b')).row.beganBy).toEqual({ name: 'Anna' });
});

it('whoever may only read a chat may mark it as read', async () => {
  await say(anna, 'news', 'What is new?', undefined, true);
  const seenAt = Date.now() + 1000;
  const marked = await call(vera, MARK, 'PATCH', '/v1/chat/conversations/marks', { body: { updates: [{ id: 'news', marks: { seenAt } }] } });
  expect(marked.status).toBe(200);
  expect((await snapshot(vera, 'news')).row.seenAt).toBe(seenAt);
  expect((await snapshot(ben, 'news')).row.seenAt).not.toBe(seenAt);
  const refused = await call(vera, SEND, 'POST', '/v1/chat/conversations/news/messages', { chat: 'news', body: { clientId: 'x', text: 'Me too', when: 'now' } });
  expect(refused.status).toBe(403);
});

it('says where the chat of an old link lies to whoever may go there, and nothing to anybody else', async () => {
  await say(anna, 'diary', 'Dear diary', 'anna-ws', true);
  expect(await open(anna, 'diary')).toMatchObject({ status: 404, body: { workspace: 'anna-ws' } });
  const forBen = await open(ben, 'diary');
  expect(forBen).toEqual({ status: 404, body: { code: 'chat-gone', error: 'There is no such chat.' } });
  expect(await open(ben, 'never-there')).toEqual(forBen);
});
