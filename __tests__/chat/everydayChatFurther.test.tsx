/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
/**
 * Second-round everyday chat combinations: the real chat page in jsdom against the
 * real FLUJO server, real routes, real runs, real files, two windows, reloads and
 * restarts — only the AI is played.
 */
import '../../jest.setup.jsdom';
import React from 'react';
import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import isEqual from 'lodash/isEqual';
import { act, cleanup, configure, fireEvent, render, screen, within } from '@testing-library/react';
import { filesOf, textOf } from '@/frontend/chat/talk/messageContent';
import type { ChatStore } from '@/frontend/chat/store';
import type { ChatSetup, FileReference } from '@/shared/types/chatPage';
import type { Flow } from '@/shared/types/flow';
import type { MCPServerConfig } from '@/shared/types/mcp/mcp';
import { StorageKey } from '@/shared/types/storage';
import { StandInDevice } from '../frontend/chat/standInServer';
import { letTheBrowserMeasure } from '../helpers/browserParts';
import { FetchXmlHttpRequest } from '../helpers/fetchXmlHttpRequest';
import { RealChatServer, realSetup } from '../helpers/realChatServer';
import { stubMatchMedia } from '../helpers/scrollStub';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(180_000);

jest.mock('react', () => {
  jest.requireActual<typeof import('../helpers/nodeParts')>('../helpers/nodeParts').takeNodeParts();
  return (((globalThis as Record<string, unknown>).__testPinnedModules ??= {}) as Record<string, unknown>).react ??= jest.requireActual('react');
});
jest.mock('react-dom', () => (
  (((globalThis as Record<string, unknown>).__testPinnedModules ??= {}) as Record<string, unknown>).reactDom ??= jest.requireActual('react-dom')
));
jest.mock('react-dom/client', () => (
  (((globalThis as Record<string, unknown>).__testPinnedModules ??= {}) as Record<string, unknown>).reactDomClient ??= jest.requireActual('react-dom/client')
));
jest.mock('react/jsx-runtime', () => (
  (((globalThis as Record<string, unknown>).__testPinnedModules ??= {}) as Record<string, unknown>).jsxRuntime ??= jest.requireActual('react/jsx-runtime')
));
jest.mock('undici', () => {
  const actual = jest.requireActual('undici');
  const ng = (Buffer.constructor as FunctionConstructor)('return globalThis')() as { fetch: typeof fetch };
  return {
    ...actual,
    fetch: (input: RequestInfo | URL, init?: RequestInit & { dispatcher?: unknown }) => {
      if (!init || !('dispatcher' in init)) return ng.fetch(input, init);
      const { dispatcher: _dispatcher, ...rest } = init;
      return ng.fetch(input, rest);
    },
  };
});
jest.mock('openai', () => {
  const actual = jest.requireActual('openai');
  class ServerOpenAIInJsdom extends actual.default {
    constructor(opts: Record<string, unknown> = {}) {
      super({ dangerouslyAllowBrowser: true, ...opts });
    }
  }
  return { __esModule: true, ...actual, default: ServerOpenAIInJsdom, OpenAI: ServerOpenAIInJsdom };
});
jest.mock('next/navigation', () => jest.requireActual('../frontend/components/chatList/navigation'));
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));
jest.mock('@/frontend/components/UsageSignalNotice', () => ({ __esModule: true, default: () => null }));

const SKILL_URI = 'skill://formapp/tidy-code/SKILL.md';
const SKILL_BODY = [
  '---',
  'name: tidy-code',
  'description: Tidy up code cleanly',
  '---',
  'Always follow secret skill rule 42 when answering.',
].join('\n');
const SKILL_DIGEST = `sha256:${createHash('sha256').update(SKILL_BODY).digest('hex')}` as const;

const FORM_APP_SOURCE = `
import { createInterface } from 'node:readline';
const pending = new Map();
const cancelled = new Set();
let nextId = 9000;
const skillUri = ${JSON.stringify(SKILL_URI)};
const skillBody = ${JSON.stringify(SKILL_BODY)};
const skillEntry = {
  uri: skillUri,
  frontmatter: { name: 'tidy-code', description: 'Tidy up code cleanly' },
  resources: [{ uri: skillUri, digest: ${JSON.stringify(SKILL_DIGEST)}, size: Buffer.byteLength(skillBody, 'utf8') }],
};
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
    send({
      id,
      result: {
        protocolVersion: params.protocolVersion,
        capabilities: {
          tools: {},
          resources: {},
          extensions: { 'io.modelcontextprotocol/skills': {} },
        },
        serverInfo: { name: 'formapp', version: '1.0.0' },
      },
    });
  } else if (method === 'skills/list') {
    send({ id, result: { resultType: 'complete', skills: [skillEntry] } });
  } else if (method === 'skills/get') {
    send({ id, result: { resultType: 'complete', skill: skillEntry } });
  } else if (method === 'resources/read' && params?.uri === skillUri) {
    send({ id, result: { contents: [{ uri: skillUri, mimeType: 'text/markdown', text: skillBody }] } });
  } else if (method === 'tools/list') {
    send({ id, result: { tools: [
      { name: 'ask_form', description: 'Ask a shipping form', inputSchema: { type: 'object', properties: {} } },
      { name: 'slow_step', description: 'Wait until stopped', inputSchema: { type: 'object', properties: {} } },
      { name: 'write_lines', description: 'Write lines until stopped', inputSchema: { type: 'object', properties: {} } },
      { name: 'ping_app', description: 'Return pong', inputSchema: { type: 'object', properties: {} } },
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
  } else if (method === 'tools/call' && (params.name === 'slow_step' || params.name === 'write_lines')) {
    if (params.name === 'write_lines') {
      for (const line of [1, 2, 3]) send({ method: 'notifications/progress', params: { progressToken: params._meta.progressToken, progress: line, message: 'line ' + line + '\\n' } });
    }
    const timer = setInterval(() => {
      if (cancelled.has(String(id))) {
        clearInterval(timer);
        send({ id, result: { content: [{ type: 'text', text: 'cancelled' }], isError: true } });
      }
    }, 20);
  } else if (method === 'tools/call' && params.name === 'ping_app') {
    send({ id, result: { content: [{ type: 'text', text: 'pong-from-formapp' }] } });
  } else if (method === 'ping') {
    send({ id, result: {} });
  } else if (id !== undefined) {
    send({ id, error: { code: -32601, message: 'Method not found' } });
  }
}).on('close', () => process.exit(0));
`;

let flujo: RealChatServer;
let secondAi: ChatSetup;
let chat: string;
let chats = 0;
let restoreMedia: (() => void) | undefined;
const fixturesDir = path.join(__dirname, '..', 'fixtures', 'chat-attachments');

