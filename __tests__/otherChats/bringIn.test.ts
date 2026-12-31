/** @jest-environment node */
jest.mock('@/backend/services/workspace/layoutReadiness', () => ({
  waitForWorkspaceLayoutReady: async () => undefined,
  getWorkspaceLayoutStatus: () => 'ready',
}));

import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { v5 as uuidv5 } from 'uuid';
import { NextRequest } from 'next/server';
import { POST as fork } from '@/app/v1/chat/conversations/[conversationId]/fork/route';
import { GET as previewGoingBack, POST as goBack } from '@/app/v1/chat/conversations/[conversationId]/revert/route';
import { withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { bringIn, foldersOfChats } from '@/backend/services/otherChats/bringIn';
import { readClaudeCodeChat } from '@/backend/services/otherChats/claudeCode';
import { knownConversationSummaries } from '@/backend/execution/flow/conversationIndex';
import { readChatList } from '@/backend/execution/flow/conversationList';
import { deleteConversations } from '@/backend/execution/flow/deleteConversations';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { loadConversationFileMetadata } from '@/backend/execution/flow/conversationFiles';
import { shownMessages } from '@/backend/execution/flow/shownMessages';
import { getChatProject, loadProjectState } from '@/backend/services/projects/projectStore';
import { setupOfChat } from '@/backend/execution/flow/chatSetup/setupOfChat';
import { openResumableZip } from '@/backend/services/backups/resumableZip';
import { writeBackup } from '@/backend/services/backups/writeBackup';
import { modelService } from '@/backend/services/model';
import { endBringingIn, listBringingIn, resumeBringingIn, startBringingIn, stopBringingIn, type ChatsFrom } from '@/backend/services/otherChats';
import { appsWithChats, otherChatsHere } from '@/backend/services/otherChats/here';
import { newUploadPath } from '@/backend/services/uploads';
import { isUnread } from '@/shared/types/chatPage';
import { isAtWork, type BringingIn, type OtherChats } from '@/shared/types/broughtChats';
import { getDataDir } from '@/utils/paths';
import { getWorkspacesDir } from '@/utils/workspace';
import { addAndSave, keepLogsNextToChats, messageFiles, newChat, restartFlujo, says } from '../helpers/chatOnDisk';
import { waitUntil } from '../helpers/waitFor';
import { ofChatGpt, ofClaude } from './exports';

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
  await fs.rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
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
  const unused = { ...ofClaude(), uuid: 'unused', name: '', chat_messages: [] };
  const hidden = { conversation_id: 'hidden', title: 'New chat', current_node: 's', mapping: { s: ofChatGpt().mapping.s } };
  const job = await bring(await upload(JSON.stringify([ofChatGpt(), unused, ofClaude(), hidden, { new: 'kind' }])));
  expect(job).toMatchObject({ state: 'finished', came: [{ title: 'A page for the shop', isNew: true }, { title: 'Tea', isNew: true }], notRead: [{ reason: 'format' }] });
  expect(await bring(await upload(JSON.stringify([ofClaude()])))).toMatchObject({ came: [], alreadyHere: 1 });
  for (const nothing of ['PK no zip', '[]', 'Dear diary', JSON.stringify([{ new: 'kind' }, { new: 'kind' }]), JSON.stringify([unused])]) {
    expect(await bring(await upload(nothing))).toMatchObject({ state: 'failed', problem: 'no-chats', came: [], notRead: [] });
  }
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

const line = (session: string, index: number, type: 'user' | 'assistant', content: unknown, more: object = {}, message = `m${index}`) => `${JSON.stringify({
  uuid: `${session}-${index}`, parentUuid: index ? `${session}-${index - 1}` : null, sessionId: session, cwd: shop, version: '2.1.0', type,
  timestamp: new Date(TIME + index * 1000).toISOString(),
  message: { role: type, content, ...(type === 'assistant' ? { id: message, model: 'claude-opus-5' } : {}) }, ...more,
})}\n`;
const text = (words: string) => [{ type: 'text', text: words }];
const fileOf = (session: string) => path.join(claude, `${session}.jsonl`);
const contextOf = async (chat: string) => (await loadConversationState(chat))!.messages.map(({ content }) => content);

it('leaves out a file without content, and the chat still comes', async () => {
  await fs.writeFile(fileOf('files'), [
    line('files', 0, 'user', 'See @empty.txt'),
    `${JSON.stringify({ uuid: 'files-1', parentUuid: 'files-0', type: 'attachment', attachment: { type: 'file', filename: 'empty.txt', content: { type: 'text', file: { content: '' } } } })}\n`,
    line('files', 2, 'assistant', [...text('Nothing in it.'), { type: 'tool_use', id: 'look', name: 'Read', input: {} }]),
    line('files', 3, 'user', [{ type: 'tool_result', tool_use_id: 'look', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: '' } }] }]),
    line('files', 4, 'user', [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: '' } }]),
  ].join(''));
  const job = await bringAllHere();
  expect(job).toMatchObject({ came: [{ isNew: true }], notRead: [] });
  expect(await textsOf(job.came[0].chat)).toEqual(['See @empty.txt\n\n(empty.txt)', 'Nothing in it.', '(image.png)', '(image.png)']);

  const claudeChat = { ...ofClaude(), uuid: 'empty-text' };
  claudeChat.chat_messages[0].attachments = [{ file_name: 'picture.pdf', extracted_content: '' }];
  const withEmptyText = await bring(await upload(JSON.stringify([claudeChat])));
  expect(withEmptyText).toMatchObject({ came: [{ title: 'Tea' }], notRead: [] });
  const [{ chat }] = withEmptyText.came;
  expect((await textsOf(chat))[0]).toBe('What is in it?\n\n(cup.png)\n\n(list.txt)\n\n(picture.pdf)');
});

