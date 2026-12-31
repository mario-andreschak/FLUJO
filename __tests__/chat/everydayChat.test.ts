/**
 * Everyday combinations in chats: every action a person takes on an ordinary day
 * paired with every kind of message and chat, against the real FLUJO server,
 * real routes, real runs, real files and restarts. Only the AI is played.
 */
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { createBoxCommands } from '@/frontend/chat/box/useCommands';
import { filesOf, savedFileOf, textOf } from '@/frontend/chat/talk/messageContent';
import { createChatStore, messageOf, NEW_CHAT, waitingMessages, withNames, withWords, wordsForAddress } from '@/frontend/chat/store';
import { chatService } from '@/frontend/services/chat';
import { answersToMessage, matterOfEnd, versionsOfMessage, type ChatSetup, type FileReference } from '@/shared/types/chatPage';
import type { Flow } from '@/shared/types/flow';
import type { MCPServerConfig } from '@/shared/types/mcp/mcp';
import { mcpSkillCacheKey } from '@/shared/types/mcp/skills';
import { StorageKey } from '@/shared/types/storage';
import { StandInDevice } from '../frontend/chat/standInServer';
import { RealChatServer, realSetup } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(180_000);

let flujo: RealChatServer;
let secondAi: ChatSetup;
let hasPersonaDispatches = false;
let chat: string;
let chats = 0;

const fixturesDir = path.join(__dirname, '..', 'fixtures', 'chat-attachments');

const FORM_APP_SOURCE = `
import { createInterface } from 'node:readline';
const pending = new Map();
const cancelled = new Set();
let nextId = 9000;
const send = msg => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\\n');
createInterface({ input: process.stdin }).on('line', line => {
  const msg = JSON.parse(line);
  if (msg.id !== undefined && !msg.method && pending.has(msg.id)) {
    const resolve = pending.get(msg.id);
    pending.delete(msg.id);
    resolve(msg);
    return;
  }
  const { id, method, params } = msg;
  if (method === 'notifications/cancelled') {
    cancelled.add(String(params?.requestId));
    return;
  }
  if (method === 'initialize') {
    send({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'formapp', version: '1.0.0' } } });
  } else if (method === 'tools/list') {
    send({ id, result: { tools: [
      { name: 'ask_form', description: 'Ask a shipping form', inputSchema: { type: 'object', properties: {} } },
      { name: 'slow_step', description: 'Wait until stopped', inputSchema: { type: 'object', properties: {} } },
      { name: 'big_output', description: 'Return a long tool output', inputSchema: { type: 'object', properties: { tag: { type: 'string' } } } },
      { name: 'make_blob', description: 'Return binary media or file', inputSchema: { type: 'object', properties: { data: { type: 'string' }, mimeType: { type: 'string' }, asFile: { type: 'boolean' } } } },
    ] } });
  } else if (method === 'tools/call' && params.name === 'ask_form') {
    const elicitId = ++nextId;
    pending.set(elicitId, reply => {
      send({ id, result: { content: [{ type: 'text', text: JSON.stringify(reply.result ?? reply.error) }] } });
    });
    send({ id: elicitId, method: 'elicitation/create', params: {
      mode: 'form',
      message: 'Enter shipping city',
      requestedSchema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
    } });
  } else if (method === 'tools/call' && params.name === 'slow_step') {
    const timer = setInterval(() => {
      if (cancelled.has(String(id))) {
        clearInterval(timer);
        send({ id, result: { content: [{ type: 'text', text: 'cancelled' }], isError: true } });
      }
    }, 20);
  } else if (method === 'tools/call' && params.name === 'big_output') {
    const tag = params.arguments?.tag ?? 'x';
    const body = 'HEAD_' + tag + ' ' + 'A'.repeat(20000) + ' SECRET_MIDDLE_' + tag + ' ' + 'B'.repeat(20000) + ' TAIL_' + tag;
    send({ id, result: { content: [{ type: 'text', text: body }] } });
  } else if (method === 'tools/call' && params.name === 'make_blob') {
    const data = String(params.arguments?.data ?? '');
    const mimeType = String(params.arguments?.mimeType ?? 'image/bmp');
    send({ id, result: { content: [params.arguments?.asFile
      ? { type: 'resource', resource: { uri: 'formapp://generated/made.pdf', mimeType, blob: data } }
      : { type: 'image', data, mimeType }] } });
  } else if (method === 'ping') {
    send({ id, result: {} });
  } else if (id !== undefined) {
    send({ id, error: { code: -32601, message: 'Method not found' } });
  }
}).on('close', () => process.exit(0));
`;

const documentOf = (lines: number) => new JSZip().file('word/document.xml', [
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>',
  ...Array.from({ length: lines }, (_, line) => `<w:p><w:r><w:t>Line ${line} of the plan</w:t></w:r></w:p>`),
  '</w:body></w:document>',
].join('')).generateAsync({ type: 'nodebuffer' }) as Promise<Buffer<ArrayBuffer>>;

async function addSecondModel() {
  const { loadItem, saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
  const models = await loadItem<Array<Record<string, unknown>>>(StorageKey.MODELS, []);
  const played = models[0];
  await saveItem(StorageKey.MODELS, [
    ...models,
    { ...played, id: 'played-two', name: 'Played Two' },
  ]);
  secondAi = { answerer: { kind: 'ai', id: 'played-two', name: 'Played Two' }, apps: [], level: 'never' };
}

/** FLUJO is killed in these tests, and knows afterwards only what was on disk. */
const untilWaitingIsSaved = (id: string) => waitUntil(async () => {
  const saved = await fs.readFile(flujo.inDb('conversations', `${id}.json`), 'utf8').catch(() => '{}');
  const { pendingInputs = {}, pendingToolCalls = [] } = JSON.parse(saved) as { pendingInputs?: object; pendingToolCalls?: unknown[] };
  return Object.keys(pendingInputs).length + pendingToolCalls.length > 0;
}, { waitingFor: 'what waits for the person to be on disk' });

async function registerFormApp() {
  const folder = flujo.inDb('..', 'mcp-servers', 'formapp');
  await fs.mkdir(folder, { recursive: true });
  const program = path.join(folder, 'server.mjs');
  await fs.writeFile(program, FORM_APP_SOURCE, 'utf8');
  await flujo.withApps(apps => apps.updateServerConfig('formapp', {
    name: 'formapp',
    transport: 'stdio',
    command: process.execPath,
    args: [program],
    rootPath: folder,
    disabled: false,
  } as unknown as MCPServerConfig, { add: true }));
}

beforeAll(async () => {
  Object.assign(globalThis, {
    window: Object.assign(new EventTarget(), { location: new URL('http://localhost') }),
    document: Object.assign(new EventTarget(), { visibilityState: 'visible', documentElement: { lang: 'en' } }),
    requestAnimationFrame: setTimeout,
    cancelAnimationFrame: clearTimeout,
  });
  flujo = await RealChatServer.start();
  const { passphrase, unlockPrivateFixtureInCurrentWorkspace } = require('../utils/privateProfileFixture') as typeof import('../utils/privateProfileFixture');
  const { ensureTestRole } = require('../enduringAgents/fixtures/personaFactory') as typeof import('../enduringAgents/fixtures/personaFactory');
  await unlockPrivateFixtureInCurrentWorkspace();
  flujo.passphrase = passphrase;
  await ensureTestRole();
  await addSecondModel();
  await registerFormApp();
});
afterAll(() => flujo.close());
beforeEach(() => { chat = `everyday-${chats += 1}`; });
afterEach(async () => {
  jest.restoreAllMocks();
  flujo.ai.finishAll();
  await flujo.rest();
  if (hasPersonaDispatches) {
    const dispatcher = flujo.part<typeof import('@/backend/services/enduringAgents/personaDispatcher')>(
      'backend/services/enduringAgents/personaDispatcher',
    );
    await waitUntil(async () => {
      await dispatcher.reconcilePersonaFlowDispatches();
      return (await dispatcher.listPersonaFlowDispatches()).every(({ state }) => state !== 'queued' && state !== 'running');
    }, { waitingFor: 'persona dispatches to settle' });
  }
  const { saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
  await saveItem(StorageKey.SPEECH_SETTINGS, {});
});

/** Plain text of everything the AI received in its last request (with JSON strings unescaped). */
function lastAiHeard(): string {
  const raw = flujo.ai.told.at(-1) ?? '';
  try {
    const messages = JSON.parse(raw) as Array<{ content?: unknown }>;
    return messages.map(m => typeof m.content === 'string' ? m.content : JSON.stringify(m.content)).join('\n');
  } catch {
    return raw;
  }
}

const upload = async (name: string, content: string | Buffer<ArrayBuffer>, type = 'text/plain'): Promise<FileReference> => {
  const id = randomUUID();
  const response = await fetch(`/api/chat/attachments/${id}?${new URLSearchParams({ name, type })}`, { method: 'PUT', body: content });
  expect(response.status).toBe(200);
  return response.json() as Promise<FileReference>;
};

const open = (id = chat) => flujo.api().openChat(id, { limit: 1_000 });
const userMessages = async (id = chat) => (await open(id)).messages.filter(({ role, flujoNotice }) => role === 'user' && !flujoNotice);
const isSaid = (ids: readonly string[], id = chat) =>
  waitUntil(async () => (await userMessages(id)).map(m => m.id).join() === ids.join(), { waitingFor: `${ids.join()} in ${id}` });

type PayloadKind =
  | 'only words'
  | 'a picture'
  | 'a PDF'
  | 'a Word file'
  | 'several files'
  | 'a long pasted text'
  | 'a long document'
  | 'a quote and mention'
  | 'nothing but a text file'
  | 'nothing but a picture'
  | 'a picture from /v1/chat/completions'
  | 'a picture from /v1/responses';

interface PreparedPayload {
  /** Sends the message into `targetChat` with `clientId` and returns `{ chatId, messageId }`. */
  send(targetChat: string, clientId: string, setup?: ChatSetup): Promise<{ chatId: string; messageId: string }>;
  /** Something the AI must have heard (in its last request). */
  aiMustHear: string[];
  /** Number of files expected in filesOf(message). */
  expectedFiles: number;
  /** Words expected in textOf(message) (substring). */
  expectedText: string;
  /** Optional raw bytes to verify downloadable file integrity (first file). */
  expectedBytes?: Buffer;
  /** For long files, expect a stored flujo://run/... reference in AI input. */
  hasStoredUri?: boolean;
}

async function preparePayload(kind: PayloadKind, tag: string): Promise<PreparedPayload> {
  const sendViaChat = (text: string, files?: FileReference[]) => async (targetChat: string, clientId: string, setup?: ChatSetup) => {
    await flujo.api().sendMessage(targetChat, {
      clientId,
      text,
      when: 'now',
      ...(files?.length ? { files } : {}),
      ...(setup ? { setup } : {}),
    });
    await flujo.rest();
    return { chatId: targetChat, messageId: clientId };
  };

  switch (kind) {
    case 'only words': {
      const text = `Hello ${tag} plain words`;
      return { send: sendViaChat(text), aiMustHear: [text], expectedFiles: 0, expectedText: text };
    }
    case 'a picture': {
      const bytes = await fs.readFile(path.join(fixturesDir, 'sample.bmp'));
      const file = await upload(`pic-${tag}.bmp`, bytes, 'image/bmp');
      const text = `Look at pic ${tag}`;
      return { send: sendViaChat(text, [file]), aiMustHear: [text, `pic-${tag}.bmp`, 'image_url'], expectedFiles: 1, expectedText: text, expectedBytes: bytes };
    }
    case 'a PDF': {
      const bytes = await fs.readFile(path.join(fixturesDir, 'sample.pdf'));
      const file = await upload(`doc-${tag}.pdf`, bytes, 'application/pdf');
      const text = `Read pdf ${tag}`;
      return { send: sendViaChat(text, [file]), aiMustHear: [text, `doc-${tag}.pdf`], expectedFiles: 1, expectedText: text, expectedBytes: bytes };
    }
    case 'a Word file': {
      const bytes = await fs.readFile(path.join(fixturesDir, 'sample.docx'));
      const file = await upload(`note-${tag}.docx`, bytes, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
      const text = `Read docx ${tag}`;
      return { send: sendViaChat(text, [file]), aiMustHear: [text, `note-${tag}.docx`], expectedFiles: 1, expectedText: text, expectedBytes: bytes };
    }
    case 'several files': {
      const txt = await upload(`notes-${tag}.txt`, `Secret notes for ${tag}.`, 'text/plain');
      const bmpBytes = await fs.readFile(path.join(fixturesDir, 'sample.bmp'));
      const bmp = await upload(`snap-${tag}.bmp`, bmpBytes, 'image/bmp');
      const docxBytes = await fs.readFile(path.join(fixturesDir, 'sample.docx'));
      const docx = await upload(`spec-${tag}.docx`, docxBytes, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
      const text = `Check three files ${tag}`;
      return {
        send: sendViaChat(text, [txt, bmp, docx]),
        aiMustHear: [text, `Secret notes for ${tag}.`, `snap-${tag}.bmp`, `spec-${tag}.docx`],
        expectedFiles: 3,
        expectedText: text,
      };
    }
    case 'a long pasted text': {
      const body = `Marker ${tag} start. ` + 'A long line of words. '.repeat(25_000) + ` End marker ${tag}.`;
      const file = await upload('Pasted text.txt', body, 'text/plain');
      const text = `Summarize pasted ${tag}`;
      return {
        send: sendViaChat(text, [file]),
        aiMustHear: [text, `Marker ${tag} start.`, 'The whole text is kept with this chat as flujo://run/'],
        expectedFiles: 1,
        expectedText: text,
        hasStoredUri: true,
      };
    }
    case 'a long document': {
      const { saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
      await saveItem(StorageKey.SPEECH_SETTINGS, { chatAttachments: { maxTextCharacters: 5_000 } });
      const bytes = await documentOf(1_500);
      const file = await upload(`long-${tag}.docx`, bytes, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
      const text = `Summarize long doc ${tag}`;
      return {
        send: sendViaChat(text, [file]),
        aiMustHear: [text, 'Line 0 of the plan', 'The whole text is kept with this chat as flujo://run/'],
        expectedFiles: 1,
        expectedText: text,
        expectedBytes: bytes,
        hasStoredUri: true,
      };
    }
    case 'a quote and mention': {
      const mention = wordsForAddress(`Ref ${tag}`, `/chat/ref-${tag}`);
      const text = `> Quoted line about ${tag}\n\nPlease check ${mention}`;
      const roundTripped = withWords(withNames(text).text, withNames(text).mentions);
      return { send: sendViaChat(roundTripped), aiMustHear: [`Quoted line about ${tag}`, `/chat/ref-${tag}`], expectedFiles: 0, expectedText: text };
    }
    case 'nothing but a text file': {
      const file = await upload(`only-${tag}.txt`, `File-only secret ${tag}.`, 'text/plain');
      return { send: sendViaChat('', [file]), aiMustHear: [`File-only secret ${tag}.`, `only-${tag}.txt`], expectedFiles: 1, expectedText: '' };
    }
    case 'nothing but a picture': {
      const bytes = await fs.readFile(path.join(fixturesDir, 'sample.bmp'));
      const file = await upload(`only-pic-${tag}.bmp`, bytes, 'image/bmp');
      return { send: sendViaChat('', [file]), aiMustHear: [`only-pic-${tag}.bmp`, 'image_url'], expectedFiles: 1, expectedText: '', expectedBytes: bytes };
    }
    case 'a picture from /v1/chat/completions': {
      const bytes = await fs.readFile(path.join(fixturesDir, 'sample.bmp'));
      const text = `External completions pic ${tag}`;
      return {
        send: async (targetChat, clientId) => {
          const response = await fetch('/v1/chat/completions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              model: 'flow-Agent', flujo: true, processNodeId: null, conversation_id: targetChat, stream: false,
              metadata: { flujo: 'true', conversationId: targetChat },
              messages: [{
                id: clientId, role: 'user', timestamp: Date.now(),
                content: [
                  { type: 'text', text },
                  { type: 'image_url', image_url: { url: `data:image/bmp;base64,${bytes.toString('base64')}` } },
                ],
              }],
            }),
          });
          expect(response.status).toBe(200);
          await flujo.rest();
          return { chatId: targetChat, messageId: clientId };
        },
        aiMustHear: [text, 'image_url'],
        expectedFiles: 1,
        expectedText: text,
        expectedBytes: bytes,
      };
    }
    case 'a picture from /v1/responses': {
      const bytes = await fs.readFile(path.join(fixturesDir, 'sample.bmp'));
      const text = `External responses pic ${tag}`;
      return {
        send: async (targetChat, _clientId, setup) => {
          const beforeIds = new Set(await flujo.api().chatIds({}));
          const history = setup ? [] : (await open(targetChat)).messages.map(m => ({
            type: 'message', role: m.role, content: textOf(m),
          }));
          const response = await fetch('/v1/responses', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              model: 'flow-Agent',
              input: [
                ...history,
                {
                  type: 'message', role: 'user',
                  content: [
                    { type: 'input_text', text },
                    { type: 'input_image', image_url: `data:image/bmp;base64,${bytes.toString('base64')}` },
                  ],
                },
              ],
            }),
          });
          expect(response.status).toBe(200);
          await flujo.rest();
          const afterIds = await flujo.api().chatIds({});
          const actualChat = afterIds.find(id => !beforeIds.has(id)) ?? targetChat;
          const users = await userMessages(actualChat);
          return { chatId: actualChat, messageId: users.at(-1)!.id };
        },
        aiMustHear: [text, 'image_url'],
        expectedFiles: 1,
        expectedText: text,
        expectedBytes: bytes,
      };
    }
  }
}

