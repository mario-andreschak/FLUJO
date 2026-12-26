jest.mock('@/backend/services/workspace/layoutReadiness', () => ({
  waitForWorkspaceLayoutReady: async () => undefined,
  getWorkspaceLayoutStatus: () => 'ready',
}));

import fs from 'node:fs/promises';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { GET as status } from '@/app/api/encryption/secure/route';
import { POST as ask } from '@/app/v1/chat/completions/route';
import { GET as listAgents } from '@/app/api/flow/route';
import { GET as listModels } from '@/app/api/model/route';
import { GET as whatNeedsMe } from '@/app/api/needs-you/route';
import { GET as listProjects } from '@/app/api/projects/route';
import { GET as listTickets } from '@/app/api/tickets/route';
import { GET as listChats } from '@/app/v1/chat/conversations/list/route';
import { GET as listMeetings } from '@/app/v1/meetings/route';
import { createAccountSession } from '@/backend/services/accounts/sessions';
import { mutateAccounts } from '@/backend/services/accounts/store';
import { initializeEncryption } from '@/utils/encryption/secure';
import { runWithWorkspace } from '@/utils/workspace';
import { accountsFixture, ids } from './fixtures';
import { useTemporaryDataDir } from './helpers';

/** The keys of the workspace `sales-ws` are locked. Anna owns its team, Ben is a member of it. */
const accounts = accountsFixture({ apiTokens: [] });
const HOST = 'localhost:4200';
let restore: () => Promise<void>;

beforeAll(async () => {
  const place = await useTemporaryDataDir();
  restore = place.restore;
  await fs.mkdir(path.join(place.dir, 'workspaces', 'sales-ws', 'db'), { recursive: true });
  await mutateAccounts(() => accounts);
  await runWithWorkspace('sales-ws', () => initializeEncryption('the password of sales'));
});
afterAll(() => restore());

async function request(person: string | undefined, address: string, body?: unknown) {
  const user = accounts.users.find(({ id }) => id === person);
  return new NextRequest(`http://${HOST}${address}?workspace=sales-ws`, {
    method: body ? 'POST' : 'GET',
    headers: { host: HOST, 'content-type': 'application/json', ...(user && { cookie: `flujo-session=${(await createAccountSession(user)).token}` }) },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
}

it('tells a member who can unlock the keys, and not the people who can', async () => {
  const seenBy = async (person: string) => (await status(await request(person, '/api/encryption/secure'))).json();
  expect(await seenBy(ids.ben)).toMatchObject({ locked: true, unlockedBy: ['admin', 'anna'] });
  expect(await seenBy(ids.anna)).not.toHaveProperty('unlockedBy');
});

it('lets a person who signed in read the chats, and nothing use the keys', async () => {
  const list = await listChats(await request(ids.ben, '/v1/chat/conversations/list'));
  expect(list.status).toBe(200);
  const answer = await ask(await request(ids.ben, '/v1/chat/completions', { model: 'flow-x', messages: [] }));
  expect(answer.status).toBe(423);
});

it.each([
  ['/api/flow', listAgents], ['/api/model', listModels], ['/api/needs-you', whatNeedsMe], ['/api/projects', listProjects],
  ['/api/tickets', listTickets], ['/v1/meetings', listMeetings],
])('shows what stands beside the chats meanwhile: %s', async (address, read) => {
  expect((await read(await request(ids.ben, address))).status).toBe(200);
  expect((await read(await request(undefined, address))).status).not.toBe(200);
});

it('stays closed where nobody signs in', async () => {
  await mutateAccounts((current) => ({ ...current!, enabled: false }));
  expect((await listChats(await request(undefined, '/v1/chat/conversations/list'))).status).toBe(423);
  expect(await (await status(await request(undefined, '/api/encryption/secure'))).json()).not.toHaveProperty('unlockedBy');
});
