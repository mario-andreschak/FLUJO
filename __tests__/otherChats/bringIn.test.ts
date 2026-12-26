/** @jest-environment node */
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { knownConversationSummaries } from '@/backend/execution/flow/conversationIndex';
import { readChatList } from '@/backend/execution/flow/conversationList';
import { deleteConversations } from '@/backend/execution/flow/deleteConversations';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { shownMessages } from '@/backend/execution/flow/shownMessages';
import { getChatProject, loadProjectState } from '@/backend/services/projects/projectStore';
import { setupOfChat } from '@/backend/execution/flow/chatSetup/setupOfChat';
import { openResumableZip } from '@/backend/services/backups/resumableZip';
import { writeBackup } from '@/backend/services/backups/writeBackup';
import { modelService } from '@/backend/services/model';
import { listBringingIn, resumeBringingIn, startBringingIn, stopBringingIn, type ChatsFrom } from '@/backend/services/otherChats';
import { appsWithChats, otherChatsHere } from '@/backend/services/otherChats/here';
import { newUploadPath } from '@/backend/services/uploads';
import { isUnread } from '@/shared/types/chatPage';
import { isAtWork, type BringingIn, type OtherChats } from '@/shared/types/broughtChats';
import { addAndSave, keepLogsNextToChats, newChat, restartFlujo, says } from '../helpers/chatOnDisk';
import { waitUntil } from '../helpers/waitFor';
import { ofChatGpt, ofClaude } from './exports';

jest.setTimeout(60_000);

const samples = path.join(__dirname, 'samples');
const before = { ...process.env };
let home: string;
let claude: string;
let shop: string;

beforeEach(async () => {
  keepLogsNextToChats();
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'person-'));
  shop = path.join(home, 'shop');
  claude = path.join(home, '.claude', 'projects', 'shop');
  await Promise.all([fs.mkdir(shop), fs.mkdir(claude, { recursive: true })]);
  Object.assign(process.env, { HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude'), CODEX_HOME: path.join(home, '.codex') });
});
afterEach(async () => {
  await stopBringingIn();
  for (const name of ['HOME', 'USERPROFILE', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME']) {
    if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name];
  }
  await fs.rm(home, { recursive: true, force: true });
});

const TIME = Date.parse('2025-06-01T10:00:00.000Z');
function talk(session: string, words: readonly string[], cwd = shop) {
  return words.map((text, index) => JSON.stringify({
    uuid: `${session}-${index}`, parentUuid: index ? `${session}-${index - 1}` : null, sessionId: session, cwd, version: '2.1.0',
    timestamp: new Date(TIME + index * 1000).toISOString(), type: index % 2 ? 'assistant' : 'user',
    message: index % 2 ? { id: `m${index}`, role: 'assistant', model: 'claude-opus-5', content: [{ type: 'text', text }] } : { role: 'user', content: text },
  })).join('\n') + '\n';
}
const writeTalk = (session: string, words: readonly string[], cwd?: string) => fs.writeFile(path.join(claude, `${session}.jsonl`), talk(session, words, cwd));

const jobNow = async (id: string): Promise<BringingIn> => (await listBringingIn()).find(one => one.id === id)!;
async function finished(id: string): Promise<BringingIn> {
  await waitUntil(async () => !isAtWork(await jobNow(id)));
  return jobNow(id);
}
const bring = async (from: ChatsFrom) => finished((await startBringingIn(from)).id);

async function allHere(): Promise<OtherChats> {
  await waitUntil(async () => !(await otherChatsHere()).isReading);
  return otherChatsHere();
}

async function bringAllHere(): Promise<BringingIn> {
  const { chats } = await allHere();
  return bring({ chats: chats.map(({ id, title }) => ({ id, title })) });
}

const textsOf = async (chat: string) => shownMessages((await loadConversationState(chat))!).map(({ content }) => content);

it('brings in recorded chats of Claude Code and Codex with their helpers, files, steps and summaries', async () => {
  const [claudeSample, codexSample] = (await fs.readdir(samples)).sort();
  await fs.cp(path.join(samples, claudeSample), path.join(home, '.claude', 'projects'), { recursive: true });
  await fs.cp(path.join(samples, codexSample), path.join(home, '.codex'), { recursive: true });
  expect((await appsWithChats()).sort()).toEqual(['claude-code', 'codex']);

  const job = await bringAllHere();
  expect(job).toMatchObject({ state: 'finished', notRead: [], alreadyHere: 0, damaged: 0 });
  expect(job.came).toHaveLength(2);

  const summaries = await knownConversationSummaries();
  const { rows } = await readChatList({}, { limit: 10 }, true);
  for (const { chat } of job.came) {
    const row = rows.find(({ id }) => id === chat)!;
    expect(row.broughtIn).toMatchObject({ goneFolder: expect.stringContaining('/home/somebody') });
    expect(isUnread(row)).toBe(false);
    const state = (await loadConversationState(chat))!;
    const shown = shownMessages(state);
    expect(shown.filter(({ content }) => String(content).startsWith('[FLUJO conversation summary]'))).toHaveLength(1);
    expect(shown.flatMap(({ media = [] }) => media)).toEqual(expect.arrayContaining([expect.objectContaining({ mimeType: 'image/png' })]));
    const asked = shown.flatMap(message => message.role === 'assistant' ? message.tool_calls ?? [] : []);
    const answered = new Set(shown.flatMap(message => message.role === 'tool' ? [message.tool_call_id] : []));
    expect(asked.filter(({ id }) => !answered.has(id))).toEqual([]);
    const summary = summaries.find(({ id }) => id === chat)!;
    expect(summary).toMatchObject({ title: expect.stringContaining('Read the notes'), source: 'chat' });
    expect(summary.status).toBeUndefined();
    expect(summary.updatedAt).toBeLessThan(Date.now() - 1000);
    expect(summary.broughtIn).toMatchObject({ goneFolder: expect.stringContaining('/home/somebody') });
    const helpers = summaries.filter(({ parentConversationId }) => parentConversationId === chat);
    expect(helpers).toHaveLength(1);
    expect(await textsOf(helpers[0].id)).toEqual(['HELPER: what is in the shop?', 'The shop has tea and cups.']);
  }
});

