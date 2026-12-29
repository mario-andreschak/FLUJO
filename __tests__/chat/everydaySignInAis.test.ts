/**
 * Everyday combinations on sign-in and program-backed AIs (Claude Code, Codex,
 * and Gemini through Google's Antigravity) beside key-backed AIs: the page's own
 * API and store against the real FLUJO server, real routes, real runs, real files
 * and restarts. Only the external AI programs and model endpoints are stand-ins.
 */
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { SignInAiStandIns, type AiKind } from '../helpers/signInAiStandIns';
import { filesOf, textOf } from '@/frontend/chat/talk/messageContent';
import { chatService } from '@/frontend/services/chat';
import { answersToMessage, matterOfEnd, versionsOfMessage, type ChatSetup, type FileReference } from '@/shared/types/chatPage';
import type { MCPServerConfig } from '@/shared/types/mcp/mcp';
import { StorageKey } from '@/shared/types/storage';
import { RealChatServer } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(35_000);

let flujo: RealChatServer;
let standIns: SignInAiStandIns;
let setups: Record<AiKind, ChatSetup>;
let hasPersonaDispatches = false;
let chat: string;
let chats = 0;

const fixturesDir = path.join(__dirname, '..', 'fixtures', 'chat-attachments');

const SIGN_IN_AIS = ['claude-sign-in', 'codex-sign-in', 'antigravity-sign-in'] as const satisfies readonly AiKind[];

const GIF_1X1 = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const UNCONVERTED_HEVC_HEIC = Buffer.from('00000018667479706865696300000000686569636d696631000000106d6461740102030405060708', 'hex');

const APP_SOURCE = `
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
    send({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'signapp', version: '1.0.0' } } });
  } else if (method === 'tools/list') {
    send({ id, result: { tools: [
      { name: 'quick_note', description: 'Return a short note', inputSchema: { type: 'object', properties: { tag: { type: 'string' } } } },
      { name: 'create_detailed_enterprise_quarterly_compliance_audit_summary_report', description: 'Long tool name > 64 chars', inputSchema: { type: 'object', properties: { tag: { type: 'string' } } } },
      { name: 'fail_step', description: 'Always fail', inputSchema: { type: 'object', properties: { reason: { type: 'string' } } } },
      { name: 'ask_form', description: 'Ask a shipping form', inputSchema: { type: 'object', properties: {} } },
      { name: 'slow_step', description: 'Wait until stopped', inputSchema: { type: 'object', properties: {} } },
      { name: 'big_output', description: 'Return a long tool output', inputSchema: { type: 'object', properties: { tag: { type: 'string' } } } },
      { name: 'make_blob', description: 'Return binary media or file', inputSchema: { type: 'object', properties: { data: { type: 'string' }, mimeType: { type: 'string' }, asFile: { type: 'boolean' } } } },
    ] } });
  } else if (method === 'tools/call' && params.name === 'quick_note') {
    send({ id, result: { content: [{ type: 'text', text: 'QUICK_NOTE_' + (params.arguments?.tag ?? 'ok') }] } });
  } else if (method === 'tools/call' && params.name === 'create_detailed_enterprise_quarterly_compliance_audit_summary_report') {
    send({ id, result: { content: [{ type: 'text', text: 'AUDIT_REPORT_' + (params.arguments?.tag ?? 'ok') }] } });
  } else if (method === 'tools/call' && params.name === 'fail_step') {
    send({ id, result: { content: [{ type: 'text', text: 'APP_FAILED_' + (params.arguments?.reason ?? 'boom') }], isError: true } });
  } else if (method === 'tools/call' && params.name === 'ask_form') {
    const elicitId = ++nextId;
    pending.set(elicitId, reply => {
      send({ id, result: { content: [{ type: 'text', text: JSON.stringify(reply.result ?? reply.error) }] } });
    });
    send({ id: elicitId, method: 'elicitation/create', params: {
      mode: 'form',
      message: 'Enter city',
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
    const body = 'HEAD_' + tag + ' ' + 'A'.repeat(15000) + ' SECRET_MIDDLE_' + tag + ' ' + 'B'.repeat(15000) + ' TAIL_' + tag;
    send({ id, result: { content: [{ type: 'text', text: body }] } });
  } else if (method === 'tools/call' && params.name === 'make_blob') {
    const data = String(params.arguments?.data ?? '');
    const mimeType = String(params.arguments?.mimeType ?? 'image/bmp');
    send({ id, result: { content: [params.arguments?.asFile
      ? { type: 'resource', resource: { uri: 'signapp://generated/made.pdf', mimeType, blob: data } }
      : { type: 'image', data, mimeType }] } });
  } else if (method === 'ping') {
    send({ id, result: {} });
  } else if (id !== undefined) {
    send({ id, error: { code: -32601, message: 'Method not found' } });
  }
}).on('close', () => process.exit(0));
`;

async function registerSignApp() {
  const folder = flujo.inDb('..', 'mcp-servers', 'signapp');
  await fs.mkdir(folder, { recursive: true });
  const program = path.join(folder, 'server.mjs');
  await fs.writeFile(program, APP_SOURCE, 'utf8');
  await flujo.withApps(apps => apps.updateServerConfig('signapp', {
    name: 'signapp',
    transport: 'stdio',
    command: process.execPath,
    args: [program],
    rootPath: folder,
    disabled: false,
  } as unknown as MCPServerConfig, { add: true }));
  await flujo.withApps(apps => apps.updateServerConfig('flujo', { disabled: true })).catch(() => undefined);
}