async function addSecondModel() {
  const { loadItem, saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
  const models = await loadItem<Array<Record<string, unknown>>>(StorageKey.MODELS, []);
  const played = models[0];
  await saveItem(StorageKey.MODELS, [
    ...models,
    { ...played, id: 'played-two', name: 'Played Two' },
    { ...played, id: 'played-wide', name: 'Played Wide', contextWindow: 200_000 },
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
    enableMcpSkills: true,
  } as unknown as MCPServerConfig, { add: true }));
}

function lastAiHeard(matching?: string): string {
  const candidates = flujo.ai.told.map(raw => {
    try {
      const messages = JSON.parse(raw) as Array<{ content?: unknown }>;
      return messages.map(m => typeof m.content === 'string' ? m.content : JSON.stringify(m.content)).join('\n');
    } catch {
      return raw;
    }
  });
  if (matching) return candidates.findLast(text => text.includes(matching)) ?? '';
  return candidates.at(-1) ?? '';
}

const upload = async (name: string, content: string | Buffer<ArrayBuffer>, type = 'text/plain'): Promise<FileReference> => {
  const id = randomUUID();
  const response = await fetch(`/api/chat/attachments/${id}?${new URLSearchParams({ name, type })}`, { method: 'PUT', body: content });
  expect(response.status).toBe(200);
  return response.json() as Promise<FileReference>;
};

const open = (id = chat) => flujo.api().openChat(id, { limit: 1_000 });
const openedChatInUrl = () => new URLSearchParams(window.location.search).get('conversation');

interface MountedPage {
  store: ChatStore;
  device: StandInDevice;
  unmount: () => void;
  reload: (atChatId?: string | null) => Promise<MountedPage>;
  restartAndReload: (atChatId?: string | null) => Promise<MountedPage>;
}

async function mountPage(options: { chatId?: string | null; device?: StandInDevice } = {}): Promise<MountedPage> {
  const device = options.device ?? new StandInDevice();
  if (options.chatId !== undefined) {
    window.history.replaceState(null, '', options.chatId ? `/chat?conversation=${encodeURIComponent(options.chatId)}` : '/chat');
  }
  const { createChatPageApi } = require('@/frontend/chat/api') as typeof import('@/frontend/chat/api');
  const { createChatStore } = require('@/frontend/chat/store') as typeof import('@/frontend/chat/store');
  const { ChatStoreProvider } = require('@/frontend/chat/store/react') as typeof import('@/frontend/chat/store/react');
  const { FrameWithChats } = require('@/frontend/chat/ChatFrame') as typeof import('@/frontend/chat/ChatFrame');
  const { ChatPage } = require('@/frontend/chat/ChatPage') as typeof import('@/frontend/chat/ChatPage');
  const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
  const StorageContext = (require('@/frontend/contexts/StorageContext') as typeof import('@/frontend/contexts/StorageContext')).default;

  const store = createChatStore(createChatPageApi(), device.storage());
  let rendered!: ReturnType<typeof render>;
  await act(async () => {
    rendered = render(
      <I18nProvider>
        <StorageContext.Provider value={{ settings: {}, globalEnvVars: {} } as never}>
          <ChatStoreProvider create={() => store}><FrameWithChats><ChatPage /></FrameWithChats></ChatStoreProvider>
        </StorageContext.Provider>
      </I18nProvider>,
    );
  });

  const close = () => {
    rendered.unmount();
  };

  const mounted: MountedPage = {
    store,
    device,
    unmount: close,
    async reload(atChatId) {
      close();
      return mountPage({ chatId: atChatId, device });
    },
    async restartAndReload(atChatId) {
      const target = atChatId === undefined ? openedChatInUrl() : atChatId;
      close();
      await flujo.restart();
      return mountPage({ chatId: target, device });
    },
  };
  return mounted;
}

const hasSkillChip = (name: string) => {
  const list = screen.queryByRole('list', { name: /Skills/i });
  return list !== null && within(list).queryByText(name) !== null;
};

const messageField = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });

const until = (reached: () => boolean | Promise<boolean>, waitingFor: string) =>
  waitUntil(reached, { waitingFor });

async function untilFound<T>(find: () => T | null | undefined | false, waitingFor: string): Promise<T> {
  let latest: T | null | undefined | false;
  await waitUntil(() => {
    latest = find();
    return Boolean(latest);
  }, { waitingFor });
  return latest as T;
}

function talkMessage(match: string | RegExp): HTMLElement | undefined {
  const nodes = [...document.querySelectorAll<HTMLElement>('[data-talk] [data-message]')];
  return nodes.find(el => {
    const content = el.textContent ?? '';
    return typeof match === 'string' ? content.includes(match) : match.test(content);
  });
}

async function activateMessage(match: string | RegExp, label = String(match)): Promise<HTMLElement> {
  const el = await untilFound(() => talkMessage(match), `message ${label}`);
  await act(async () => { el.focus(); });
  return el;
}

async function confirmGoBack(msgEl: HTMLElement, radioLabel?: RegExp) {
  await clickButton(within(msgEl).getByRole('button', { name: 'Go back to here' }));
  const dialog = await untilFound(() => screen.queryByRole('dialog'), 'GoBackSheet dialog');
  const goBtn = await untilFound(() => within(dialog).queryByRole('button', { name: /^Go back$/i }), 'GoBackSheet confirm button');
  if (radioLabel) {
    const radio = within(dialog).queryByRole('radio', { name: radioLabel });
    if (radio) await clickButton(radio);
  }
  await clickButton(goBtn);
  await until(() => screen.queryByRole('dialog') === null, 'GoBackSheet closed');
}

/** The quiet line at the end of the talk while the agent works. */
const workLine = () => [...document.querySelectorAll<HTMLElement>('[data-talk] [role="listitem"]')]
  .findLast(item => item.querySelector('[class*="nowSays"]') && !item.querySelector('[role="listitem"]'))?.textContent ?? '';

const details = () => screen.queryByRole('complementary', { name: 'Details' });

async function saveAgent(id: string, name: string, steps: Array<[type: string, label: string, properties: object]>) {
  const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
  const nodes = [['start', 'start', {}] as const, ...steps].map(([type, label, properties], at) => (
    { id: `s${at}`, type, position: { x: 0, y: 0 }, data: { label, type, properties } }));
  const edges = steps.map((_, at) => ({ id: `e${at}`, source: `s${at}`, target: `s${at + 1}`, data: { edgeType: 'standard' } }));
  await flowService.saveFlow({ id, name, nodes, edges } as unknown as Flow);
  return { answerer: { kind: 'agent', id, name }, apps: [], level: 'never' } satisfies ChatSetup;
}

async function typeInField(field: HTMLElement, value: string) {
  await act(async () => {
    field.focus();
    fireEvent.change(field, { target: { value } });
  });
}

