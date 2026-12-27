/**
 * @jest-environment node
 *
 * Somebody who deletes chats of a team hears whose they are, the others see who did it, everybody who may write can bring
 * them back, and for good they go only when an owner of the workspace says so.
 */
import { NextRequest } from 'next/server';
import type { AccountPrincipal, AccountsFile, AccountUser } from '@/shared/types/accounts';
import type { ConversationListItem } from '@/shared/types/chatPage';
import { newChatFolder, removeChatFolder, saveChat, startServer, type ChatServer } from '../helpers/chatServer';
import { passwordHash } from './fixtures';

let mockAsking: AccountPrincipal;
jest.mock('@/backend/services/accounts/requestAccess', () => ({
  ...jest.requireActual<object>('@/backend/services/accounts/requestAccess'),
  gateAccountRequest: async () => ({ kind: 'allowed', principal: mockAsking }),
}));

const [sara, ravi, tom] = ['u_sara000000000000000', 'u_ravi000000000000000', 'u_tom0000000000000000'];
const person = (id: string, displayName: string): AccountUser => ({
  id, name: displayName.toLowerCase(), displayName, passwordHash: passwordHash(), role: 'member', hostAccess: false, disabled: false,
  generation: 1, createdAt: 1,
});
const accounts: AccountsFile = {
  schemaVersion: 1, enabled: true, revision: 0, apiTokens: [], users: [
    { ...person('u_ada0000000000000000', 'Ada'), role: 'admin' }, person(sara, 'Sara'), person(ravi, 'Ravi'), person(tom, 'Tom'),
  ],
  teams: [{ id: 't_office0000000000000', name: 'Office', generation: 1, createdAt: 1, members: [
    { userId: sara, role: 'owner', state: 'member' }, { userId: ravi, role: 'member', state: 'member' }, { userId: tom, role: 'member', state: 'member' },
  ] }],
  workspaces: { 'default-workspace': { ownerType: 'team', ownerId: 't_office0000000000000', assignedAt: 1 } },
};

let server: ChatServer;
beforeEach(async () => {
  await newChatFolder();
  server = startServer();
  const { mutateAccounts } = jest.requireActual<typeof import('@/backend/services/accounts/store')>('@/backend/services/accounts/store');
  await mutateAccounts(() => accounts);
  await saveChat(server, 'chat-sara', { startedBy: sara });
  await saveChat(server, 'chat-ravi', { startedBy: ravi });
  await saveChat(server, 'chat-tom', { startedBy: tom });
  await saveChat(server, 'chat-old');
});
afterEach(removeChatFolder);

async function call(who: string, name: string, body?: unknown, search = '') {
  mockAsking = { kind: 'session', userId: who, sessionId: `s_${who}`, generation: 1 };
  const method = body === undefined ? 'GET' : 'POST';
  const route = jest.requireActual<Record<string, (request: NextRequest, context: unknown) => Promise<Response>>>(
    `@/app/v1/chat/conversations/${name}/route`);
  const response = await route[method](new NextRequest(`http://localhost/v1/chat/conversations/${name}${search}`, {
    method, headers: { host: 'localhost', 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), { params: Promise.resolve({}) });
  return { status: response.status, json: await response.json() };
}
const inTrash = async (who: string): Promise<ConversationListItem[]> => (await call(who, 'list', undefined, '?view=deleted')).json.rows;
const everything = { filter: { view: 'active' } };

it('says how many chats are of others, and of whom', async () => {
  expect((await call(tom, 'people', everything)).json).toEqual({ count: 2, people: ['Ravi', 'Sara'], onlyForOwners: 3 });
  expect((await call(tom, 'people', { ids: ['chat-tom', 'missing~agent:one'] })).json).toEqual({ count: 0, people: [], onlyForOwners: 0 });
  expect((await call(sara, 'people', everything)).json).toEqual({ count: 2, people: ['Ravi', 'Tom'], onlyForOwners: 0 });
  await call(tom, 'delete', everything);
  expect((await call(tom, 'people', { filter: { view: 'deleted' } })).json).toEqual({ count: 2, people: ['Ravi', 'Sara'], onlyForOwners: 3 });
});

it('names who deleted a chat, also after a restart, and everybody who may write brings it back', async () => {
  await call(tom, 'delete', { ids: ['chat-sara'] });
  const [deleted] = await inTrash(sara);
  expect(deleted).toMatchObject({ id: 'chat-sara', deletedBy: 'Tom', keptUntil: deleted.deletedAt! + 30 * 24 * 60 * 60 * 1000 });
  await server.trash.deletedChatsMoved();
  server = startServer();
  expect(await inTrash(ravi)).toMatchObject([{ id: 'chat-sara', deletedBy: 'Tom', onlyOwnersDelete: true }]);
  expect((await call(ravi, 'restore', { ids: ['chat-sara'] })).json.restored).toEqual(['chat-sara']);
});

it('deletes chats of others for good only for an owner of the workspace', async () => {
  await call(tom, 'delete', everything);
  expect(await call(tom, 'delete', { ids: ['chat-sara'], forGood: true })).toMatchObject({ status: 409, json: { code: 'chats-of-others' } });
  const { json } = await call(tom, 'delete', { filter: { view: 'deleted' } });
  expect(json.deleted).toEqual(['chat-tom']);
  expect(json.kept.map(({ id }: { id: string }) => id).sort()).toEqual(['chat-old', 'chat-ravi', 'chat-sara']);
  expect(await inTrash(tom)).toHaveLength(3);
  expect((await call(sara, 'delete', { filter: { view: 'deleted' } })).json.kept).toEqual([]);
  expect(await inTrash(sara)).toEqual([]);
});