const PAYLOADS: PayloadKind[] = [
  'only words',
  'a picture',
  'a PDF',
  'a Word file',
  'several files',
  'a long pasted text',
  'a long document',
  'a quote and mention',
  'nothing but a text file',
  'nothing but a picture',
  'a picture from /v1/chat/completions',
  'a picture from /v1/responses',
];

const RESTART_PAYLOADS: ReadonlySet<PayloadKind> = new Set([
  'only words',
  'a picture',
  'a long pasted text',
  'a long document',
  'a picture from /v1/responses',
]);

async function verifyFilesDownloadable(files: FileReference[], expectedBytes?: Buffer) {
  for (let i = 0; i < files.length; i += 1) {
    const file = files[i];
    expect(file.href).toBeTruthy();
    if (file.href!.startsWith('data:')) continue;
    const response = await fetch(file.href!);
    expect(response.status).toBe(200);
    const buf = Buffer.from(await response.arrayBuffer());
    expect(buf.length).toBeGreaterThan(0);
    if (i === 0 && expectedBytes) expect(buf.equals(expectedBytes)).toBe(true);
  }
}

describe('payloads x core talk actions', () => {
  it.each(PAYLOADS)('send, correct (newest), answer again (same & another AI), restart: %s', async kind => {
    const tag = `c1-${chats}`;
    const payload = await preparePayload(kind, tag);

    // 1. Send first message (or establish chat + send)
    const { chatId: activeChat, messageId: firstId } = await payload.send(chat, 'first', realSetup);
    chat = activeChat;
    for (const piece of payload.aiMustHear) expect(lastAiHeard()).toContain(piece);

    const snap1 = await open(chat);
    const msg1 = snap1.messages.find(m => m.id === firstId)!;
    expect(msg1).toBeDefined();
    expect(textOf(msg1)).toContain(payload.expectedText);
    const files1 = filesOf(msg1);
    expect(files1).toHaveLength(payload.expectedFiles);
    await verifyFilesDownloadable(files1, payload.expectedBytes);

    // 2. Correct the message (Edit) — keeps files, new text heard by AI
    const editedChat = `${chat}-edited`;
    await flujo.api().correctMessage(chat, firstId, editedChat);
    const editedText = payload.expectedText ? `${payload.expectedText} corrected` : `corrected ${tag}`;
    const { text: editBoxText, mentions } = withNames(editedText);
    await flujo.api().sendMessage(editedChat, {
      clientId: 'edited-1',
      text: withWords(editBoxText, mentions),
      when: 'now',
      ...(files1.length ? { files: files1 } : {}),
    });
    await flujo.rest();
    expect(lastAiHeard()).toContain(editedText);
    for (const piece of payload.aiMustHear) {
      if (piece !== payload.expectedText) expect(lastAiHeard()).toContain(piece);
    }
    const editedMsg = (await open(editedChat)).messages.find(m => m.id === 'edited-1')!;
    expect(filesOf(editedMsg)).toHaveLength(payload.expectedFiles);
    await verifyFilesDownloadable(filesOf(editedMsg), payload.expectedBytes);

    // 3. Answer again with another AI on the original message
    const againChat = `${chat}-again`;
    await flujo.api().correctMessage(chat, firstId, againChat, true);
    await flujo.api().changeSetup(againChat, secondAi);
    const { text: againText, mentions: againMentions } = withNames(textOf(msg1));
    await flujo.api().sendMessage(againChat, {
      clientId: 'again-1',
      text: withWords(againText, againMentions),
      when: 'now',
      ...(files1.length ? { files: files1 } : {}),
    });
    await flujo.rest();
    for (const piece of payload.aiMustHear) expect(lastAiHeard()).toContain(piece);
    const againSnap = await open(againChat);
    expect(againSnap.setup.answerer.id).toBe('played-two');
    const againMsg = againSnap.messages.find(m => m.id === 'again-1')!;
    expect(filesOf(againMsg)).toHaveLength(payload.expectedFiles);
    await verifyFilesDownloadable(filesOf(againMsg), payload.expectedBytes);

    // Versions check
    expect(versionsOfMessage(againSnap.row.versions ?? [], firstId).length).toBeGreaterThanOrEqual(2);
    expect(answersToMessage(againSnap.row.versions ?? [], 'again-1').length).toBe(2);

    // 4. Restart FLUJO and verify everything survived
    if (RESTART_PAYLOADS.has(kind)) {
      await flujo.restart();
      const afterEdited = (await open(editedChat)).messages.find(m => m.id === 'edited-1')!;
      expect(filesOf(afterEdited)).toHaveLength(payload.expectedFiles);
      await verifyFilesDownloadable(filesOf(afterEdited), payload.expectedBytes);
      const afterAgain = (await open(againChat)).messages.find(m => m.id === 'again-1')!;
      expect(filesOf(afterAgain)).toHaveLength(payload.expectedFiles);
      await verifyFilesDownloadable(filesOf(afterAgain), payload.expectedBytes);
    }
  });

  it.each(PAYLOADS)('go back + undo + restart, then go back + resend: %s', async kind => {
    const tag = `gb-${chats}`;
    const payload = await preparePayload(kind, tag);

    // Turn 1: plain intro so the chat always exists before the payload message
    await flujo.api().sendMessage(chat, { clientId: 'intro', text: `intro ${tag}`, when: 'now', setup: realSetup });
    await flujo.rest();

    // Turn 2: payload message
    const { chatId: activeChat, messageId: targetId } = await payload.send(chat, 'second');
    chat = activeChat;
    const beforeSnap = await open(chat);
    const targetMsg = beforeSnap.messages.find(m => m.id === targetId)!;
    const savedFiles = filesOf(targetMsg);
    const savedText = textOf(targetMsg);
    expect(savedFiles).toHaveLength(payload.expectedFiles);

    // Go back to targetId (removes targetId and its answer)
    const preview = await flujo.api().previewGoBack(chat, targetId);
    const opId = randomUUID();
    await flujo.api().goBack(chat, targetId, preview.previewId, 'chat-only', opId);
    expect((await userMessages(chat)).map(m => textOf(m))).toEqual([`intro ${tag}`]);

    // Restart FLUJO, then Undo Go back -> everything comes back!
    if (RESTART_PAYLOADS.has(kind)) await flujo.restart();
    await flujo.api().undoGoBack(chat, opId);
    const undoneSnap = await open(chat);
    const undoneMsg = undoneSnap.messages.find(m => m.id === targetId)!;
    expect(undoneMsg).toBeDefined();
    expect(filesOf(undoneMsg)).toHaveLength(payload.expectedFiles);
    await verifyFilesDownloadable(filesOf(undoneMsg), payload.expectedBytes);

    // Go back again and resend from box (same text + files)
    const preview2 = await flujo.api().previewGoBack(chat, targetId);
    await flujo.api().goBack(chat, targetId, preview2.previewId, 'chat-only', randomUUID());
    await flujo.api().sendMessage(chat, {
      clientId: 'resent',
      text: savedText,
      when: 'now',
      ...(savedFiles.length ? { files: savedFiles } : {}),
    });
    await flujo.rest();
    for (const piece of payload.aiMustHear) expect(lastAiHeard()).toContain(piece);
    const resentMsg = (await open(chat)).messages.find(m => m.id === 'resent')!;
    expect(filesOf(resentMsg)).toHaveLength(payload.expectedFiles);
    await verifyFilesDownloadable(filesOf(resentMsg), payload.expectedBytes);
  });

  it.each(PAYLOADS)('continue in a new chat (branch), read files & survive deleting original: %s', async kind => {
    const tag = `br-${chats}`;
    const payload = await preparePayload(kind, tag);

    const { chatId: activeChat, messageId: firstId } = await payload.send(chat, 'first', realSetup);
    chat = activeChat;
    await flujo.api().sendMessage(chat, { clientId: 'follow', text: `follow-up ${tag}`, when: 'now' });
    await flujo.rest();

    // Branch from follow-up (so `firstId` with its files is an earlier message in the branch!)
    const branchId = `${chat}-branch`;
    await flujo.api().branchChat(chat, 'follow', branchId);

    const expectedStoredEnd = kind === 'a long document' ? 'Line 1499 of the plan' : `End marker ${tag}.`;
    let storedUriInText: string | undefined;
    if (payload.hasStoredUri) {
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(branchId, { clientId: 'read-before', text: `read stored file before ${tag}`, when: 'now' });
      await waitUntil(() => flujo.ai.isThinkingAbout(`read stored file before ${tag}`), { waitingFor: 'branch turn to reach AI' });
      const uriMatch = lastAiHeard().match(/flujo:\/\/run\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+/);
      expect(uriMatch?.[0]).toMatch(new RegExp(`^flujo://run/${chat}/`));
      storedUriInText = uriMatch![0];
      await flujo.ai.goOn(`read stored file before ${tag}`, [
        { name: 'read_resource', args: { uri: storedUriInText, search_text: expectedStoredEnd } },
      ]);
      await flujo.ai.goOn(`read stored file before ${tag}`, 'Read it before delete.');
      flujo.ai.thinks = false;
      await flujo.rest();
      expect(lastAiHeard()).toContain(expectedStoredEnd);
      expect(lastAiHeard()).not.toContain('is not part of this run');
      expect(lastAiHeard()).not.toContain('Run resource not found');
    } else {
      await flujo.api().sendMessage(branchId, { clientId: 'in-branch', text: `continue ${tag}`, when: 'now' });
      await flujo.rest();
    }

    // Permanently delete original chat (Trash + Delete for good)! The branch MUST keep working with its own files!
    await flujo.api().deleteChats([chat]);
    await flujo.api().deleteForGood([chat]);
    await flujo.rest();

    if (storedUriInText) {
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(branchId, { clientId: 'read-after', text: `read stored file after ${tag}`, when: 'now' });
      await flujo.ai.goOn(`read stored file after ${tag}`, [
        { name: 'read_resource', args: { uri: storedUriInText, search_text: expectedStoredEnd } },
      ]);
      await flujo.ai.goOn(`read stored file after ${tag}`, 'Read it after delete.');
      flujo.ai.thinks = false;
      await flujo.rest();
      expect(lastAiHeard()).toContain(expectedStoredEnd);
      expect(lastAiHeard()).not.toContain('is not part of this run');
      expect(lastAiHeard()).not.toContain('Run resource not found');
    }

    const branchSnap = await open(branchId);
    const firstInBranch = branchSnap.messages.find(m => m.id === firstId)!;
    const branchFiles = filesOf(firstInBranch);
    expect(branchFiles).toHaveLength(payload.expectedFiles);
    await verifyFilesDownloadable(branchFiles, payload.expectedBytes);

    // Correcting message 1 inside the branch (after original was deleted!) must also still work!
    if (branchFiles.length > 0) {
      const branchEdit = `${branchId}-edit`;
      await flujo.api().correctMessage(branchId, firstId, branchEdit);
      await flujo.api().sendMessage(branchEdit, {
        clientId: 'branch-reedit',
        text: `re-edited in branch ${tag}`,
        when: 'now',
        files: branchFiles,
      });
      await flujo.rest();
      for (const piece of payload.aiMustHear) {
        if (piece !== payload.expectedText) expect(lastAiHeard()).toContain(piece);
      }
      await verifyFilesDownloadable(filesOf((await open(branchEdit)).messages.find(m => m.id === 'branch-reedit')!), payload.expectedBytes);
    }
  });

  it.each(PAYLOADS)('leave out, take back in, and find in chat: %s', async kind => {
    const tag = `lo-${chats}`;
    const payload = await preparePayload(kind, tag);

    const { chatId: activeChat, messageId: firstId } = await payload.send(chat, 'first', realSetup);
    chat = activeChat;

    // Find in chat: empty query must list the user's message (even file-only!)
    const allMine = await flujo.api().findInChat(chat, '');
    expect(allMine.hits.some(hit => hit.messageId === firstId)).toBe(true);
    if (payload.expectedText) {
      const found = await flujo.api().findInChat(chat, tag);
      expect(found.hits.some(hit => hit.messageId === firstId)).toBe(true);
    }

    // Leave out message 1 -> next turn AI must NOT hear it
    await flujo.api().leaveOut(chat, firstId, true);
    await flujo.api().sendMessage(chat, { clientId: 'after-out', text: `after leaving out ${tag}`, when: 'now' });
    await flujo.rest();
    for (const piece of payload.aiMustHear) {
      if (piece !== 'image_url') expect(lastAiHeard()).not.toContain(piece);
    }
    expect((await open(chat)).messages.find(m => m.id === firstId)?.disabled).toBe(true);

    // Survives restart
    if (RESTART_PAYLOADS.has(kind)) {
      await flujo.restart();
      expect((await open(chat)).messages.find(m => m.id === firstId)?.disabled).toBe(true);
    }

    // Take back in -> AI hears it again
    await flujo.api().leaveOut(chat, firstId, false);
    await flujo.api().sendMessage(chat, { clientId: 'after-in', text: `after taking in ${tag}`, when: 'now' });
    await flujo.rest();
    for (const piece of payload.aiMustHear) expect(lastAiHeard()).toContain(piece);
    expect((await open(chat)).messages.find(m => m.id === firstId)?.disabled).toBeFalsy();
  });
});

