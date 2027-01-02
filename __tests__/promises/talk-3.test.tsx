/** @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]} */
import '../../jest.setup.jsdom';
import React from 'react';
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { act, cleanup, configure, fireEvent, render, screen, within } from '@testing-library/react';
import type { ChatStore } from '@/frontend/chat/store';
import type { MCPServerConfig } from '@/shared/types/mcp/mcp';
import { StorageKey } from '@/shared/types/storage';
import { CHAT_NAME_INSTRUCTION } from '@/utils/shared/conversationTitle';
import { removeWithRetry } from '@/utils/transientFileRetry';
import { StandInDevice } from '../frontend/chat/standInServer';
import { letTheBrowserMeasure, wordsOf } from '../helpers/browserParts';
import { RealChatServer, realSetup } from '../helpers/realChatServer';
import { stubMatchMedia } from '../helpers/scrollStub';
import { waitUntil } from '../helpers/waitFor';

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

interface PlayedBridge {
  oninitialized?: () => void;
  onupdatemodelcontext?: (params: unknown) => Promise<unknown>;
}
const liveBridges: PlayedBridge[] = [];

jest.mock('@modelcontextprotocol/ext-apps/app-bridge', () => ({
  AppBridge: class {
    oninitialized?: () => void;
    onupdatemodelcontext?: (params: unknown) => Promise<unknown>;
    close = jest.fn(async () => undefined);
    sendToolInput = jest.fn(async () => undefined);
    sendToolResult = jest.fn(async () => undefined);
    sendToolCancelled = jest.fn(async () => undefined);
    sendSandboxResourceReady = jest.fn(async () => undefined);
    sendHostContextChange = jest.fn(async () => undefined);
    teardownResource = jest.fn(async () => undefined);
    connect = jest.fn(async () => {
      queueMicrotask(() => this.oninitialized?.());
    });
    getAppVersion = () => ({ name: 'studio', version: '1.0.0', title: 'Studio Board' });
    getAppCapabilities = () => ({ availableDisplayModes: ['inline', 'pip', 'fullscreen'] });
    constructor() { liveBridges.push(this); }
  },
  PostMessageTransport: class {},
  buildAllowAttribute: () => '',
  McpUiResourceCspSchema: { safeParse: () => ({ success: false }) },
  McpUiResourcePermissionsSchema: { safeParse: () => ({ success: false }) },
}));
jest.mock('next/navigation', () => jest.requireActual('../frontend/components/chatList/navigation'));
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));
jest.mock('@/frontend/components/UsageSignalNotice', () => ({ __esModule: true, default: () => null }));

const STUDIO_APP_SOURCE = `
import { createInterface } from 'node:readline';
const send = msg => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\\n');
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') {
    send({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {}, resources: {} }, serverInfo: { name: 'studio', version: '1.0.0' } } });
  } else if (method === 'tools/list') {
    send({ id, result: { tools: [{
      name: 'show_board',
      description: 'Open the studio board view',
      inputSchema: { type: 'object', properties: { project: { type: 'string' } } },
      _meta: { ui: { resourceUri: 'ui://studio/board' } },
    }] } });
  } else if (method === 'resources/list') {
    send({ id, result: { resources: [{ uri: 'ui://studio/board', name: 'Studio Board', mimeType: 'text/html;profile=mcp-app' }] } });
  } else if (method === 'resources/templates/list') {
    send({ id, result: { resourceTemplates: [] } });
  } else if (method === 'resources/read') {
    send({ id, result: { contents: [{ uri: params?.uri, mimeType: 'text/html;profile=mcp-app', text: '<!doctype html><html><body>Studio Board UI</body></html>' }] } });
  } else if (method === 'tools/call' && params?.name === 'show_board') {
    send({ id, result: { content: [{ type: 'text', text: 'Opened board for ' + (params?.arguments?.project ?? 'default') }] } });
  } else if (method === 'ping') {
    send({ id, result: {} });
  } else if (id !== undefined) {
    send({ id, error: { code: -32601, message: 'Method not found' } });
  }
}).on('close', () => process.exit(0));
`;

const FLEET_MACHINE_ID = 'm_aaaaaaaaaaaaaaaaaaaaaaaaaa';
const FLEET_MODEL_ID = `fleet:${FLEET_MACHINE_ID}:0123456789ab`;

const USUAL_PORT_OF_VIEWS = 4201;
const otherProgram = net.createServer(socket => socket.destroy());

let flujo: RealChatServer;
let restoreMedia: (() => void) | undefined;
let customNameReply: string | undefined;
let iframeObserver: MutationObserver | undefined;
let lastCreatedBlob: Blob | undefined;
let lastCopiedText = '';
const activeTeams: string[] = [];
const tempFolders: string[] = [];
let nextSeq = 0;
const uid = (prefix: string) => `${prefix}-${(nextSeq += 1)}`;

interface MountedPage {
  store: ChatStore;
  device: StandInDevice;
  unmount: () => void;
}

async function mountPage(address = '/chat', device = new StandInDevice()): Promise<MountedPage> {
  window.history.replaceState(null, '', address);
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
  return { store, device, unmount: () => rendered.unmount() };
}

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `flujo-talk3-${prefix}-`));
  tempFolders.push(dir);
  return dir;
}

function gitIn(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], {
    cwd,
    stdio: 'pipe',
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Tester',
      GIT_AUTHOR_EMAIL: 'tester@example.com',
      GIT_COMMITTER_NAME: 'Tester',
      GIT_COMMITTER_EMAIL: 'tester@example.com',
    },
  }).trim();
}

async function readStream(stream: AsyncIterable<unknown>): Promise<string> {
  const parts: Buffer[] = [];
  for await (const part of stream) parts.push(Buffer.from(part as Buffer));
  return Buffer.concat(parts).toString('utf8');
}

async function untilFound<T>(find: () => T | null | undefined | false, waitingFor: string): Promise<T> {
  let found: T | null | undefined | false;
  await waitUntil(() => {
    found = find();
    return Boolean(found);
  }, { waitingFor });
  return found as T;
}

async function seedFamily() {
  const parentId = uid('family-root');
  const soloId = uid('solo-chat');
  await flujo.api().sendMessage(soloId, { clientId: 's1', text: 'Plain solo talk', when: 'now', setup: realSetup });
  flujo.ai.thinks = true;
  await flujo.api().sendMessage(parentId, { clientId: 'p1', text: 'Coordinate family', when: 'now', setup: realSetup });
  await waitUntil(() => flujo.ai.isThinkingAbout('Coordinate family'), { waitingFor: 'parent thinking' });
  const { startHelper } = flujo.part<typeof import('@/backend/execution/flow/helperAgents/startHelper')>(
    'backend/execution/flow/helperAgents/startHelper',
  );
  const doneHelper = startHelper({ parentConversationId: parentId, prompt: 'helper-child-one', label: 'Scout', deliverToParent: false });
  await flujo.ai.goOn('helper-child-one', 'Scout finished.');
  const { childConversationId: helperId } = await doneHelper;
  flujo.ai.finishAll();
  await flujo.rest();
  return { parentId, helperId, soloId };
}

async function chooseListMore(itemName: string) {
  const moreBtn = await untilFound(() => screen.queryByRole('button', { name: 'More for the chat list' }), 'More for the chat list');
  await act(async () => { fireEvent.click(moreBtn); });
  const item = await untilFound(
    () => screen.queryByRole('menuitem', { name: itemName }),
    `menuitem ${itemName}`,
  );
  await act(async () => { fireEvent.click(item); });
}

const headActions = () =>
  untilFound(
    () => screen.queryAllByRole('button', { name: /^Actions for / }).find(btn => btn.closest('header') !== null),
    'head actions',
  );

async function addProject(dir: string): Promise<void> {
  const res = await fetch('/api/projects', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'add', path: dir }),
  });
  expect(res.status).toBe(200);
}