async function clickButton(element: HTMLElement) {
  await act(async () => {
    fireEvent.pointerDown(element);
    fireEvent.mouseDown(element);
    element.focus();
    fireEvent.click(element);
  });
}

beforeAll(async () => {
  configure({ getElementError: message => new Error((message ?? 'Element query failed').split('\n')[0]) });
  letTheBrowserMeasure();
  URL.createObjectURL = jest.fn(() => 'blob:flujo-test');
  URL.revokeObjectURL = jest.fn();
  Object.assign(window, { XMLHttpRequest: FetchXmlHttpRequest });
  flujo = await RealChatServer.start();
  const { passphrase, unlockPrivateFixtureInCurrentWorkspace } = require('../utils/privateProfileFixture') as typeof import('../utils/privateProfileFixture');
  const { ensureTestRole } = require('../enduringAgents/fixtures/personaFactory') as typeof import('../enduringAgents/fixtures/personaFactory');
  await unlockPrivateFixtureInCurrentWorkspace();
  flujo.passphrase = passphrase;
  await ensureTestRole();
  await addSecondModel();
  await registerFormApp();
});

afterAll(async () => {
  cleanup();
  await flujo?.close();
});

beforeEach(() => {
  chat = `further-${chats += 1}`;
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, '', '/chat');
  restoreMedia = stubMatchMedia(query => query.includes('min-width: 1000px'));
});