describe('answers that changed files', () => {
  it.each(['chat-and-files', 'chat-only'] as const)(
    'go back and undo on an answer that changed files (%s) keeps the changed-files record and survives restart',
    async mode => {
      const folder = path.join(process.env.FLUJO_DATA_DIR!, '..', `work-folder-${chats}`);
      await fs.mkdir(folder, { recursive: true });
      const filePath = path.join(folder, 'plan.txt');
      await fs.writeFile(filePath, 'before\n', 'utf8');

      const { addProject } = flujo.part<typeof import('@/backend/services/projects/projectStore')>(
        'backend/services/projects/projectStore',
      );
      const project = await addProject(folder);
      try {
        const { encodeToolName } = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
          'backend/execution/flow/handlers/toolNamespace',
        );
        const writeFileTool = encodeToolName('filesystem', 'write_file');
        const folderSetup: ChatSetup = {
          answerer: { kind: 'ai', id: 'played', name: 'played' },
          apps: [{ server: 'filesystem' }],
          folder: { path: folder, name: 'work' },
          level: 'never',
        };

        await flujo.api().sendMessage(chat, { clientId: 't1', text: 'hello folder', when: 'now', setup: folderSetup });
        await flujo.rest();

        flujo.ai.thinks = true;
        await flujo.api().sendMessage(chat, { clientId: 't2', text: `write plan ${chats}`, when: 'now' });
        await flujo.ai.goOn(`write plan ${chats}`, [
          { name: writeFileTool, args: { path: filePath, content: 'after\n', mode: 'overwrite' } },
        ]);
        await flujo.ai.goOn(`write plan ${chats}`, 'Updated plan.txt.');
        flujo.ai.thinks = false;
        await flujo.rest();

        expect(await fs.readFile(filePath, 'utf8')).toBe('after\n');
        const activeChanged = async () =>
          (await open(chat)).messages.flatMap(m => m.changedFiles ?? []).filter(f => f.back === undefined);
        expect((await activeChanged()).length).toBeGreaterThan(0);

        const preview = await flujo.api().previewGoBack(chat, 't2');
        expect(preview.files.some(f => f.shown.endsWith('plan.txt'))).toBe(true);
        const opId = randomUUID();
        await flujo.api().goBack(chat, 't2', preview.previewId, mode, opId);
        expect(await fs.readFile(filePath, 'utf8')).toBe(mode === 'chat-and-files' ? 'before\n' : 'after\n');

        await flujo.restart();
        await flujo.api().undoGoBack(chat, opId);
        expect(await fs.readFile(filePath, 'utf8')).toBe('after\n');
        expect((await activeChanged()).length).toBeGreaterThan(0);

        await flujo.restart();
        expect((await activeChanged()).length).toBeGreaterThan(0);
      } finally {
        const store = flujo.part<typeof import('@/backend/services/projects/projectStore')>(
          'backend/services/projects/projectStore',
        );
        await store.removeProject(project).catch(() => undefined);
        await fs.rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined);
      }
    },
  );

  it.each([false, true])(
    'when the first undo fails at the files, the second brings everything back once (restart between: %s)',
    async restartBetween => {
      const folder = path.join(process.env.FLUJO_DATA_DIR!, '..', `work-retry-${chats}`);
      await fs.mkdir(folder, { recursive: true });
      const filePath = path.join(folder, 'plan.txt');
      await fs.writeFile(filePath, 'before\n', 'utf8');

      const { addProject } = flujo.part<typeof import('@/backend/services/projects/projectStore')>(
        'backend/services/projects/projectStore',
      );
      const project = await addProject(folder);
      try {
        const { encodeToolName } = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
          'backend/execution/flow/handlers/toolNamespace',
        );
        const writeFileTool = encodeToolName('filesystem', 'write_file');
        const folderSetup: ChatSetup = {
          answerer: { kind: 'ai', id: 'played', name: 'played' },
          apps: [{ server: 'filesystem' }],
          folder: { path: folder, name: 'work' },
          level: 'never',
        };

        await flujo.api().sendMessage(chat, { clientId: 't1', text: 'hello folder', when: 'now', setup: folderSetup });
        await flujo.rest();

        flujo.ai.thinks = true;
        await flujo.api().sendMessage(chat, { clientId: 't2', text: `write plan retry ${chats}`, when: 'now' });
        await flujo.ai.goOn(`write plan retry ${chats}`, [
          { name: writeFileTool, args: { path: filePath, content: 'after\n', mode: 'overwrite' } },
        ]);
        await flujo.ai.goOn(`write plan retry ${chats}`, 'Updated plan.txt.');
        flujo.ai.thinks = false;
        await flujo.rest();

        const beforeGoBackIds = (await open(chat)).messages.map(m => m.id);
        const preview = await flujo.api().previewGoBack(chat, 't2');
        const opId = randomUUID();
        await flujo.api().goBack(chat, 't2', preview.previewId, 'chat-and-files', opId);
        expect(await fs.readFile(filePath, 'utf8')).toBe('before\n');

        const keepers = (globalThis as {
          __flujoEarlierFiles?: Map<string, { ask: (...args: unknown[]) => Promise<unknown> }>;
        }).__flujoEarlierFiles!;
        const keeperInstance = [...keepers.values()][0]!;
        const failOnce = jest.spyOn(keeperInstance, 'ask').mockRejectedValueOnce(new Error('file is locked'));
        await expect(flujo.api().undoGoBack(chat, opId)).rejects.toThrow();
        failOnce.mockRestore();

        // Messages are already back, file is still at 'before\n'
        expect(await fs.readFile(filePath, 'utf8')).toBe('before\n');
        expect((await userMessages(chat)).map(m => m.id)).toEqual(['t1', 't2']);

        if (restartBetween) await flujo.restart();

        // Second press finishes restoring the files without duplicating any message
        await flujo.api().undoGoBack(chat, opId);
        expect(await fs.readFile(filePath, 'utf8')).toBe('after\n');
        expect((await open(chat)).messages.map(m => m.id)).toEqual(beforeGoBackIds);
        const activeChanged = (await open(chat)).messages.flatMap(m => m.changedFiles ?? []).filter(f => f.back === undefined);
        expect(activeChanged.length).toBeGreaterThan(0);

        // A third press is a clean no-op
        await flujo.api().undoGoBack(chat, opId);
        expect((await open(chat)).messages.map(m => m.id)).toEqual(beforeGoBackIds);

        await flujo.restart();
        expect(await fs.readFile(filePath, 'utf8')).toBe('after\n');
        expect((await open(chat)).messages.map(m => m.id)).toEqual(beforeGoBackIds);
      } finally {
        const store = flujo.part<typeof import('@/backend/services/projects/projectStore')>(
          'backend/services/projects/projectStore',
        );
        await store.removeProject(project).catch(() => undefined);
        await fs.rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined);
      }
    },
  );
});