it('brings the same chat once, adds what is new, and leaves alone what went on here', async () => {
  await writeTalk('s1', ['Hello', 'Hi']);
  const [{ chat, title }] = (await bringAllHere()).came;
  expect(title).toBe('Hello');
  const state = (await loadConversationState(chat))!;
  expect(state).toMatchObject({ createdAt: TIME, updatedAt: TIME + 1000, lastUserMessageAt: TIME });
  expect(await getChatProject(chat)).toMatchObject({ path: shop });
  expect((await loadProjectState()).activeProject).toBeUndefined();

  expect(await bringAllHere()).toMatchObject({ came: [], alreadyHere: 1 });
  expect(await listBringingIn()).toHaveLength(1);

  await writeTalk('s1', ['Hello', 'Hi', 'More', 'Sure']);
  expect((await otherChatsHere()).chats).toEqual([expect.objectContaining({ here: { chat, grown: true } })]);
  expect((await bringAllHere()).came).toEqual([{ chat, title, isNew: false }]);
  expect(await textsOf(chat)).toEqual(['Hello', 'Hi', 'More', 'Sure']);
  await restartFlujo(chat);
  expect(await textsOf(chat)).toEqual(['Hello', 'Hi', 'More', 'Sure']);

  await addAndSave((await loadConversationState(chat))!, [says('here', 'Said in FLUJO')]);
  await writeTalk('s1', ['Hello', 'Hi', 'More', 'Sure', 'And over there', 'Yes']);
  const [second] = (await bringAllHere()).came;
  expect(second).toMatchObject({ isNew: true });
  expect(second.chat).not.toBe(chat);
  expect(await textsOf(chat)).toEqual(['Hello', 'Hi', 'More', 'Sure', 'Said in FLUJO']);
  expect(await textsOf(second.chat)).toHaveLength(6);
});

it('ends a step that was still open, at its own time, and goes on when it has ended over there', async () => {
  const line = (index: number, type: 'user' | 'assistant', content: unknown) => `${JSON.stringify({
    uuid: `o${index}`, parentUuid: index ? `o${index - 1}` : null, sessionId: 'open', cwd: shop, version: '2.1.0', type,
    timestamp: new Date(TIME + index * 1000).toISOString(), message: { role: type, content, ...(type === 'assistant' ? { id: `m${index}`, model: 'claude-opus-5' } : {}) },
  })}\n`;
  const file = path.join(claude, 'open.jsonl');
  await fs.writeFile(file, line(0, 'user', 'Look') + line(1, 'assistant', [{ type: 'tool_use', id: 'look', name: 'Bash', input: {} }]));
  const [{ chat }] = (await bringAllHere()).came;
  await restartFlujo(chat);
  const state = (await loadConversationState(chat))!;
  expect(state.recovery).toBeUndefined();
  expect(shownMessages(state).map(({ role, timestamp }) => [role, timestamp])).toEqual([['user', TIME], ['assistant', TIME + 1000], ['tool', TIME + 1000]]);

  await fs.appendFile(file, line(2, 'user', [{ type: 'tool_result', tool_use_id: 'look', content: 'Tea' }]) + line(3, 'assistant', [{ type: 'text', text: 'There is tea.' }]));
  expect((await bringAllHere()).came).toEqual([{ chat, title: 'Look', isNew: false }]);
  await restartFlujo(chat);
  expect(shownMessages((await loadConversationState(chat))!).map(({ role }) => role)).toEqual(['user', 'assistant', 'tool', 'assistant']);
});

it('never touches the files of the other app, also when the copy is deleted, and can bring it again', async () => {
  await writeTalk('s2', ['Hello', 'Hi']);
  const file = path.join(claude, 's2.jsonl');
  const was = await fs.readFile(file);
  const [{ chat }] = (await bringAllHere()).came;
  await deleteConversations([chat], 'never', 'helpers-too');
  expect(await fs.readFile(file)).toEqual(was);
  expect((await otherChatsHere()).chats[0].here).toBeUndefined();
  const [again] = (await bringAllHere()).came;
  expect(again.chat).not.toBe(chat);
  expect(await textsOf(again.chat)).toEqual(['Hello', 'Hi']);
});

