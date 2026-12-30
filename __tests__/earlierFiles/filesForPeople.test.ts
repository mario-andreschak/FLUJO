/** @jest-environment node */
/** The files a chat changed, where several people use one FLUJO: whoever may use the computer sees all, the others the project. */
jest.mock('@/backend/services/mcp/isolation', () => ({
  ...jest.requireActual('@/backend/services/mcp/isolation'),
  assertMcpIsolationDispatch: jest.fn(async () => undefined),
}));

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { GET as ofFlujo, PATCH as changeInFlujo } from '@/app/api/snapshots/route';
import { GET as contentOf } from '@/app/v1/chat/conversations/[conversationId]/files/content/route';
import { GET as filesOf, POST as bringBack } from '@/app/v1/chat/conversations/[conversationId]/files/route';
import { GET as preview, POST as goBack } from '@/app/v1/chat/conversations/[conversationId]/revert/route';
import { flushConversationLog } from '@/backend/execution/flow/conversationLog';
import { copyConversation } from '@/backend/execution/flow/copyConversation';
import { shownMessages } from '@/backend/execution/flow/shownMessages';
import { openAppForEverybody } from '@/backend/services/accounts/appsForEverybody';
import { createAccountSession } from '@/backend/services/accounts/sessions';
import { mutateAccounts, resetAccountsStoreCache } from '@/backend/services/accounts/store';
import { SHIPPED_MCP_SERVERS } from '@/backend/services/mcp/shippedServers';
import { runWithAccountPrincipal } from '@/backend/services/accounts/context';
import type { BroughtBackFiles, FileChanges } from '@/shared/types/earlierFiles';
import { getDataDir } from '@/utils/paths';
import { accountsFixture, ids, NOW, people } from '../accounts/fixtures';
import { chatInFolder, startApps, type ChatInFolder } from '../helpers/chatInFolder';
import { keepLogsNextToChats } from '../helpers/chatOnDisk';

startApps();
beforeAll(keepLogsNextToChats);

type Person = 'anna' | 'ben';
let chat: ChatInFolder;
let cookies: Record<Person, string>;
let count = 0;
const outside = () => path.join(path.dirname(chat.folder), 'Privat.txt');
const read = (file: string) => fs.readFile(file, 'utf8');

async function signInIsOn() {
  const list = await mutateAccounts(() => accountsFixture({
    workspaces: { 'default-workspace': { ownerType: 'team', ownerId: ids.sales, assignedAt: NOW - 100 } },
  }));
  const cookieOf = async (id: string) => `flujo-session=${(await createAccountSession(list.users.find(user => user.id === id)!)).token}`;
  cookies = { anna: await cookieOf(ids.anna), ben: await cookieOf(ids.ben) };
}