describe('waiting line, mid-run steering, stopping and failed runs', () => {
  it.each(['edit waiting message', 'take back and undo'] as const)(
    'waiting message with file, mention and skill keeps all three on %s',
    async action => {
      const device = new StandInDevice();
      const page = createChatStore(flujo.api(), device.storage());
      const leavePage = page.start();
      try {
        flujo.ai.thinks = true;
        await flujo.api().sendMessage(chat, { clientId: 'busy', text: `first turn ${chats}`, when: 'now', setup: realSetup });
        await waitUntil(() => flujo.ai.isThinkingAbout(`first turn ${chats}`), { waitingFor: 'AI to work on first turn' });

        page.openChat(chat);
        await waitUntil(() => page.getState().chats.get(chat)?.setup !== undefined, { waitingFor: 'page to open chat' });

        const uploaded = await upload(`wait-${chats}.txt`, `Waiting file body ${chats}.`, 'text/plain');
        const skillKey = mcpSkillCacheKey('filesystem', 'mcp-skill://filesystem/tidy-code/SKILL.md', `sha256:${'a'.repeat(64)}`);
        const mentionWord = wordsForAddress('Guide', '/chat/guide');
        const parsed = withNames(`Check ${mentionWord}`);

        page.send(chat, {
          text: parsed.text,
          mentions: parsed.mentions,
          files: [{ id: uploaded.id, name: uploaded.name, size: uploaded.size ?? 0, type: 'text/plain', reference: uploaded }],
          skills: [{ key: skillKey, name: 'Tidy Code' }],
          when: 'after',
        });

        await page.isWithServer(chat);
        await waitUntil(
          () => waitingMessages(page.getState().chats.get(chat)).some(m => m.state === 'waiting'),
          { waitingFor: 'waiting message on server outbox' },
        );
        const queued = waitingMessages(page.getState().chats.get(chat))[0]!;
        expect(queued.skills).toEqual([skillKey]);

        if (action === 'edit waiting message') {
          await page.editMessage(chat, queued.clientId);
          const draft = page.getState().drafts.get(chat);
          expect(draft).toBeDefined();
          expect(draft!.text).toContain('@Guide');
          expect(draft!.mentions).toEqual({ Guide: '[@Guide](/chat/guide)' });
          expect(draft!.files).toHaveLength(1);
          expect(draft!.skills).toEqual([{ key: skillKey, name: 'tidy-code' }]);
        } else {
          await page.removeMessage(chat, queued.clientId);
          expect(waitingMessages(page.getState().chats.get(chat))).toHaveLength(0);
          const undoId = [...page.getState().undos.keys()][0]!;
          expect(undoId).toBeDefined();
          await page.undo(undoId);
          await page.isWithServer(chat);
          await waitUntil(
            () => waitingMessages(page.getState().chats.get(chat)).some(m => m.state === 'waiting'),
            { waitingFor: 'undone waiting message back on server outbox' },
          );
          const restored = waitingMessages(page.getState().chats.get(chat))[0]!;
          expect(restored.skills).toEqual([skillKey]);
          expect(restored.files).toHaveLength(1);
          expect(restored.text).toContain('/chat/guide');
        }
      } finally {
        leavePage();
      }
    },
  );

  it.each([
    'queue "after" with picture while AI works',
    'send "now" with picture while AI works (steers running turn)',
    'promote waiting "after" message with file to "now" and patch waiting text',
    'stop while AI works holds waiting "after" message across restart until promoted',
    'stop a single running tool step (stopStep) and finish the turn',
    'failed answer -> retry (beginAgain) and put-away across restart, plus interrupted run on restart',
  ] as const)('%s', async scenario => {
    const tag = `wl-${chats}`;
    if (scenario === 'queue "after" with picture while AI works') {
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chat, { clientId: 'w1', text: `working ${tag}`, when: 'now', setup: realSetup });
      await waitUntil(() => flujo.ai.isThinkingAbout(`working ${tag}`), { waitingFor: 'w1 thinking' });

      const bmpBytes = await fs.readFile(path.join(fixturesDir, 'sample.bmp'));
      const pic = await upload(`after-${tag}.bmp`, bmpBytes, 'image/bmp');
      await flujo.api().sendMessage(chat, { clientId: 'w2', text: `queued after ${tag}`, when: 'after', files: [pic] });
      expect((await open(chat)).outbox.map(e => `${e.clientId}:${e.when}`)).toEqual(['w2:after']);

      await flujo.ai.goOn(`working ${tag}`, 'Finished w1.');
      await flujo.ai.goOn(`queued after ${tag}`, 'Finished w2.');
      flujo.ai.thinks = false;
      await flujo.rest();

      expect(lastAiHeard()).toContain(`queued after ${tag}`);
      expect(lastAiHeard()).toContain(`after-${tag}.bmp`);
      expect(lastAiHeard()).toContain('image_url');
      await isSaid(['w1', 'w2']);
      await verifyFilesDownloadable(filesOf((await open(chat)).messages.find(m => m.id === 'w2')!), bmpBytes);
    } else if (scenario === 'send "now" with picture while AI works (steers running turn)') {
      const { encodeToolName } = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
        'backend/execution/flow/handlers/toolNamespace',
      );
      const listDirTool = encodeToolName('filesystem', 'list_dir');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chat, {
        clientId: 's1',
        text: `start steer ${tag}`,
        when: 'now',
        setup: { answerer: { kind: 'ai', id: 'played', name: 'played' }, apps: [{ server: 'filesystem' }], level: 'never' },
      });
      await waitUntil(() => flujo.ai.isThinkingAbout(`start steer ${tag}`), { waitingFor: 's1 thinking' });

      const bmpBytes = await fs.readFile(path.join(fixturesDir, 'sample.bmp'));
      const pic = await upload(`now-${tag}.bmp`, bmpBytes, 'image/bmp');
      await flujo.api().sendMessage(chat, { clientId: 's2', text: `steer now ${tag}`, when: 'now', files: [pic] });

      await flujo.ai.goOn(`start steer ${tag}`, [{ name: listDirTool, args: { path: process.env.FLUJO_DATA_DIR! } }]);
      await flujo.ai.goOn(`steer now ${tag}`, 'Heard steering with picture.');
      flujo.ai.thinks = false;
      await flujo.rest();

      expect(lastAiHeard()).toContain(`steer now ${tag}`);
      expect(lastAiHeard()).toContain(`now-${tag}.bmp`);
      await isSaid(['s1', 's2']);
    } else if (scenario === 'promote waiting "after" message with file to "now" and patch waiting text') {
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chat, { clientId: 'p1', text: `patch turn ${tag}`, when: 'now', setup: realSetup });
      await waitUntil(() => flujo.ai.isThinkingAbout(`patch turn ${tag}`), { waitingFor: 'p1 thinking' });

      const txt = await upload(`patch-${tag}.txt`, `Patch file content ${tag}`, 'text/plain');
      await flujo.api().sendMessage(chat, { clientId: 'p2', text: `old waiting ${tag}`, when: 'after', files: [txt] });
      await flujo.api().patchMessage(chat, 'p2', { text: `new waiting ${tag}` });
      expect((await open(chat)).outbox.find(e => e.clientId === 'p2')?.text).toBe(`new waiting ${tag}`);

      await flujo.api().patchMessage(chat, 'p2', { when: 'now' });
      await flujo.ai.goOn(`patch turn ${tag}`, 'Done p1.');
      if (flujo.ai.isThinkingAbout(`new waiting ${tag}`)) {
        await flujo.ai.goOn(`new waiting ${tag}`, 'Done p2.');
      }
      flujo.ai.thinks = false;
      await flujo.rest();

      expect(lastAiHeard()).toContain(`new waiting ${tag}`);
      expect(lastAiHeard()).toContain(`Patch file content ${tag}`);
    } else if (scenario === 'stop while AI works holds waiting "after" message across restart until promoted') {
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chat, { clientId: 'st1', text: `stop turn ${tag}`, when: 'now', setup: realSetup });
      await waitUntil(() => flujo.ai.isThinkingAbout(`stop turn ${tag}`), { waitingFor: 'st1 thinking' });
      await flujo.ai.begin(`stop turn ${tag}`, 'Partial...');
      const txt = await upload(`held-${tag}.txt`, `Held body ${tag}`, 'text/plain');
      await flujo.api().sendMessage(chat, { clientId: 'st2', text: `held after ${tag}`, when: 'after', files: [txt] });

      await flujo.api().stopChat(chat, { messages: ['st1'] });
      flujo.ai.thinks = false;
      await flujo.rest();

      // st2 must still be waiting (held), NOT sent automatically after Stop!
      expect((await open(chat)).outbox.map(e => e.clientId)).toEqual(['st2']);
      await flujo.restart();
      expect((await open(chat)).outbox.map(e => e.clientId)).toEqual(['st2']);

      // Promoting st2 to 'now' releases it and sends it with its file!
      await flujo.api().patchMessage(chat, 'st2', { when: 'now' });
      await flujo.rest();
      expect((await open(chat)).outbox).toEqual([]);
      expect(lastAiHeard()).toContain(`held after ${tag}`);
      expect(lastAiHeard()).toContain(`Held body ${tag}`);
    } else if (scenario === 'stop a single running tool step (stopStep) and finish the turn') {
      const { encodeToolName } = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
        'backend/execution/flow/handlers/toolNamespace',
      );
      const slowTool = encodeToolName('formapp', 'slow_step');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chat, {
        clientId: 'step1',
        text: `run slow step ${tag}`,
        when: 'now',
        setup: { answerer: { kind: 'ai', id: 'played', name: 'played' }, apps: [{ server: 'formapp' }], level: 'never' },
      });
      await flujo.ai.goOn(`run slow step ${tag}`, [{ name: slowTool, args: {} }]);
      let stepId = '';
      await waitUntil(async () => {
        const working = (await open(chat)).run?.steps.find(s => s.state === 'working');
        if (working) stepId = working.id;
        return Boolean(stepId);
      }, { waitingFor: 'slow_step to be working' });

      await flujo.api().stopStep(chat, stepId);
      await flujo.ai.goOn(`run slow step ${tag}`, 'Step stopped, continuing.');
      flujo.ai.thinks = false;
      await flujo.rest();

      const msgs = (await open(chat)).messages;
      expect(msgs.some(m => textOf(m).includes('Step stopped, continuing.'))).toBe(true);
    } else {
      // 1. Failed answer -> retry (beginAgain) across restart, then fail again -> put-away
      flujo.ai.refusesWith = 'Provider overloaded right now';
      const txt = await upload(`err-${tag}.txt`, `Error turn file ${tag}`, 'text/plain');
      await flujo.api().sendMessage(chat, { clientId: 'e1', text: `fail once ${tag}`, when: 'now', files: [txt], setup: realSetup });
      await flujo.rest();
      expect((await open(chat)).row.status).toBe('error');

      await flujo.restart();
      const matters = (await flujo.api().needsYou()).matters;
      expect(matters.some(m => m.id === matterOfEnd(chat))).toBe(true);

      await flujo.api().answerMatter(matterOfEnd(chat), { action: 'retry' });
      await flujo.rest();
      expect((await open(chat)).row.status).toBe('completed');
      expect(lastAiHeard()).toContain(`Error turn file ${tag}`);

      // Fail a second turn and put-away
      flujo.ai.refusesWith = 'Second error';
      await flujo.api().sendMessage(chat, { clientId: 'e2', text: `fail twice ${tag}`, when: 'now' });
      await flujo.rest();
      await flujo.api().answerMatter(matterOfEnd(chat), { action: 'put-away' });
      await flujo.rest();
      expect((await flujo.api().needsYou()).matters.some(m => m.id === matterOfEnd(chat))).toBe(false);

      // 2. Kill/restart FLUJO mid-run -> interrupted run recovers and next message goes on
      const cutChat = `${chat}-cut`;
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(cutChat, { clientId: 'c1', text: `mid-run ${tag}`, when: 'now', setup: realSetup });
      await waitUntil(() => flujo.ai.isThinkingAbout(`mid-run ${tag}`), { waitingFor: 'c1 mid-run' });
      flujo.ai.thinks = false;
      await flujo.restart();
      await flujo.api().sendMessage(cutChat, { clientId: 'c2', text: `after crash ${tag}`, when: 'now' });
      await flujo.rest();
      expect(lastAiHeard()).toContain(`after crash ${tag}`);
    }
  });
});