it('goes on from the summary of the other app, and still shows what was before it', async () => {
  const summary = (index: number, words: string) => line('long', index, 'user', words, { isCompactSummary: true });
  await fs.writeFile(fileOf('long'), line('long', 0, 'user', 'Old words') + line('long', 1, 'assistant', text('Old answer'))
    + summary(2, 'It was about tea.') + line('long', 3, 'user', 'New') + line('long', 4, 'assistant', text('Ok')));
  const [{ chat }] = (await bringAllHere()).came;
  const first = '[FLUJO conversation summary]\nIt was about tea.';
  expect(await contextOf(chat)).toEqual([first, 'New', 'Ok']);
  expect(await textsOf(chat)).toEqual(['Old words', 'Old answer', first, 'New', 'Ok']);

  await fs.appendFile(fileOf('long'), summary(5, 'Tea and cups.') + line('long', 6, 'user', 'And now?'));
  expect((await bringAllHere()).came).toEqual([{ chat, title: 'Old words', isNew: false }]);
  await restartFlujo(chat);
  const second = '[FLUJO conversation summary]\nTea and cups.';
  expect(await contextOf(chat)).toEqual([second, 'And now?']);
  expect(await textsOf(chat)).toEqual(['Old words', 'Old answer', first, 'New', 'Ok', second, 'And now?']);
  expect(await messageFiles(chat)).toHaveLength(((await loadConversationFileMetadata(chat))!.messageSegments!).length);
});

it('adds to the last answer when the other app was still writing it', async () => {
  const use = (id: string) => ({ type: 'tool_use', id, name: 'Bash', input: {} });
  await fs.writeFile(fileOf('grows'), line('grows', 0, 'user', 'Look') + line('grows', 1, 'assistant', text('I look.'), {}, 'same'));
  const [{ chat }] = (await bringAllHere()).came;
  await fs.appendFile(fileOf('grows'), line('grows', 2, 'assistant', [use('one')], {}, 'same'));
  expect((await bringAllHere()).came).toEqual([{ chat, title: 'Look', isNew: false }]);
  await fs.appendFile(fileOf('grows'), line('grows', 3, 'assistant', [use('two')], {}, 'same')
    + line('grows', 4, 'user', [{ type: 'tool_result', tool_use_id: 'one', content: 'Tea' }, { type: 'tool_result', tool_use_id: 'two', content: 'Cups' }]));
  expect((await bringAllHere()).came).toEqual([{ chat, title: 'Look', isNew: false }]);
  await restartFlujo(chat);
  const shown = shownMessages((await loadConversationState(chat))!);
  expect(shown.map(({ content }) => content)).toEqual(['Look', 'I look.', 'Tea', 'Cups']);
  expect(shown[1]).toMatchObject({ tool_calls: [{ id: 'one' }, { id: 'two' }] });

  const sessions = path.join(home, '.codex', 'sessions');
  await fs.mkdir(sessions, { recursive: true });
  const rollout = path.join(sessions, 'rollout-2025-06-01T10-00-00-0197a000-0000-7000-8000-000000000001.jsonl');
  const codexLine = (type: string, payload: object) => `${JSON.stringify({ timestamp: new Date(TIME).toISOString(), type, payload })}\n`;
  const call = (id: string) => codexLine('response_item', { type: 'function_call', name: 'shell', arguments: '{}', call_id: id });
  await fs.writeFile(rollout, codexLine('session_meta', { id: 'c', cwd: shop }) + codexLine('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Ask Codex' }] }) + call('a'));
  const [codex] = (await bringAllHere()).came;
  await fs.appendFile(rollout, call('b') + codexLine('response_item', { type: 'function_call_output', call_id: 'a', output: 'done' }));
  expect((await bringAllHere()).came).toEqual([{ ...codex, isNew: false }]);
});

