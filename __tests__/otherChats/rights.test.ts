/** @jest-environment node */
jest.mock('@/backend/services/workspace/layoutReadiness', () => ({
  waitForWorkspaceLayoutReady: async () => undefined,
  getWorkspaceLayoutStatus: () => 'ready',
}));

import { promises as fs } from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { NextRequest } from 'next/server';
import { DELETE } from '@/app/api/chat-imports/[importId]/route';
import { GET, POST } from '@/app/api/chat-imports/route';
import { DELETE as closeLine, GET as look, POST as bring } from '@/app/api/chat-imports/here/route';
import { hashPassword } from '@/backend/services/accounts/passwords';
import { createAccountSession } from '@/backend/services/accounts/sessions';
import { mutateAccounts } from '@/backend/services/accounts/store';
import { BACKUP_INFO, CHATS } from '@/backend/services/backups/layout';
import { startBringingIn, stopBringingIn } from '@/backend/services/otherChats';
import { newUploadPath } from '@/backend/services/uploads';
import { isAtWork, type BringingIn } from '@/shared/types/broughtChats';
import { runWithWorkspace } from '@/utils/workspace';
import type { AccountUser } from '@/shared/types/accounts';
import { TEST_LOG_N, useTemporaryDataDir } from '../accounts/helpers';
import { waitUntil } from '../helpers/waitFor';
import { ofClaude } from './exports';

jest.setTimeout(60_000);

const HOST = 'localhost:4200';
const now = Date.now();
let passwordHash = '';
const person = (name: string, change: Partial<AccountUser> = {}): AccountUser => ({
  id: `u_${name.padEnd(20, '0')}`, name, displayName: name, passwordHash, role: 'member', hostAccess: false, disabled: false,
  generation: 1, createdAt: now - 1000, ...change,
});
let [admin, anna, ben, cleo, dana]: AccountUser[] = [];

let restore: () => Promise<void>;
let dir: string;
const before = { ...process.env };
const cookies = new Map<AccountUser, string>();