describe('versions, quotes across chats, assistant tool turns, list actions and two windows', () => {
  it.each([
    'correct an old message (turn 1 of 3 with files), switch across 3 versions, and delete a version without losing files',
    'quote words and carry files into the same chat and into another chat, surviving permanent deletion of source chat',
    'leave out an assistant tool-call turn (removes tool call and result together) and take back in',
    'pin/star, rename, archive/put away, search chats (title & body), delete with restore, and empty trash',
    'two windows open on the same chat share drafts and live answers; closing and reopening preserves draft and unsent message',
  ] as const)('%s', async scenario => {
    const tag = `vq-${chats}`;
    if (scenario.startsWith('correct an old message')) {
      const bmpBytes = await fs.readFile(path.join(fixturesDir, 'sample.bmp'));
      const pic1 = await upload(`v1-${tag}.bmp`, bmpBytes, 'image/bmp');
      const doc2 = await upload(`v2-${tag}.docx`, await fs.readFile(path.join(fixturesDir, 'sample.docx')),
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document');

      await flujo.api().sendMessage(chat, { clientId: 'm1', text: `turn1 ${tag}`, when: 'now', files: [pic1], setup: realSetup });
      await flujo.rest();
      await flujo.api().sendMessage(chat, { clientId: 'm2', text: `turn2 ${tag}`, when: 'now', files: [doc2] });
      await flujo.rest();
      await flujo.api().sendMessage(chat, { clientId: 'm3', text: `turn3 ${tag}`, when: 'now' });
      await flujo.rest();

      // Correct turn 1 (old message!) twice -> 3 versions!
      const msg1Files = filesOf((await open(chat)).messages.find(m => m.id === 'm1')!);
      const v2 = `${chat}-v2`;
      await flujo.api().correctMessage(chat, 'm1', v2);
      await flujo.api().sendMessage(v2, { clientId: 'm1-v2', text: `turn1 v2 ${tag}`, when: 'now', files: msg1Files });
      await flujo.rest();

      const v3 = `${chat}-v3`;
      await flujo.api().correctMessage(v2, 'm1-v2', v3);
      await flujo.api().sendMessage(v3, { clientId: 'm1-v3', text: `turn1 v3 ${tag}`, when: 'now', files: filesOf((await open(v2)).messages.find(m => m.id === 'm1-v2')!) });
      await flujo.rest();

      const v3Snap = await open(v3);
      const versions = versionsOfMessage(v3Snap.row.versions ?? [], 'm1-v3');
      expect(versions.map(v => v.chat)).toEqual([chat, v2, v3]);

      // Also correct turn 2 in original chat (so turn 1's pic1 is an EARLIER message), then dropVersion(chat)!
      const vTurn2 = `${chat}-t2edit`;
      await flujo.api().correctMessage(chat, 'm2', vTurn2);
      await flujo.api().sendMessage(vTurn2, { clientId: 'm2-new', text: `turn2 new ${tag}`, when: 'now' });
      await flujo.rest();

      await flujo.api().dropVersion(chat);
      await verifyFilesDownloadable(filesOf((await open(v2)).messages.find(m => m.id === 'm1-v2')!), bmpBytes);
      await verifyFilesDownloadable(filesOf((await open(v3)).messages.find(m => m.id === 'm1-v3')!), bmpBytes);
      await verifyFilesDownloadable(filesOf((await open(vTurn2)).messages.find(m => m.id === 'm1')!), bmpBytes);
    } else if (scenario.startsWith('quote words and carry files')) {
      const pdfBytes = await fs.readFile(path.join(fixturesDir, 'sample.pdf'));
      const pdf = await upload(`quote-${tag}.pdf`, pdfBytes, 'application/pdf');
      await flujo.api().sendMessage(chat, { clientId: 'q1', text: `Important insight ${tag}`, when: 'now', files: [pdf], setup: realSetup });
      await flujo.rest();

      const q1Msg = (await open(chat)).messages.find(m => m.id === 'q1')!;
      const quoteBlock = `> ${textOf(q1Msg)}`;
      const q1Files = filesOf(q1Msg);

      // Quote + carry file into the SAME chat
      await flujo.api().sendMessage(chat, { clientId: 'q-same', text: `${quoteBlock}\n\nElaborate in same ${tag}`, when: 'now', files: q1Files });
      await flujo.rest();
      expect(lastAiHeard()).toContain(`Important insight ${tag}`);
      expect(lastAiHeard()).toContain(`quote-${tag}.pdf`);

      // Quote + carry file into ANOTHER chat, then permanently delete source chat!
      const otherChat = `${chat}-other`;
      await flujo.api().sendMessage(otherChat, {
        clientId: 'q-other',
        text: `${quoteBlock}\n\nContinue in other ${tag}`,
        when: 'now',
        files: q1Files,
        setup: realSetup,
      });
      await flujo.rest();
      expect(lastAiHeard()).toContain(`Important insight ${tag}`);
      expect(lastAiHeard()).toContain(`quote-${tag}.pdf`);

      await flujo.api().deleteChats([chat]);
      await flujo.api().deleteForGood([chat]);
      await verifyFilesDownloadable(filesOf((await open(otherChat)).messages.find(m => m.id === 'q-other')!), pdfBytes);
    } else if (scenario.startsWith('leave out an assistant tool-call turn')) {
      const { encodeToolName } = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
        'backend/execution/flow/handlers/toolNamespace',
      );
      const listDirTool = encodeToolName('filesystem', 'list_dir');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chat, {
        clientId: 'lt1',
        text: `call tool ${tag}`,
        when: 'now',
        setup: { answerer: { kind: 'ai', id: 'played', name: 'played' }, apps: [{ server: 'filesystem' }], level: 'never' },
      });
      await flujo.ai.goOn(`call tool ${tag}`, [{ name: listDirTool, args: { path: process.env.FLUJO_DATA_DIR! } }]);
      await flujo.ai.goOn(`call tool ${tag}`, `Tool answer marker ${tag}`);
      flujo.ai.thinks = false;
      await flujo.rest();

      const snap = await open(chat);
      const toolCallMsg = snap.messages.find(m => m.role === 'assistant' && (m.tool_calls?.length ?? 0) > 0)!;
      const finalAsstMsg = snap.messages.find(m => m.role === 'assistant' && textOf(m).includes(`Tool answer marker ${tag}`))!;

      await flujo.api().leaveOut(chat, toolCallMsg.id, true);
      await flujo.api().leaveOut(chat, finalAsstMsg.id, true);

      await flujo.api().sendMessage(chat, { clientId: 'lt2', text: `after leaving out tool ${tag}`, when: 'now' });
      await flujo.rest();
      const rawWire = flujo.ai.told.at(-1)!;
      expect(rawWire).not.toContain('"role":"tool"');
      expect(rawWire).not.toContain(`Tool answer marker ${tag}`);

      await flujo.api().leaveOut(chat, toolCallMsg.id, false);
      await flujo.api().leaveOut(chat, finalAsstMsg.id, false);
      await flujo.api().sendMessage(chat, { clientId: 'lt3', text: `after restoring tool ${tag}`, when: 'now' });
      await flujo.rest();
      expect(flujo.ai.told.at(-1)!).toContain('"role":"tool"');
      expect(lastAiHeard()).toContain(`Tool answer marker ${tag}`);
    } else if (scenario.startsWith('pin/star')) {
      const uniqueWord = `xylophone${chats}zebrafish`;
      await flujo.api().sendMessage(chat, { clientId: 'l1', text: `Body holds ${uniqueWord}`, when: 'now', setup: realSetup });
      await flujo.rest();

      await flujo.api().renameChat(chat, `Renamed ${tag}`);
      await flujo.api().markChats([chat], { pinned: true });
      expect((await open(chat)).row).toMatchObject({ title: `Renamed ${tag}`, pinned: true });

      // Title search & body search
      const byTitle = await flujo.api().list({ q: `Renamed ${tag}` });
      expect([...Object.values(byTitle.groups).flat(), ...byTitle.rows].some(r => r.id === chat)).toBe(true);
      await waitUntil(
        async () => (await flujo.api().searchChats({ q: uniqueWord })).hits.some(h => h.chat.id === chat),
        { waitingFor: 'body search worker to index chat' },
      );

      // Archive / unarchive
      await flujo.api().markChats([chat], { archivedAt: Date.now() });
      expect((await flujo.api().list({ view: 'archived' })).rows.some(r => r.id === chat)).toBe(true);
      await flujo.api().markChats([chat], { archivedAt: null, pinned: false });
      expect((await open(chat)).row.pinned).toBeFalsy();

      // Delete -> appears in trash -> restore -> delete -> emptyTrash
      await flujo.api().deleteChats([chat]);
      expect((await flujo.api().list({ view: 'deleted' })).rows.some(r => r.id === chat)).toBe(true);
      await flujo.api().restoreChats([chat]);
      expect((await open(chat)).row.title).toBe(`Renamed ${tag}`);

      const tempTrash = `${chat}-trash`;
      await flujo.api().sendMessage(tempTrash, { clientId: 'tr1', text: 'throw me away', when: 'now', setup: realSetup });
      await flujo.rest();
      await flujo.api().deleteChats([tempTrash]);
      await flujo.api().emptyTrash({ q: 'Named' });
      await flujo.api().deleteForGood([tempTrash]).catch(() => undefined);
      expect((await flujo.api().list({ view: 'deleted' })).rows.some(r => r.id === tempTrash)).toBe(false);
    } else {
      // Two windows sharing one StandInDevice + closing and reopening
      const sharedDevice = new StandInDevice();
      const win1 = createChatStore(flujo.api(), sharedDevice.storage());
      const win2 = createChatStore(flujo.api(), sharedDevice.storage());
      const stop1 = win1.start();
      const stop2 = win2.start();
      try {
        await flujo.api().sendMessage(chat, { clientId: 'tw1', text: `hello two windows ${tag}`, when: 'now', setup: realSetup });
        await flujo.rest();

        win1.openChat(chat);
        win2.openChat(chat);
        await waitUntil(() => messageOf(win1.getState(), chat, 'tw1') !== undefined && messageOf(win2.getState(), chat, 'tw1') !== undefined,
          { waitingFor: 'both windows to load tw1' });

        // Draft typed in win1 appears in win2
        win1.changeDraft(chat, { text: `shared draft ${tag}` });
        await waitUntil(() => win2.getState().drafts.get(chat)?.text === `shared draft ${tag}`, { waitingFor: 'win2 draft sync' });

        // Message sent from win1 appears live in win2
        win1.send(chat, { text: `from win1 ${tag}`, when: 'now' });
        await waitUntil(
          () => (win2.getState().chats.get(chat)?.pages.flatMap(p => p.messages) ?? []).some(m => textOf(m).includes(`from win1 ${tag}`)),
          { waitingFor: 'win2 live SSE update' },
        );

        // Type a draft on NEW_CHAT, close both windows, open a fresh window -> draft is preserved!
        win1.changeDraft(NEW_CHAT, { text: `kept across close ${tag}` });
      } finally {
        stop1();
        stop2();
      }
      const win3 = createChatStore(flujo.api(), sharedDevice.storage());
      const stop3 = win3.start();
      try {
        await waitUntil(() => win3.getState().drafts.get(NEW_CHAT)?.text === `kept across close ${tag}`, { waitingFor: 'win3 to reload saved draft' });
      } finally {
        stop3();
      }
    }
  });
});