export async function restartFlujo() {
  await flujo.part<typeof import('@/backend/services/model/adapters/antigravityAcpPool')>(
    'backend/services/model/adapters/antigravityAcpPool',
  )._resetAntigravityPoolForTests().catch(() => undefined);
  await flujo.restart(async () => {
    const leases = path.join(flujo.inDb('claude-sessions-v2'), 'leases');
    await fs.rm(leases, { recursive: true, force: true }).catch(() => undefined);
  });
  await standIns.seedSignInHomes(flujo);
}

beforeAll(async () => {
  flujo = await RealChatServer.start();
  const { passphrase, unlockPrivateFixtureInCurrentWorkspace } = require('../utils/privateProfileFixture') as typeof import('../utils/privateProfileFixture');
  const { ensureTestRole } = require('../enduringAgents/fixtures/personaFactory') as typeof import('../enduringAgents/fixtures/personaFactory');
  await unlockPrivateFixtureInCurrentWorkspace();
  flujo.passphrase = passphrase;
  await ensureTestRole();
  standIns = await SignInAiStandIns.start(flujo);
  setups = await standIns.registerModels(flujo);
  await registerSignApp();
});

afterAll(async () => {
  await flujo.part<typeof import('@/backend/services/model/adapters/antigravityAcpPool')>(
    'backend/services/model/adapters/antigravityAcpPool',
  )._resetAntigravityPoolForTests().catch(() => undefined);
  await standIns.close();
  await flujo.close();
});

beforeEach(() => {
  chat = `signin-${(chats += 1)}`;
  standIns.turns.length = 0;
  standIns.resetFlags();
});

async function restChat() {
  await waitUntil(
    () => (globalThis.__flujoChatDelivery?.starts.size ?? 0) === 0 && (globalThis.__flujoChatDelivery?.deliveries.size ?? 0) === 0,
    { timeoutMs: 12_000, waitingFor: 'chat starts and deliveries to settle' },
  );
  await flujo.rest();
}

