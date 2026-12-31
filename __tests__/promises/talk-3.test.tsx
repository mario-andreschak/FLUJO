/** @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]} */
import '../../jest.setup.jsdom';
import React from 'react';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { act, cleanup, configure, fireEvent, render, screen, within } from '@testing-library/react';
import type { ChatStore } from '@/frontend/chat/store';
import { CHAT_NAME_INSTRUCTION } from '@/utils/shared/conversationTitle';
import { StandInDevice } from '../frontend/chat/standInServer';
import { letTheBrowserMeasure } from '../helpers/browserParts';
import { RealChatServer } from '../helpers/realChatServer';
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
jest.mock('next/navigation', () => jest.requireActual('../frontend/components/chatList/navigation'));
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));
jest.mock('@/frontend/components/UsageSignalNotice', () => ({ __esModule: true, default: () => null }));

let flujo: RealChatServer;
let restoreMedia: (() => void) | undefined;
let customNameReply: string | undefined;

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
  cleanup();
  await flujo?.close();
});

beforeEach(() => {
  customNameReply = undefined;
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
];

it.each(PROMISES)('%s', async (_promise, prove) => {
  await prove();
});