it('makes no second copy of a chat that went on here when nothing was said over there', async () => {
  await writeTalk('daily', ['Hello', 'Hi']);
  const [{ chat }] = (await bringAllHere()).came;
  await addAndSave((await loadConversationState(chat))!, [says('here', 'Said in FLUJO')]);
  await fs.appendFile(fileOf('daily'), '{"type":"last-prompt","lastPrompt":"Hello"}\n{"type":"mode","mode":"default"}\n');
  expect((await otherChatsHere()).chats[0].here).toMatchObject({ grown: true });
  expect(await bringAllHere()).toMatchObject({ came: [], alreadyHere: 1 });
  expect((await otherChatsHere()).chats[0].here).toEqual({ chat });
  expect(await textsOf(chat)).toEqual(['Hello', 'Hi', 'Said in FLUJO']);
});

it('brings a chat once when two do it at the same time, also when the second one is stopped', async () => {
  await writeTalk('twice', Array.from({ length: 1_000 }, (_, index) => `Word ${index}`));
  const { size, mtimeMs } = await fs.stat(fileOf('twice'));
  const source = (await readClaudeCodeChat({ file: fileOf('twice'), bytes: size, changedAt: mtimeMs }))!;
  const run = (signal = new AbortController().signal) => bringIn(source, { signal, folders: foldersOfChats() });
  const stopped = new AbortController();
  const [first, second, third] = await Promise.allSettled([run(), run(), run(stopped.signal), Promise.resolve().then(() => stopped.abort())]);
  expect([first, second].map(one => one.status === 'fulfilled' && one.value?.came).sort()).toEqual(['new', 'nothing']);
  expect(third.status).toBe('rejected');
  expect((await otherChatsHere()).chats[0].here?.chat).toBeDefined();
  expect(await textsOf((await otherChatsHere()).chats[0].here!.chat)).toHaveLength(1_000);
});

it('waits for nobody who works on a copy that went on here, and stops at once where it waits', async () => {
  for (const session of ['busy', 'quiet']) await writeTalk(session, [session, 'Hi']);
  const came = new Map((await bringAllHere()).came.map(({ chat, title }) => [title, chat]));
  await addAndSave((await loadConversationState(came.get('busy')!))!, [says('here', 'Said in FLUJO')]);
  for (const session of ['busy', 'quiet']) await writeTalk(session, [session, 'Hi', 'More', 'Sure']);
  await allHere();
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  const working = [...came.values()].map(chat => withConversationExecutionLock(chat, () => held));

  expect((await bring({ chats: [{ id: 'claude-code:busy', title: 'busy' }] })).came).toEqual([{ chat: expect.not.stringMatching(came.get('busy')!), title: 'busy', isNew: true }]);
  const { id } = await startBringingIn({ chats: [{ id: 'claude-code:quiet', title: 'quiet' }] });
  await waitUntil(async () => (await jobNow(id)).title === 'quiet');
  await endBringingIn(id);
  expect(await listBringingIn()).toEqual([]);
  release();
  await Promise.all(working);
  expect(await textsOf(came.get('quiet')!)).toEqual(['quiet', 'Hi']);
});