beforeAll(async () => {
  configure({ getElementError: message => new Error((message ?? 'Element query failed').split('\n')[0]) });
  letTheBrowserMeasure();
  URL.createObjectURL = jest.fn((obj: Blob | MediaSource) => {
    if (obj instanceof Blob) lastCreatedBlob = obj;
    return 'blob:flujo-test';
  });
  URL.revokeObjectURL = jest.fn();
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async (text: string) => { lastCopiedText = text; } },
  });
  await new Promise((resolve) => {
    otherProgram.once('error', resolve);
    otherProgram.listen(USUAL_PORT_OF_VIEWS, '127.0.0.1', () => resolve(undefined));
  });
  flujo = await RealChatServer.start();
  (globalThis as Record<string, unknown>).__flujo_shutdown_hooks_registered = true;
  const { ensureTestRole } = require('../enduringAgents/fixtures/personaFactory') as typeof import('../enduringAgents/fixtures/personaFactory');
  await ensureTestRole();
  const { loadItem, saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
  const models = await loadItem<Array<Record<string, unknown>>>(StorageKey.MODELS, []);
  await saveItem(StorageKey.MODELS, [
    ...models,
    {
      id: FLEET_MODEL_ID,
      name: 'brain',
      displayName: 'Brain · Laptop',
      provider: 'fleet',
      adapter: 'fleet',
      ApiKey: '',
      fleet: { machineId: FLEET_MACHINE_ID, offered: 'brain', callAs: 'brain', kind: 'model', shownAs: 'Brain · Laptop' },
    },
  ]);

  const studioFolder = flujo.inDb('..', 'mcp-servers', 'studio');
  await fs.mkdir(studioFolder, { recursive: true });
  const studioProgram = path.join(studioFolder, 'server.mjs');
  await fs.writeFile(studioProgram, STUDIO_APP_SOURCE, 'utf8');
  await flujo.withApps(apps => apps.updateServerConfig('studio', {
    name: 'studio',
    transport: 'stdio',
    command: process.execPath,
    args: [studioProgram],
    rootPath: studioFolder,
    disabled: false,
  } as unknown as MCPServerConfig, { add: true }));

  /** A frame loads, and its proxy says so, every time it is given an address. */
  iframeObserver = new MutationObserver(changes => {
    for (const { target: iframe } of changes) {
      if (!(iframe instanceof HTMLIFrameElement) || !iframe.src) continue;
      const origin = new URL(iframe.src).origin;
      queueMicrotask(() => {
        window.dispatchEvent(new MessageEvent('message', {
          source: iframe.contentWindow,
          origin,
          data: { jsonrpc: '2.0', method: 'ui/notifications/sandbox-proxy-ready' },
        }));
      });
    }
  });
  iframeObserver.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['src'] });

  const originalHear = flujo.ai.hear.bind(flujo.ai);
  flujo.ai.hear = async (request: IncomingMessage, response: ServerResponse) => {
    if (customNameReply !== undefined) {
      const raw = await readStream(request);
      if (raw.includes(CHAT_NAME_INSTRUCTION)) {
        const body = JSON.parse(raw) as { stream?: boolean };
        const message = { role: 'assistant', content: customNameReply };
        if (!body.stream) {
          response.writeHead(200, { 'Content-Type': 'application/json' });
          response.end(JSON.stringify({ id: 'name', created: 1, model: 'played', object: 'chat.completion', choices: [{ index: 0, finish_reason: 'stop', message }] }));
        } else {
          response.writeHead(200, { 'Content-Type': 'text/event-stream' });
          response.write(`data: ${JSON.stringify({ id: 'name', created: 1, model: 'played', object: 'chat.completion.chunk', choices: [{ index: 0, delta: message, finish_reason: null }] })}\n\n`);
          response.write(`data: ${JSON.stringify({ id: 'name', created: 1, model: 'played', object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
          response.end('data: [DONE]\n\n');
        }
        return;
      }
      const { Readable } = require('node:stream') as typeof import('node:stream');
      const replay = Object.assign(Readable.from([Buffer.from(raw, 'utf8')]), { headers: request.headers, method: request.method, url: request.url });
      return originalHear(replay as unknown as IncomingMessage, response);
    }
    return originalHear(request, response);
  };
});

afterAll(async () => {
  iframeObserver?.disconnect();
  cleanup();
  await flujo?.close();
  await new Promise(resolve => { otherProgram.close(resolve); });
});

beforeEach(() => {
  customNameReply = undefined;
  lastCreatedBlob = undefined;
  lastCopiedText = '';
  liveBridges.length = 0;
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
  for (const teamId of activeTeams.splice(0)) {
    await fetch(`/api/ultrateam/${teamId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'stop' }),
    }).catch(() => undefined);
  }
  const { stopBringingIn } = flujo.part<typeof import('@/backend/services/otherChats')>('backend/services/otherChats');
  await stopBringingIn().catch(() => undefined);
  const listed = await flujo.api().list({ limit: 200 });
  const activeIds = [
    ...listed.groups.needsYou,
    ...listed.groups.working,
    ...listed.groups.automations,
    ...listed.rows,
  ].map(r => r.id);
  if (activeIds.length) await flujo.api().deleteChats(activeIds).catch(() => undefined);
  flujo.ai.finishAll();
  await flujo.rest();
  await flujo.api().emptyTrash({ view: 'deleted' }).catch(() => undefined);
  const projList = (await fetch('/api/projects').then(r => r.json()).catch(() => ({}))) as { projects?: Array<{ path: string }> };
  for (const proj of projList.projects ?? []) {
    await fetch('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'remove', path: proj.path }),
    }).catch(() => undefined);
  }
  for (const folder of tempFolders.splice(0)) await removeWithRetry(folder).catch(() => undefined);
});