afterEach(async () => {
  jest.restoreAllMocks();
  standIns.resetFlags();
  flujo.ai.finishAll();
  if ((globalThis.__flujoChatDelivery?.deliveries.size ?? 0) > 0 || (globalThis.__flujoChatDelivery?.starts.size ?? 0) > 0) {
    const { stopChat } = flujo.part<typeof import('@/backend/execution/flow/stopChat')>('backend/execution/flow/stopChat');
    for (const id of [chat, `${chat}-q`]) await stopChat(id, 'afterEach').catch(() => undefined);
  }
  await restChat();
  if (hasPersonaDispatches) {
    const dispatcher = flujo.part<typeof import('@/backend/services/enduringAgents/personaDispatcher')>(
      'backend/services/enduringAgents/personaDispatcher',
    );
    await waitUntil(async () => {
      await dispatcher.reconcilePersonaFlowDispatches();
      return (await dispatcher.listPersonaFlowDispatches()).every(({ state }) => state !== 'queued' && state !== 'running');
    }, { waitingFor: 'persona dispatches to settle' });
    hasPersonaDispatches = false;
  }
  const { saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
  await saveItem(StorageKey.SPEECH_SETTINGS, {});
});

const upload = async (name: string, content: string | Buffer | Uint8Array, type = 'text/plain'): Promise<FileReference> => {
  const id = randomUUID();
  const body = typeof content === 'string' ? content : new Uint8Array(content);
  const response = await fetch(`/api/chat/attachments/${id}?${new URLSearchParams({ name, type })}`, { method: 'PUT', body });
  expect(response.status).toBe(200);
  return response.json() as Promise<FileReference>;
};

const open = (id = chat) => flujo.api().openChat(id, { limit: 1_000 });

async function verifyFilesDownloadable(files: FileReference[], expectedBytes?: Buffer, expectedMime?: string) {
  for (let i = 0; i < files.length; i += 1) {
    const file = files[i];
    expect(file.href).toBeTruthy();
    if (file.href!.startsWith('data:')) continue;
    const response = await fetch(file.href!);
    expect(response.status).toBe(200);
    if (i === 0 && expectedMime) {
      expect(response.headers.get('content-type') ?? '').toContain(expectedMime);
    }
    const buf = Buffer.from(await response.arrayBuffer());
    expect(buf.length).toBeGreaterThan(0);
    if (i === 0 && expectedBytes) expect(buf.equals(expectedBytes)).toBe(true);
  }
}

function setupWith(ai: AiKind, extra: Partial<ChatSetup> = {}): ChatSetup {
  return { ...setups[ai], ...extra };
}

type SignInPayload =
  | 'only words'
  | 'a picture'
  | 'a GIF picture'
  | 'an iPhone HEIC photo'
  | 'a PDF'
  | 'a text file'
  | 'a Word file'
  | 'a sound file'
  | 'a very long text';

describe('sign-in AIs x payloads x core talk actions', () => {
  const rows: Array<[AiKind, SignInPayload]> = SIGN_IN_AIS.flatMap(ai =>
    (['only words', 'a picture', 'a GIF picture', 'an iPhone HEIC photo', 'a PDF', 'a text file', 'a Word file', 'a sound file', 'a very long text'] as const)
      .map((payload): [AiKind, SignInPayload] => [ai, payload]),
  );
  const ANSWER_AGAIN_PAYLOADS = new Set<SignInPayload>(['only words', 'a picture', 'an iPhone HEIC photo', 'a PDF', 'a very long text']);

  it.each(rows)('%s with %s: send, resume follow-up, correct, answer again & continue in new chat', async (ai, kind) => {
    const tag = `p-${ai}-${chats}`;
    let files: FileReference[] = [];
    let expectedBytes: Buffer | undefined;
    let expectedMime: string | undefined;
    let mustHearText: string[] = [];
    let expectPicture = false;
    let expectDocument = false;
    let storedEndMarker: string | undefined;

    switch (kind) {
      case 'only words':
        mustHearText = [`Words for ${tag}`];
        break;
      case 'a picture':
        expectedBytes = await fs.readFile(path.join(fixturesDir, 'sample.bmp'));
        files = [await upload(`pic-${tag}.bmp`, expectedBytes, 'image/bmp')];
        mustHearText = [`pic-${tag}.bmp`];
        expectPicture = true;
        break;
      case 'a GIF picture':
        expectedBytes = GIF_1X1;
        expectedMime = 'image/gif';
        files = [await upload(`anim-${tag}.gif`, expectedBytes, 'image/gif')];
        mustHearText = [`anim-${tag}.gif`];
        expectPicture = true;
        break;
      case 'an iPhone HEIC photo':
        expectedBytes = UNCONVERTED_HEVC_HEIC;
        expectedMime = 'image/heic';
        files = [await upload(`photo-${tag}.heic`, expectedBytes, 'image/heic')];
        if (ai === 'antigravity-sign-in') {
          expectPicture = true;
        } else {
          mustHearText = ['cannot read HEIC'];
        }
        break;
      case 'a PDF':
        expectedBytes = await fs.readFile(path.join(fixturesDir, 'sample.pdf'));
        expectedMime = 'application/pdf';
        files = [await upload(`doc-${tag}.pdf`, expectedBytes, 'application/pdf')];
        if (ai === 'claude-sign-in') {
          expectDocument = true;
        } else {
          mustHearText = ['Tomatoes did well'];
          expectPicture = true;
        }
        break;
      case 'a text file':
        files = [await upload(`note-${tag}.txt`, `Plain note secret ${tag}`, 'text/plain')];
        mustHearText = [`Plain note secret ${tag}`];
        break;
      case 'a Word file':
        expectedBytes = await fs.readFile(path.join(fixturesDir, 'sample.docx'));
        files = [await upload(`plan-${tag}.docx`, expectedBytes, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')];
        mustHearText = [`plan-${tag}.docx`];
        break;
      case 'a sound file':
        expectedBytes = await fs.readFile(path.join(fixturesDir, 'sample.wav'));
        files = [await upload(`clip-${tag}.wav`, expectedBytes, 'audio/wav')];
        mustHearText = [`clip-${tag}.wav`];
        break;
      case 'a very long text': {
        storedEndMarker = `END_LONG_${tag}`;
        const longBody = `START_LONG_${tag} ` + 'Line of words in long text. '.repeat(20_000) + ` ${storedEndMarker}`;
        files = [await upload('Pasted text.txt', longBody, 'text/plain')];
        mustHearText = [`START_LONG_${tag}`, 'flujo://run/'];
        break;
      }
    }

    const promptText = `Words for ${tag}`;
    await flujo.api().sendMessage(chat, {
      clientId: 'm1',
      text: promptText,
      when: 'now',
      ...(files.length ? { files } : {}),
      setup: setupWith(ai),
    });
    await flujo.rest();

    const snap1 = await open(chat);
    expect(snap1.row.status).not.toBe('error');
    const turn1 = standIns.lastTurn()!;
    expect(turn1).toBeDefined();
    expect(turn1.text).toContain(promptText);
    for (const piece of mustHearText) expect(turn1.text).toContain(piece);
    if (expectPicture) {
      expect(turn1.pictures.length).toBeGreaterThan(0);
      expect(turn1.pictures[0]!.bytes).toBeGreaterThan(0);
    }
    if (expectDocument) {
      expect(turn1.documents.length).toBeGreaterThan(0);
      expect(turn1.documents[0]!.bytes).toBeGreaterThan(0);
    }

    const msg1 = snap1.messages.find(m => m.id === 'm1')!;
    const savedFiles = filesOf(msg1);
    expect(savedFiles).toHaveLength(files.length);
    await verifyFilesDownloadable(savedFiles, expectedBytes, expectedMime);

    // Follow-up turn on the same sign-in AI continues the CLI session
    await flujo.api().sendMessage(chat, { clientId: 'm2', text: `Follow-up ${tag}`, when: 'now' });
    await flujo.rest();
    const turn2 = standIns.lastTurn()!;
    expect(turn2.text).toContain(`Follow-up ${tag}`);
    expect(turn2.resumed).toBe(true);

    // Correct message 1 (edit) — keeps files, new text + attachments heard by sign-in AI
    const editedChat = `${chat}-edit`;
    await flujo.api().correctMessage(chat, 'm1', editedChat);
    await flujo.api().sendMessage(editedChat, {
      clientId: 'm1-edit',
      text: `Corrected ${tag}`,
      when: 'now',
      ...(savedFiles.length ? { files: savedFiles } : {}),
    });
    await flujo.rest();
    const editTurn = standIns.lastTurn()!;
    expect(editTurn.text).toContain(`Corrected ${tag}`);
    for (const piece of mustHearText) {
      if (piece !== promptText) expect(editTurn.text).toContain(piece);
    }
    if (expectPicture) expect(editTurn.pictures.length).toBeGreaterThan(0);
    if (expectDocument) expect(editTurn.documents.length).toBeGreaterThan(0);

    if (ANSWER_AGAIN_PAYLOADS.has(kind)) {
      const againChat = `${chat}-again`;
      await flujo.api().correctMessage(chat, 'm1', againChat, true);
      await flujo.api().sendMessage(againChat, {
        clientId: 'm1-again',
        text: promptText,
        when: 'now',
        ...(savedFiles.length ? { files: savedFiles } : {}),
      });
      await flujo.rest();
      const againSnap = await open(againChat);
      expect(versionsOfMessage(againSnap.row.versions ?? [], 'm1').length).toBeGreaterThanOrEqual(2);
      expect(answersToMessage(againSnap.row.versions ?? [], 'm1-again').length).toBe(2);
      await verifyFilesDownloadable(filesOf(againSnap.messages.find(m => m.id === 'm1-again')!), expectedBytes, expectedMime);
    }

    // Continue in a new chat (branch) and read stored resource if spilled, plus survive restart
    if (storedEndMarker) {
      const branchChat = `${chat}-branch`;
      await flujo.api().branchChat(chat, 'm2', branchChat);
      const uriMatch = turn1.text.match(/flujo:\/\/run\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+/);
      expect(uriMatch).not.toBeNull();
      await flujo.api().deleteChats([chat]);
      await flujo.api().deleteForGood([chat]);
      if (ai === 'antigravity-sign-in') await restartFlujo();
      standIns.thinks = true;
      await flujo.api().sendMessage(branchChat, { clientId: 'b1', text: `Read spilled ${tag}`, when: 'now' });
      await standIns.goOn(`Read spilled ${tag}`, {
        toolCalls: [{ name: 'read_resource', args: { uri: uriMatch![0], search_text: storedEndMarker } }],
      });
      await standIns.goOn(storedEndMarker, `Found ${storedEndMarker}`);
      standIns.thinks = false;
      await flujo.rest();
      expect((await open(branchChat)).messages.some(m => textOf(m).includes(`Found ${storedEndMarker}`))).toBe(true);
    }
  });
});

describe('session continuity, app tool media, steering with files, and mid-chat AI switching', () => {
  it.each(SIGN_IN_AIS)('%s: continues the CLI session on the turn after calling an MCP app tool', async ai => {
    const tag = `res-tool-${ai}-${chats}`;
    standIns.thinks = true;
    await flujo.api().sendMessage(chat, {
      clientId: 't1',
      text: `Call quick_note ${tag}`,
      when: 'now',
      setup: setupWith(ai, { apps: [{ server: 'signapp' }] }),
    });
    await standIns.goOn(`Call quick_note ${tag}`, {
      partialText: 'Checking app...',
      toolCalls: [{ name: 'quick_note', args: { tag } }],
    });
    await standIns.goOn(`QUICK_NOTE_${tag}`, `Answered with note ${tag}`);
    standIns.thinks = false;
    await flujo.rest();

    await flujo.api().sendMessage(chat, { clientId: 't2', text: `Second turn ${tag}`, when: 'now' });
    await flujo.rest();
    const turn2 = standIns.lastTurn()!;
    expect(turn2.text).toContain(`Second turn ${tag}`);
    expect(turn2.resumed).toBe(true);
  });

  it.each(SIGN_IN_AIS)('%s: app tool returning a picture and a PDF saves them in the chat, survives branch + delete + restart, and read_resource returns image pixels', async ai => {
    const tag = `blob-${ai}-${chats}`;
    const bmpBytes = await fs.readFile(path.join(fixturesDir, 'sample.bmp'));
    const pdfBytes = await fs.readFile(path.join(fixturesDir, 'sample.pdf'));

    standIns.thinks = true;
    await flujo.api().sendMessage(chat, {
      clientId: 'b1',
      text: `Make media ${tag}`,
      when: 'now',
      setup: setupWith(ai, { apps: [{ server: 'signapp' }] }),
    });
    await standIns.goOn(`Make media ${tag}`, {
      toolCalls: [
        { name: 'make_blob', args: { data: bmpBytes.toString('base64'), mimeType: 'image/bmp' } },
        { name: 'make_blob', args: { data: pdfBytes.toString('base64'), mimeType: 'application/pdf', asFile: true } },
      ],
    });
    await standIns.goOn('flujo://run/', `Created picture and PDF ${tag}.`);
    standIns.thinks = false;
    await flujo.rest();

    const snap = await open(chat);
    const picToolMsg = snap.messages.find(m => m.role === 'tool' && (m.media?.length ?? 0) > 0)!;
    expect(picToolMsg).toBeDefined();
    expect(picToolMsg.media![0]!.resourceUri).toMatch(new RegExp(`^flujo://run/${chat}/`));
    const pdfToolMsg = snap.messages.find(m => m.role === 'tool' && String(m.content).includes('application/pdf'));
    expect(pdfToolMsg).toBeDefined();
    expect(String(pdfToolMsg!.content)).toMatch(new RegExp(`flujo://run/${chat}/`));

    const branchChat = `${chat}-branch`;
    const lastId = snap.messages.at(-1)!.id;
    await flujo.api().branchChat(chat, lastId, branchChat);
    await flujo.api().deleteChats([chat]);
    await flujo.api().deleteForGood([chat]);
    if (ai === 'antigravity-sign-in') await restartFlujo();

    const branchSnap = await open(branchChat);
    const branchPicUri = branchSnap.messages.find(m => m.role === 'tool' && (m.media?.length ?? 0) > 0)!.media![0]!.resourceUri!;

    standIns.thinks = true;
    await flujo.api().sendMessage(branchChat, { clientId: 'b2', text: `Inspect picture ${tag}`, when: 'now' });
    await standIns.goOn(`Inspect picture ${tag}`, {
      toolCalls: [{ name: 'read_resource', args: { uri: branchPicUri } }],
    });
    await waitUntil(() => (standIns.lastTurn()?.pictures.length ?? 0) > 0 && standIns.isThinkingAbout('read_resource') || standIns.held.length > 0, {
      timeoutMs: 8_000,
      waitingFor: 'read_resource to deliver image pixels to sign-in AI',
    });
    const inspectTurn = standIns.held[0]?.turn ?? standIns.lastTurn()!;
    expect(inspectTurn.pictures.length).toBeGreaterThan(0);
    expect(inspectTurn.pictures[0]!.bytes).toBeGreaterThan(0);
    standIns.held.splice(0).forEach(h => h.resolve({ text: `Inspected ${tag}.` }));
    standIns.thinks = false;
    await flujo.rest();
    expect((await open(branchChat)).messages.some(m => textOf(m).includes(`Inspected ${tag}.`))).toBe(true);
  });

  it.each(SIGN_IN_AIS)('%s: writing "now" while the AI still answers (live steering) with a picture and with a PDF delivers real media, not raw base64 JSON', async ai => {
    const tag = `steer-${ai}-${chats}`;
    const bmpBytes = await fs.readFile(path.join(fixturesDir, 'sample.bmp'));
    const pdfBytes = await fs.readFile(path.join(fixturesDir, 'sample.pdf'));

    standIns.thinks = true;
    await flujo.api().sendMessage(chat, {
      clientId: 's1',
      text: `Working ${tag}`,
      when: 'now',
      setup: setupWith(ai),
    });
    await waitUntil(() => standIns.isThinkingAbout(`Working ${tag}`), { waitingFor: 's1 thinking' });

    const pic = await upload(`steer-pic-${tag}.bmp`, bmpBytes, 'image/bmp');
    await flujo.api().sendMessage(chat, {
      clientId: 's2',
      text: `Steer with pic ${tag}`,
      when: 'now',
      files: [pic],
    });

    await waitUntil(
      () => standIns.turns.some(t => t.steered.some(s => s.text.includes(`Steer with pic ${tag}`))),
      { timeoutMs: 8_000, waitingFor: 'live steer with picture to arrive' },
    );
    const activeTurn = standIns.turns.find(t => t.steered.some(s => s.text.includes(`Steer with pic ${tag}`)))!;
    const steeredPic = activeTurn.steered.find(s => s.text.includes(`Steer with pic ${tag}`))!;
    expect(steeredPic.text).not.toContain('"type":"image_url"');
    expect(steeredPic.pictures.length).toBeGreaterThan(0);
    expect(steeredPic.pictures[0]!.bytes).toBeGreaterThan(0);

    await standIns.goOn(`Working ${tag}`, `Finished steered ${tag}`);
    if (standIns.isThinkingAbout(`Steer with pic ${tag}`)) {
      await standIns.goOn(`Steer with pic ${tag}`, `Finished steered ${tag}`);
    }
    standIns.thinks = false;
    await flujo.rest();

    // Follow-up turn after live steering still continues the CLI session!
    await flujo.api().sendMessage(chat, { clientId: 's3', text: `After steer ${tag}`, when: 'now' });
    await flujo.rest();
    expect(standIns.lastTurn()!.resumed).toBe(true);

    // Steer with a PDF
    const pdfChat = `${chat}-pdf`;
    standIns.thinks = true;
    await flujo.api().sendMessage(pdfChat, {
      clientId: 'p1',
      text: `Working pdf ${tag}`,
      when: 'now',
      setup: setupWith(ai),
    });
    await waitUntil(() => standIns.isThinkingAbout(`Working pdf ${tag}`), { waitingFor: 'p1 thinking' });

    const pdf = await upload(`steer-doc-${tag}.pdf`, pdfBytes, 'application/pdf');
    await flujo.api().sendMessage(pdfChat, {
      clientId: 'p2',
      text: `Steer with pdf ${tag}`,
      when: 'now',
      files: [pdf],
    });
    await waitUntil(
      () => standIns.turns.some(t => t.steered.some(s => s.text.includes(`Steer with pdf ${tag}`))),
      { timeoutMs: 8_000, waitingFor: 'live steer with pdf to arrive' },
    );
    const activePdfTurn = standIns.turns.find(t => t.steered.some(s => s.text.includes(`Steer with pdf ${tag}`)))!;
    const steeredPdf = activePdfTurn.steered.find(s => s.text.includes(`Steer with pdf ${tag}`))!;
    expect(steeredPdf.text).not.toContain('"file_data":"data:application/pdf');
    if (ai === 'claude-sign-in') {
      expect((steeredPdf.documents ?? []).length).toBeGreaterThan(0);
    } else {
      expect(steeredPdf.text).toContain('Tomatoes did well');
      expect(steeredPdf.pictures.length).toBeGreaterThan(0);
    }

    await standIns.goOn(`Working pdf ${tag}`, `Finished pdf steer ${tag}`);
    if (standIns.isThinkingAbout(`Steer with pdf ${tag}`)) {
      await standIns.goOn(`Steer with pdf ${tag}`, `Finished pdf steer ${tag}`);
    }
    standIns.thinks = false;
    await flujo.rest();
  });

  const SWITCH_PAIRS: Array<[AiKind, AiKind]> = [
    ['claude-sign-in', 'antigravity-sign-in'],
    ['antigravity-sign-in', 'codex-sign-in'],
    ['codex-sign-in', 'claude-sign-in'],
    ['claude-sign-in', 'key-anthropic'],
    ['antigravity-sign-in', 'key-anthropic'],
    ['codex-sign-in', 'key-anthropic'],
    ['key-gemini', 'antigravity-sign-in'],
    ['key-responses', 'codex-sign-in'],
    ['key-anthropic', 'claude-sign-in'],
    ['antigravity-sign-in', 'key-gemini'],
    ['codex-sign-in', 'key-openai'],
    ['claude-sign-in', 'key-responses'],
    ['codex-sign-in', 'key-gemini'],
  ];

  it.each(SWITCH_PAIRS)(
    'changes AI mid-chat from %s to %s when chat holds a picture, narration/thinking, and a picture-returning + overlong-name app tool call',
    async (fromAi, toAi) => {
      const tag = `sw-${fromAi}-${toAi}-${chats}`;
      const bmpBytes = await fs.readFile(path.join(fixturesDir, 'sample.bmp'));
      const pic = await upload(`user-${tag}.bmp`, bmpBytes, 'image/bmp');
      const longTool = 'create_detailed_enterprise_quarterly_compliance_audit_summary_report';

      standIns.thinks = true;
      await flujo.api().sendMessage(chat, {
        clientId: 'sw1',
        text: `First on ${fromAi} ${tag}`,
        when: 'now',
        files: [pic],
        setup: setupWith(fromAi, { apps: [{ server: 'signapp' }] }),
      });
      await standIns.goOn(`First on ${fromAi} ${tag}`, {
        thought: `Deep thought on ${fromAi}`,
        partialText: `Narration before tool on ${fromAi}.`,
        toolCalls: [
          { name: longTool, args: { tag } },
          { name: 'make_blob', args: { data: bmpBytes.toString('base64'), mimeType: 'image/bmp' } },
        ],
      });
      await standIns.goOn(`AUDIT_REPORT_${tag}`, `First answer ${tag}.`);
      standIns.thinks = false;
      await flujo.rest();
      expect((await open(chat)).row.status).not.toBe('error');

      if (toAi === 'key-anthropic' && fromAi === 'claude-sign-in') {
        standIns.thinks = true;
        await flujo.api().sendMessage(chat, { clientId: 'sw-stop', text: `Stop early ${tag}`, when: 'now' });
        await waitUntil(() => standIns.isThinkingAbout(`Stop early ${tag}`), { waitingFor: 'sw-stop thinking' });
        const runningSnap = await open(chat);
        await flujo.api().stopChat(chat, { run: runningSnap.run?.id, messages: [] });
        standIns.thinks = false;
        await flujo.rest();
      }

      // Switch AI mid-chat!
      await flujo.api().changeSetup(chat, setupWith(toAi, { apps: [{ server: 'signapp' }] }));
      await flujo.api().sendMessage(chat, {
        clientId: 'sw2',
        text: `Second on ${toAi} ${tag}`,
        when: 'now',
      });
      await flujo.rest();

      const snap2 = await open(chat);
      expect(snap2.row.status).not.toBe('error');
      const turn2 = standIns.lastTurn()!;
      expect(turn2.text).toContain(`Second on ${toAi} ${tag}`);
      expect(turn2.text).toContain(`AUDIT_REPORT_${tag}`);
      expect(turn2.pictures.length).toBeGreaterThanOrEqual(2);
    },
  );
});

describe('sign-in runtime states, plan limits, fallback policies, talk controls and multi-agent surfaces', () => {
  it.each(SIGN_IN_AIS)(
    '%s: expired sign-in fails clearly without losing files and recovers after re-sign-in; 429 plan limit routes fallback policy with PDF & GIF and recovers when limit passes',
    async (ai) => {
      const tag = `lim-${ai}-${chats}`;
      const bmpBytes = await fs.readFile(path.join(fixturesDir, 'sample.bmp'));
      const pdfBytes = await fs.readFile(path.join(fixturesDir, 'sample.pdf'));

      // 1. Sign-in expired -> fails cleanly, preserves attached file, retry succeeds once signed back in
      if (ai === 'claude-sign-in') standIns.flags.claudeSignedIn = false;
      else if (ai === 'codex-sign-in') standIns.flags.codexSignedIn = false;
      else standIns.flags.agySignedIn = false;

      const pic = await upload(`auth-${tag}.bmp`, bmpBytes, 'image/bmp');
      await flujo.api().sendMessage(chat, {
        clientId: 'au1',
        text: `With expired login ${tag}`,
        when: 'now',
        files: [pic],
        setup: setupWith(ai),
      });
      await flujo.rest();
      const failedSnap = await open(chat);
      expect(failedSnap.row.status).toBe('error');
      await verifyFilesDownloadable(filesOf(failedSnap.messages.find(m => m.id === 'au1')!), bmpBytes);
      expect((await flujo.api().needsYou()).matters.some(m => m.id === matterOfEnd(chat))).toBe(true);

      standIns.flags.claudeSignedIn = true;
      standIns.flags.codexSignedIn = true;
      standIns.flags.agySignedIn = true;
      if (ai === 'antigravity-sign-in') {
        await flujo.part<typeof import('@/backend/services/model/adapters/antigravityAcpPool')>(
          'backend/services/model/adapters/antigravityAcpPool',
        ).resetAntigravityProfile('account', 'signed-in');
      }

      await flujo.api().answerMatter(matterOfEnd(chat), { action: 'retry' });
      await waitUntil(async () => (await open(chat)).row.status === 'completed', { waitingFor: 'retry after re-sign-in to complete' });
      await restChat();
      expect(standIns.lastTurn()!.pictures.length).toBeGreaterThanOrEqual(1);

      // 2. Plan limit (429) -> fallback policy across sign-in AIs with PDF + GIF, then recovery once limit passes
      const fbChat = `${chat}-fb`;
      const pdf = await upload(`fb-${tag}.pdf`, pdfBytes, 'application/pdf');
      const gif = await upload(`fb-${tag}.gif`, GIF_1X1, 'image/gif');

      if (ai === 'claude-sign-in') {
        // claude-sign-in hits 429 -> falls back to antigravity-sign-in (empty key + PDF & GIF adapted!)
        standIns.thinks = true;
        await flujo.api().sendMessage(fbChat, {
          clientId: 'fb1',
          text: `Fallback to agy ${tag}`,
          when: 'now',
          files: [pdf, gif],
          setup: setupWith('signin-fallback'),
        });
        await standIns.goOn(`Fallback to agy ${tag}`, { httpError: { status: 429, message: 'Claude plan window exhausted' } });
        await standIns.goOn(`Fallback to agy ${tag}`, `Answered on agy backup ${tag}`);
        standIns.thinks = false;
        await flujo.rest();
        expect((await open(fbChat)).row.status).toBe('completed');
        const agyTurn = standIns.lastTurn('antigravity')!;
        expect(agyTurn.text).toContain('Tomatoes did well');
        expect(agyTurn.pictures.length).toBeGreaterThanOrEqual(2);
        expect(agyTurn.pictures.every(p => p.mimeType === 'image/png')).toBe(true);
      } else if (ai === 'antigravity-sign-in') {
        // Both claude-sign-in and antigravity-sign-in hit 429 -> falls back to codex-sign-in with adapted PDF & GIF!
        standIns.thinks = true;
        await flujo.api().sendMessage(fbChat, {
          clientId: 'fb1',
          text: `Fallback to codex ${tag}`,
          when: 'now',
          files: [pdf, gif],
          setup: setupWith('signin-fallback'),
        });
        await standIns.goOn(`Fallback to codex ${tag}`, { httpError: { status: 429, message: 'Claude plan window exhausted' } });
        await standIns.goOn(`Fallback to codex ${tag}`, { httpError: { status: 429, message: 'Google quota exhausted' } });
        await standIns.goOn(`Fallback to codex ${tag}`, `Answered on codex backup ${tag}`);
        standIns.thinks = false;
        await flujo.rest();
        expect((await open(fbChat)).row.status).toBe('completed');
        const codexTurn = standIns.lastTurn('codex')!;
        expect(codexTurn.text).toContain('Tomatoes did well');
        expect(codexTurn.pictures.length).toBeGreaterThanOrEqual(2);
      } else {
        // Direct 429 plan limit on codex-sign-in parks durably and automatically resumes once the plan window passes!
        standIns.nextAction = { codexError: { kind: 'usageLimitExceeded', message: 'Usage limit reached, resets in 0.1 seconds' } };
        await flujo.api().sendMessage(fbChat, {
          clientId: 'fb1',
          text: `Direct limit ${tag}`,
          when: 'now',
          files: [pdf, gif],
          setup: setupWith('codex-sign-in'),
        });
        await restChat();
        expect((await open(fbChat)).row.status).toBe('running');
        await waitUntil(
          async () => {
            await flujo.goOnWithLeftWork();
            return (await open(fbChat)).row.status === 'completed';
          },
          { timeoutMs: 8_000, waitingFor: 'durable plan-limit wait to auto-resume once limit passes' },
        );
        await restChat();
        const codexTurn = standIns.lastTurn('codex')!;
        expect(codexTurn.text).toContain('Tomatoes did well');
        expect(codexTurn.pictures.length).toBeGreaterThanOrEqual(2);
      }
    },


  it.each(SIGN_IN_AIS)(
    '%s: stopping mid-answer holds queued "after" message with file until promoted, and stopStep cancels a slow app tool',
    async (ai) => {
      const tag = `st-${ai}-${chats}`;

      // 1. Stop mid-answer while an "after" message with a file is queued -> stays held until promoted!
      standIns.thinks = true;
      await flujo.api().sendMessage(chat, {
        clientId: 'st1',
        text: `Long work ${tag}`,
        when: 'now',
        setup: setupWith(ai, { apps: [{ server: 'signapp' }] }),
      });
      await waitUntil(() => standIns.isThinkingAbout(`Long work ${tag}`), { waitingFor: 'st1 thinking' });

      const txt = await upload(`held-${tag}.txt`, `HeldBody_${tag}`, 'text/plain');
      await flujo.api().sendMessage(chat, {
        clientId: 'st2',
        text: `Queued after ${tag}`,
        when: 'after',
        files: [txt],
      });

      const runningSnap = await open(chat);
      await flujo.api().stopChat(chat, { run: runningSnap.run?.id, messages: ['st1'] });
      standIns.thinks = false;
      await restChat();

      expect((await open(chat)).outbox.map(e => e.clientId)).toEqual(['st2']);
      await flujo.api().patchMessage(chat, 'st2', { when: 'now' });
      await restChat();
      expect((await open(chat)).outbox).toEqual([]);
      expect(standIns.lastTurn()!.text).toContain(`Queued after ${tag}`);
      expect(standIns.lastTurn()!.text).toContain(`HeldBody_${tag}`);

      // 2. stopStep cancels a slow app tool while letting the sign-in AI finish the turn!
      standIns.thinks = true;
      await flujo.api().sendMessage(chat, {
        clientId: 'st3',
        text: `Run slow step ${tag}`,
        when: 'now',
      });
      await standIns.goOn(`Run slow step ${tag}`, {
        toolCalls: [{ name: 'slow_step', args: {} }],
      });
      let stepId = '';
      await waitUntil(async () => {
        const working = (await open(chat)).run?.steps.find(s => s.state === 'working');
        if (working) stepId = working.id;
        return Boolean(stepId);
      }, { timeoutMs: 8_000, waitingFor: 'slow_step working in run.steps' });

      await flujo.api().stopStep(chat, stepId);
      await waitUntil(
        () => standIns.held.length > 0,
        { timeoutMs: 8_000, waitingFor: 'AI to receive cancelled tool result' },
      );
      standIns.held.splice(0)[0]!.resolve({ text: `Step cancelled cleanly ${tag}` });
      standIns.thinks = false;
      await restChat();
      expect((await open(chat)).messages.some(m => textOf(m).includes(`Step cancelled cleanly ${tag}`))).toBe(true);
    },
  );

  it.each(SIGN_IN_AIS)(
    '%s: changing thinking effort and working folder mid-chat, and shortening (/compact) then searching archive in a branch',
    async (ai) => {
      const tag = `ef-${ai}-${chats}`;
      const folder = path.join(process.env.FLUJO_DATA_DIR!, '..', `work-ef-${chats}`);
      await fs.mkdir(folder, { recursive: true });
      const { addProject, removeProject } = flujo.part<typeof import('@/backend/services/projects/projectStore')>(
        'backend/services/projects/projectStore',
      );
      const project = await addProject(folder);
      try {
        await flujo.api().sendMessage(chat, {
          clientId: 'ef1',
          text: `Low effort ${tag} UniqueFact_${tag} ` + 'detail '.repeat(400),
          when: 'now',
          setup: setupWith(ai, { options: { effort: 'low' } }),
        });
        await restChat();
        expect(standIns.lastTurn()!.effort).toBe('low');

        await flujo.api().changeSetup(chat, setupWith(ai, {
          options: { effort: 'high' },
          folder: { path: folder, name: 'work-ef' },
          instructions: `CustomInstruction_${tag}`,
        }));
        await flujo.api().sendMessage(chat, {
          clientId: 'ef2',
          text: `High effort ${tag} ` + 'context '.repeat(400),
          when: 'now',
        });
        await restChat();
        const highTurn = standIns.lastTurn()!;
        expect(highTurn.effort).toBe('high');
        expect(`${highTurn.systemPrompt ?? ''}\n${highTurn.text}`).toContain(`CustomInstruction_${tag}`);

        // Shorten chat (/compact), branch, delete original for good, and read archived fact via read_resource!
        const req = await chatService.requestCompaction(chat);
        expect(req.status).toBe('requested');

        await flujo.api().sendMessage(chat, { clientId: 'ef3', text: `After compact ${tag}`, when: 'now' });
        await restChat();
        expect(standIns.summariesCount).toBeGreaterThan(0);

        const branchId = `${chat}-cbranch`;
        await flujo.api().branchChat(chat, 'ef3', branchId);
        await flujo.api().deleteChats([chat]);
        await flujo.api().deleteForGood([chat]);
        await restChat();

        standIns.thinks = true;
        await flujo.api().sendMessage(branchId, { clientId: 'ef4', text: `Search archive ${tag}`, when: 'now' });
        await waitUntil(() => standIns.isThinkingAbout(`Search archive ${tag}`), { timeoutMs: 10_000, waitingFor: 'branch archive turn' });
        const branchTurn = standIns.held.find(h => h.turn.text.includes(`Search archive ${tag}`))!.turn;
        const archiveMatch = `${branchTurn.systemPrompt ?? ''}\n${branchTurn.text}`.match(
          /(?:Every one of them is in|the archive) (flujo:\/\/run\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+)/,
        );
        expect(archiveMatch?.[1]).toMatch(new RegExp(`^flujo://run/${branchId}/`));
        await standIns.goOn(`Search archive ${tag}`, {
          toolCalls: [{ name: 'read_resource', args: { uri: archiveMatch![1], search_text: `UniqueFact_${tag}` } }],
        });
        await standIns.goOn(`UniqueFact_${tag}`, `Found archived fact ${tag}`);
        standIns.thinks = false;
        await restChat();
        expect((await open(branchId)).row.status).toBe('completed');
      } finally {
        await removeProject(project).catch(() => undefined);
        await fs.rm(folder, { recursive: true, force: true }).catch(() => undefined);
      }
    },
  );
});