it('keeps what came so far when it is stopped, so that it can be undone', async () => {
  await writeTalk('small', ['Hello', 'Hi']);
  await writeTalk('large', Array.from({ length: 20_000 }, (_, index) => `Word ${index}`));
  await allHere();
  const { id } = await startBringingIn({ chats: ['small', 'large'].map(session => ({ id: `claude-code:${session}`, title: session })) });
  await waitUntil(async () => (await jobNow(id)).came.length === 1);
  await endBringingIn(id);
  expect(await listBringingIn()).toEqual([expect.objectContaining({ id, state: 'finished', came: [expect.objectContaining({ title: 'Hello', isNew: true })] })]);
  await endBringingIn(id);
  expect(await listBringingIn()).toEqual([]);
});

it('lists chats about a folder in the data folder of FLUJO, but none that FLUJO had itself', async () => {
  const project = path.join(getDataDir(), 'my-project');
  await writeTalk('mine', ['Mine', 'Hi'], project);
  await writeTalk('own', ['Of FLUJO', 'Hi'], path.join(getWorkspacesDir(), 'team', 'db', 'claude-runtime', 'workspace'));
  expect((await allHere()).chats.map(({ title }) => title)).toEqual(['Mine']);
});

it('can be branched, gone back in and brought back from a backup like every other chat', async () => {
  await writeTalk('like-others', ['One', 'First', 'Two', 'Second']);
  const [{ chat }] = (await bringAllHere()).came;
  const ask = (method: string, address: string, body?: object) => new NextRequest(`http://localhost${address}`, { method, headers: { host: 'localhost' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const params = { params: Promise.resolve({ conversationId: chat }) };
  const branched = await fork(ask('POST', '/fork', { messageId: 'like-others-1' }), params);
  expect(await textsOf((await branched.json()).conversationId)).toEqual(['One', 'First']);

  const messageId = 'like-others-2';
  const { previewId } = await (await previewGoingBack(ask('GET', `/revert?messageId=${messageId}`), params)).json();
  expect((await goBack(ask('POST', '/revert', { messageId, previewId, mode: 'chat-only' }), params)).status).toBe(200);
  expect(await textsOf(chat)).toEqual(['One', 'First']);

  const file = path.join(home, 'backup.zip');
  const target = await openResumableZip(file, path.join(home, 'journal'));
  await writeBackup({ zip: target.zip, selections: ['chatHistory'] });
  await target.save();
  await target.close();
  await deleteConversations([chat], 'never', 'helpers-too');
  expect((await bring(await upload(await fs.readFile(file)))).came).toMatchObject([{ chat }]);
  expect(await textsOf(chat)).toEqual(['One', 'First']);
});

it('resumes a parallel file import without dropping an earlier slow chat or duplicating completed ones, and fails cleanly on a corrupt archive stream', async () => {
  const entries = Array.from({ length: 5 }, (_, index) => ({
    ...ofClaude(),
    uuid: `parallel-${index}`,
    name: `Parallel Chat ${index}`,
  }));
  const firstChatId = uuidv5('claude parallel-0  1', 'b1f0f0d4-6c1e-4b6f-9a55-3f6a3d0c7e21');
  let releaseFirst!: () => void;
  const firstHeld = new Promise<void>(resolve => { releaseFirst = resolve; });
  let lockEntered!: () => void;
  const entered = new Promise<void>(resolve => { lockEntered = resolve; });
  const holding = withConversationExecutionLock(firstChatId, async () => {
    lockEntered();
    await firstHeld;
  });
  await entered;

  const { id } = await startBringingIn(await upload(JSON.stringify(entries)));
  await waitUntil(async () => (await jobNow(id)).came.length === 4);
  await stopBringingIn();
  releaseFirst();
  await holding;

  await restartFlujo();
  await resumeBringingIn();
  const resumed = await finished(id);
  expect(resumed.state).toBe('finished');
  expect(resumed.came.map(c => c.title).sort()).toEqual(entries.map(e => e.name).sort());
  expect(new Set(resumed.came.map(c => c.chat)).size).toBe(5);

  const zip = new JSZip();
  zip.file('conversations.json', JSON.stringify(Array.from({ length: 40 }, (_, index) => ({ ...ofClaude(), uuid: `bad-${index}`, name: `Bad ${index}` }))), {
    compression: 'DEFLATE',
  });
  const corrupt = Buffer.from(await zip.generateAsync({ type: 'nodebuffer' }));
  for (let i = 40; i < 120 && i < corrupt.length - 64; i += 1) corrupt[i] ^= 0xff;
  expect(await bring(await upload(corrupt))).toMatchObject({ state: 'failed' });
});