afterEach(async () => {
  cleanup();
  restoreMedia?.();
  restoreMedia = undefined;
  jest.restoreAllMocks();
  if (!flujo) return;
  flujo.ai.finishAll();
  await flujo.rest();
  const { saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
  await saveItem(StorageKey.SPEECH_SETTINGS, {});
});

interface Row {
  what: string;
  run: () => Promise<void>;
}

const ROWS: Row[] = [
  {
    what: 'message with file, @mention and live MCP skill on the page: go back + undo, go back + reload + resend, edit and answer again (same & another AI) keep all three across restart',
    run: async () => {
      const tag = `skill-${chats}`;
      await flujo.api().sendMessage(chat, {
        clientId: 'seed',
        text: `open chat ${tag}`,
        when: 'now',
        setup: { answerer: { kind: 'ai', id: 'played', name: 'played' }, apps: [{ server: 'formapp' }], level: 'never' },
      });
      await flujo.rest();

      let page = await mountPage({ chatId: chat });
      try {
        await until(() => talkMessage(`open chat ${tag}`) !== undefined, 'seed turn on page');

        // Approve & load the real SEP-2640 MCP skill into this chat just as the App page does
        const { mcpService } = require('@/frontend/services/mcp') as typeof import('@/frontend/services/mcp');
        const { recordConversationMcpSkill } = require('@/frontend/services/mcp/skillSessionStore') as typeof import('@/frontend/services/mcp/skillSessionStore');
        const approved = await mcpService.approveServerSkill('formapp', chat, SKILL_URI);
        expect(approved.success).toBe(true);
        const loaded = await mcpService.loadServerSkill('formapp', chat, SKILL_URI);
        expect(loaded.success).toBe(true);
        await act(async () => { recordConversationMcpSkill(chat, loaded.data!); });

        // Pick /tidy-code via the message box slash picker, attach a file, and insert an @mention
        await typeInField(messageField(), '/tidy-code');
        const skillOption = await untilFound(
          () => screen.queryByRole('option', { name: /tidy-code/i }),
          'tidy-code skill option in box',
        );
        await clickButton(skillOption);
        await until(() => hasSkillChip('tidy-code'), 'tidy-code chip in MessageBox');

        await act(async () => {
          page.store.addDraftFiles(chat, [new File([`Skill file body ${tag}`], `plan-${tag}.txt`, { type: 'text/plain' })]);
          page.store.changeDraft(chat, {
            text: `Apply @Guide for ${tag}`,
            mentions: { Guide: '[@Guide](/chat/guide)' },
          });
        });
        await until(() => page.store.getState().uploads.size === 0, 'file upload in box to complete');

        await act(async () => { fireEvent.keyDown(messageField(), { key: 'Enter' }); });
        await flujo.rest();
        await until(() => lastAiHeard(`Apply [@Guide](/chat/guide) for ${tag}`).length > 0, 'AI to receive turn with skill, file and mention');
        const firstHeard = lastAiHeard(`Apply [@Guide](/chat/guide) for ${tag}`);
        expect(firstHeard).toContain('secret skill rule 42');
        expect(firstHeard).toContain(`Skill file body ${tag}`);
        expect(firstHeard).toContain('[@Guide](/chat/guide)');

        // Step 1: Click "Go back" on the message in the talk -> then Undo -> message stays in talk!
        const msgEl = await activateMessage(new RegExp(`Apply.*for ${tag}`), 'delivered skill message');
        await confirmGoBack(msgEl);

        // The box now holds the words, file AND skill chip! Click Undo first to verify Undo takes all three back out of the box
        expect(hasSkillChip('tidy-code')).toBe(true);
        const undoBtn = await untilFound(() => screen.queryAllByRole('button', { name: 'Undo' }).at(-1), 'Undo toast');
        await clickButton(undoBtn);
        await flujo.rest();
        await until(() => !hasSkillChip('tidy-code'), 'Undo to take skill chip back out of box');
        expect(messageField().value).toBe('');

        // Step 2: Go back again -> reload the page -> verify words, @mention, file chip AND skill chip survived reload -> resend!
        const restoredMsgEl = await activateMessage(new RegExp(`Apply.*for ${tag}`), 'restored skill message');
        await confirmGoBack(restoredMsgEl);

        page = await page.reload(chat);
        await until(() => messageField().value.includes(`Apply @Guide for ${tag}`), 'draft text & mention after page reload');
        expect(hasSkillChip('tidy-code')).toBe(true);
        expect(screen.queryByRole('button', { name: new RegExp(`Remove plan-${tag}\\.txt`, 'i') })).not.toBeNull();

        flujo.ai.told.length = 0;
        await act(async () => { fireEvent.keyDown(messageField(), { key: 'Enter' }); });
        await flujo.rest();
        await until(() => flujo.ai.told.length > 0, 'resend after Go back + reload');
        const resentHeard = lastAiHeard(`Apply [@Guide](/chat/guide) for ${tag}`);
        expect(resentHeard).toContain('secret skill rule 42');
        expect(resentHeard).toContain(`Skill file body ${tag}`);

        // Step 3: Click "Edit" on the resent message -> edit words -> AI hears updated words + file + @mention + skill!
        const resentEl = await activateMessage(new RegExp(`Apply.*for ${tag}`), 'resent skill message');
        await clickButton(within(resentEl).getByRole('button', { name: 'Edit' }));
        const editBox = await untilFound(() => screen.queryByRole<HTMLTextAreaElement>('textbox', { name: /Change your message/i }), 'MessageEditor textbox');
        flujo.ai.told.length = 0;
        await typeInField(editBox, `Edited @Guide for ${tag}`);
        await clickButton(within(editBox.closest<HTMLElement>('[data-card]')!).getByRole('button', { name: 'Send' }));
        await flujo.rest();
        await until(() => lastAiHeard(`Edited [@Guide](/chat/guide) for ${tag}`).length > 0, 'corrected turn to reach AI');
        const editedHeard = lastAiHeard(`Edited [@Guide](/chat/guide) for ${tag}`);
        expect(editedHeard).toContain('secret skill rule 42');
        expect(editedHeard).toContain(`Skill file body ${tag}`);

        // Step 4: Wait for the edited turn's assistant answer to appear, then restart FLUJO + reload page -> click "Answer again"!
        await until(() => openedChatInUrl() !== null && openedChatInUrl() !== chat, 'URL switched to edited version');
        const editedVersionId = openedChatInUrl()!;
        await until(
          () => [...document.querySelectorAll<HTMLElement>('[data-talk] [data-message]')].filter(el => el.textContent?.includes('Done.')).length >= 2,
          'edited turn assistant reply on page before restart',
        );
        await flujo.rest();
        page = await page.restartAndReload(editedVersionId);
        await until(
          () => [...document.querySelectorAll<HTMLElement>('[data-talk] [data-message]')].filter(el => el.textContent?.includes('Done.')).length >= 2,
          'edited turn assistant reply on page after restart',
        );
        const answerEls = [...document.querySelectorAll<HTMLElement>('[data-talk] [data-message]')].findLast(el => el.textContent?.includes('Done.'))!;
        await act(async () => { answerEls.focus(); });
        flujo.ai.told.length = 0;
        await clickButton(within(answerEls).getByRole('button', { name: 'Answer again' }));
        await until(() => openedChatInUrl() !== editedVersionId, 'URL switched to answer-again version');
        await until(() => lastAiHeard(`Edited [@Guide](/chat/guide) for ${tag}`).length > 0, 'Answer again to reach AI after restart');
        await flujo.rest();
        const againHeard = lastAiHeard(`Edited [@Guide](/chat/guide) for ${tag}`);
        expect(againHeard).toContain('secret skill rule 42');
        expect(againHeard).toContain(`Skill file body ${tag}`);

        // Step 5: Also "Answer again with..." choosing Played Two on the page!
        const againVersionId = openedChatInUrl()!;
        await until(
          () => [...document.querySelectorAll<HTMLElement>('[data-talk] [data-message]')].filter(el => el.textContent?.includes('Done.')).length >= 2,
          'answer-again assistant reply on page',
        );
        const latestAnsEl = [...document.querySelectorAll<HTMLElement>('[data-talk] [data-message]')].findLast(el => el.textContent?.includes('Done.'))!;
        await act(async () => { latestAnsEl.focus(); });
        flujo.ai.told.length = 0;
        await clickButton(within(latestAnsEl).getByRole('button', { name: /Answer again with/i }));
        const againDialog = await untilFound(() => screen.queryByRole('dialog'), 'BranchSheet for Answer again with');
        const chooserBtn = await untilFound(() => within(againDialog).queryByRole('combobox') ?? within(againDialog).queryByRole('button', { name: /Choose|Who/i }), 'AI chooser in BranchSheet');
        await clickButton(chooserBtn);
        const secondOpt = await untilFound(
          () => screen.queryByRole('option', { name: /Played Two/i }) ?? screen.queryByRole('menuitem', { name: /Played Two/i }),
          'Played Two option',
        );
        await clickButton(secondOpt);
        await clickButton(within(againDialog).getByRole('button', { name: /^Answer again$/i }));
        await until(() => openedChatInUrl() !== againVersionId, 'URL switched to Played Two answer-again version');
        await flujo.rest();
        await until(() => lastAiHeard(`Edited [@Guide](/chat/guide) for ${tag}`).length > 0, 'Answer again with Played Two to reach AI');
        expect(lastAiHeard(`Edited [@Guide](/chat/guide) for ${tag}`)).toContain('secret skill rule 42');
        expect((await open(openedChatInUrl()!)).setup.answerer).toMatchObject({ id: 'played-two' });
      } finally {
        page.unmount();
      }
    },
  },
  {
    what: 'answer that changed workspace files on the page: answer again, go back (chat-only) and undo keeps the Answers switcher and changed-files record across restart and reload',
    run: async () => {
      const tag = `ans-files-${chats}`;
      const folder = await fs.mkdtemp(path.join(flujo.inDb('..'), 'proj-ans-'));
      const filePath = path.join(folder, 'note.txt');
      await fs.writeFile(filePath, 'before\n', 'utf8');
      const projectStore = flujo.part<typeof import('@/backend/services/projects/projectStore')>('backend/services/projects/projectStore');
      const projectPath = await projectStore.addProject(folder);
      try {
        const { encodeToolName } = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
          'backend/execution/flow/handlers/toolNamespace',
        );
        const writeTool = encodeToolName('filesystem', 'write_file');

        flujo.ai.thinks = true;
        await flujo.api().sendMessage(chat, {
          clientId: 'f1',
          text: `write file ${tag}`,
          when: 'now',
          setup: {
            answerer: { kind: 'ai', id: 'played', name: 'played' },
            apps: [{ server: 'filesystem' }],
            folder: { path: projectPath, name: path.basename(projectPath) },
            level: 'never',
          },
        });
        await until(() => flujo.ai.isThinkingAbout(`write file ${tag}`), 'AI to receive initial write file turn');
        await flujo.ai.goOn(`write file ${tag}`, [{ name: writeTool, args: { path: filePath, content: 'after-1\n' } }]);
        await until(() => flujo.ai.isThinkingAbout(`write file ${tag}`), 'AI to receive write file tool result');
        await flujo.ai.goOn(`write file ${tag}`, `First file answer ${tag}`);
        flujo.ai.thinks = false;
        await flujo.rest();

        let page = await mountPage({ chatId: chat });
        try {
          const firstAnsEl = await activateMessage(`First file answer ${tag}`);
          flujo.ai.thinks = true;
          await clickButton(within(firstAnsEl).getByRole('button', { name: 'Answer again' }));
          await until(() => flujo.ai.isThinkingAbout(`write file ${tag}`), 'AI to receive Answer again');
          await flujo.ai.goOn(`write file ${tag}`, `Second answer ${tag}`);
          flujo.ai.thinks = false;
          await flujo.rest();

          await until(() => talkMessage(`Second answer ${tag}`) !== undefined, 'second answer rendered on page');
          const v2Id = openedChatInUrl()!;
          expect(v2Id).not.toBe(chat);
          expect(screen.getByRole('group', { name: /Answers to this message/i })).toHaveTextContent('2 of 2');
          expect((await open(v2Id)).messages.find(m => m.role === 'user')?.answerAgainFiles?.length).toBeGreaterThan(0);

          const userEl = await activateMessage(`write file ${tag}`);
          await confirmGoBack(userEl, /Only the chat/i);

          const undoBtn = await untilFound(() => screen.queryAllByRole('button', { name: 'Undo' }).at(-1), 'Undo toast');
          await clickButton(undoBtn);
          await flujo.rest();

          page = await page.restartAndReload(v2Id);
          await until(() => talkMessage(`Second answer ${tag}`) !== undefined, 'second answer after restart & reload');
          const answersGroup = await untilFound(() => screen.queryByRole('group', { name: /Answers to this message/i }), 'Answers switcher preserved after Go back + Undo + restart');
          expect(answersGroup).toHaveTextContent('2 of 2');
          expect((await open(v2Id)).messages.find(m => m.role === 'user')?.answerAgainFiles?.length).toBeGreaterThan(0);
        } finally {
          page.unmount();
        }
      } finally {
        const store = flujo.part<typeof import('@/backend/services/projects/projectStore')>('backend/services/projects/projectStore');
        await store.removeProject(projectPath).catch(() => undefined);
        await fs.rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined);
      }
    },
  },
  {
    what: 'two-turn chat with files on the page: edit turn 2, go back to turn 1 and undo, then go back to turn 1 and resend keeps version switching to version 1 across restart and reload',
    run: async () => {
      const tag = `ver-goback-${chats}`;
      const file1 = await upload(`t1-${tag}.txt`, `Turn1 file ${tag}`, 'text/plain');
      const file2 = await upload(`t2-${tag}.txt`, `Turn2 file ${tag}`, 'text/plain');
      await flujo.api().sendMessage(chat, { clientId: 'u1', text: `First question ${tag}`, when: 'now', files: [file1], setup: realSetup });
      await flujo.rest();
      await flujo.api().sendMessage(chat, { clientId: 'u2', text: `Second question ${tag}`, when: 'now', files: [file2] });
      await flujo.rest();

      let page = await mountPage({ chatId: chat });
      try {
        const u2El = await activateMessage(`Second question ${tag}`);
        await clickButton(within(u2El).getByRole('button', { name: 'Edit' }));
        const editor = await untilFound(() => screen.queryByRole<HTMLTextAreaElement>('textbox', { name: /Change your message/i }), 'editor for turn 2');
        await typeInField(editor, `Second question v2 ${tag}`);
        await clickButton(within(editor.closest<HTMLElement>('[data-card]')!).getByRole('button', { name: 'Send' }));
        await until(() => openedChatInUrl() !== chat, 'URL to switch to v2');
        await flujo.rest();

        await until(() => talkMessage(`Second question v2 ${tag}`) !== undefined, 'v2 turn 2 rendered on page');
        await until(() => screen.queryByRole('group', { name: /Versions of this message/i }) !== null, 'Versions switcher on v2');
        expect(screen.getByRole('group', { name: /Versions of this message/i })).toHaveTextContent('2 of 2');

        const u1El = await activateMessage(`First question ${tag}`);
        await confirmGoBack(u1El);

        const undoBtn = await untilFound(() => screen.queryAllByRole('button', { name: 'Undo' }).at(-1), 'Undo toast');
        await clickButton(undoBtn);
        await flujo.rest();
        await until(() => talkMessage(`Second question v2 ${tag}`) !== undefined, 'Turn 2 v2 restored after Undo');
        await until(() => screen.queryByRole('group', { name: /Versions of this message/i }) !== null, 'Versions switcher after Undo');
        expect(screen.getByRole('group', { name: /Versions of this message/i })).toHaveTextContent('2 of 2');

        const u1Again = await activateMessage(`First question ${tag}`);
        await confirmGoBack(u1Again);

        await typeInField(messageField(), `Rewritten first ${tag}`);
        await act(async () => { fireEvent.keyDown(messageField(), { key: 'Enter' }); });
        await flujo.rest();
        await until(() => talkMessage(`Rewritten first ${tag}`) !== undefined, 'rewritten turn 1 rendered on page');

        page = await page.restartAndReload();
        await until(() => talkMessage(`Rewritten first ${tag}`) !== undefined, 'rewritten turn 1 after restart & reload');
        const versionsGroup = await untilFound(() => screen.queryByRole('group', { name: /Versions of this message/i }), 'Versions group on rewritten turn 1');
        expect(versionsGroup).toHaveTextContent('2 of 2');

        await clickButton(within(versionsGroup).getByRole('button', { name: /Version before/i }));
        await until(() => talkMessage(`Second question ${tag}`) !== undefined, 'Version 1 with original Turn 1 and Turn 2 to load');
        expect(talkMessage(`First question ${tag}`)).toBeDefined();
        expect(filesOf((await open(chat)).messages.find(m => m.id === 'u2')!)).toHaveLength(1);
      } finally {
        page.unmount();
      }
    },
  },
  {
    what: 'stopped chat with a waiting "after" message and file on the page: clicking Go on, restarting FLUJO at an approval, and allowing finishes both turns',
    run: async () => {
      const tag = `stop-resume-${chats}`;
      const { encodeToolName } = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
        'backend/execution/flow/handlers/toolNamespace',
      );
      const pingTool = encodeToolName('formapp', 'ping_app');

      await flujo.api().sendMessage(chat, {
        clientId: 's0',
        text: `open ${tag}`,
        when: 'now',
        setup: { answerer: { kind: 'ai', id: 'played', name: 'played' }, apps: [{ server: 'formapp' }], level: 'ask' },
      });
      await flujo.rest();

      let page = await mountPage({ chatId: chat });
      try {
        await until(() => talkMessage(`open ${tag}`) !== undefined && page.store.getState().chats.get(chat)?.setup !== undefined, 'initial turn on page');

        flujo.ai.thinks = true;
        await typeInField(messageField(), `first work ${tag}`);
        await act(async () => { fireEvent.keyDown(messageField(), { key: 'Enter' }); });
        await until(() => flujo.ai.isThinkingAbout(`first work ${tag}`), 'AI to receive first work');

        await act(async () => {
          page.store.addDraftFiles(chat, [new File([`Followup file ${tag}`], `next-${tag}.txt`, { type: 'text/plain' })]);
        });
        await until(() => page.store.getState().uploads.size === 0, 'followup file upload finished');
        await typeInField(messageField(), `queued followup ${tag}`);

        const whenBtn = await untilFound(() => screen.queryByRole('button', { name: /When it is sent/i }), 'When it is sent chooser');
        await clickButton(whenBtn);
        const afterOpt = await untilFound(
          () => screen.queryByRole('menuitemradio', { name: /After/i }) ?? screen.queryByRole('menuitem', { name: /After/i }),
          'After this menu option',
        );
        await clickButton(afterOpt);
        await act(async () => { fireEvent.keyDown(messageField(), { key: 'Enter' }); });
        await page.store.isWithServer(chat);
        await until(() => screen.queryByText(`queued followup ${tag}`) !== null, 'waiting after message shown above box');

        const stopBtn = await untilFound(() => screen.queryByRole('button', { name: 'Stop' }), 'Stop button on page');
        await clickButton(stopBtn);
        const goOnBtn = await untilFound(() => screen.queryByRole('button', { name: 'Go on' }), 'Go on button on Stopped card');
        flujo.ai.forgetOpen();

        await clickButton(goOnBtn);
        await until(() => flujo.ai.isThinkingAbout(`first work ${tag}`), 'resumed first work to reach AI');
        await flujo.ai.goOn(`first work ${tag}`, [{ name: pingTool, args: {} }]);
        flujo.ai.thinks = false;
        await until(() => screen.queryByRole('button', { name: 'Allow' }) !== null, 'ApprovalCard Allow button on page');
        await flujo.rest();

        page = await page.restartAndReload(chat);
        const allowBtn = await untilFound(() => screen.queryByRole('button', { name: 'Allow' }), 'ApprovalCard Allow button after restart & reload');
        expect(screen.getByText(`queued followup ${tag}`)).toBeInTheDocument();

        await clickButton(allowBtn);
        await flujo.rest();

        await until(() => lastAiHeard(`queued followup ${tag}`).includes(`Followup file ${tag}`), 'waiting after message with file to deliver after resumed turn finishes');
        await until(() => talkMessage(`queued followup ${tag}`) !== undefined, 'queued followup delivered into talk on page');
      } finally {
        page.unmount();
      }
    },
  },
  {
    what: 'the line at the end says what the AI does, for how long and what it used, while it thinks, writes, runs a command and is silent; the ring in the head says how full its memory is',
    run: async () => {
      const tag = `line-${chats}`;
      const { encodeToolName } = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
        'backend/execution/flow/handlers/toolNamespace',
      );
      flujo.ai.thinks = true;
      flujo.ai.uses = { prompt_tokens: 61_000, completion_tokens: 1_000 };
      await flujo.api().sendMessage(chat, {
        clientId: 'line',
        text: `long work ${tag}`,
        when: 'now',
        setup: { answerer: { kind: 'ai', id: 'played-wide', name: 'Played Wide' }, apps: [{ server: 'formapp' }], level: 'never' },
      });
      const page = await mountPage({ chatId: chat });
      try {
        await until(() => /^Thinking · \d+ sec$/.test(workLine()), 'the line while it thinks');
        expect(screen.queryByRole('button', { name: /The memory of the AI/ })).toBeNull();

        await flujo.ai.begin(tag, 'I look at it.');
        await until(() => /^\d+ sec$/.test(workLine()), 'the line below text that is being written');
        await flujo.ai.goOn(tag, [{ name: encodeToolName('formapp', 'slow_step'), args: {} }]);
        await until(() => /^\d+ sec · 62,000 tokens$/.test(workLine()), 'the line below a running command');

        await until(async () => (await open()).run?.steps.some(({ state }) => state === 'working') === true, 'the command to run');
        const { now } = Date;
        const later = jest.spyOn(Date, 'now').mockImplementation(() => now() + 130_000);
        await until(() => /^Waits until the action is done · 2 min · 62,000 tokens$/.test(workLine()), 'the line after two silent minutes');
        later.mockRestore();

        const ring = await untilFound(() => screen.queryByRole('button', { name: 'The memory of the AI for this chat: 62,000 of 200,000, 31%.' }), 'the ring');
        await clickButton(ring);
        await until(() => within(details()!).queryByText('The AI has 62,000 of 200,000 tokens in view (31%)') !== null, 'the numbers in Details');

        flujo.ai.uses = { prompt_tokens: 168_000, completion_tokens: 2_000 };
        await clickButton(await untilFound(() => screen.queryByRole('button', { name: 'Stop' }), 'Stop'));
        await until(() => workLine() === '', 'the line to go when the work ends');
        flujo.ai.thinks = false;
        await flujo.rest();
        await flujo.api().sendMessage(chat, { clientId: 'more', text: `more ${tag}`, when: 'now' });
        const nearlyFull = /170,000 of 200,000, 85%\. When it is full, the older parts are put together/;
        await until(() => screen.queryByRole('button', { name: nearlyFull })?.textContent === '85%', 'the ring with its number');
        await flujo.rest();
        const reloaded = await page.reload(chat);
        await until(() => screen.queryByRole('button', { name: nearlyFull }) !== null, 'the ring after a reload');
        expect(screen.getAllByRole('button', { name: /1 action.* · 62,000 tokens/ })).toHaveLength(1);
        reloaded.unmount();
      } finally {
        flujo.ai.uses = undefined;
        page.unmount();
      }
    },
  },
  {
    what: 'a running command shows what it writes when it is opened; the width of the talk and the height of the box are set by the person and stay after a reload',
    run: async () => {
      const tag = `command-${chats}`;
      const { encodeToolName } = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
        'backend/execution/flow/handlers/toolNamespace',
      );
      const restoreWindow = stubMatchMedia(query => query.includes('min-width: 900px'));
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chat, {
        clientId: 'command',
        text: `write lines ${tag}`,
        when: 'now',
        setup: { answerer: { kind: 'ai', id: 'played-wide', name: 'Played Wide' }, apps: [{ server: 'formapp' }], level: 'never' },
      });
      let page = await mountPage({ chatId: chat });
      try {
        await flujo.ai.goOn(tag, [{ name: encodeToolName('formapp', 'write_lines'), args: {} }]);
        await clickButton(await untilFound(() => screen.queryByRole('button', { name: /line 3/ }), 'the running command with its last line'));
        await until(() => screen.queryByLabelText('What came back')?.textContent === 'line 1\nline 2\nline 3\n', 'everything it wrote so far');

        const widthOfTalk = () => document.querySelector<HTMLElement>('[data-width]')!.dataset.width;
        expect(widthOfTalk()).toBe('normal');
        await clickButton(document.querySelector<HTMLElement>('[data-chat] header [aria-haspopup="menu"]')!);
        await clickButton(await untilFound(() => screen.queryByRole('menuitem', { name: 'View' }), 'the view in the menu'));
        await clickButton(await untilFound(() => screen.queryByRole('menuitemradio', { name: 'Wide' }), 'the widths'));
        await act(async () => { fireEvent.keyDown(screen.getByRole('menuitemradio', { name: 'Wide' }), { key: 'Escape' }); });
        const edge = () => screen.getByRole('separator', { name: 'Height of the message box', hidden: true });
        fireEvent.keyDown(edge(), { key: 'End' });
        const height = edge().getAttribute('aria-valuenow');
        expect(Number(height)).toBeGreaterThan(200);
        page = await page.reload(chat);
        expect([widthOfTalk(), edge().getAttribute('aria-valuenow')]).toEqual(['wide', height]);
        fireEvent.doubleClick(edge());
        await until(() => edge().getAttribute('aria-valuenow') === '46', 'the usual height');

        await clickButton(await untilFound(() => screen.queryByRole('button', { name: 'Stop' }), 'Stop'));
        await flujo.rest();
      } finally {
        flujo.ai.thinks = false;
        restoreWindow();
        window.localStorage.removeItem('flujo-ui:chat:width');
        window.localStorage.removeItem('flujo-ui:chat:box-height');
        page.unmount();
      }
    },
  },
  {
    what: '"@" names a step of the agent that answers, and a new chat from here can have only what comes from here on',
    run: async () => {
      const tag = `steps-${chats}`;
      const ask = (promptTemplate: string) => ({ boundModel: 'played', promptTemplate });
      const setup = await saveAgent(`press-${chats}`, 'Press', [['process', 'Draft', ask('Write.')], ['process', 'Proofread', ask('Check.')]]);
      await flujo.api().sendMessage(chat, { clientId: 'one', text: `first matter ${tag}`, when: 'now', setup });
      await flujo.rest();
      const page = await mountPage({ chatId: chat });
      try {
        const field = await untilFound(() => document.querySelector<HTMLTextAreaElement>('textarea:not([aria-hidden])'), 'the message box');
        await typeInField(field, `Second matter ${tag}: ask @Proof`);
        await clickButton(await untilFound(() => screen.queryByRole('option', { name: /^Proofread/ }), 'the step in the list'));
        await until(() => field.value === `Second matter ${tag}: ask @Proofread `, 'the name of the step in the box');
        await clickButton(screen.getByRole('button', { name: 'Send' }));
        await until(() => lastAiHeard(`Second matter ${tag}`) !== '', 'the AI to hear the second message');
        await flujo.rest();
        expect(lastAiHeard(`Second matter ${tag}`)).toMatch(new RegExp(`\\[@Proofread\\]\\(/flows\\?flow=press-${chats}&mode=edit&step=s2`));

        const second = await untilFound(
          () => [...document.querySelectorAll<HTMLElement>('[data-talk] [data-message]')].find(one => one.textContent?.includes('Second matter')), 'the second message',
        );
        await act(async () => { second.focus(); });
        await clickButton(await untilFound(() => within(second).queryByRole('button', { name: 'Branch from here' }), 'the button for a new chat'));
        fireEvent.click(await untilFound(() => screen.queryByLabelText('Only what comes from here on'), 'the two halves'));
        await clickButton(screen.getByRole('button', { name: 'Start the new chat' }));
        await until(() => openedChatInUrl() !== chat, 'the new chat');
        const copied = openedChatInUrl()!;
        expect((await flujo.api().openChat(copied, {})).messages.map(textOf).join()).not.toContain('first matter');
        flujo.ai.told.length = 0;
        await flujo.api().sendMessage(copied, { clientId: 'third', text: `Third matter ${tag}`, when: 'now' });
        await flujo.rest();
        const heard = lastAiHeard(`Third matter ${tag}`);
        expect(heard).toContain(`Second matter ${tag}`);
        expect(heard).not.toContain(`first matter ${tag}`);
      } finally {
        page.unmount();
      }
    },
  },
  {
    what: 'the line counts the helpers, opens their list, and lets all go on that did not finish, there and above the list',
    run: async () => {
      const tag = `helpers-${chats}`;
      const jobs = ['one', 'two', 'three'].map(job => `job-${job}-${tag}`);
      const setup = await saveAgent(`coordinator-${chats}`, 'Coordinator', [
        ['subflow', 'Workers', { name: 'Worker', subflowId: 'agent', spawnBriefs: jobs, errorStrategy: 'fail-fast' }],
        ['process', 'Summary', { boundModel: 'played', promptTemplate: 'Sum it up.' }],
      ]);
      const { saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
      await saveItem(StorageKey.SPEECH_SETTINGS, { goOnAfterRestart: false });
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chat, { clientId: 'h', text: `coordinate ${tag}`, when: 'now', setup });
      let page = await mountPage({ chatId: chat });
      try {
        await until(() => workLine().startsWith('3 helpers work · Workers'), 'the line with three helpers');
        await flujo.ai.goOn(jobs[0]);
        await until(() => workLine().startsWith('2 helpers work, 1 done'), 'the line with one that is done');
        await clickButton(screen.getByRole('button', { name: '2 helpers work, 1 done' }));
        await until(() => details() !== null && within(details()!).queryByRole('heading', { name: 'Helpers · 3' }) !== null, 'their list');

        page.unmount();
        await flujo.restart();
        page = await mountPage({ chatId: chat, device: page.device });
        const allGoOn = () => screen.queryAllByRole('button', { name: 'Let all 2 go on' });
        await until(() => allGoOn().length > 0, 'the button in the talk');
        expect(screen.getByText('2 helpers did not finish')).toBeInTheDocument();
        await clickButton(await untilFound(() => screen.queryByRole('button', { name: 'Show everything' }), 'the way to their list'));
        await until(() => allGoOn().length === 2, 'the same button above the list');

        flujo.ai.thinks = false;
        await clickButton(allGoOn()[0]);
        await until(async () => (await open()).row.status === 'completed', 'all of it to finish');
        await flujo.rest();
        await until(() => allGoOn().length === 0, 'the button to go');
      } finally {
        page.unmount();
      }
    },
  },
  {
    what: 'the talk of a team says which step wrote each text, in all three ways to show the work, which are chosen in the menu of the chat and stay after a reload',
    run: async () => {
      const tag = `team-${chats}`;
      const ask = (promptTemplate: string) => ({ boundModel: 'played', promptTemplate });
      const setup = await saveAgent(`newsroom-${chats}`, 'Newsroom', [
        ['subflow', 'Reporters', { name: 'Reporter', subflowId: 'agent', spawnBriefs: [`north-${tag}`, `south-${tag}`] }],
        ['process', 'Planner', ask('Plan it.')],
        ['process', 'Editor', ask('Put it together.')],
      ]);
      flujo.ai.uses = { prompt_tokens: 900, completion_tokens: 300 };
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chat, { clientId: 'n', text: `news ${tag}`, when: 'now', setup });
      for (const place of ['north', 'south']) await flujo.ai.goOn(`${place}-${tag}`, `All quiet in the ${place}.`);
      await flujo.ai.begin('Plan it.', 'The north comes first.');
      await flujo.ai.goOn('Plan it.', [{ name: 'handoff_to_editor', args: {} }]);
      flujo.ai.thinks = false;
      flujo.ai.finishAll();
      await flujo.rest();
      await until(async () => (await open()).row.status === 'completed', 'the team to finish');
      const { messages } = await open();
      const texts = messages.filter(({ role, depth, subflowResult }) => role === 'assistant' && !depth && !subflowResult);
      const nameAbove = (id: string) => document.querySelector(`[data-message="${id}"] p[aria-hidden]`)?.textContent ?? '';
      const namesAbove = () => texts.map(({ id }) => nameAbove(id));
      let page = await mountPage({ chatId: chat });
      const show = async (how: string) => {
        await clickButton(document.querySelector<HTMLElement>('[data-chat] header [aria-haspopup="menu"]')!);
        await clickButton(await untilFound(() => screen.queryByRole('menuitem', { name: 'View' }), 'the entry for how chats look'));
        await clickButton(await untilFound(() => screen.queryByRole('menuitemradio', { name: how }), how));
        await act(async () => { fireEvent.keyDown(screen.getByRole('menuitemradio', { name: how }), { key: 'Escape' }); });
      };
      try {
        expect(texts).toHaveLength(2);
        const sayWhoWrote = () => isEqual(namesAbove(), ['Planner', 'Editor']);
        await until(sayWhoWrote, 'the name above every text of another step');
        const work = () => screen.queryByRole('button', { name: /\d actions? · [\d,]+ tokens$/ });
        expect(work()).not.toBeNull();
        await show('Only the answer');
        await until(() => work() === null && sayWhoWrote(), 'only what was said, with the names');
        await show('Everything');
        page = await page.reload(chat);
        await until(() => namesAbove().every(name => /^(Planner|Editor) · .+ · 1,200 tokens$/.test(name)), 'the step, the time and the tokens above every text');
        for (const at of [1, 2]) await until(() => screen.queryByText(new RegExp(`, ${at} of 2$`)) !== null, `helper ${at} to be open`);
      } finally {
        flujo.ai.uses = undefined;
        page.unmount();
      }
    },
  },
  {
    what: 'the line above the box opens the to-do list, which stays open, and lets a goal and a workflow pause, go on and stop',
    run: async () => {
      const tag = `beside-${chats}`;
      const { chatService } = require('@/frontend/services/chat') as typeof import('@/frontend/services/chat');
      const { workflowService } = require('@/frontend/services/workflows') as typeof import('@/frontend/services/workflows');
      await flujo.api().sendMessage(chat, { clientId: 'seed', text: `seed ${tag}`, when: 'now', setup: secondAi });
      await flujo.rest();
      flujo.part<typeof import('@/backend/execution/flow/ultracode/ultracodeTools')>(
        'backend/execution/flow/ultracode/ultracodeTools',
      ).registerUltracodeToolSets();
      await workflowService.setChatUltracode(chat, 'on');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chat, { clientId: 'w', text: `watch over ${tag}`, when: 'now' });
      await flujo.ai.goOn(`watch over ${tag}`, [{
        name: 'todo',
        args: { items: [
          { content: 'Read the list', status: 'done' }, { content: 'Check the prices', status: 'in_progress' }, { content: 'Write it down', status: 'pending' },
        ] },
      }]);
      await flujo.ai.goOn(`watch over ${tag}`, [{
        name: 'run_workflow',
        args: {
          args: { tag },
          script: "export const meta = { name: 'Price check', phases: [{ title: 'Check' }] };\nphase('Check');\nawait agent('first-' + args.tag);\nreturn await agent('second-' + args.tag);",
        },
      }]);
      await until(() => flujo.ai.isThinkingAbout(`first-${tag}`), 'the first helper of the workflow');
      await chatService.setChatGoal(chat, `Every price fits ${tag}`);

      let page = await mountPage({ chatId: chat });
      const line = () => screen.getByRole('toolbar', { name: 'Goes on in this chat' });
      const part = (name: string | RegExp) => within(line()).queryByRole('group', { name });
      const press = async (name: string | RegExp, button: string) => clickButton(await untilFound(
        () => part(name)?.querySelector('button') && within(part(name)!).queryAllByRole('button', { name: button }).find(found => found.getAttribute('aria-disabled') !== 'true'),
        `"${button}" beside ${name}`,
      ));
      try {
        const todos = await untilFound(() => screen.queryByRole('button', { name: '1 of 3: Check the prices' }), 'the to-do list in the line');
        expect(screen.queryByRole('list', { name: 'Tasks' })).toBeNull();
        await clickButton(todos);
        expect(within(screen.getByRole('list', { name: 'Tasks' })).getAllByRole('listitem')).toHaveLength(3);
        page = await page.reload(chat);
        await until(() => screen.queryByRole('list', { name: 'Tasks' }) !== null, 'the open list after a reload');
        await clickButton(screen.getByRole('button', { name: '1 of 3: Check the prices' }));
        expect(screen.queryByRole('list', { name: 'Tasks' })).toBeNull();

        await press(/^Goal: Every price fits/, 'Pause');
        await until(async () => (await chatService.getChatGoal(chat))?.state === 'paused', 'the goal to be paused');
        await press(/^Goal: Every price fits/, 'Go on');
        await until(async () => (await chatService.getChatGoal(chat))?.state === 'active', 'the goal to go on');

        const stateOfRun = async () => (await workflowService.listRuns(chat))[0].status;
        await press('Price check · 0 of 1 done', 'Pause');
        await until(async () => await stateOfRun() === 'paused', 'the workflow to be paused');
        await press('Price check · 0 of 1 done · Paused', 'Go on');
        await until(async () => await stateOfRun() === 'running', 'the workflow to go on');
        await flujo.ai.goOn(`first-${tag}`, 'They fit.');
        await press('Price check · 1 of 2 done', 'Stop');
        await until(async () => await stateOfRun() === 'stopped' && part(/Price check/) === null, 'the workflow to stop and leave the line');

        await clickButton(within(part(/^Goal:/)!).getByRole('button', { name: /^Goal:/ }));
        await until(() => document.getElementById('chat-details-goal') !== null, 'the goal in Details');
      } finally {
        await chatService.clearChatGoal(chat);
        flujo.ai.thinks = false;
        flujo.ai.finishAll();
        page.unmount();
      }
    },
  },
];

describe('everyday chat combinations on the page (second round)', () => {
  it.each(ROWS)('$what', async ({ run }) => {
    await run();
  });
});
