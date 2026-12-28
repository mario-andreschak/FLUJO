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
import { filesOf, textOf } from '@/frontend/chat/talk/messageContent';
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
    document: Object.assign(new EventTarget(), { visibilityState: 'visible' }),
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

    // If the payload had a stored flujo://run/... URI, verify the AI in the branch hears a branch-owned URI and can read_resource it!
    if (payload.hasStoredUri) {
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(branchId, { clientId: 'read-it', text: `read stored file ${tag}`, when: 'now' });
      await waitUntil(() => flujo.ai.isThinkingAbout(`read stored file ${tag}`), { waitingFor: 'branch turn to reach AI' });
      const uriMatch = lastAiHeard().match(/flujo:\/\/run\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+/);
      expect(uriMatch?.[0]).toMatch(new RegExp(`^flujo://run/${branchId}/`));
      await flujo.ai.goOn(`read stored file ${tag}`, [{ name: 'read_resource', args: { uri: uriMatch![0] } }]);
      await flujo.ai.goOn(`read stored file ${tag}`, 'Read it fine.');
      flujo.ai.thinks = false;
      await flujo.rest();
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
        await fs.rm(folder, { recursive: true, force: true }).catch(() => undefined);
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
});

describe('approvals, questions, forms, goals, shortening, setup changes, multi-step/helper/automation & memory agents', () => {
  it.each([
    'set a goal (/goal) with an attached file in an existing chat sends the file and sets the goal',
  ] as const)('%s', async () => {
    const tag = `ag-${chats}`;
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
  }, 40_000);
});