beforeAll(async () => {
  ({ dir, restore } = await useTemporaryDataDir());
  passwordHash = await hashPassword('a long enough test passphrase', TEST_LOG_N);
  [admin, anna, ben] = [person('admin', { role: 'admin' }), person('anna'), person('ben')];
  [cleo, dana] = [person('cleo', { hostAccess: true }), person('dana', { hostAccess: true })];
  const chats = path.join(dir, 'home', '.claude', 'projects', 'shop');
  await fs.mkdir(chats, { recursive: true });
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: path.join(dir, 'home', '.claude'), CODEX_HOME: path.join(dir, 'home', '.codex') });
  await fs.writeFile(path.join(chats, 's.jsonl'), `${JSON.stringify({ uuid: '1', parentUuid: null, type: 'user', message: { role: 'user', content: 'Secret of the admin' } })}\n`);
  for (const name of ['default-workspace', 'team-ws']) await fs.mkdir(path.join(dir, 'workspaces', name), { recursive: true });
  await mutateAccounts(() => ({
    schemaVersion: 1, enabled: true, revision: 0, users: [admin, anna, ben, cleo, dana], apiTokens: [],
    teams: [{ id: 't_team0000000000000000', name: 'team', createdAt: now, generation: 1,
      members: [anna, ben, cleo, dana].map(({ id }) => ({ userId: id, role: 'member', state: 'member' })) }],
    workspaces: {
      'default-workspace': { ownerType: 'user', ownerId: admin.id, assignedAt: now },
      'team-ws': { ownerType: 'team', ownerId: 't_team0000000000000000', assignedAt: now },
    },
  }) as never);
  for (const one of [admin, anna, ben, cleo, dana]) cookies.set(one, `flujo-session=${(await createAccountSession(one)).token}`);
});
afterAll(async () => {
  await runWithWorkspace('team-ws', stopBringingIn);
  for (const name of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME']) if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name];
  await restore();
});

const request = (who: AccountUser, method: string, route: string, body?: unknown) => new NextRequest(`http://${HOST}${route}`, {
  method, headers: { host: HOST, origin: `http://${HOST}`, cookie: cookies.get(who)!, 'x-flujo-workspace': who === admin ? 'default-workspace' : 'team-ws' },
  ...(body ? { body: JSON.stringify(body) } : {}),
});
const call = (route: unknown, asked: NextRequest, params?: object) =>
  (route as (request: NextRequest, context: object) => Promise<Response>)(asked, { params: Promise.resolve(params ?? {}) });

const importsOf = async (who: AccountUser): Promise<BringingIn[]> => (await (await call(GET, request(who, 'GET', '/api/chat-imports'))).json()).imports;

async function fileOf(who: AccountUser, content: string | Buffer = JSON.stringify([ofClaude()])): Promise<BringingIn> {
  const uploadId = crypto.randomUUID();
  await runWithWorkspace('team-ws', async () => fs.writeFile(await newUploadPath(uploadId), content));
  const response = await call(POST, request(who, 'POST', '/api/chat-imports', { uploadId, fileName: 'conversations.json' }));
  expect(response.status).toBe(202);
  return (await response.json()).import;
}

it('shows the chats of the account FLUJO runs under only to those who may see its folders', async () => {
  const seen = await (await call(look, request(admin, 'GET', '/api/chat-imports/here'))).json();
  expect(seen.chats).toEqual([expect.objectContaining({ title: 'Secret of the admin' })]);
  for (const refused of [
    await call(look, request(anna, 'GET', '/api/chat-imports/here')),
    await call(look, request(anna, 'GET', '/api/chat-imports/here?apps=1')),
    await call(bring, request(anna, 'POST', '/api/chat-imports/here', { chats: [{ id: seen.chats[0].id }] })),
  ]) {
    expect(refused.status).toBe(403);
    expect(JSON.stringify(await refused.json())).not.toContain('Secret');
  }
});

it('closes the line on the start page for the one person who closed it, and keeps the list for them', async () => {
  const appsFor = async (who: AccountUser) => (await (await call(look, request(who, 'GET', '/api/chat-imports/here?apps=1'))).json()).apps;
  expect(await appsFor(cleo)).toEqual(['claude-code']);
  expect((await call(closeLine, request(cleo, 'DELETE', '/api/chat-imports/here'))).status).toBe(204);
  expect(await appsFor(cleo)).toEqual([]);
  expect(await appsFor(dana)).toEqual(['claude-code']);
  expect((await (await call(look, request(cleo, 'GET', '/api/chat-imports/here'))).json()).chats).toHaveLength(1);
});

it('asks again who may see the folders when the work is done', async () => {
  const started = await runWithWorkspace('team-ws', () => jest.requireActual<typeof import('@/backend/services/accounts/context')>('@/backend/services/accounts/context')
    .runWithAccountPrincipal({ kind: 'session', userId: anna.id } as never, () => startBringingIn({ chats: [{ id: 'claude-code:s', title: 'Mine?' }] })));
  await waitUntil(async () => (await importsOf(anna)).some(job => job.id === started.id && !isAtWork(job)));
  expect((await importsOf(anna)).find(({ id }) => id === started.id)).toMatchObject({ came: [], notRead: [{ title: 'Mine?', reason: 'not-allowed' }] });
});

it('lets everybody bring in a file, and shows and stops only the own work', async () => {
  const { id } = await fileOf(anna);
  await waitUntil(async () => (await importsOf(anna)).some(job => job.id === id && !isAtWork(job)));
  expect((await importsOf(anna)).find(job => job.id === id)).toMatchObject({ came: [{ title: 'Tea' }] });
  expect(await importsOf(ben)).toEqual([]);
  expect((await call(DELETE, request(ben, 'DELETE', `/api/chat-imports/${id}`), { importId: id })).status).toBe(204);
  expect((await importsOf(anna)).map(job => job.id)).toContain(id);
  await call(DELETE, request(anna, 'DELETE', `/api/chat-imports/${id}`), { importId: id });
  expect((await importsOf(anna)).map(job => job.id)).not.toContain(id);
});

it('says who can bring back a backup, and offers it only to them', async () => {
  const zip = new JSZip().file(BACKUP_INFO, '{}').file(`${CHATS}one.json`, '{}');
  const { id } = await fileOf(anna, await zip.generateAsync({ type: 'nodebuffer' }));
  await waitUntil(async () => (await importsOf(anna)).some(job => job.id === id && !isAtWork(job)));
  expect((await importsOf(anna)).find(job => job.id === id)).toMatchObject({ state: 'failed', problem: 'backup-not-allowed', notRead: [] });
  const mayBringBackBackups = async (who: AccountUser) => (await (await call(GET, request(who, 'GET', '/api/chat-imports'))).json()).mayBringBackBackups;
  expect(await mayBringBackBackups(anna)).toBe(false);
  expect(await mayBringBackBackups(admin)).toBe(true);
});