it('goes on after a restart without half a chat or a chat twice', async () => {
  const words = Array.from({ length: 3_000 }, (_, index) => `Word ${index}`);
  for (const session of ['a', 'b', 'c']) await writeTalk(session, words);
  await otherChatsHere();
  const { id } = await startBringingIn({ chats: ['a', 'b', 'c'].map(session => ({ id: `claude-code:${session}`, title: session })) });
  await waitUntil(async () => (await jobNow(id)).progress > 0);
  await stopBringingIn();
  expect((await jobNow(id)).came.length).toBeLessThan(3);
  await restartFlujo();
  await resumeBringingIn();
  const job = await finished(id);
  expect(job.came).toHaveLength(3);
  for (const { chat } of job.came) expect(await textsOf(chat)).toEqual(words);
});

it('waits while the disk is full, says so, and goes on by itself', async () => {
  await writeTalk('full', ['Hello', 'Hi']);
  await otherChatsHere();
  const open = fs.open.bind(fs);
  const refuse = async () => { throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }); };
  const disk = jest.spyOn(fs, 'open').mockImplementation(async (file, flags, mode) => {
    const handle = await open(file, flags, mode);
    if (String(file).includes('conversation-messages')) Object.assign(handle, { write: refuse, writev: refuse, writeFile: refuse, appendFile: refuse });
    return handle;
  });
  const { id } = await startBringingIn({ chats: [{ id: 'claude-code:full', title: 'Hello' }] });
  await waitUntil(async () => (await jobNow(id)).state === 'disk-full');
  expect((await jobNow(id)).came).toEqual([]);
  disk.mockRestore();
  const job = await finished(id);
  expect(job).toMatchObject({ state: 'finished', notRead: [] });
  expect(await textsOf(job.came[0].chat)).toEqual(['Hello', 'Hi']);
});

it('names what it cannot read, and brings the others', async () => {
  await writeTalk('good', ['Hello', 'Hi']);
  await fs.writeFile(path.join(claude, 'strange.jsonl'), '{"kind":"turn","version":"9.0.0"}\n');
  expect((await allHere()).unreadable).toEqual([{ app: 'claude-code', version: '9.0.0', count: 1 }]);
  const job = await bring({ chats: [{ id: 'claude-code:good', title: 'Hello' }, { id: 'claude-code:../../etc/passwd', title: 'By hand' }] });
  expect(job.came).toHaveLength(1);
  expect(job.notRead).toEqual([{ title: 'By hand', reason: 'gone' }]);
});

async function upload(content: string | Buffer) {
  const uploadId = randomUUID();
  await fs.writeFile(await newUploadPath(uploadId), content);
  return { uploadId, fileName: 'conversations.json' };
}

it('brings in the chats of a file, and says when there are none', async () => {
  const job = await bring(await upload(JSON.stringify([ofChatGpt(), ofClaude(), { new: 'kind' }])));
  expect(job).toMatchObject({ state: 'finished', came: [{ title: 'A page for the shop', isNew: true }, { title: 'Tea', isNew: true }], notRead: [{ reason: 'format' }] });
  expect(await bring(await upload(JSON.stringify([ofClaude()])))).toMatchObject({ came: [], alreadyHere: 1 });
  expect(await bring(await upload('PK no zip'))).toMatchObject({ state: 'failed' });
});

it('gives the next answer to an AI of the same maker', async () => {
  const model = { ApiKey: 'x', baseUrl: 'http://localhost:1' };
  await modelService.addModel({ ...model, id: 'other', name: 'other', provider: 'openrouter' });
  await modelService.addModel({ ...model, id: 'opus', name: 'opus', provider: 'anthropic' });
  await writeTalk('s4', ['Hello', 'Hi']);
  const [{ chat }] = (await bringAllHere()).came;
  expect(await setupOfChat(chat, (await loadConversationState(chat))!)).toMatchObject({ answerer: { kind: 'ai', id: 'opus' } });
});

it('brings in the chats of a backup of FLUJO that are not here, and leaves the others as they are', async () => {
  for (const id of ['kept', 'lost']) await addAndSave(newChat(id), [says(`${id}-1`, `First of ${id}`)]);
  const file = path.join(home, 'backup.zip');
  const target = await openResumableZip(file, path.join(home, 'journal'));
  await writeBackup({ zip: target.zip, selections: ['chatHistory'] });
  await target.save();
  await target.close();
  await deleteConversations(['lost'], 'never', 'helpers-too');
  await addAndSave((await loadConversationState('kept'))!, [says('kept-2', 'Newer than the backup')]);

  const job = await bring(await upload(await fs.readFile(file)));
  expect(job).toMatchObject({ state: 'finished', came: [{ chat: 'lost', isNew: true }], notRead: [] });
  expect(await textsOf('lost')).toEqual(['First of lost']);
  expect(await textsOf('kept')).toEqual(['First of kept', 'Newer than the backup']);
});