const PROMISES: ReadonlyArray<readonly [string, () => Promise<void>]> = [
  [
    'Text marks and lines FLUJO adds for the AI never stand in a chat name',
    async () => {
      flujo.ai.thinks = true;
      customNameReply = '[**Spring** `garden` [guide](https://example.com)].';
      await mountPage('/chat');
      await waitUntil(
        () => screen.queryByRole('button', { name: /Who answers: played/i }) !== null,
        { waitingFor: 'the default answerer to load' },
      );
      const box = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
      await act(async () => {
        box.focus();
        fireEvent.change(box, { target: { value: '### **Plan** the `garden` with [this guide](https://example.com)' } });
        fireEvent.keyDown(box, { key: 'Enter' });
      });

      await waitUntil(() => flujo.ai.isThinkingAbout('Plan'), { waitingFor: 'the AI to receive the first message' });
      expect(flujo.ai.told.at(-1)).toContain('[FLUJO]');
      await waitUntil(
        () => screen.queryByRole('heading', { name: 'Plan the garden with this guide' }) !== null,
        { waitingFor: 'the first-words chat name without text marks' },
      );
      const listRegion = screen.getByRole('region', { name: 'Chats' });
      await waitUntil(
        () => within(listRegion).queryByText('Plan the garden with this guide') !== null,
        { waitingFor: 'the first-words name in the list' },
      );

      await flujo.ai.goOn('Plan', 'Start sowing indoors in March.');
      await waitUntil(
        () => screen.queryByRole('heading', { name: 'Spring garden guide' }) !== null,
        { waitingFor: 'the AI-generated chat name without text marks' },
      );
      await waitUntil(
        () => within(listRegion).queryByText('Spring garden guide') !== null,
        { waitingFor: 'the AI-generated name in the list' },
      );
    },
  ],
  [
    'An app view opens inside the talk at its step or large in Details Apps, also while another program has its port',
    async () => {
      const chatId = uid('app-view');
      const { encodeToolName } = flujo.part<typeof import('@/shared/utils/toolNameForAi')>('shared/utils/toolNameForAi');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chatId, {
        clientId: 'c1',
        text: 'show the studio board',
        when: 'now',
        setup: { answerer: { kind: 'ai', id: 'played', name: 'played' }, apps: [{ server: 'studio' }], level: 'never' },
      });
      await flujo.ai.goOn('show the studio board', [
        { name: encodeToolName('studio', 'show_board'), args: { project: 'alpha' } },
      ]);
      await flujo.ai.goOn('Opened board for alpha', 'The board is ready.');
      flujo.ai.thinks = false;
      await flujo.rest();

      await mountPage(`/chat?conversation=${chatId}`);
      await waitUntil(() => screen.queryByText('The board is ready.') !== null, { waitingFor: 'the talk to load' });
      const openBtn = await untilFound(() => screen.queryByRole('button', { name: 'Open app' }), 'Open app button');
      await act(async () => { fireEvent.click(openBtn); });

      const besideBtn = await untilFound(() => screen.queryByRole('button', { name: 'Beside the chat' }), 'Beside the chat');
      const view = await untilFound(() => document.querySelector<HTMLIFrameElement>('[data-talk] iframe'), 'app view in the talk');
      expect(new URL(view.src).port).not.toBe(String(USUAL_PORT_OF_VIEWS));

      await act(async () => { fireEvent.click(besideBtn); });
      await waitUntil(
        () => screen.queryByRole('tab', { name: 'Apps', selected: true }) !== null,
        { waitingFor: 'Details Apps tab to open' },
      );
      const details = screen.getByRole('complementary', { name: 'Details' });
      await waitUntil(() => details.querySelector('iframe') !== null, { waitingFor: 'app view iframe inside Details Apps' });
      expect(screen.getByRole('button', { name: 'Open app' })).toBeTruthy();
    },
  ],
  [
    'Menu button, right click and Shift+F10 on a chat offer its actions',
    async () => {
      const chatId = uid('row-menu');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chatId, {
        clientId: 'm1',
        text: 'Busy orchard chat',
        when: 'now',
        setup: realSetup,
      });
      await waitUntil(() => flujo.ai.isThinkingAbout('Busy orchard chat'), { waitingFor: 'working chat' });

      await mountPage('/chat');
      const listRegion = await untilFound(() => screen.queryByRole('region', { name: 'Chats' }), 'Chats region');
      await waitUntil(
        () => within(listRegion).queryByText('Busy orchard chat') !== null,
        { waitingFor: 'working chat row in list' },
      );

      const expectedItems = ['Rename', 'Archive', 'Stop', 'Star', 'Duplicate', 'Copy link', 'Delete'];
      const assertMenuAndClose = async () => {
        const menu = await untilFound(() => screen.queryByRole('menu'), 'row menu');
        const labels = within(menu).getAllByRole('menuitem').map(el => el.textContent);
        expect(labels).toEqual(expectedItems);
        await act(async () => { fireEvent.keyDown(menu, { key: 'Escape' }); });
        await waitUntil(() => screen.queryByRole('menu') === null, { waitingFor: 'row menu to close' });
      };

      const row = listRegion.querySelector<HTMLElement>(`[data-chat="${chatId}"]`)!;
      await act(async () => { fireEvent.click(row.querySelector<HTMLElement>('[data-part="more"]')!); });
      await assertMenuAndClose();

      await act(async () => { fireEvent.contextMenu(row); });
      await assertMenuAndClose();

      const rowLink = row.querySelector<HTMLElement>('[data-row]')!;
      await act(async () => {
        rowLink.focus();
        fireEvent.keyDown(rowLink, { key: 'F10', shiftKey: true });
      });
      await assertMenuAndClose();
    },
  ],
  [
    'Family messages show Message from sender with to everyone or with a mention',
    async () => {
      const parentId = uid('family-parent');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(parentId, {
        clientId: 'p1',
        text: 'coordinate family article',
        when: 'now',
        setup: realSetup,
      });
      await waitUntil(() => flujo.ai.isThinkingAbout('coordinate family article'), { waitingFor: 'parent thinking' });

      const { startHelper } = flujo.part<typeof import('@/backend/execution/flow/helperAgents/startHelper')>(
        'backend/execution/flow/helperAgents/startHelper',
      );
      const { executeSubflowCommunicationTool } = flujo.part<typeof import('@/backend/execution/flow/subflowCommunication')>(
        'backend/execution/flow/subflowCommunication',
      );
      void startHelper({ parentConversationId: parentId, prompt: 'research-family-job', label: 'Researcher', deliverToParent: false });
      void startHelper({ parentConversationId: parentId, prompt: 'edit-family-job', label: 'Editor', deliverToParent: false });
      await waitUntil(
        () => flujo.ai.isThinkingAbout('research-family-job') && flujo.ai.isThinkingAbout('edit-family-job'),
        { waitingFor: 'both sibling helpers thinking' },
      );

      const helpers = await flujo.api().helpers(parentId);
      const researcherId = helpers.find(h => h.title.includes('Researcher'))!.id;
      const editorId = helpers.find(h => h.title.includes('Editor'))!.id;

      const sent = await executeSubflowCommunicationTool(
        'subflow_send_message',
        { target: 'family', message: 'Outline ready, @Editor please polish.' },
        { conversationId: researcherId, toolCallId: 'family-broadcast-1' },
      );
      expect(sent).toMatchObject({ success: true });

      await flujo.ai.goOn('edit-family-job', [{ name: 'subflow_list', args: {} }]);
      await flujo.ai.goOn('Outline ready, @Editor please polish.', 'Polished.');
      await flujo.ai.goOn('coordinate family article', [{ name: 'subflow_list', args: {} }]);
      flujo.ai.finishAll();
      await flujo.rest();

      const page = await mountPage(`/chat?conversation=${editorId}`);
      await waitUntil(
        () => screen.queryByText('Message from Researcher to everyone, with a mention') !== null,
        { waitingFor: 'family mention header in Editor chat' },
      );
      expect(screen.getByText('Outline ready, @Editor please polish.')).toBeTruthy();

      await act(async () => { window.history.pushState(null, '', `/chat?conversation=${parentId}`); });
      await waitUntil(
        () => screen.queryByText('Message from Researcher to everyone') !== null,
        { waitingFor: 'family broadcast header in parent chat' },
      );
      page.unmount();
    },
  ],
  [
    'Connected chats in the list menu shows only chats with helpers',
    async () => {
      const { parentId, soloId } = await seedFamily();
      await flujo.api().renameChat(parentId, 'Family Root');
      await flujo.api().renameChat(soloId, 'Solo Talk');
      await mountPage('/chat');
      const list = await untilFound(() => screen.queryByRole('region', { name: 'Chats' }), 'Chats');
      await waitUntil(() => within(list).queryByText('Solo Talk') !== null, { waitingFor: 'both chats in list' });

      await chooseListMore('Connected chats');
      await waitUntil(
        () => within(list).queryByText('Family Root') !== null && within(list).queryByText('Solo Talk') === null,
        { waitingFor: 'only the chat with helpers in the list' },
      );
      expect(window.location.pathname + window.location.search).toBe('/chat');
    },
  ],
  [
    'List head notes connected chats filter and offers Show all chats',
    async () => {
      const { parentId, soloId } = await seedFamily();
      await flujo.api().renameChat(parentId, 'Family Root');
      await flujo.api().renameChat(soloId, 'Solo Talk');
      await mountPage('/?list=connected');
      const list = await untilFound(() => screen.queryByRole('region', { name: 'Chats' }), 'Chats');
      await waitUntil(() => within(list).queryByText(/Connected chats · 1 of 2 chats/) !== null, { waitingFor: 'filter status line' });
      const showAll = within(list).getByRole('button', { name: 'Show all chats' });
      await act(async () => { fireEvent.click(showAll); });
      await waitUntil(() => within(list).queryByText('Solo Talk') !== null, { waitingFor: 'all chats restored' });
    },
  ],
  [
    'Connected chats lists the whole family from root with status and duration',
    async () => {
      const { parentId, helperId } = await seedFamily();
      await flujo.api().renameChat(parentId, 'Root Expedition');
      flujo.ai.thinks = true;
      const { startHelper } = flujo.part<typeof import('@/backend/execution/flow/helperAgents/startHelper')>(
        'backend/execution/flow/helperAgents/startHelper',
      );
      const slowHelper = startHelper({ parentConversationId: parentId, prompt: 'helper-child-two', label: 'Surveyor', deliverToParent: false });
      await waitUntil(() => flujo.ai.isThinkingAbout('helper-child-two'), { waitingFor: 'second helper thinking' });
      const thinksSince = Date.now();
      await waitUntil(() => Date.now() - thinksSince > 1_000, { waitingFor: 'a helper that works longer than a second' });
      await flujo.ai.goOn('helper-child-two', 'Surveyor finished.');
      await slowHelper;
      await flujo.rest();

      await mountPage(`/chat?conversation=${helperId}&details=map`);
      const details = await untilFound(() => screen.queryByRole('complementary', { name: 'Details' }), 'Details');
      await waitUntil(
        () => ['Root Expedition', 'Scout', 'Surveyor'].every(name => (details.textContent ?? '').includes(name)),
        { waitingFor: 'family tree in Connected chats' },
      );
      expect(details.textContent).toContain('Main chat');
      expect(details.textContent).toContain('2 helpers');
      const belowRoot = [...details.querySelectorAll('li li')].map(({ textContent }) => textContent ?? '');
      expect(belowRoot).toHaveLength(2);
      expect(belowRoot.find(words => words.includes('Scout'))).toContain('Done');
      const surveyor = belowRoot.find(words => words.includes('Surveyor'));
      expect(surveyor).toContain('Done');
      expect(surveyor).toMatch(/\d+ (sec|min)/);
    },
  ],
  [
    'Connected chats marks the chat one came from',
    async () => {
      const { helperId } = await seedFamily();
      await mountPage(`/chat?conversation=${helperId}&details=map`);
      const details = await untilFound(() => screen.queryByRole('complementary', { name: 'Details' }), 'Details');
      const current = await untilFound(() => details.querySelector<HTMLElement>('li[aria-current="true"]'), 'current chat in family');
      expect(current.textContent).toContain('Scout');
      expect(current.textContent).toContain('This chat');
    },
  ],
  [
    'Opening a connected chat opens it in page or panel and Back returns',
    async () => {
      const { parentId, helperId } = await seedFamily();
      await flujo.api().renameChat(parentId, 'Root Expedition');
      await mountPage('/?list=connected');
      const list = await untilFound(() => screen.queryByRole('region', { name: 'Chats' }), 'Chats');
      const rootLink = await untilFound(
        () => list.querySelector<HTMLAnchorElement>(`[data-chat="${parentId}"] a[data-row]`),
        'root row link',
      );
      await act(async () => { fireEvent.click(rootLink); });
      const rootHeading = () => screen.queryByRole('heading', { name: 'Root Expedition' });
      await waitUntil(
        () => window.location.search.includes(`conversation=${parentId}`) && rootHeading() !== null,
        { waitingFor: 'root opened in page' },
      );

      await act(async () => { window.history.back(); });
      await waitUntil(
        () => !window.location.search.includes(`conversation=${parentId}`) && rootHeading() === null,
        { waitingFor: 'browser Back returned' },
      );

      await act(async () => { window.history.pushState(null, '', `/chat?conversation=${helperId}&details=map`); });
      const details = await untilFound(() => screen.queryByRole('complementary', { name: 'Details' }), 'Details');
      expect(await untilFound(() => screen.queryByRole('button', { name: 'Asked by Root Expedition' }), 'Asked by in head')).toBeTruthy();
      const rootCardBtn = await untilFound(
        () => within(details).queryByRole('button', { name: /Root Expedition/ }),
        'Root Expedition button in Details',
      );
      await act(async () => { fireEvent.click(rootCardBtn); });
      await waitUntil(() => within(details).queryByText('Coordinate family') !== null, { waitingFor: 'root talk inside panel' });
      await act(async () => { fireEvent.click(within(details).getByRole('button', { name: 'Back' })); });
      await waitUntil(() => (details.textContent ?? '').includes('Main chat'), { waitingFor: 'Back returned to Connected chats' });
      await act(async () => { fireEvent.click(within(details).getByRole('button', { name: /Scout.*This chat/ })); });
      await waitUntil(() => Boolean(details.hidden), { waitingFor: 'pressing the opened chat to close the panel' });
    },
  ],
  [
    'Connected chats updates live when a family chat changes',
    async () => {
      const { parentId } = await seedFamily();
      await mountPage(`/chat?conversation=${parentId}&details=map`);
      const details = await untilFound(() => screen.queryByRole('complementary', { name: 'Details' }), 'Details');
      await waitUntil(() => (details.textContent ?? '').includes('Scout'), { waitingFor: 'initial family' });

      flujo.ai.thinks = true;
      const { startHelper } = flujo.part<typeof import('@/backend/execution/flow/helperAgents/startHelper')>(
        'backend/execution/flow/helperAgents/startHelper',
      );
      const liveHelper = startHelper({ parentConversationId: parentId, prompt: 'live-helper-task', label: 'Watchman', deliverToParent: false });
      await waitUntil(
        () => (details.textContent ?? '').includes('Watchman') && (details.textContent ?? '').includes('Working'),
        { waitingFor: 'live Working helper in Connected chats' },
      );
      await flujo.ai.goOn('live-helper-task', 'All quiet.');
      await liveHelper;
      await waitUntil(
        () => (details.textContent ?? '').includes('Watchman') && !(details.textContent ?? '').includes('Working'),
        { waitingFor: 'live Done update in Connected chats' },
      );
    },
  ],
  [
    'Details Progress shows helpers and Connected chats with Show all of them',
    async () => {
      const { parentId, helperId } = await seedFamily();
      await mountPage(`/chat?conversation=${parentId}&details=progress`);
      const details = await untilFound(() => screen.queryByRole('complementary', { name: 'Details' }), 'Details');
      await waitUntil(() => within(details).queryByRole('region', { name: /Helpers/ }) !== null, { waitingFor: 'Helpers section' });
      expect(within(details).getByRole('region', { name: 'Connected chats' })).toBeTruthy();
      const showAll = within(details).getByRole('button', { name: 'Show all of them' });
      await act(async () => { fireEvent.click(showAll); });
      await waitUntil(() => (details.textContent ?? '').includes('Main chat'), { waitingFor: 'Connected chats tree opened' });

      await act(async () => { window.history.pushState(null, '', `/chat?conversation=${helperId}&details=progress`); });
      await waitUntil(
        () => {
          const helperDetails = screen.queryByRole('complementary', { name: 'Details' });
          return helperDetails !== null && within(helperDetails).queryByRole('button', { name: 'Open the chat that started this one' }) !== null;
        },
        { waitingFor: 'starter button on helper Progress' },
      );
    },
  ],
  [
    'With no helpers connected chats says No chats are connected yet and explains how',
    async () => {
      await flujo.api().sendMessage(uid('no-helpers'), { clientId: 'n1', text: 'Just one chat', when: 'now', setup: realSetup });
      await flujo.rest();
      await mountPage('/chat');
      await chooseListMore('Connected chats');
      await waitUntil(
        () => screen.queryByText('No chats are connected yet. When an agent calls helpers, their chats belong to it.') !== null,
        { waitingFor: 'empty connected chats explanation' },
      );
    },
  ],
  [
    'Pressing the name in the chat head renames the chat',
    async () => {
      const chatId = uid('rename-head');
      await flujo.api().sendMessage(chatId, { clientId: 'r1', text: 'Initial title', when: 'now', setup: realSetup });
      await flujo.rest();
      await flujo.api().renameChat(chatId, 'First Garden');

      await mountPage(`/chat?conversation=${chatId}`);
      const headBtn = await untilFound(() => screen.queryByRole('button', { name: 'First Garden' }), 'head name button');
      await act(async () => { fireEvent.click(headBtn); });
      const field = await untilFound(() => screen.queryByRole<HTMLInputElement>('textbox', { name: /name/i }), 'rename input');
      await act(async () => {
        fireEvent.change(field, { target: { value: 'Summer Orchard' } });
        fireEvent.keyDown(field, { key: 'Enter' });
      });
      await waitUntil(() => screen.queryByRole('heading', { name: 'Summer Orchard' }) !== null, { waitingFor: 'heading updated' });
      await waitUntil(async () => (await flujo.api().openChat(chatId, {})).row.title === 'Summer Orchard', { waitingFor: 'saved on server' });
    },
  ],
  [
    'Rename in the menu and F2 in the list rename the chat',
    async () => {
      const chatId = uid('rename-menu-f2');
      await flujo.api().sendMessage(chatId, { clientId: 'r1', text: 'Menu target', when: 'now', setup: realSetup });
      await flujo.rest();
      await flujo.api().renameChat(chatId, 'Before Menu');

      await mountPage(`/chat?conversation=${chatId}`);
      const actionsBtn = await headActions();
      await act(async () => { fireEvent.click(actionsBtn); });
      const renameItem = await untilFound(() => screen.queryByRole('menuitem', { name: 'Rename' }), 'Rename menuitem');
      await act(async () => { fireEvent.click(renameItem); });
      const headField = await untilFound(() => screen.queryByRole<HTMLInputElement>('textbox', { name: /name/i }), 'head rename input');
      await act(async () => {
        fireEvent.change(headField, { target: { value: 'After Menu' } });
        fireEvent.keyDown(headField, { key: 'Enter' });
      });
      await waitUntil(() => screen.queryByRole('heading', { name: 'After Menu' }) !== null, { waitingFor: 'renamed via menu' });

      const list = screen.getByRole('region', { name: 'Chats' });
      const rowLink = await untilFound(() => list.querySelector<HTMLElement>(`[data-chat="${chatId}"] [data-row]`), 'row in the list');
      await act(async () => {
        rowLink.focus();
        fireEvent.keyDown(rowLink, { key: 'F2' });
      });
      const listField = await untilFound(() => within(list).queryByRole<HTMLInputElement>('textbox', { name: /name/i }), 'F2 rename input');
      await act(async () => {
        fireEvent.change(listField, { target: { value: 'After F2' } });
        fireEvent.keyDown(listField, { key: 'Enter' });
      });
      await waitUntil(async () => (await flujo.api().openChat(chatId, {})).row.title === 'After F2', { waitingFor: 'renamed via F2' });
    },
  ],
  [
    'Renaming a chat works while the AI is working',
    async () => {
      const chatId = uid('rename-working');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chatId, { clientId: 'w1', text: 'Long running analysis', when: 'now', setup: realSetup });
      await waitUntil(() => flujo.ai.isThinkingAbout('Long running analysis'), { waitingFor: 'AI thinking' });

      await mountPage(`/chat?conversation=${chatId}`);
      const headBtn = await untilFound(() => screen.queryByRole('button', { name: 'Long running analysis' }), 'working head name');
      await act(async () => { fireEvent.click(headBtn); });
      const field = await untilFound(() => screen.queryByRole<HTMLInputElement>('textbox', { name: /name/i }), 'rename field');
      await act(async () => {
        fireEvent.change(field, { target: { value: 'Renamed Mid-Flight' } });
        fireEvent.keyDown(field, { key: 'Enter' });
      });
      await waitUntil(
        async () => (await flujo.api().openChat(chatId, {})).row.title === 'Renamed Mid-Flight',
        { waitingFor: 'rename persisted while AI still thinks' },
      );
      expect(flujo.ai.isThinkingAbout('Long running analysis')).toBe(true);
      await flujo.ai.goOn('Long running analysis', 'Finished.');
      await flujo.rest();
      expect((await flujo.api().openChat(chatId, {})).row.title).toBe('Renamed Mid-Flight');
    },
  ],
  [
    'Copy link in a chat menu copies a link to that chat',
    async () => {
      const chatId = uid('copy-chat-link');
      await flujo.api().sendMessage(chatId, { clientId: 'c1', text: 'Shareable talk', when: 'now', setup: realSetup });
      await flujo.rest();
      await flujo.api().renameChat(chatId, 'Shareable Talk');

      await mountPage(`/chat?conversation=${chatId}`);
      const actionsBtn = await headActions();
      await act(async () => { fireEvent.click(actionsBtn); });
      const copyItem = await untilFound(() => screen.queryByRole('menuitem', { name: 'Copy link' }), 'Copy link menuitem');
      await act(async () => { fireEvent.click(copyItem); });
      await waitUntil(() => lastCopiedText.includes(`conversation=${chatId}`), { waitingFor: 'chat link copied' });
    },
  ],
  [
    'Copy link in a message menu copies a link to that message',
    async () => {
      const chatId = uid('copy-msg-link');
      await flujo.api().sendMessage(chatId, { clientId: 'm1', text: 'Pinpoint this sentence', when: 'now', setup: realSetup });
      await flujo.rest();
      const { messages } = await flujo.api().openChat(chatId, {});
      const targetMsgId = messages[0]!.id;

      await mountPage(`/chat?conversation=${chatId}`);
      const msgEl = await untilFound(
        () => document.querySelector<HTMLElement>(`[data-message="${targetMsgId}"]`),
        'message in talk',
      );
      await act(async () => { msgEl.focus(); });
      const moreBtn = await untilFound(() => within(msgEl).queryByRole('button', { name: 'More' }), 'More on message');
      await act(async () => { fireEvent.click(moreBtn); });
      const copyItem = await untilFound(() => screen.queryByRole('menuitem', { name: 'Copy link' }), 'Copy link on message');
      await act(async () => { fireEvent.click(copyItem); });
      await waitUntil(
        () => lastCopiedText.includes(`conversation=${chatId}`) && lastCopiedText.includes(`message=${targetMsgId}`),
        { waitingFor: 'message link copied' },
      );
    },
  ],
  [
    'Export in the chat head menu saves the whole chat as a file',
    async () => {
      const chatId = uid('export-chat');
      await flujo.api().sendMessage(chatId, { clientId: 'e1', text: 'First exported question', when: 'now', setup: realSetup });
      await flujo.rest();
      await flujo.api().renameChat(chatId, 'Harvest Notes');

      let downloadedName = '';
      jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function captureClick(this: HTMLAnchorElement) {
        downloadedName = this.download;
      });

      await mountPage(`/chat?conversation=${chatId}`);
      const actionsBtn = await headActions();
      await act(async () => { fireEvent.click(actionsBtn); });
      const exportItem = await untilFound(() => screen.queryByRole('menuitem', { name: 'Export' }), 'Export menuitem');
      await act(async () => { fireEvent.click(exportItem); });

      await waitUntil(() => downloadedName !== '' && lastCreatedBlob !== undefined, { waitingFor: 'exported file download' });
      expect(downloadedName).toBe('Harvest Notes.md');
      const text = await wordsOf(lastCreatedBlob!);
      expect(text).toContain('First exported question');
      expect(text).toContain('Done.');
    },
  ],
  [
    'Delete works at once, stops work, deletes helpers too, and offers Undo',
    async () => {
      const parentId = uid('delete-family');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(parentId, { clientId: 'd1', text: 'Parent work to delete', when: 'now', setup: realSetup });
      await waitUntil(() => flujo.ai.isThinkingAbout('Parent work to delete'), { waitingFor: 'parent thinking' });
      const { startHelper } = flujo.part<typeof import('@/backend/execution/flow/helperAgents/startHelper')>(
        'backend/execution/flow/helperAgents/startHelper',
      );
      void startHelper({ parentConversationId: parentId, prompt: 'helper-work-to-delete', label: 'SubWorker', deliverToParent: true });
      await waitUntil(() => flujo.ai.isThinkingAbout('helper-work-to-delete'), { waitingFor: 'helper thinking' });
      const helperId = (await flujo.api().helpers(parentId))[0]!.id;

      await mountPage(`/chat?conversation=${parentId}`);
      const actionsBtn = await headActions();
      await act(async () => { fireEvent.click(actionsBtn); });
      const deleteItem = await untilFound(() => screen.queryByRole('menuitem', { name: 'Delete' }), 'Delete menuitem');
      await act(async () => { fireEvent.click(deleteItem); });

      expect(await untilFound(() => screen.queryByRole('button', { name: 'Undo' }), 'Undo button')).toBeTruthy();
      await waitUntil(
        () => !flujo.ai.isThinkingAbout('Parent work to delete') && !flujo.ai.isThinkingAbout('helper-work-to-delete'),
        { waitingFor: 'both parent and helper stopped' },
      );
      await waitUntil(
        async () => {
          const deletedIds = (await flujo.api().list({ view: 'deleted', limit: 50 })).rows.map(r => r.id);
          return deletedIds.includes(parentId);
        },
        { waitingFor: 'parent in deleted chats' },
      );
      const activeIds = (await flujo.api().list({ limit: 50 })).rows.map(r => r.id);
      expect(activeIds).not.toContain(parentId);
      await expect(flujo.api().openChat(helperId, {})).rejects.toMatchObject({ status: 410 });
    },
  ],
  [
    'Undo restores streamed words and continues with the deleted-while-working note',
    async () => {
      const chatId = uid('undo-stream');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chatId, { clientId: 'u1', text: 'Write poem now', when: 'now', setup: realSetup });
      await flujo.ai.begin('Write poem now', 'Roses are red, ');
      await mountPage(`/chat?conversation=${chatId}`);
      await waitUntil(() => screen.queryByText(/Roses are red/) !== null, { waitingFor: 'partial streamed words on page' });

      const actionsBtn = await headActions();
      await act(async () => { fireEvent.click(actionsBtn); });
      await act(async () => { fireEvent.click(await untilFound(() => screen.queryByRole('menuitem', { name: 'Delete' }), 'Delete')); });

      await waitUntil(() => !flujo.ai.isThinkingAbout('Write poem now'), { waitingFor: 'run stopped on delete' });
      const undoBtn = await untilFound(() => screen.queryByRole('button', { name: 'Undo' }), 'Undo button');
      await act(async () => { fireEvent.click(undoBtn); });

      await waitUntil(() => flujo.ai.isThinkingAbout('Roses are red'), { waitingFor: 'run resumed from partial words' });
      await waitUntil(
        () => screen.queryByText('This chat was deleted while it worked. It goes on from here.') !== null,
        { waitingFor: 'deleted-while-working notice in talk' },
      );
      expect(screen.getByText(/Roses are red/)).toBeTruthy();
      await flujo.ai.goOn('Roses are red', 'violets are blue.');
      await waitUntil(() => screen.queryByText('violets are blue.') !== null, { waitingFor: 'resumed completion' });
    },
  ],
  [
    'Undo asks a waiting question again, also under Needs you',
    async () => {
      const chatId = uid('undo-question');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chatId, { clientId: 'q1', text: 'Pick deployment day', when: 'now', setup: realSetup });
      await flujo.ai.goOn('Pick deployment day', [
        { name: 'question', args: { questions: [{ prompt: 'Which deployment day?', options: ['Tuesday', 'Thursday'] }] } },
      ]);
      await waitUntil(
        async () => (await flujo.api().needsYou()).matters.some(m => m.chat === chatId),
        { waitingFor: 'question under Needs you' },
      );

      await mountPage(`/chat?conversation=${chatId}`);
      await waitUntil(() => screen.queryByText('Which deployment day?') !== null, { waitingFor: 'question card in talk' });
      const actionsBtn = await headActions();
      await act(async () => { fireEvent.click(actionsBtn); });
      await act(async () => { fireEvent.click(await untilFound(() => screen.queryByRole('menuitem', { name: 'Delete' }), 'Delete')); });

      await waitUntil(
        async () => !(await flujo.api().needsYou()).matters.some(m => m.chat === chatId),
        { waitingFor: 'question removed while deleted' },
      );
      await act(async () => { fireEvent.click(await untilFound(() => screen.queryByRole('button', { name: 'Undo' }), 'Undo')); });

      await waitUntil(
        async () => (await flujo.api().needsYou()).matters.some(m => m.chat === chatId),
        { waitingFor: 'question restored to Needs you' },
      );
      await waitUntil(() => screen.queryByText('Which deployment day?') !== null, { waitingFor: 'question card back in talk' });
      const list = screen.getByRole('region', { name: 'Chats' });
      await waitUntil(() => (list.textContent ?? '').includes('Needs you'), { waitingFor: 'Needs you group in list' });
    },
  ],
  [
    'Deleted chats can be restored for 30 days under Deleted chats',
    async () => {
      const chatId = uid('restore-30d');
      await flujo.api().sendMessage(chatId, { clientId: 'k1', text: 'Keep for thirty days', when: 'now', setup: realSetup });
      await flujo.rest();
      await flujo.api().renameChat(chatId, 'Thirty Day Chat');
      await flujo.api().deleteChats([chatId]);

      const deletedList = await flujo.api().list({ view: 'deleted', limit: 20 });
      const deletedRow = deletedList.rows.find(r => r.id === chatId)!;
      const daysKept = Math.round(((deletedRow.keptUntil ?? 0) - (deletedRow.deletedAt ?? 0)) / (24 * 60 * 60 * 1000));
      expect(daysKept).toBe(30);

      await mountPage('/chat');
      await chooseListMore('Deleted chats');
      const list = screen.getByRole('region', { name: 'Chats' });
      await waitUntil(() => within(list).queryByText('Thirty Day Chat') !== null, { waitingFor: 'deleted chat shown' });
      const row = list.querySelector<HTMLElement>(`[data-chat="${chatId}"]`)!;
      expect(row.textContent).toMatch(/Kept until/i);

      await act(async () => { fireEvent.click(row.querySelector<HTMLElement>('[data-part="more"]')!); });
      await act(async () => { fireEvent.click(await untilFound(() => screen.queryByRole('menuitem', { name: 'Restore' }), 'Restore')); });
      await waitUntil(
        async () => (await flujo.api().list({ limit: 20 })).rows.some(r => r.id === chatId),
        { waitingFor: 'chat restored' },
      );
    },
  ],
  [
    'Delete for good in a deleted chat head asks before removing permanently',
    async () => {
      const chatId = uid('delete-for-good');
      await flujo.api().sendMessage(chatId, { clientId: 'g1', text: 'Remove permanently', when: 'now', setup: realSetup });
      await flujo.rest();
      await flujo.api().renameChat(chatId, 'Temporary Draft');
      await flujo.api().deleteChats([chatId]);

      await mountPage('/chat');
      await chooseListMore('Deleted chats');
      const list = screen.getByRole('region', { name: 'Chats' });
      const deletedLink = await untilFound(
        () => list.querySelector<HTMLElement>(`[data-chat="${chatId}"] [data-row]`),
        'deleted chat row link',
      );
      await act(async () => { fireEvent.click(deletedLink); });
      const actionsBtn = await headActions();
      await act(async () => { fireEvent.click(actionsBtn); });
      await act(async () => {
        fireEvent.click(await untilFound(() => screen.queryByRole('menuitem', { name: 'Delete for good' }), 'Delete for good'));
      });

      const dialog = await untilFound(() => screen.queryByRole('dialog'), 'confirmation dialog');
      expect(dialog.textContent).toContain('Delete 1 chat for good?');
      expect((await flujo.api().list({ view: 'deleted', limit: 20 })).rows.map(r => r.id)).toContain(chatId);

      const confirmBtn = await untilFound(() => {
        const btn = within(dialog).queryByRole<HTMLButtonElement>('button', { name: 'Delete for good' });
        return btn && !btn.disabled ? btn : null;
      }, 'enabled Delete for good button');
      await act(async () => { fireEvent.click(confirmBtn); });
      await waitUntil(
        async () => !(await flujo.api().list({ view: 'deleted', limit: 20 })).rows.some(r => r.id === chatId),
        { waitingFor: 'chat permanently removed' },
      );
    },
  ],
  [
    'Folder below the box shows each chat folder and branch or No folder',
    async () => {
      const repoDir = await makeTempDir('git-repo');
      gitIn(repoDir, 'init', '-b', 'main');
      await fs.writeFile(path.join(repoDir, 'readme.md'), '# Repo\n', 'utf8');
      gitIn(repoDir, 'add', '.');
      gitIn(repoDir, 'commit', '-m', 'init');
      await addProject(repoDir);

      const withFolder = uid('chat-with-folder');
      const withoutFolder = uid('chat-no-folder');
      await flujo.api().sendMessage(withFolder, {
        clientId: 'f1',
        text: 'Work in repo',
        when: 'now',
        setup: { ...realSetup, folder: { path: repoDir, name: path.basename(repoDir) } },
      });
      await flujo.api().sendMessage(withoutFolder, { clientId: 'f2', text: 'Work nowhere', when: 'now', setup: realSetup });
      await flujo.rest();

      await mountPage(`/chat?conversation=${withFolder}`);
      const folderBtn = await untilFound(
        () => screen.queryByRole('button', { name: `Folder: ${path.basename(repoDir)}` }),
        'folder button below box',
      );
      expect(folderBtn).toBeTruthy();
      await waitUntil(
        () => (document.querySelector('header')?.textContent ?? '').includes('main'),
        { waitingFor: 'branch in chat head' },
      );

      await act(async () => { window.history.pushState(null, '', `/chat?conversation=${withoutFolder}`); });
      expect(await untilFound(() => screen.queryByRole('button', { name: 'Folder: No folder' }), 'No folder button')).toBeTruthy();
    },
  ],
  [
    'Folder list changes folder, makes worktree copy, switches branch, and copies path',
    async () => {
      const repoDir = await makeTempDir('git-actions');
      tempFolders.push(`${repoDir}.worktrees`);
      gitIn(repoDir, 'init', '-b', 'main');
      await fs.writeFile(path.join(repoDir, 'app.ts'), 'export const v = 1;\n', 'utf8');
      gitIn(repoDir, 'add', '.');
      gitIn(repoDir, 'commit', '-m', 'init');
      gitIn(repoDir, 'branch', 'feature-a');

      const chatId = uid('folder-ops');
      await flujo.api().sendMessage(chatId, { clientId: 'o1', text: 'Manage branches', when: 'now', setup: realSetup });
      await flujo.rest();

      const page = await mountPage(`/chat?conversation=${chatId}`);
      const noFolderBtn = await untilFound(() => screen.queryByRole('button', { name: 'Folder: No folder' }), 'No folder');
      await act(async () => { fireEvent.click(noFolderBtn); });
      const folderDialog = () => screen.queryByRole('dialog', { name: 'Folder' });
      const chooseBtn = await untilFound(
        () => { const d = folderDialog(); return d && within(d).queryByRole('button', { name: 'Choose a folder' }); },
        'Choose a folder',
      );
      await act(async () => { fireEvent.click(chooseBtn); });
      const pathInput = await untilFound(
        () => { const d = folderDialog(); return d && within(d).queryByRole<HTMLInputElement>('textbox', { name: 'Type a path and press Enter' }); },
        'path input',
      );
      await act(async () => { fireEvent.change(pathInput, { target: { value: repoDir } }); });
      await act(async () => { fireEvent.submit(pathInput.closest('form')!); });
      await waitUntil(() => { const d = folderDialog(); return Boolean(d && within(d).queryByText('1 file: app.ts')); }, { waitingFor: 'repoDir loaded in FolderBrowser' });
      const selectBtn = await untilFound(() => { const d = folderDialog(); return d && within(d).queryByRole('button', { name: 'Select this folder' }); }, 'Select this folder');
      await act(async () => { fireEvent.click(selectBtn); });
      await waitUntil(() => page.store.getState().chats.get(chatId)?.setup?.folder?.path === repoDir, { waitingFor: 'folder chosen' });

      const reopenFolderBtn = await untilFound(() => screen.queryByRole('button', { name: /^Folder:/i }), 'Folder button');
      await act(async () => { fireEvent.click(reopenFolderBtn); });
      const copyPathBtn = await untilFound(() => { const d = folderDialog(); return d && within(d).queryByRole('button', { name: 'Copy path' }); }, 'Copy path');
      await act(async () => { fireEvent.click(copyPathBtn); });
      await waitUntil(() => lastCopiedText === repoDir, { waitingFor: 'folder path copied' });

      const branchSelect = await untilFound(() => {
        const d = folderDialog();
        const combo = d && within(d).queryByRole('combobox', { name: /^Branch\b/ });
        return combo && combo.getAttribute('aria-disabled') !== 'true' ? combo : null;
      }, 'Branch select');
      await act(async () => { fireEvent.mouseDown(branchSelect); });
      const branchOption = await untilFound(
        () => [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(el => (el.textContent ?? '').trim() === 'feature-a'),
        'feature-a option',
      );
      await act(async () => { fireEvent.click(branchOption); });
      await waitUntil(
        () => (document.querySelector('header')?.textContent ?? '').includes('feature-a'),
        { waitingFor: 'switched branch' },
      );
      expect(gitIn(repoDir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('feature-a');

      await waitUntil(() => folderDialog() === null, { waitingFor: 'the folder choice to close' });
      const folderBtnAgain = await untilFound(() => screen.queryByRole('button', { name: /^Folder:/i }), 'Folder button again');
      await act(async () => { fireEvent.click(folderBtnAgain); });
      const newBranch = await untilFound(() => {
        const d = folderDialog();
        return d && within(d).queryByLabelText<HTMLInputElement>('New branch');
      }, 'New branch textbox');
      await act(async () => { fireEvent.change(newBranch, { target: { value: 'wt-branch' } }); });
      const makeCopyBtn = await untilFound(
        () => { const d = folderDialog(); return d && within(d).queryByRole('button', { name: 'Make a separate copy' }); },
        'Make copy',
      );
      await act(async () => { fireEvent.click(makeCopyBtn); });
      const copyDir = await untilFound(() => {
        const chosen = page.store.getState().chats.get(chatId)?.setup?.folder?.path;
        return chosen?.includes('.worktrees') && chosen;
      }, 'separate worktree copy created');
      expect(gitIn(copyDir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('wt-branch');
      expect(gitIn(repoDir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('feature-a');
    },
  ],
  [
    'Linked-machine AI without local apps says not reachable with Choose apps',
    async () => {
      const repoDir = await makeTempDir('remote-folder');
      await addProject(repoDir);
      const chatId = uid('fleet-folder');
      await flujo.api().sendMessage(chatId, { clientId: 'r0', text: 'Prepare remote chat', when: 'now', setup: realSetup });
      await flujo.rest();
      await flujo.api().changeSetup(chatId, {
        answerer: { kind: 'ai', id: FLEET_MODEL_ID, name: 'Brain · Laptop' },
        apps: [],
        level: 'never',
        folder: { path: repoDir, name: 'shop' },
      });

      await mountPage(`/chat?conversation=${chatId}`);
      const notReachedBtn = await untilFound(
        () => screen.queryByRole('button', { name: new RegExp(`${path.basename(repoDir)}: not reachable for this AI`, 'i') }),
        'not reachable folder button',
      );
      await act(async () => { fireEvent.click(notReachedBtn); });
      const dialog = await untilFound(() => screen.queryByRole('dialog', { name: 'Folder' }), 'Folder dialog');
      await waitUntil(() => (dialog.textContent ?? '').includes('cannot reach this folder'), { waitingFor: 'explanation in list' });
      expect(within(dialog).getByRole('button', { name: 'Choose apps' })).toBeTruthy();
    },
  ],
  [
    'Choose a folder puts Documents, Desktop, Downloads first, hides dotfiles, previews files',
    async () => {
      const fakeHome = await makeTempDir('home');
      for (const name of ['Zebra', 'Documents', 'Alpha', 'Desktop', 'Downloads', '.secret', '.cache']) {
        await fs.mkdir(path.join(fakeHome, name), { recursive: true });
      }
      await fs.writeFile(path.join(fakeHome, 'Documents', 'budget.xlsx'), '1', 'utf8');
      await fs.writeFile(path.join(fakeHome, 'Documents', 'notes.md'), '2', 'utf8');

      const homeSpy = jest.spyOn(os, 'homedir').mockReturnValue(fakeHome);
      try {
        await mountPage('/chat');
        const folderBtn = await untilFound(() => screen.queryByRole('button', { name: 'Folder: No folder' }), 'No folder');
        await act(async () => { fireEvent.click(folderBtn); });
        const dialog = () => screen.getByRole('dialog', { name: 'Folder' });
        await untilFound(() => screen.queryByRole('dialog', { name: 'Folder' }), 'Folder dialog');
        const chooseBtn = await untilFound(() => within(dialog()).queryByRole('button', { name: 'Choose a folder' }), 'Choose a folder');
        await act(async () => { fireEvent.click(chooseBtn); });

        const group = await untilFound(() => within(dialog()).queryByRole('group', { name: 'Choose a folder' }), 'Choose a folder group');
        await waitUntil(() => within(group).queryByRole('button', { name: 'Documents' }) !== null, { waitingFor: 'home folders listed' });
        const folderButtons = within(group).getAllByRole('button').map(b => b.textContent);
        const visibleOrder = folderButtons.filter(name => ['Documents', 'Desktop', 'Downloads', 'Alpha', 'Zebra'].includes(name ?? ''));
        expect(visibleOrder).toEqual(['Documents', 'Desktop', 'Downloads', 'Alpha', 'Zebra']);
        expect(within(group).queryByRole('button', { name: '.secret' })).toBeNull();
        expect(within(group).getByRole('button', { name: '2 hidden folders' })).toBeTruthy();

        await act(async () => { fireEvent.click(within(group).getByRole('button', { name: 'Documents' })); });
        await waitUntil(
          () => within(dialog()).queryByText('2 files: budget.xlsx, notes.md') !== null,
          { waitingFor: 'file preview inside Documents' },
        );
      } finally {
        homeSpy.mockRestore();
      }
    },
  ],
  [
    'Missing or disallowed chat folder shows a note above the box',
    async () => {
      const vanishingDir = await makeTempDir('vanishing-project');
      await addProject(vanishingDir);
      const chatId = uid('missing-folder');
      await flujo.api().sendMessage(chatId, {
        clientId: 'v0',
        text: 'Work in vanishing folder',
        when: 'now',
        setup: { ...realSetup, folder: { path: vanishingDir, name: 'vanishing' } },
      });
      await flujo.rest();
      await removeWithRetry(vanishingDir);

      const page = await mountPage(`/chat?conversation=${chatId}`);
      const chooseBtn = await untilFound(
        () => screen.queryByRole('button', { name: 'Choose a folder' }),
        'Choose a folder action on missing-folder note',
      );
      expect(chooseBtn.closest('[role="status"]')?.textContent).toMatch(/vanishing.*cannot be found/);
      page.unmount();

      const repoDir = await fs.realpath(await makeTempDir('allowed-project'));
      const outsideDir = await fs.realpath(await makeTempDir('outside-copy'));
      gitIn(repoDir, 'init', '-b', 'main');
      gitIn(repoDir, 'commit', '--allow-empty', '-m', 'init');
      gitIn(repoDir, 'worktree', 'add', '-b', 'outside', outsideDir);
      await addProject(repoDir);
      const outsideChat = uid('disallowed-folder');
      await flujo.api().sendMessage(outsideChat, {
        clientId: 'd0',
        text: 'Work in the outside copy',
        when: 'now',
        setup: { ...realSetup, folder: { path: outsideDir, name: 'outside' } },
      });
      await flujo.rest();
      const { loadItem, saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
      const settings = await loadItem<Record<string, unknown>>(StorageKey.SPEECH_SETTINGS, {});
      await saveItem(StorageKey.SPEECH_SETTINGS, { ...settings, mcp: { folderAccess: 'always' } });
      try {
        await mountPage(`/chat?conversation=${outsideChat}`);
        const chooseAllowed = await untilFound(
          () => screen.queryByRole('button', { name: 'Choose a folder' }),
          'Choose a folder action on disallowed-folder note',
        );
        expect(chooseAllowed.closest('[role="status"]')?.textContent).toMatch(/Agents may not work in .*allowed-project/);
      } finally {
        await saveItem(StorageKey.SPEECH_SETTINGS, settings);
      }
    },
  ],
  [
    'On a phone an app view can be folded to its head',
    async () => {
      restoreMedia?.();
      restoreMedia = stubMatchMedia(query => query.includes('max-width'));
      const chatId = uid('phone-app-fold');
      const { encodeToolName } = flujo.part<typeof import('@/shared/utils/toolNameForAi')>('shared/utils/toolNameForAi');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chatId, {
        clientId: 'p1',
        text: 'open phone board',
        when: 'now',
        setup: { answerer: { kind: 'ai', id: 'played', name: 'played' }, apps: [{ server: 'studio' }], level: 'never' },
      });
      await flujo.ai.goOn('open phone board', [{ name: encodeToolName('studio', 'show_board'), args: { project: 'mobile' } }]);
      await flujo.ai.goOn('Opened board for mobile', 'Mobile board ready.');
      flujo.ai.thinks = false;
      await flujo.rest();

      await mountPage(`/chat?conversation=${chatId}`);
      const openBtn = await untilFound(() => screen.queryByRole('button', { name: 'Open app' }), 'Open app on phone');
      await act(async () => { fireEvent.click(openBtn); });
      const appView = () => document.querySelector('[data-talk] iframe');
      await waitUntil(() => appView() !== null, { waitingFor: 'app view in the talk' });
      const hideBtn = await untilFound(() => screen.queryByRole('button', { name: 'Hide' }), 'Hide button on phone app view');
      await act(async () => { fireEvent.click(hideBtn); });
      await waitUntil(
        () => screen.queryByRole('button', { name: 'Open app' }) !== null && appView() === null,
        { waitingFor: 'app view folded to its head' },
      );
    },
  ],
  [
    'What the person did in an app view reaches the AI next message',
    async () => {
      const chatId = uid('app-context-ai');
      const { encodeToolName } = flujo.part<typeof import('@/shared/utils/toolNameForAi')>('shared/utils/toolNameForAi');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chatId, {
        clientId: 'a1',
        text: 'start interactive board',
        when: 'now',
        setup: { answerer: { kind: 'ai', id: 'played', name: 'played' }, apps: [{ server: 'studio' }], level: 'never' },
      });
      await flujo.ai.goOn('start interactive board', [{ name: encodeToolName('studio', 'show_board'), args: { project: 'beta' } }]);
      await flujo.ai.goOn('Opened board for beta', 'Pick an item on the board.');
      flujo.ai.thinks = false;
      await flujo.rest();

      await mountPage(`/chat?conversation=${chatId}`);
      const openBtn = await untilFound(() => screen.queryByRole('button', { name: 'Open app' }), 'Open app');
      await act(async () => { fireEvent.click(openBtn); });
      await waitUntil(() => liveBridges.some(b => typeof b.onupdatemodelcontext === 'function'), { waitingFor: 'bridge ready' });

      await act(async () => {
        await liveBridges.at(-1)!.onupdatemodelcontext!({
          content: [{ type: 'text', text: 'Selected card: Release 4.2' }],
        });
      });

      const box = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
      await act(async () => {
        box.focus();
        fireEvent.change(box, { target: { value: 'Summarize my selection' } });
        fireEvent.keyDown(box, { key: 'Enter' });
      });
      await waitUntil(
        () => flujo.ai.told.some(raw => raw.includes('Summarize my selection')),
        { waitingFor: 'next message delivered to AI' },
      );
      await flujo.rest();
      expect(flujo.ai.told.find(raw => raw.includes('Summarize my selection'))).toContain('Selected card: Release 4.2');
    },
  ],
  [
    'A newly created chat appears in the list at once',
    async () => {
      const page = await mountPage('/chat');
      const list = await untilFound(() => screen.queryByRole('region', { name: 'Chats' }), 'Chats region');
      await waitUntil(() => page.store.getState().list.loaded, { waitingFor: 'the list to load before the chat exists' });
      const chatId = uid('live-created');
      await flujo.api().sendMessage(chatId, { clientId: 'l1', text: 'Freshly hatched conversation', when: 'now', setup: realSetup });
      await waitUntil(
        () => list.querySelector(`[data-chat="${chatId}"]`) !== null,
        { waitingFor: 'newly created chat in list via live stream' },
      );
    },
  ],
  [
    'Deleted chats show newest deletion first with retention day and content search',
    async () => {
      const olderId = uid('deleted-older');
      const newerId = uid('deleted-newer');
      await flujo.api().sendMessage(olderId, {
        clientId: 'd1',
        text: 'Contains secret word elderberry inside the talk',
        when: 'now',
        setup: realSetup,
      });
      await flujo.api().sendMessage(newerId, {
        clientId: 'd2',
        text: 'Contains ordinary apples inside the talk',
        when: 'now',
        setup: realSetup,
      });
      await flujo.rest();
      await flujo.api().renameChat(olderId, 'First Deleted');
      await flujo.api().renameChat(newerId, 'Second Deleted');
      await flujo.api().deleteChats([olderId]);
      const firstDeletedAt = Date.now();
      await waitUntil(() => Date.now() > firstDeletedAt, { waitingFor: 'distinct deletion timestamp' });
      await flujo.api().deleteChats([newerId]);

      await mountPage('/chat');
      await chooseListMore('Deleted chats');
      const list = screen.getByRole('region', { name: 'Chats' });
      await waitUntil(
        () => within(list).queryByText('Second Deleted') !== null && within(list).queryByText('First Deleted') !== null,
        { waitingFor: 'both deleted chats listed' },
      );
      const rows = [...list.querySelectorAll<HTMLElement>('[data-chat]')];
      expect(rows.map(r => r.dataset.chat)).toEqual([newerId, olderId]);
      expect(rows[0]!.textContent).toMatch(/Kept until/i);

      const searchOpen = await untilFound(() => screen.queryByRole('button', { name: 'Search chats' }), 'Search chats');
      await act(async () => { fireEvent.click(searchOpen); });
      const searchBox = await untilFound(() => screen.queryByRole('searchbox'), 'searchbox');
      await act(async () => { fireEvent.change(searchBox, { target: { value: 'elderberry' } }); });
      await waitUntil(
        () => within(list).queryByText('First Deleted') !== null && within(list).queryByText('Second Deleted') === null,
        { waitingFor: 'deleted chat found by body content' },
      );
    },
  ],
  [
    'More for the chat list then Bring in chats imports local coding chats',
    async () => {
      const samplesDir = path.join(__dirname, '..', 'otherChats', 'samples');
      const [claudeSample, codexSample] = (await fs.readdir(samplesDir)).sort();
      const claudeProjects = path.join(process.env.CLAUDE_CONFIG_DIR!, 'projects');
      tempFolders.push(claudeProjects, process.env.CODEX_HOME!);
      await fs.mkdir(claudeProjects, { recursive: true });
      await fs.cp(path.join(samplesDir, claudeSample), claudeProjects, { recursive: true });
      await fs.cp(path.join(samplesDir, codexSample), process.env.CODEX_HOME!, { recursive: true });

      await mountPage('/chat');
      await chooseListMore('Bring in chats');
      const dialog = await untilFound(() => screen.queryByRole('dialog'), 'Bring in chats dialog');
      const allBox = await untilFound(() => within(dialog).queryByRole('checkbox', { name: 'All' }), 'All checkbox');
      await waitUntil(
        () => dialog.querySelector('button[aria-expanded]') !== null && !(dialog.textContent ?? '').includes('Looking for chats'),
        { waitingFor: 'FLUJO to finish looking for chats' },
      );
      for (const folded of dialog.querySelectorAll<HTMLButtonElement>('button[aria-expanded="false"]')) {
        await act(async () => { fireEvent.click(folded); });
      }
      await waitUntil(
        () => (dialog.textContent ?? '').includes('Claude Code') && (dialog.textContent ?? '').includes('Codex'),
        { waitingFor: 'Claude Code and Codex chats listed' },
      );
      if (!(allBox as HTMLInputElement).checked) await act(async () => { fireEvent.click(allBox); });
      const bringBtn = await untilFound(
        () => within(dialog).queryByRole('button', { name: /^Bring in \d+ chats?$/ }),
        'Bring in N chats button',
      );
      await act(async () => { fireEvent.click(bringBtn); });

      const broughtRows = async () => (await flujo.api().list({ limit: 20 })).rows.filter(({ broughtIn }) => broughtIn);
      await waitUntil(
        async () => {
          const apps = (await broughtRows()).map(({ broughtIn }) => broughtIn?.app);
          return apps.includes('claude-code') && apps.includes('codex');
        },
        { waitingFor: 'brought-in chats of both apps saved in FLUJO' },
      );
      const brought = await broughtRows();
      const list = screen.getByRole('region', { name: 'Chats', hidden: true });
      await waitUntil(
        () => brought.every(({ id }) => list.querySelector(`[data-chat="${id}"]`) !== null),
        { waitingFor: 'brought-in chats in the list' },
      );
    },
  ],
  [
    'Child final answer reaches parent as Result from child with unfinished checklist items',
    async () => {
      const parentId = uid('result-from-child');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(parentId, { clientId: 'p1', text: 'Run delegated research', when: 'now', setup: realSetup });
      await waitUntil(() => flujo.ai.isThinkingAbout('Run delegated research'), { waitingFor: 'parent thinking' });

      const { startHelper } = flujo.part<typeof import('@/backend/execution/flow/helperAgents/startHelper')>(
        'backend/execution/flow/helperAgents/startHelper',
      );
      const childRun = startHelper({
        parentConversationId: parentId,
        prompt: 'delegated-research-prompt',
        label: 'Analyst',
        checklist: ['Check sources', 'Draft appendix'],
        deliverToParent: true,
      });
      await flujo.ai.goOn('delegated-research-prompt', [
        { name: 'todo', args: { items: [{ content: 'Check sources', status: 'done' }, { content: 'Draft appendix', status: 'pending' }] } },
      ]);
      await flujo.ai.goOn('delegated-research-prompt', 'Sources verified.');
      await childRun;
      await flujo.ai.goOn('Run delegated research', [{ name: 'subflow_list', args: {} }]);
      flujo.ai.finishAll();
      await flujo.rest();

      await mountPage(`/chat?conversation=${parentId}`);
      await waitUntil(() => screen.queryByText('Result from Analyst') !== null, { waitingFor: 'Result from Analyst header' });
      expect(screen.getByText(/Sources verified\./)).toBeTruthy();
      expect(screen.getByText(/Unfinished checklist items: Draft appendix/)).toBeTruthy();
    },
  ],
  [
    'Handed-down checklist tracks child progress live in parent Details Progress',
    async () => {
      const parentId = uid('live-checklist');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(parentId, { clientId: 'p1', text: 'Track delegated checklist', when: 'now', setup: realSetup });
      await flujo.ai.goOn('Track delegated checklist', [
        { name: 'todo', args: { items: [{ content: 'Audit APIs', status: 'in_progress' }] } },
      ]);
      await waitUntil(() => flujo.ai.isThinkingAbout('Track delegated checklist'), { waitingFor: 'parent after todo' });

      const { startHelper } = flujo.part<typeof import('@/backend/execution/flow/helperAgents/startHelper')>(
        'backend/execution/flow/helperAgents/startHelper',
      );
      void startHelper({
        parentConversationId: parentId,
        prompt: 'child-audit-apis',
        label: 'Auditor',
        checklist: ['Read routes', 'Check auth', 'Write notes', 'Verify types'],
        deliverToParent: true,
      });
      await waitUntil(() => flujo.ai.isThinkingAbout('child-audit-apis'), { waitingFor: 'child thinking' });

      await mountPage(`/chat?conversation=${parentId}&details=progress`);
      const details = await untilFound(() => screen.queryByRole('complementary', { name: 'Details' }), 'Details');
      await waitUntil(
        () => (details.textContent ?? '').includes('Auditor: 0 of 4 done'),
        { waitingFor: 'handed-down checklist before the child works' },
      );
      await flujo.ai.goOn('child-audit-apis', [{
        name: 'todo',
        args: {
          items: [
            { content: 'Read routes', status: 'done' },
            { content: 'Check auth', status: 'done' },
            { content: 'Write notes', status: 'in_progress' },
            { content: 'Verify types', status: 'pending' },
          ],
        },
      }]);
      await waitUntil(
        () => (details.textContent ?? '').includes('Auditor: 2 of 4 done'),
        { waitingFor: 'live child checklist progress in parent Details Progress' },
      );
    },
  ],
  [
    'When the AI reports no token counts, Details AI says so instead of 0',
    async () => {
      const chatId = uid('unreported-tokens');
      await flujo.api().sendMessage(chatId, { clientId: 't1', text: 'Count my tokens', when: 'now', setup: realSetup });
      await flujo.rest();

      await mountPage(`/chat?conversation=${chatId}&details=ai`);
      const details = await untilFound(() => screen.queryByRole('complementary', { name: 'Details' }), 'Details');
      await waitUntil(
        () => within(details).queryByText('The AI did not say how much it used.') !== null,
        { waitingFor: 'not-reported token notice' },
      );
      expect(within(details).queryByText(/^0 tokens$/)).toBeNull();
    },
  ],
  [
    '/ultrateam sends the job in agent chats and is unavailable for memory agents',
    async () => {
      const agentChat = uid('ultrateam-agent');
      await flujo.api().sendMessage(agentChat, { clientId: 'u0', text: 'Ready for team', when: 'now', setup: realSetup });
      await flujo.rest();
      const page = await mountPage(`/chat?conversation=${agentChat}`);
      const box = await untilFound(() => screen.queryByRole<HTMLTextAreaElement>('textbox', { name: 'Message' }), 'Message');
      flujo.ai.thinks = true;
      await act(async () => {
        box.focus();
        fireEvent.change(box, { target: { value: '/ultrateam Build release notes' } });
        fireEvent.keyDown(box, { key: 'Enter' });
      });
      await waitUntil(
        () => flujo.ai.isThinkingAbout('/ultrateam Build release notes'),
        { waitingFor: '/ultrateam line sent to agent' },
      );
      flujo.ai.finishAll();
      await flujo.rest();
      page.unmount();

      const { createPersonaFromRole } = flujo.part<typeof import('@/backend/services/enduringAgents')>('backend/services/enduringAgents');
      const { TEST_ROLE_VERSION_ID } = require('../enduringAgents/fixtures/personaFactory') as typeof import('../enduringAgents/fixtures/personaFactory');
      const { persona } = await createPersonaFromRole({ name: 'MemoryMia', roleVersionId: TEST_ROLE_VERSION_ID, coreFlowRef: 'agent' });
      const { NEW_CHAT } = require('@/frontend/chat/store') as typeof import('@/frontend/chat/store');
      const memPage = await mountPage('/chat');
      await act(async () => {
        memPage.store.changeDraft(NEW_CHAT, {
          setup: { ...realSetup, answerer: { kind: 'memory', id: persona.id, name: 'MemoryMia' } },
        });
      });
      await waitUntil(() => screen.queryByRole('button', { name: /Who answers: MemoryMia/i }) !== null, { waitingFor: 'MemoryMia chat' });
      const memBox = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
      await act(async () => {
        memBox.focus();
        fireEvent.change(memBox, { target: { value: '/' } });
      });
      await untilFound(() => screen.queryByRole('option', { name: /\/help/ }), 'commands for MemoryMia');
      expect(screen.queryByRole('option', { name: /\/ultrateam/ })).toBeNull();

      const toldBefore = flujo.ai.told.length;
      await act(async () => { fireEvent.change(memBox, { target: { value: '/ultrateam Build release notes' } }); });
      await act(async () => { fireEvent.keyDown(memBox, { key: 'Enter' }); });
      await waitUntil(
        () => screen.queryByText('Agents with memory do not start teams.') !== null,
        { waitingFor: '/ultrateam to say why memory agents start no team' },
      );
      await flujo.rest();
      expect(flujo.ai.told).toHaveLength(toldBefore);
    },
  ],
  [
    'Working team shows member and task counts above the box and opens Details',
    async () => {
      const chatId = uid('team-live-ui');
      await flujo.api().sendMessage(chatId, { clientId: 'u1', text: 'Start guide team', when: 'now', setup: realSetup });
      await flujo.rest();

      flujo.ai.thinks = true;
      const startRes = await fetch('/api/ultrateam', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId: chatId,
          goal: 'Write onboarding guide',
          members: [
            { name: 'boss', role: 'lead', model: 'played' },
            { name: 'writer', role: 'builder', model: 'played' },
            { name: 'critic', role: 'reviewer', model: 'played' },
          ],
        }),
      });
      expect(startRes.status).toBe(201);
      const { teamId } = (await startRes.json()) as { teamId: string };
      activeTeams.push(teamId);

      const addTaskRes = await fetch(`/api/ultrateam/${teamId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'add-task', text: 'Draft chapter one', name: 'writer' }),
      });
      expect(addTaskRes.status).toBe(200);

      await mountPage(`/chat?conversation=${chatId}`);
      const teamLineBtn = await untilFound(
        () => screen.queryByRole('button', { name: /Team of 3 · \d+ of \d+ tasks/ }),
        'Team of 3 · X of Y tasks line above box',
      );
      const list = screen.getByRole('region', { name: 'Chats' });
      await waitUntil(
        () => (list.textContent ?? '').includes('Working') && /AI team: \d+ of \d+ tasks done/.test(list.textContent ?? ''),
        { waitingFor: 'Working AI team status in left column' },
      );

      await act(async () => { fireEvent.click(teamLineBtn); });
      const details = await untilFound(() => screen.queryByRole('complementary', { name: 'Details' }), 'Details panel');
      const teamCard = await untilFound(
        () => within(details).queryByRole('button', { name: /Write onboarding guide/ }),
        'team card in Details Progress',
      );
      await act(async () => { fireEvent.click(teamCard); });
      await waitUntil(() => (details.textContent ?? '').includes('Draft chapter one'), { waitingFor: 'team board in Details' });
    },
  ],
];

it.each(PROMISES)('%s', async (_promise, prove) => {
  await prove();
});
