/** @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]} */
import '../../jest.setup.jsdom';
import React from 'react';
import { promises as fs } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { act, cleanup, configure, fireEvent, render, screen, within } from '@testing-library/react';
import type { ChatStore } from '@/frontend/chat/store';
import type { MCPServerConfig } from '@/shared/types/mcp/mcp';
import { CHAT_NAME_INSTRUCTION } from '@/utils/shared/conversationTitle';
import { StandInDevice } from '../frontend/chat/standInServer';
import { letTheBrowserMeasure } from '../helpers/browserParts';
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

let flujo: RealChatServer;
let restoreMedia: (() => void) | undefined;
let customNameReply: string | undefined;
let iframeObserver: MutationObserver | undefined;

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

async function readStream(stream: AsyncIterable<unknown>): Promise<string> {
  const parts: Buffer[] = [];
  for await (const part of stream) parts.push(Buffer.from(part as Buffer));
  return Buffer.concat(parts).toString('utf8');
}

beforeAll(async () => {
  configure({ getElementError: message => new Error((message ?? 'Element query failed').split('\n')[0]) });
  letTheBrowserMeasure();
  URL.createObjectURL = jest.fn(() => 'blob:flujo-test');
  URL.revokeObjectURL = jest.fn();
  flujo = await RealChatServer.start();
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
  const greeted = new WeakSet<HTMLIFrameElement>();
  iframeObserver = new MutationObserver(() => {
    for (const iframe of document.querySelectorAll('iframe')) {
      if (!iframe.src || greeted.has(iframe)) continue;
      greeted.add(iframe);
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
  iframeObserver.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['src'] });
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
});

beforeEach(() => {
  customNameReply = undefined;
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
  flujo.ai.finishAll();
  await flujo.rest();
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
      expect(within(listRegion).getByText('Plan the garden with this guide')).toBeTruthy();

      await flujo.ai.goOn('Plan', 'Start sowing indoors in March.');
      await waitUntil(
        () => screen.queryByRole('heading', { name: 'Spring garden guide' }) !== null,
        { waitingFor: 'the AI-generated chat name without text marks' },
      );
      expect(within(listRegion).getByText('Spring garden guide')).toBeTruthy();
    },
  ],
  [
    'An app view opens inside the talk at its step or large in Details Apps',
    async () => {
      const chatId = 'promise-app-view';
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
      const openBtn = await waitUntil(
        () => screen.queryByRole('button', { name: 'Open app' }) !== null,
        { waitingFor: 'Open app button in the talk' },
      ).then(() => screen.getByRole('button', { name: 'Open app' }));
      await act(async () => { fireEvent.click(openBtn); });

      await waitUntil(
        () => screen.queryByRole('button', { name: 'Always allow' }) !== null
          || screen.queryByRole('button', { name: 'Beside the chat' }) !== null,
        { waitingFor: 'consent prompt or Beside the chat button' },
      );
      const allowBtn = screen.queryByRole('button', { name: 'Always allow' });
      if (allowBtn) await act(async () => { fireEvent.click(allowBtn); });

      await waitUntil(
        () => screen.queryByRole('button', { name: 'Beside the chat' }) !== null,
        { waitingFor: 'Beside the chat button on inline app view' },
      );
      expect(document.querySelector('[data-talk] iframe')).not.toBeNull();

      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Beside the chat' })); });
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
      const chatId = 'promise-row-menu';
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chatId, {
        clientId: 'm1',
        text: 'Busy orchard chat',
        when: 'now',
        setup: realSetup,
      });
      await waitUntil(() => flujo.ai.isThinkingAbout('Busy orchard chat'), { waitingFor: 'working chat' });

      await mountPage('/chat');
      const listRegion = await waitUntil(
        () => screen.queryByRole('region', { name: 'Chats' }) !== null,
        { waitingFor: 'Chats region' },
      ).then(() => screen.getByRole('region', { name: 'Chats' }));
      await waitUntil(
        () => within(listRegion).queryByText('Busy orchard chat') !== null,
        { waitingFor: 'working chat row in list' },
      );

      const expectedItems = ['Rename', 'Archive', 'Stop', 'Star', 'Duplicate', 'Copy link', 'Delete'];
      const assertMenuAndClose = async () => {
        const menu = await waitUntil(() => screen.queryByRole('menu'), { waitingFor: 'row menu' }).then(() => screen.getByRole('menu'));
        const labels = within(menu).getAllByRole('menuitem').map(el => el.textContent);
        expect(labels).toEqual(expectedItems);
        await act(async () => { fireEvent.keyDown(menu, { key: 'Escape' }); });
        await waitUntil(() => screen.queryByRole('menu') === null, { waitingFor: 'row menu to close' });
      };

      const row = listRegion.querySelector<HTMLElement>(`[data-chat="${chatId}"]`)!;
      const moreBtn = row.querySelector<HTMLElement>('[data-part="more"]')!;
      await act(async () => { fireEvent.click(moreBtn); });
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
    'Family messages show Message from sender with to the family or mentioning you',
    async () => {
      const parentId = 'promise-family-parent';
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
      const researcherId = helpers.find(h => h.title.includes('Researcher') || h.helperLabel === 'Researcher')!.id;
      const editorId = helpers.find(h => h.title.includes('Editor') || h.helperLabel === 'Editor')!.id;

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
        () => screen.queryByText('Message from Researcher to the family, mentioning you') !== null,
        { waitingFor: 'family mention header in Editor chat' },
      );
      expect(screen.getByText('Outline ready, @Editor please polish.')).toBeTruthy();

      await act(async () => { window.history.pushState(null, '', `/chat?conversation=${parentId}`); });
      await waitUntil(
        () => screen.queryByText('Message from Researcher to the family') !== null,
        { waitingFor: 'family broadcast header in parent chat' },
      );
      page.unmount();
    },
  ],
];

it.each(PROMISES)('%s', async (_promise, prove) => {
  await prove();
});