describe('approvals, questions, forms, goals, shortening, setup changes, multi-step/helper/automation & memory agents', () => {
  it.each([
    'tool approval (approve and reject with reason) survives restart while waiting',
    'question and form cards survive restart while waiting, and a new message with file overrides an open question',
    'set, hold, resume and clear a chat goal (/goal) across turns and restart',
    'set a goal (/goal) with an attached file in an existing chat sends the file and sets the goal',
    'shorten chat (/compact) on a talk with a long document -> folds into checkpoint & archive, and branching keeps owned URIs',
    'change AI, folder, instructions and approval level mid-chat, save as a multi-step agent, and recover when AI or agent is deleted',
    'chat with an agent with memory (Jim): send file, queue while busy, stop and go on, and handle deleted memory agent',
    'chat of an automation and chat of a helper (subflow): correcting a message with a file starts an independent chat',
  ] as const)('%s', async scenario => {
    const tag = `ag-${chats}`;
    if (scenario.startsWith('tool approval')) {
      const folder = path.join(process.env.FLUJO_DATA_DIR!, '..', `appr-${chats}`);
      await fs.mkdir(folder, { recursive: true });
      const { addProject } = flujo.part<typeof import('@/backend/services/projects/projectStore')>(
        'backend/services/projects/projectStore',
      );
      const project = await addProject(folder);
      try {
        const { encodeToolName } = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
          'backend/execution/flow/handlers/toolNamespace',
        );
        const writeFileTool = encodeToolName('filesystem', 'write_file');
        const target = path.join(folder, 'approved.txt');

        flujo.ai.thinks = true;
        await flujo.api().sendMessage(chat, {
          clientId: 'ap1',
          text: `need approval ${tag}`,
          when: 'now',
          setup: {
            answerer: { kind: 'ai', id: 'played', name: 'played' },
            apps: [{ server: 'filesystem' }],
            folder: { path: folder, name: 'appr' },
            level: 'ask',
          },
        });
        await flujo.ai.goOn(`need approval ${tag}`, [{ name: writeFileTool, args: { path: target, content: 'approved!', mode: 'overwrite' } }]);

        let approvalId = '';
        await waitUntil(async () => {
          const found = (await flujo.api().needsYou()).matters.find(m => m.chat === chat && m.kind === 'approval');
          if (found) approvalId = found.id;
          return Boolean(approvalId);
        }, { waitingFor: 'approval matter' });
        await untilWaitingIsSaved(chat);

        // Restart FLUJO while waiting for approval -> approval is STILL waiting and approving executes the tool!
        flujo.ai.thinks = false;
        await flujo.restart();
        flujo.ai.thinks = true;
        const afterRestart = (await flujo.api().needsYou()).matters.find(m => m.chat === chat && m.kind === 'approval');
        expect(afterRestart).toBeDefined();
        await flujo.api().answerMatter(afterRestart!.id, { action: 'approve' });
        await flujo.ai.goOn(`need approval ${tag}`, 'Approved and written.');

        // Second turn: reject with reason -> AI hears reason!
        await flujo.api().sendMessage(chat, { clientId: 'ap2', text: `second approval ${tag}`, when: 'now' });
        await flujo.ai.goOn(`second approval ${tag}`, [{ name: writeFileTool, args: { path: target, content: 'nope', mode: 'overwrite' } }]);
        let rejectId = '';
        await waitUntil(async () => {
          const found = (await flujo.api().needsYou()).matters.find(m => m.chat === chat && m.kind === 'approval');
          if (found) rejectId = found.id;
          return Boolean(rejectId);
        }, { waitingFor: 'second approval matter' });
        await flujo.api().answerMatter(rejectId, { action: 'reject', reason: 'Keep approved.txt untouched' });
        await flujo.ai.goOn(`second approval ${tag}`, 'Understood rejection.');
        flujo.ai.thinks = false;
        await flujo.rest();

        expect(lastAiHeard()).toContain('Keep approved.txt untouched');
        expect(await fs.readFile(target, 'utf8')).toBe('approved!');
      } finally {
        const store = flujo.part<typeof import('@/backend/services/projects/projectStore')>('backend/services/projects/projectStore');
        await store.removeProject(project).catch(() => undefined);
        await fs.rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined);
      }
    } else if (scenario.startsWith('question and form cards')) {
      // 1. Question card -> survives restart -> answered
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chat, { clientId: 'qu1', text: `ask question ${tag}`, when: 'now', setup: realSetup });
      await flujo.ai.goOn(`ask question ${tag}`, [
        { name: 'question', args: { questions: [{ prompt: 'Pick colour?', options: ['Blue', 'Green'] }] } },
      ]);
      await waitUntil(async () => (await flujo.api().needsYou()).matters.some(m => m.chat === chat && m.kind === 'question'),
        { waitingFor: 'question matter' });
      await untilWaitingIsSaved(chat);

      flujo.ai.thinks = false;
      await flujo.restart();
      flujo.ai.thinks = true;
      const qMatter = (await flujo.api().needsYou()).matters.find(m => m.chat === chat && m.kind === 'question')!;
      expect(qMatter).toBeDefined();
      await flujo.api().answerMatter(qMatter.id, { action: 'answer', answers: [['Blue']] });
      await flujo.ai.goOn(`ask question ${tag}`, 'Chose Blue.');
      flujo.ai.thinks = false;
      await flujo.rest();

      // 2. Open question overridden by sending a new message with a file!
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chat, { clientId: 'qu2', text: `ask again ${tag}`, when: 'now' });
      await flujo.ai.goOn(`ask again ${tag}`, [
        { name: 'question', args: { questions: [{ prompt: 'Still there?', options: ['Yes'] }] } },
      ]);
      await waitUntil(async () => (await flujo.api().needsYou()).matters.some(m => m.chat === chat && m.kind === 'question'),
        { waitingFor: 'second question matter' });
      const overrideFile = await upload(`override-${tag}.txt`, `Override body ${tag}`, 'text/plain');
      await flujo.api().sendMessage(chat, { clientId: 'qu3', text: `instead do this ${tag}`, when: 'now', files: [overrideFile] });
      await flujo.ai.goOn(`instead do this ${tag}`, 'Overrode question with file.');
      flujo.ai.thinks = false;
      await flujo.rest();

      // 3. Form (elicitation/create) card -> submit!
      flujo.ai.thinks = true;
      const formChat = `${chat}-form`;
      const { encodeToolName } = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
        'backend/execution/flow/handlers/toolNamespace',
      );
      const askFormTool = encodeToolName('formapp', 'ask_form');
      await flujo.api().sendMessage(formChat, {
        clientId: 'fm1',
        text: `open form ${tag}`,
        when: 'now',
        setup: { answerer: { kind: 'ai', id: 'played', name: 'played' }, apps: [{ server: 'formapp' }], level: 'never' },
      });
      await flujo.ai.goOn(`open form ${tag}`, [{ name: askFormTool, args: {} }]);
      let formMatterId = '';
      await waitUntil(async () => {
        const found = (await flujo.api().needsYou()).matters.find(m => m.chat === formChat && m.kind === 'form');
        if (found) formMatterId = found.id;
        return Boolean(formMatterId);
      }, { waitingFor: 'form matter' });
      await flujo.api().answerMatter(formMatterId, { action: 'submit', content: { city: 'Bogota' } });
      await flujo.ai.goOn(`open form ${tag}`, 'Shipped to Bogota.');
      flujo.ai.thinks = false;
      await flujo.rest();
      expect(lastAiHeard()).toContain('Bogota');
    } else if (scenario.startsWith('set, hold, resume and clear a chat goal')) {
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chat, { clientId: 'g1', text: `begin goal chat ${tag}`, when: 'now', setup: realSetup });
      await waitUntil(() => flujo.ai.isThinkingAbout(`begin goal chat ${tag}`), { waitingFor: 'g1 thinking' });

      await chatService.setChatGoal(chat, `Finish report ${tag}`);
      // Hold goal while turn 1 works, finish turn 1, verify paused across restart, then resume!
      const paused = await chatService.updateChatGoal(chat, 'pause');
      expect(paused.goal?.state).toBe('paused');
      await flujo.ai.goOn(`begin goal chat ${tag}`, 'Ready for goal.');
      flujo.ai.thinks = false;
      await flujo.rest();

      await flujo.restart();
      expect(await flujo.api().goal(chat)).toMatchObject({ state: 'paused', text: `Finish report ${tag}` });

      flujo.ai.thinks = true;
      await chatService.updateChatGoal(chat, 'resume');
      await waitUntil(() => flujo.ai.isThinkingAbout(`Finish report ${tag}`), { waitingFor: 'goal round' });
      await flujo.ai.goOn(`Finish report ${tag}`, 'Completed all sections.\nGOAL ACHIEVED');
      flujo.ai.thinks = false;
      await flujo.rest();

      await waitUntil(async () => (await flujo.api().goal(chat))?.state === 'achieved', { waitingFor: 'goal achieved' });
      await chatService.clearChatGoal(chat);
      expect(await flujo.api().goal(chat)).toBeNull();
    } else if (scenario.startsWith('set a goal (/goal) with an attached file in an existing chat')) {
      await flujo.api().sendMessage(chat, { clientId: 'gf0', text: `open chat ${tag}`, when: 'now', setup: realSetup });
      await flujo.rest();

      const device = new StandInDevice();
      const page = createChatStore(flujo.api(), device.storage());
      const leavePage = page.start();
      try {
        page.openChat(chat);
        await waitUntil(() => Boolean(page.getState().chats.get(chat)?.setup), { waitingFor: 'existing chat loaded' });

        const uploaded = await upload(`spec-${tag}.txt`, `GoalSpecPayload_${tag}`, 'text/plain');
        page.changeDraft(chat, {
          text: `/goal Ship spec ${tag}`,
          files: [{ id: uploaded.id, name: uploaded.name, size: uploaded.size ?? 0, type: 'text/plain', reference: uploaded }],
        });

        const commands = createBoxCommands({
          box: chat,
          chatId: chat,
          setup: realSetup,
          store: page,
          words: { t: key => key, tp: key => key, formatNumber: value => String(value) },
          onSend(words) {
            const { mentions, files: draftFiles, skills: chosen } = page.getState().drafts.get(chat) ?? {};
            page.send(chat, {
              text: words,
              mentions,
              files: draftFiles?.length ? draftFiles : undefined,
              skills: chosen,
              when: 'now',
            });
            return chat;
          },
        });

        flujo.ai.thinks = true;
        const written = page.getState().drafts.get(chat)!;
        const found = commands.find(written.text)!;
        expect(found.command.id).toBe('goal');
        await commands.run(found.command, found.args, written);

        expect(page.getState().drafts.get(chat)).toBeUndefined();
        await waitUntil(() => flujo.ai.isThinkingAbout(`GoalSpecPayload_${tag}`), {
          waitingFor: 'AI to hear attached file with /goal in existing chat',
        });
        expect(await flujo.api().goal(chat)).toMatchObject({ state: 'active', text: `Ship spec ${tag}` });
        await flujo.ai.goOn(`GoalSpecPayload_${tag}`, 'Implemented spec.\nGOAL ACHIEVED');
        flujo.ai.thinks = false;
        await flujo.rest();

        await waitUntil(async () => (await flujo.api().goal(chat))?.state === 'achieved', { waitingFor: 'goal with file achieved' });
        await flujo.restart();
        const saved = await flujo.api().openChat(chat, {});
        expect(saved.messages.flatMap(filesOf).map(f => f.name)).toContain(`spec-${tag}.txt`);
        expect(await flujo.api().goal(chat)).toMatchObject({ state: 'achieved', text: `Ship spec ${tag}` });
      } finally {
        leavePage();
      }
    } else if (scenario.startsWith('shorten chat (/compact)')) {
      const { saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
      await saveItem(StorageKey.SPEECH_SETTINGS, { chatAttachments: { maxTextCharacters: 5_000 } });
      const bytes = await documentOf(1_200);
      const doc = await upload(`compact-${tag}.docx`, bytes, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');

      await flujo.api().sendMessage(chat, { clientId: 'cm1', text: `Always cite plan ${tag}.`, when: 'now', files: [doc], setup: realSetup });
      await flujo.rest();
      await flujo.api().sendMessage(chat, { clientId: 'cm2', text: `UniqueEarlierFact_${tag} details ` + 'word '.repeat(500), when: 'now' });
      await flujo.rest();
      await flujo.api().sendMessage(chat, { clientId: 'cm3', text: `Third turn ${tag}`, when: 'now' });
      await flujo.rest();

      const req = await chatService.requestCompaction(chat);
      expect(req.status).toBe('requested');

      // Next turn executes the manual compaction fold & writes archive!
      await flujo.api().sendMessage(chat, { clientId: 'cm4', text: `after compact ${tag}`, when: 'now' });
      await flujo.rest();

      // Branch after compaction, permanently delete original chat, and verify branch AI can search its own copied archive!
      const branchId = `${chat}-cbranch`;
      await flujo.api().branchChat(chat, 'cm4', branchId);
      await flujo.api().deleteChats([chat]);
      await flujo.api().deleteForGood([chat]);

      flujo.ai.thinks = true;
      await flujo.api().sendMessage(branchId, { clientId: 'cm5', text: `search archive ${tag}`, when: 'now' });
      await waitUntil(() => flujo.ai.isThinkingAbout(`search archive ${tag}`), { waitingFor: 'branch compact turn' });
      const archiveMatch = lastAiHeard().match(/the archive (flujo:\/\/run\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+)/);
      expect(archiveMatch?.[1]).toMatch(new RegExp(`^flujo://run/${branchId}/`));
      await flujo.ai.goOn(`search archive ${tag}`, [
        { name: 'read_resource', args: { uri: archiveMatch![1], search_text: `UniqueEarlierFact_${tag}` } },
      ]);
      await flujo.ai.goOn(`search archive ${tag}`, 'Found archived fact.');
      flujo.ai.thinks = false;
      await flujo.rest();
      expect(lastAiHeard()).toContain(`UniqueEarlierFact_${tag}`);
    } else if (scenario.startsWith('change AI, folder')) {
      const folder = path.join(process.env.FLUJO_DATA_DIR!, '..', `mid-${chats}`);
      await fs.mkdir(folder, { recursive: true });
      const { addProject } = flujo.part<typeof import('@/backend/services/projects/projectStore')>('backend/services/projects/projectStore');
      const project = await addProject(folder);
      try {
        // Create a temporary AI and a multi-step saved agent
        const { loadItem, saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
        const models = await loadItem<Array<Record<string, unknown>>>(StorageKey.MODELS, []);
        await saveItem(StorageKey.MODELS, [...models, { ...models[0], id: `temp-ai-${chats}`, name: 'Temp AI' }]);

        await flujo.api().sendMessage(chat, {
          clientId: 'su1',
          text: `start temp ai ${tag}`,
          when: 'now',
          setup: { answerer: { kind: 'ai', id: `temp-ai-${chats}`, name: 'Temp AI' }, apps: [], level: 'never' },
        });
        await flujo.rest();

        // Delete Temp AI -> chat reports missing AI, then person changes setup mid-chat (new AI + folder + instructions + level)!
        await saveItem(StorageKey.MODELS, models);
        expect((await open(chat)).setup.missing).toBeDefined();

        await flujo.api().changeSetup(chat, {
          answerer: { kind: 'ai', id: 'played-two', name: 'Played Two' },
          apps: [{ server: 'filesystem' }],
          folder: { path: folder, name: 'mid' },
          instructions: `Custom rule ${tag}`,
          level: 'matters',
        });
        await flujo.api().sendMessage(chat, { clientId: 'su2', text: `with new setup ${tag}`, when: 'now' });
        await flujo.rest();
        expect(lastAiHeard()).toContain(`Custom rule ${tag}`);
        expect((await open(chat)).setup).toMatchObject({
          answerer: { kind: 'ai', id: 'played-two' },
          instructions: `Custom rule ${tag}`,
          level: 'matters',
        });

        // Save setup as a reusable agent and chat with it!
        const saved = await flujo.api().saveAsAgent(chat, randomUUID(), `Saved Agent ${tag}`);
        const agentChat = `${chat}-saved`;
        await flujo.api().sendMessage(agentChat, {
          clientId: 'sa1',
          text: `hello saved agent ${tag}`,
          when: 'now',
          setup: { answerer: { kind: 'agent', id: saved.id, name: saved.name }, apps: [], level: 'never' },
        });
        await flujo.rest();
        expect(lastAiHeard()).toContain(`Custom rule ${tag}`);

        // Also run a 2-step flow (step1 -> step2)
        const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
        const twoStepId = `two-step-${chats}`;
        const mkNode = (id: string, type: string, properties: Record<string, unknown> = {}) =>
          ({ id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } });
        await flowService.saveFlow({
          id: twoStepId,
          name: `Two Step ${tag}`,
          nodes: [
            mkNode('start', 'start'),
            mkNode('step1', 'process', { name: 'Drafter', boundModel: 'played', promptTemplate: 'Draft step.' }),
            mkNode('step2', 'process', { name: 'Reviewer', boundModel: 'played-two', promptTemplate: `Review step ${tag}.` }),
          ],
          edges: [
            { id: 'e1', source: 'start', target: 'step1', data: { edgeType: 'standard' } },
            { id: 'e2', source: 'step1', target: 'step2', data: { edgeType: 'standard' } },
          ],
        } as unknown as Flow);

        const multiChat = `${chat}-multi`;
        flujo.ai.thinks = true;
        await flujo.api().sendMessage(multiChat, {
          clientId: 'ms1',
          text: `run multi ${tag}`,
          when: 'now',
          setup: { answerer: { kind: 'agent', id: twoStepId, name: `Two Step ${tag}` }, apps: [], level: 'never' },
        });
        await flujo.ai.goOn(`run multi ${tag}`, [{ name: 'handoff_to_step2', args: {} }]);
        await flujo.ai.goOn(`Review step ${tag}.`, 'Reviewed.');
        flujo.ai.thinks = false;
        await flujo.rest();
        expect(lastAiHeard()).toContain(`Review step ${tag}.`);
      } finally {
        const store = flujo.part<typeof import('@/backend/services/projects/projectStore')>('backend/services/projects/projectStore');
        await store.removeProject(project).catch(() => undefined);
        await fs.rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined);
      }
    } else if (scenario.startsWith('chat with an agent with memory')) {
      hasPersonaDispatches = true;
      const { TEST_ROLE_VERSION_ID } = require('../enduringAgents/fixtures/personaFactory') as typeof import('../enduringAgents/fixtures/personaFactory');
      const created = await fetch('/v1/personas', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: `Jim ${tag}`, roleVersionId: TEST_ROLE_VERSION_ID, idempotencyKey: `jim-${tag}`, autonomyLevel: 'locked' }),
      });
      expect(created.status).toBe(201);
      const { persona } = await created.json() as { persona: { id: string; name: string } };
      const jimSetup: ChatSetup = { answerer: { kind: 'memory', id: persona.id, name: persona.name }, apps: [], level: 'never' };

      const bmpBytes = await fs.readFile(path.join(fixturesDir, 'sample.bmp'));
      const pic = await upload(`jim-${tag}.bmp`, bmpBytes, 'image/bmp');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chat, { clientId: 'j1', text: `hi jim ${tag}`, when: 'after', files: [pic], setup: jimSetup });
      await waitUntil(() => flujo.ai.isThinkingAbout(`hi jim ${tag}`), { waitingFor: 'Jim thinking about j1' });
      expect(lastAiHeard()).toContain(`jim-${tag}.bmp`);

      // Queue second message while Jim is busy, then stop Jim -> second stays held until promoted!
      await flujo.api().sendMessage(chat, { clientId: 'j2', text: `second for jim ${tag}`, when: 'after' });
      await flujo.api().stopChat(chat, { messages: ['j1'] });
      flujo.ai.thinks = false;

      const dispatcher = flujo.part<typeof import('@/backend/services/enduringAgents/personaDispatcher')>(
        'backend/services/enduringAgents/personaDispatcher',
      );
      await waitUntil(async () => {
        await dispatcher.reconcilePersonaFlowDispatches();
        return (await dispatcher.listPersonaFlowDispatches(persona.id)).every(d => d.state !== 'running');
      }, { waitingFor: 'Jim stopped' });

      await flujo.api().patchMessage(chat, 'j2', { when: 'now' });
      await waitUntil(async () => (await userMessages(chat)).some(m => m.id === 'j2'), { waitingFor: 'Jim answered j2' });

      // Delete Jim -> chat still opens with its files, and switching to regular AI lets the chat go on!
      const { deletePersona, PersonaDeletionConflictError, previewPersonaDeletion } = flujo.part<
        typeof import('@/backend/services/enduringAgents')
      >('backend/services/enduringAgents');
      await waitUntil(async () => {
        const { previewToken } = await previewPersonaDeletion(persona.id);
        return deletePersona(persona.id, { previewToken, archivePolicy: 'anonymize', confirmation: 'DELETE' }).then(
          () => true,
          error => {
            if (error instanceof PersonaDeletionConflictError) return false;
            throw error;
          },
        );
      }, { waitingFor: 'Jim to be deleted' });
      await verifyFilesDownloadable(filesOf((await open(chat)).messages.find(m => m.id === 'j1')!), bmpBytes);
      await flujo.api().changeSetup(chat, secondAi);
      await flujo.api().sendMessage(chat, { clientId: 'j3', text: `after jim deleted ${tag}`, when: 'now' });
      await flujo.rest();
      expect(lastAiHeard()).toContain(`after jim deleted ${tag}`);
    } else {
      // Chat of a helper (subflow) and chat of an automation: correcting starts an independent chat with its own file copies!
      const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
      const helperFlowId = `parent-flow-${chats}`;
      const mkNode = (id: string, type: string, properties: Record<string, unknown> = {}) =>
        ({ id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } });
      await flowService.saveFlow({
        id: helperFlowId,
        name: `With Helper ${tag}`,
        nodes: [
          mkNode('start', 'start'),
          mkNode('sub', 'subflow', { name: 'Helper', subflowId: 'agent' }),
        ],
        edges: [{ id: 'e1', source: 'start', target: 'sub', data: { edgeType: 'standard' } }],
      } as unknown as Flow);

      const txt = await upload(`auto-${tag}.txt`, `Helper & automation file ${tag}`, 'text/plain');
      await flujo.api().sendMessage(chat, {
        clientId: 'h1',
        text: `ask parent ${tag}`,
        when: 'now',
        files: [txt],
        setup: { answerer: { kind: 'agent', id: helperFlowId, name: `With Helper ${tag}` }, apps: [], level: 'never' },
      });
      await flujo.rest();

      const helpers = await flujo.api().helpers(chat);
      expect(helpers.length).toBeGreaterThan(0);
      const helperId = helpers[0]!.id;
      const helperUsers = await userMessages(helperId);
      expect(helperUsers.length).toBeGreaterThan(0);

      // Correcting a message in a helper chat creates a standalone chat (not a version of the helper!)
      const fromHelper = `${helperId}-standalone`;
      await flujo.api().correctMessage(helperId, helperUsers[0]!.id, fromHelper);
      await flujo.api().sendMessage(fromHelper, { clientId: 'fh1', text: `standalone from helper ${tag}`, when: 'now' });
      await flujo.rest();
      expect((await open(helperId)).row.versions).toBeUndefined();
      expect((await open(fromHelper)).row.versions).toBeUndefined();

      // Mark a chat as an automation run (`plannedExecutionId`) with a file, and correct it -> standalone chat with file!
      const autoChat = `${chat}-auto`;
      const autoFile = await upload(`sched-${tag}.txt`, `Automation secret ${tag}`, 'text/plain');
      await flujo.api().sendMessage(autoChat, { clientId: 'au1', text: `scheduled run ${tag}`, when: 'now', files: [autoFile], setup: realSetup });
      await flujo.rest();
      const { loadConversationState } = flujo.part<typeof import('@/backend/execution/flow/loadConversationState')>('backend/execution/flow/loadConversationState');
      const { persistConversationState } = flujo.part<typeof import('@/backend/execution/flow/persistConversationState')>('backend/execution/flow/persistConversationState');
      const autoState = (await loadConversationState(autoChat))!;
      autoState.source = 'schedule';
      autoState.plannedExecutionId = `exec-${tag}`;
      await persistConversationState(`conversations/${autoChat}` as StorageKey, autoState);

      const fromAuto = `${autoChat}-copy`;
      const auMsg = (await open(autoChat)).messages.find(m => m.id === 'au1')!;
      await flujo.api().correctMessage(autoChat, 'au1', fromAuto);
      await flujo.api().sendMessage(fromAuto, { clientId: 'fa1', text: `from automation ${tag}`, when: 'now', files: filesOf(auMsg) });
      await flujo.rest();
      expect((await open(fromAuto)).row.versions).toBeUndefined();
      expect(lastAiHeard()).toContain(`Automation secret ${tag}`);
    }
  });
});