beforeEach(async () => {
  chat = await chatInFolder(`files-for-people-${count += 1}`);
  await chat.write('Notiz.txt', 'alt\n');
  await fs.writeFile(outside(), 'privat alt\n');
  await chat.calls('filesystem', 'write_file', { path: 'Notiz.txt', content: 'neu\n', overwrite: true });
  await chat.calls('filesystem', 'write_file', { path: outside(), content: 'privat neu\n', overwrite: true });
});
afterEach(async () => {
  await fs.rm(path.join(getDataDir(), 'accounts'), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await fs.rm(path.join(getDataDir(), 'workspaces', '.sign-in.json'), { force: true });
  resetAccountsStoreCache();
  await fs.rm(path.dirname(chat.folder), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const ofChat = (route: string) => `/v1/chat/conversations/${chat.id}${route}`;
const params = () => ({ params: Promise.resolve({ conversationId: chat.id }) });
const asks = (person: Person | undefined, route: string, query: Record<string, string> = {}, method = 'GET', body?: unknown) =>
  new NextRequest(`http://localhost:4200${route}?${new URLSearchParams(query)}`, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { host: 'localhost:4200', 'x-flujo-owner-action': '1', 'sec-fetch-site': 'same-origin', ...(person ? { cookie: cookies[person] } : {}) },
  });
const list = async (person?: Person) => await (await filesOf(asks(person, ofChat('/files')), params())).json() as FileChanges;
const steps = (person: Person | undefined, file: string) => filesOf(asks(person, ofChat('/files'), { path: file }), params());
const content = (person: Person | undefined, file: string) => contentOf(asks(person, ofChat('/files/content'), { path: file }), params());
const back = async (person: Person | undefined, body: unknown) => await (await bringBack(asks(person, ofChat('/files'), {}, 'POST', body), params())).json() as BroughtBackFiles;
const nameAndReach = ({ files }: FileChanges) => files.map(({ shown, isOutOfReach, added, canComeBack }) => [path.basename(shown), isOutOfReach, added, canComeBack]);

it.each<[string, Person | undefined, boolean]>([
  ['in a FLUJO without sign-in', undefined, false],
  ['for somebody who may use the computer', 'ben', true],
])('shows and brings back every file %s', async (_where, person, isOn) => {
  if (isOn) await signInIsOn();
  expect(nameAndReach(await list(person))).toEqual([['Privat.txt', undefined, 1, true], ['Notiz.txt', undefined, 1, true]]);
  expect((await steps(person, outside())).status).toBe(200);
  expect(await (await content(person, outside())).text()).toBe('privat neu\n');
  expect((await back(person, { paths: [outside()] })).files).toEqual([expect.objectContaining({ outcome: 'back' })]);
  expect(await read(outside())).toBe('privat alt\n');
});

it('keeps to the project for somebody who may not use the computer', async () => {
  await signInIsOn();
  expect(nameAndReach(await list('anna'))).toEqual([['Privat.txt', true, undefined, false], ['Notiz.txt', undefined, 1, true]]);
  for (const answer of [await steps('anna', outside()), await content('anna', outside())]) {
    expect(answer.status).toBe(403);
    const said = await answer.text();
    expect(said).toContain('HOST_ACCESS_REQUIRED');
    expect(said).not.toContain('privat');
  }
  expect((await steps('anna', chat.at('Notiz.txt'))).status).toBe(200);
  expect(await (await content('anna', chat.at('Notiz.txt'))).text()).toBe('neu\n');
  const { files } = await back('anna', { paths: [chat.at('Notiz.txt'), outside()] });
  expect(files.map(({ path: file, outcome }) => [path.basename(file), outcome])).toEqual([['Notiz.txt', 'back'], ['Privat.txt', 'outOfReach']]);
  expect(await read(chat.at('Notiz.txt'))).toBe('alt\n');
  expect(await read(outside())).toBe('privat neu\n');
});

it('leaves what lies outside as it is when the chat goes back with its files', async () => {
  await signInIsOn();
  const messageId = `${chat.id}-request`;
  const { status } = chat.state;
  chat.state.status = 'completed';
  const look = await preview(asks('anna', ofChat('/revert'), { messageId }), params());
  const { files, isElsewhere, previewId } = await look.json();
  expect(files.map(({ shown }: { shown: string }) => shown)).toEqual(['Notiz.txt']);
  expect(isElsewhere).toBe(true);
  expect((await preview(asks('anna', ofChat('/revert'), { messageId, path: outside() }), params())).status).toBe(403);
  const done = await goBack(asks('anna', ofChat('/revert'), {}, 'POST', { messageId, previewId, mode: 'files-only' }), params());
  expect(done.status).toBe(200);
  expect(await read(chat.at('Notiz.txt'))).toBe('alt\n');
  expect(await read(outside())).toBe('privat neu\n');
  chat.state.status = status;
});

it('leaves it as it is also when another version of the chat changed it', async () => {
  await signInIsOn();
  await flushConversationLog(chat.id);
  const [question, answer] = shownMessages(chat.state);
  const corrected = `${chat.id}-corrected`;
  await copyConversation(chat.state, [question], { id: corrected, corrects: answer.id });
  const ofVersion = (route: string, query?: Record<string, string>, body?: unknown) =>
    asks('anna', `/v1/chat/conversations/${corrected}${route}`, query, body ? 'POST' : 'GET', body);
  const version = () => ({ params: Promise.resolve({ conversationId: corrected }) });
  expect(nameAndReach(await (await filesOf(ofVersion('/files'), version())).json())).toEqual([['Privat.txt', true, undefined, false], ['Notiz.txt', undefined, 1, true]]);
  const { files } = await (await bringBack(ofVersion('/files', {}, { paths: [outside()] }), version())).json() as BroughtBackFiles;
  expect(files).toEqual([expect.objectContaining({ outcome: 'outOfReach' })]);
  const { previewId } = await (await preview(ofVersion('/revert', { messageId: question.id }), version())).json();
  expect((await goBack(ofVersion('/revert', {}, { messageId: question.id, previewId, mode: 'files-only' }), version())).status).toBe(200);
  expect(await read(chat.at('Notiz.txt'))).toBe('alt\n');
  expect(await read(outside())).toBe('privat neu\n');
});

it('asks the same for files that were changed without a chat', async () => {
  await chat.answers('filesystem', 'write_file', { path: outside(), content: 'ohne Chat\n', overwrite: true });
  await signInIsOn();
  const apart = async (person: Person) => (await (await ofFlujo(asks(person, '/api/snapshots', { apart: '' }))).json() as FileChanges).files;
  const change = async (person: Person) => (await (await changeInFlujo(asks(person, '/api/snapshots', {}, 'PATCH', { bringBack: [outside()] }))).json() as BroughtBackFiles).files;
  expect(await apart('anna')).toEqual([expect.objectContaining({ isOutOfReach: true, canComeBack: false })]);
  expect(await change('anna')).toEqual([expect.objectContaining({ outcome: 'outOfReach' })]);
  expect(await read(outside())).toBe('ohne Chat\n');
  expect(await apart('ben')).toEqual([expect.not.objectContaining({ isOutOfReach: true })]);
  expect(await change('ben')).toEqual([expect.objectContaining({ outcome: 'back' })]);
  expect(await read(outside())).toBe('privat neu\n');
});

it('goes everywhere for everybody once an admin opened the file app for all', async () => {
  await signInIsOn();
  const fileApp = SHIPPED_MCP_SERVERS.find(({ defaultName }) => defaultName === 'filesystem')!;
  await runWithAccountPrincipal(people.admin, () => openAppForEverybody(fileApp.packageId, true));
  expect(await (await content('anna', outside())).text()).toBe('privat neu\n');
});