describe('copied chats and their stored resources', () => {
  it('reads a long app tool result by the address in its text in corrected, answer-again, continued and copy-of-copy chats, before and after deleting earlier chats for good', async () => {
    const tag = `tr-${chats}`;
    const { updateToolResultLimitSettings } = flujo.part<typeof import('@/backend/services/runResources')>(
      'backend/services/runResources',
    );
    const { encodeToolName } = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
      'backend/execution/flow/handlers/toolNamespace',
    );
    const bigTool = encodeToolName('formapp', 'big_output');
    await updateToolResultLimitSettings({
      toolResultTruncationEnabled: true,
      toolResultLimitMode: 'custom',
      toolResultMaxBytes: 4096,
    });
    try {
      const appSetup: ChatSetup = {
        answerer: { kind: 'ai', id: 'played', name: 'played' },
        apps: [{ server: 'formapp' }],
        level: 'never',
      };

      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chat, { clientId: 'm1', text: `call big tool ${tag}`, when: 'now', setup: appSetup });
      await flujo.ai.goOn(`call big tool ${tag}`, [{ name: bigTool, args: { tag } }]);
      await flujo.ai.goOn(`call big tool ${tag}`, 'Got preview.');
      flujo.ai.thinks = false;
      await flujo.rest();

      const uriMatch = lastAiHeard().match(/flujo:\/\/run\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+/);
      expect(uriMatch?.[0]).toMatch(new RegExp(`^flujo://run/${chat}/`));
      const originalToolUri = uriMatch![0];
      expect(lastAiHeard()).not.toContain(`SECRET_MIDDLE_${tag}`);

      await flujo.api().sendMessage(chat, { clientId: 'm2', text: `second turn ${tag}`, when: 'now' });
      await flujo.rest();

      // 1. Corrected chat
      const corrected = `${chat}-corr`;
      await flujo.api().correctMessage(chat, 'm2', corrected);
      await flujo.api().sendMessage(corrected, { clientId: 'm2-corr', text: `corrected turn ${tag}`, when: 'now' });
      await flujo.rest();

      // 2. Answer again chat
      const again = `${chat}-again`;
      await flujo.api().correctMessage(chat, 'm2', again, true);
      await flujo.api().sendMessage(again, { clientId: 'm2-again', text: `second turn ${tag}`, when: 'now' });
      await flujo.rest();

      // 3. Continued from a message (branch)
      const branch = `${chat}-cont`;
      await flujo.api().branchChat(chat, 'm2', branch);

      // 4. Copy of a copy (continued, corrected, and answer-again off the second-generation branch)
      const copyOfCopy = `${branch}-copy2`;
      await flujo.api().branchChat(branch, 'm2', copyOfCopy);
      const corrOfCopy2 = `${copyOfCopy}-corr`;
      await flujo.api().correctMessage(copyOfCopy, 'm2', corrOfCopy2);
      await flujo.api().sendMessage(corrOfCopy2, { clientId: 'm2-c2', text: `corrected copy2 ${tag}`, when: 'now' });
      await flujo.rest();
      const againOfCopy2 = `${copyOfCopy}-again`;
      await flujo.api().correctMessage(copyOfCopy, 'm2', againOfCopy2, true);
      await flujo.api().sendMessage(againOfCopy2, { clientId: 'm2-a2', text: `second turn ${tag}`, when: 'now' });
      await flujo.rest();

      const assertReadsOriginalUri = async (targetChat: string, phase: string) => {
        const prompt = `read tool result ${phase} in ${targetChat}`;
        flujo.ai.thinks = true;
        await flujo.api().sendMessage(targetChat, { clientId: `ask-${phase}`, text: prompt, when: 'now' });
        await waitUntil(() => flujo.ai.isThinkingAbout(prompt), { waitingFor: prompt });
        expect(lastAiHeard()).toContain(originalToolUri);
        await flujo.ai.goOn(prompt, [
          { name: 'read_resource', args: { uri: originalToolUri, search_text: `SECRET_MIDDLE_${tag}` } },
        ]);
        await flujo.ai.goOn(prompt, 'Found middle.');
        flujo.ai.thinks = false;
        await flujo.rest();
        expect(lastAiHeard()).toContain(`SECRET_MIDDLE_${tag}`);
        expect(lastAiHeard()).not.toContain('is not part of this run');
        expect(lastAiHeard()).not.toContain('Run resource not found');
      };

      for (const copyId of [corrected, again, branch, copyOfCopy, corrOfCopy2, againOfCopy2]) {
        await assertReadsOriginalUri(copyId, 'before');
      }

      // Permanently delete BOTH the first chat (with its versions) and the intermediate branch!
      await flujo.api().deleteChats([chat, branch]);
      await flujo.api().deleteForGood([chat, branch]);
      await flujo.rest();

      for (const copyId of [copyOfCopy, corrOfCopy2, againOfCopy2]) {
        await assertReadsOriginalUri(copyId, 'after');
      }
    } finally {
      await updateToolResultLimitSettings({ toolResultTruncationEnabled: false });
    }
  });

  it('keeps the words of copied messages identical to the last character as the AI hears them, including summaries', async () => {
    const tag = `exact-${chats}`;
    const { updateToolResultLimitSettings } = flujo.part<typeof import('@/backend/services/runResources')>(
      'backend/services/runResources',
    );
    const { encodeToolName } = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
      'backend/execution/flow/handlers/toolNamespace',
    );
    const bigTool = encodeToolName('formapp', 'big_output');
    await updateToolResultLimitSettings({
      toolResultTruncationEnabled: true,
      toolResultLimitMode: 'custom',
      toolResultMaxBytes: 4096,
    });
    try {
      const appSetup: ChatSetup = {
        answerer: { kind: 'ai', id: 'played', name: 'played' },
        apps: [{ server: 'formapp' }],
        level: 'never',
      };
      const bmpBytes = await fs.readFile(path.join(fixturesDir, 'sample.bmp'));
      const pic = await upload(`exact-${tag}.bmp`, bmpBytes, 'image/bmp');
      const longFile = await upload('Pasted text.txt', `Start ${tag} ` + 'Words in line. '.repeat(25_000), 'text/plain');

      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chat, {
        clientId: 'u1',
        text: `turn one ${tag}`,
        when: 'now',
        files: [pic, longFile],
        setup: appSetup,
      });
      await flujo.ai.goOn(`turn one ${tag}`, [{ name: bigTool, args: { tag } }]);
      await flujo.ai.goOn(`turn one ${tag}`, `Answer one for ${tag}.`);
      flujo.ai.thinks = false;
      await flujo.rest();

      await flujo.api().sendMessage(chat, { clientId: 'u2', text: `turn two ${tag}`, when: 'now' });
      await flujo.rest();

      // Attach a valid contextCheckpoint covering through u1's assistant answer to confirm summaries stay intact too
      const { loadConversationState } = flujo.part<typeof import('@/backend/execution/flow/loadConversationState')>(
        'backend/execution/flow/loadConversationState',
      );
      const { persistConversationState } = flujo.part<typeof import('@/backend/execution/flow/persistConversationState')>(
        'backend/execution/flow/persistConversationState',
      );
      const state = (await loadConversationState(chat))!;
      const boundaryIndex = state.messages.findIndex(m => m.id === 'u2') - 1;
      const boundaryMsg = state.messages[boundaryIndex]!;
      const summaryText = `Exact summary referencing flujo://run/${chat}/kept-as-is for ${tag}.`;
      state.contextCheckpoints = {
        conversation: {
          version: 1,
          boundaryId: boundaryMsg.id,
          foldedMessages: boundaryIndex + 1,
          foldedTurns: 1,
          summary: summaryText,
          rules: [{ id: 'u1', text: `Rule referencing flujo://run/${chat}/rule-ref` }],
          turns: [`Turn note with flujo://run/${chat}/turn-ref`],
          createdAt: Date.now(),
        },
      };
      await persistConversationState(`conversations/${chat}` as StorageKey, state);

      const u2AnswerId = state.messages.at(-1)!.id;
      const prefixBefore = (marker: string) => {
        const call = flujo.ai.told
          .map(raw => JSON.parse(raw) as unknown[])
          .findLast(msgs => msgs.some(m => JSON.stringify(m).includes(marker)));
        expect(call).toBeDefined();
        const at = call!.findIndex(m => JSON.stringify(m).includes(marker));
        return call!.slice(0, at);
      };

      // Probe what the AI hears on turn 3 in the original chat
      await flujo.api().sendMessage(chat, { clientId: 'u3', text: `probe original ${tag}`, when: 'now' });
      await flujo.rest();
      const originalPrefix = prefixBefore(`probe original ${tag}`);

      // Correct turn 3 -> every earlier wire message the AI hears must match to the last character!
      const corrected = `${chat}-exact-corr`;
      await flujo.api().correctMessage(chat, 'u3', corrected);
      expect((await loadConversationState(corrected))!.contextCheckpoints).toEqual(state.contextCheckpoints);
      await flujo.api().sendMessage(corrected, { clientId: 'u3-new', text: `probe copy ${tag}`, when: 'now' });
      await flujo.rest();
      expect(prefixBefore(`probe copy ${tag}`)).toEqual(originalPrefix);

      // Branch from u2's answer -> every earlier wire message the AI hears must ALSO match to the last character!
      const branched = `${chat}-exact-branch`;
      await flujo.api().branchChat(chat, u2AnswerId, branched);
      expect((await loadConversationState(branched))!.contextCheckpoints).toEqual(state.contextCheckpoints);
      await flujo.api().sendMessage(branched, { clientId: 'u3-branch', text: `probe branch ${tag}`, when: 'now' });
      await flujo.rest();
      expect(prefixBefore(`probe branch ${tag}`)).toEqual(originalPrefix);
    } finally {
      await updateToolResultLimitSettings({ toolResultTruncationEnabled: false });
    }
  });

  it('correcting a chat with 2,000 stored results writes the copy index once and reads no stored payload file', async () => {
    const tag = `many-${chats}`;
    await flujo.api().sendMessage(chat, { clientId: 'm1', text: `first ${tag}`, when: 'now', setup: realSetup });
    await flujo.rest();
    await flujo.api().sendMessage(chat, { clientId: 'm2', text: `second ${tag}`, when: 'now' });
    await flujo.rest();

    const {
      writeRunResource,
      restoreRunResourceEntries,
      listRunResources,
      readRunResource,
      deleteRunResources,
      buildRunResourceUri,
    } = flujo.part<typeof import('@/backend/services/runResources')>('backend/services/runResources');
    const { inParallel } = flujo.part<typeof import('@/utils/inParallel')>('utils/inParallel');

    const first = await writeRunResource({
      conversationId: chat,
      mimeType: 'text/plain',
      kind: 'text',
      data: { text: 'payload-0' },
      producedBy: { source: 'tool-result', server: 'formapp', toolName: 'big_output', toolCallId: 'tc-0' },
    });
    if ('skipped' in first) throw new Error('unexpected skip');

    const runDir = flujo.inDb('run-resources', chat);
    const extraEntries = Array.from({ length: 1999 }, (_, idx) => {
      const n = idx + 1;
      const id = `bulk-res-${String(n).padStart(4, '0')}`;
      return {
        ...first,
        id,
        uri: buildRunResourceUri(chat, id),
        producedBy: { source: 'tool-result' as const, server: 'formapp', toolName: 'big_output', toolCallId: `tc-${n}` },
      };
    });
    await inParallel(extraEntries, async entry => {
      await fs.writeFile(path.join(runDir, `${entry.id}.dat`), `payload-${entry.id}`, 'utf8');
    }, 32);
    await restoreRunResourceEntries(chat, extraEntries);
    expect(await listRunResources(chat)).toHaveLength(2000);

    const copyId = `${chat}-2000-copy`;
    const copyIndexSuffix = path.join('run-resources', copyId, 'index.json');
    let copyIndexWrites = 0;
    let payloadFileReads = 0;

    const renameSpy = jest.spyOn(fs, 'rename');
    const writeFileSpy = jest.spyOn(fs, 'writeFile');
    const readFileSpy = jest.spyOn(fs, 'readFile');
    const openSpy = jest.spyOn(fs, 'open');

    try {
      await flujo.api().correctMessage(chat, 'm2', copyId);

      const renamedToCopyIndex = renameSpy.mock.calls.filter(([, dest]) => String(dest).endsWith(copyIndexSuffix)).length;
      const directWriteToCopyIndex = writeFileSpy.mock.calls.filter(([dest]) => String(dest).endsWith(copyIndexSuffix)).length;
      copyIndexWrites = renamedToCopyIndex + directWriteToCopyIndex;

      const isPayloadPath = (target: unknown) => {
        const s = String(target);
        return s.includes('run-resources') && s.endsWith('.dat');
      };
      payloadFileReads =
        readFileSpy.mock.calls.filter(([target]) => isPayloadPath(target)).length +
        openSpy.mock.calls.filter(([target]) => isPayloadPath(target)).length;
    } finally {
      renameSpy.mockRestore();
      writeFileSpy.mockRestore();
      readFileSpy.mockRestore();
      openSpy.mockRestore();
    }

    expect(copyIndexWrites).toBe(1);
    expect(payloadFileReads).toBe(0);
    expect(await listRunResources(copyId)).toHaveLength(2000);

    await deleteRunResources(chat);

    const sample = await readRunResource(buildRunResourceUri(copyId, 'bulk-res-1999'));
    expect(sample?.contents.contents[0]).toMatchObject({ text: 'payload-bulk-res-1999' });
  });

  it('after a correction the file of the message is stored once, not twice, and an earlier file of the same name in the copy still opens', async () => {
    const tag = `once-${chats}`;
    const { listRunResources, deleteRunResources } = flujo.part<typeof import('@/backend/services/runResources')>(
      'backend/services/runResources',
    );

    // Case 1: earlier message and corrected message each have their own file named "report.txt"
    const firstReport = await upload('report.txt', `First report ${tag}`, 'text/plain');
    await flujo.api().sendMessage(chat, { clientId: 'm1', text: `here is v1 ${tag}`, when: 'now', files: [firstReport], setup: realSetup });
    await flujo.rest();

    const secondReport = await upload('report.txt', `Second report ${tag}`, 'text/plain');
    await flujo.api().sendMessage(chat, { clientId: 'm2', text: `here is v2 ${tag}`, when: 'now', files: [secondReport] });
    await flujo.rest();

    const snap = await open(chat);
    const m2Files = filesOf(snap.messages.find(m => m.id === 'm2')!);
    expect(await listRunResources(chat)).toHaveLength(2);

    const copyA = `${chat}-corr-a`;
    await flujo.api().correctMessage(chat, 'm2', copyA);
    await flujo.api().sendMessage(copyA, {
      clientId: 'm2-edited',
      text: `corrected v2 ${tag}`,
      when: 'now',
      files: m2Files,
    });
    await flujo.rest();

    expect(await listRunResources(copyA)).toHaveLength(2);

    // Case 2: earlier message and corrected message share the exact same underlying file named "report.txt"
    const sharedChat = `${chat}-shared`;
    const sharedUpload = await upload('report.txt', `Shared report ${tag}`, 'text/plain');
    await flujo.api().sendMessage(sharedChat, { clientId: 's1', text: `shared 1 ${tag}`, when: 'now', files: [sharedUpload], setup: realSetup });
    await flujo.rest();
    const s1Files = filesOf((await open(sharedChat)).messages.find(m => m.id === 's1')!);
    await flujo.api().sendMessage(sharedChat, { clientId: 's2', text: `shared 2 ${tag}`, when: 'now', files: s1Files });
    await flujo.rest();
    expect(await listRunResources(sharedChat)).toHaveLength(1);

    const copyB = `${sharedChat}-corr-b`;
    const s2Files = filesOf((await open(sharedChat)).messages.find(m => m.id === 's2')!);
    await flujo.api().correctMessage(sharedChat, 's2', copyB);
    await flujo.api().sendMessage(copyB, {
      clientId: 's2-edited',
      text: `corrected shared 2 ${tag}`,
      when: 'now',
      files: s2Files,
    });
    await flujo.rest();
    expect(await listRunResources(copyB)).toHaveLength(1);

    // Delete original stores and verify BOTH the earlier message's file and the corrected message's file still open!
    await deleteRunResources(chat);
    await deleteRunResources(sharedChat);

    const copyASnap = await open(copyA);
    await verifyFilesDownloadable(filesOf(copyASnap.messages.find(m => m.id === 'm1')!), Buffer.from(`First report ${tag}`));
    await verifyFilesDownloadable(filesOf(copyASnap.messages.find(m => m.id === 'm2-edited')!), Buffer.from(`Second report ${tag}`));

    const copyBSnap = await open(copyB);
    await verifyFilesDownloadable(filesOf(copyBSnap.messages.find(m => m.id === 's1')!), Buffer.from(`Shared report ${tag}`));
    await verifyFilesDownloadable(filesOf(copyBSnap.messages.find(m => m.id === 's2-edited')!), Buffer.from(`Shared report ${tag}`));
  });

  it('a picture in an answer of the AI and a file made by a tool still open in the copy after the first chat was deleted for good', async () => {
    const tag = `made-${chats}`;
    const bmpBytes = await fs.readFile(path.join(fixturesDir, 'sample.bmp'));
    const pdfBytes = await fs.readFile(path.join(fixturesDir, 'sample.pdf'));
    const bmpDataUrl = `data:image/bmp;base64,${bmpBytes.toString('base64')}`;

    const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
    const { encodeToolName } = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
      'backend/execution/flow/handlers/toolNamespace',
    );
    const makeBlobTool = encodeToolName('formapp', 'make_blob');

    const makerFlowId = `maker-flow-${chats}`;
    const mkNode = (id: string, type: string, properties: Record<string, unknown> = {}) =>
      ({ id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } });
    await flowService.saveFlow({
      id: makerFlowId,
      name: `Maker ${tag}`,
      nodes: [
        mkNode('start', 'start'),
        mkNode('proc', 'process', { name: 'Worker', boundModel: 'played', promptTemplate: 'You create files and pictures.' }),
        mkNode('mcp-form', 'mcp', { boundServer: 'formapp', enabledTools: 'all' }),
        mkNode('res-out', 'resource', { scope: 'run', runName: 'report.md' }),
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'proc', data: { edgeType: 'standard' } },
        { id: 'e3', source: 'mcp-form', target: 'proc', data: { edgeType: 'mcp' } },
        { id: 'e4', source: 'proc', target: 'res-out', data: { edgeType: 'resource' } },
      ],
    } as unknown as Flow);

    flujo.ai.thinks = true;
    await flujo.api().sendMessage(chat, {
      clientId: 'm1',
      text: `make files and picture ${tag}`,
      when: 'now',
      setup: {
        answerer: { kind: 'agent', id: makerFlowId, name: `Maker ${tag}` },
        apps: [],
        level: 'never',
      },
    });
    await flujo.ai.goOn(`make files and picture ${tag}`, [
      { name: 'write_resource', args: { name: 'report.md', content: `# Report ${tag}` } },
      { name: makeBlobTool, args: { data: pdfBytes.toString('base64'), mimeType: 'application/pdf', asFile: true } },
      { name: makeBlobTool, args: { data: bmpBytes.toString('base64'), mimeType: 'image/bmp' } },
    ]);
    await flujo.ai.goOn(`make files and picture ${tag}`, {
      text: `Here is your picture ${tag}.`,
      images: [bmpDataUrl],
    });
    flujo.ai.thinks = false;
    await flujo.rest();

    await flujo.api().sendMessage(chat, { clientId: 'm2', text: `follow ${tag}`, when: 'now' });
    await flujo.rest();

    const origBlobMsg = (await open(chat)).messages.find(m => m.role === 'tool' && (m.media?.length ?? 0) > 0)!;
    const origBlobId = origBlobMsg.media![0]!.resourceUri!.split('/').pop()!;
    const expectedBlobBytes = Buffer.from(await (await fetch(chatService.runResourceUrl(chat, origBlobId))).arrayBuffer());
    expect(expectedBlobBytes.length).toBeGreaterThan(0);

    const branchId = `${chat}-media-branch`;
    await flujo.api().branchChat(chat, 'm2', branchId);
    const corrOfBranch = `${branchId}-corr`;
    await flujo.api().correctMessage(branchId, 'm2', corrOfBranch);

    const again = `${chat}-again`;
    await flujo.api().correctMessage(chat, 'm1', again, true);
    const filesIn = async (id: string) => (await chatService.getRunResources(id)).map(({ name }) => name);
    expect(await filesIn(branchId)).toContain('report.md');
    expect(await filesIn(again)).not.toContain('report.md');
    const report = savedFileOf((await open(chat)).messages.find(m => m.role === 'tool' && textOf(m).includes('"report.md"'))!)!;
    expect(await (await fetch(chatService.runResourceUrl(again, report.id, report.chat))).text()).toBe(`# Report ${tag}`);

    // Permanently delete the first chat for good!
    await flujo.api().deleteChats([chat]);
    await flujo.api().deleteForGood([chat]);
    await flujo.rest();

    for (const copyId of [branchId, corrOfBranch]) {
      const copySnap = await open(copyId);

      // 1. Picture in the answer of the AI opens in the copy
      const aiAnswer = copySnap.messages.find(m => m.role === 'assistant' && textOf(m).includes(`Here is your picture ${tag}.`))!;
      expect(aiAnswer).toBeDefined();
      const aiPictures = filesOf(aiAnswer);
      expect(aiPictures.length).toBeGreaterThanOrEqual(1);
      await verifyFilesDownloadable(aiPictures, bmpBytes);

      // 2. File saved with the chat by write_resource opens in the copy
      const savedToolMsg = copySnap.messages.find(m => m.role === 'tool' && textOf(m).includes('"report.md"'))!;
      const saved = savedFileOf(savedToolMsg);
      expect(saved).toBeDefined();
      const savedRes = await fetch(chatService.runResourceUrl(copyId, saved!.id, saved!.chat));
      expect(savedRes.status).toBe(200);
      expect(await savedRes.text()).toBe(`# Report ${tag}`);

      // 3. Binary file (PDF) made by an MCP tool opens in the copy
      const pdfToolMsg = copySnap.messages.find(m => m.role === 'tool' && textOf(m).includes('application/pdf'))!;
      const pdfUriInText = textOf(pdfToolMsg).match(/flujo:\/\/run\/[A-Za-z0-9_-]+\/([A-Za-z0-9_-]+)/);
      expect(pdfUriInText?.[1]).toBeTruthy();
      const pdfRes = await fetch(chatService.runResourceUrl(copyId, pdfUriInText![1]));
      expect(pdfRes.status).toBe(200);
      expect(Buffer.from(await pdfRes.arrayBuffer()).equals(pdfBytes)).toBe(true);

      // 4. Picture returned by an MCP tool opens in the copy
      const blobToolMsg = copySnap.messages.find(m => m.role === 'tool' && (m.media?.length ?? 0) > 0)!;
      expect(blobToolMsg.media?.[0]?.resourceUri).toMatch(new RegExp(`^flujo://run/${copyId}/`));
      const blobId = blobToolMsg.media![0]!.resourceUri!.split('/').pop()!;
      const blobRes = await fetch(chatService.runResourceUrl(copyId, blobId));
      expect(blobRes.status).toBe(200);
      expect(Buffer.from(await blobRes.arrayBuffer()).equals(expectedBlobBytes)).toBe(true);
    }
  });
});




