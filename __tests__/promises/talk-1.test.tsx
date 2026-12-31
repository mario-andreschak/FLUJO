/** @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]} */
import '../../jest.setup.jsdom';
import React from 'react';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { act, cleanup, configure, fireEvent, render, screen, within } from '@testing-library/react';
import type { ChatStore } from '@/frontend/chat/store';
import { StorageKey, type Settings } from '@/shared/types/storage';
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

let holdConversionGate: (() => Promise<void>) | undefined;

class FetchXmlHttpRequest {
  method = 'GET';
  url = '';
  headers: Record<string, string> = {};
  status = 0;
  responseText = '';
  upload: { onprogress?: (event: { loaded: number }) => void } = {};
  onload?: () => void;
  onerror?: () => void;
  onabort?: () => void;
  onloadend?: () => void;
  private controller = new AbortController();

  open(method: string, url: string): void {
    this.method = method;
    this.url = url;
  }

  setRequestHeader(name: string, value: string): void {
    this.headers[name] = value;
  }

  abort(): void {
    this.controller.abort();
  }

  send(body?: Blob | null): void {
    void (async () => {
      try {
        const bytes = body ? Buffer.from(await body.arrayBuffer()) : undefined;
        if (this.url.includes('/api/chat/attachments/') && holdConversionGate) {
          await holdConversionGate();
        }
        const response = await globalThis.fetch(this.url, {
          method: this.method,
          headers: this.headers,
          body: bytes,
          signal: this.controller.signal,
        });
        this.upload.onprogress?.({ loaded: bytes?.length ?? 0 });
        this.status = response.status;
        this.responseText = await response.text();
        this.onload?.();
      } catch {
        if (this.controller.signal.aborted) this.onabort?.();
        else this.onerror?.();
      } finally {
        this.onloadend?.();
      }
    })();
  }
}

let flujo: RealChatServer;
let chat = '';
let chats = 0;
let restoreMedia: (() => void) | undefined;
const fixturesDir = path.join(__dirname, '..', 'fixtures', 'chat-attachments');

export interface MountedPage {
  store: ChatStore;
  device: StandInDevice;
  unmount: () => void;
  reload: (atChatId?: string | null) => Promise<MountedPage>;
  restartAndReload: (atChatId?: string | null) => Promise<MountedPage>;
}

const openedChatInUrl = () => new URLSearchParams(window.location.search).get('conversation');

async function mountPage(options: {
  chatId?: string | null;
  device?: StandInDevice;
  settings?: Partial<Settings>;
  globalEnvVars?: Record<string, { value: string; isSecret?: boolean }>;
} = {}): Promise<MountedPage> {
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
        <StorageContext.Provider value={{ settings: options.settings ?? {}, globalEnvVars: options.globalEnvVars ?? {} } as never}>
          <ChatStoreProvider create={() => store}><FrameWithChats><ChatPage /></FrameWithChats></ChatStoreProvider>
        </StorageContext.Provider>
      </I18nProvider>,
    );
  });

  const close = () => {
    rendered.unmount();
  };

  return {
    store,
    device,
    unmount: close,
    async reload(atChatId) {
      close();
      return mountPage({ ...options, chatId: atChatId, device });
    },
    async restartAndReload(atChatId) {
      const target = atChatId === undefined ? openedChatInUrl() : atChatId;
      close();
      await flujo.restart();
      return mountPage({ ...options, chatId: target, device });
    },
  };
}

const messageField = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });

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

function talkMessage(match: string | RegExp): HTMLElement | undefined {
  const nodes = [...document.querySelectorAll<HTMLElement>('[data-talk] [data-message]')];
  return nodes.find(el => {
    const content = el.textContent ?? '';
    return typeof match === 'string' ? content.includes(match) : match.test(content);
  });
}

async function typeInField(field: HTMLElement, value: string) {
  await act(async () => {
    field.focus();
    fireEvent.change(field, { target: { value, selectionStart: value.length, selectionEnd: value.length } });
    if (field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement) {
      field.setSelectionRange(value.length, value.length);
    }
    fireEvent.select(field);
  });
}

beforeAll(async () => {
  configure({ getElementError: message => new Error((message ?? 'Element query failed').split('\n')[0]) });
  letTheBrowserMeasure();
  URL.createObjectURL = jest.fn(() => 'blob:flujo-promise-test');
  URL.revokeObjectURL = jest.fn();
  Object.assign(globalThis, { XMLHttpRequest: FetchXmlHttpRequest });
  Object.assign(window, { XMLHttpRequest: FetchXmlHttpRequest });
  flujo = await RealChatServer.start();
});

afterAll(async () => {
  cleanup();
  await flujo?.close();
});

beforeEach(() => {
  chat = `promise-talk-1-${chats += 1}`;
  holdConversionGate = undefined;
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, '', '/chat');
  restoreMedia = stubMatchMedia(query => query.includes('min-width: 1000px'));
});

afterEach(async () => {
  holdConversionGate = undefined;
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

interface PromiseRow {
  promise: string;
  run: () => Promise<void>;
}

const PROMISE_ROWS: PromiseRow[] = [
  {
    promise: '"Reading…" shows while a file is converted, and a sent message waits for it',
    run: async () => {
      const tag = `reading-file-${chats}`;
      await flujo.api().sendMessage(chat, {
        clientId: 'seed',
        text: `open ${tag}`,
        when: 'now',
        setup: { answerer: { kind: 'ai', id: 'played', name: 'played' }, apps: [], level: 'never' },
      });
      await flujo.rest();

      let releaseConversion!: () => void;
      holdConversionGate = () => new Promise<void>(resolve => { releaseConversion = resolve; });

      const page = await mountPage({ chatId: chat });
      try {
        await waitUntil(() => talkMessage(`open ${tag}`) !== undefined, { waitingFor: 'opened chat' });
        const docxBytes = await fs.readFile(path.join(fixturesDir, 'sample.docx'));
        const file = new File([new Uint8Array(docxBytes)], 'sample.docx', {
          type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        });

        await act(async () => {
          page.store.addDraftFiles(chat, [file]);
        });

        await waitUntil(
          () => {
            const list = screen.queryByRole('list', { name: 'Files' });
            return list !== null && within(list).queryByText('Reading…') !== null;
          },
          { waitingFor: 'Reading… while file is converted' },
        );

        const toldBefore = flujo.ai.told.length;
        await typeInField(messageField(), `Read attached doc ${tag}`);
        await act(async () => {
          fireEvent.keyDown(messageField(), { key: 'Enter' });
        });

        await waitUntil(
          () => talkMessage(`Read attached doc ${tag}`) !== undefined,
          { waitingFor: 'sent message waiting in talk' },
        );
        expect(talkMessage(`Read attached doc ${tag}`)).toHaveTextContent('Reading…');
        expect(flujo.ai.told.length).toBe(toldBefore);

        releaseConversion();
        holdConversionGate = undefined;

        await waitUntil(
          () => lastAiHeard(`Read attached doc ${tag}`).includes('sample.docx'),
          { waitingFor: 'converted Word text to reach AI after conversion completes' },
        );
      } finally {
        holdConversionGate = undefined;
        releaseConversion?.();
        page.unmount();
      }
    },
  },
  {
    promise: 'Commands that do not fit the chat are left out, and explain why when typed',
    run: async () => {
      const startPage = await mountPage({ chatId: null });
      try {
        await waitUntil(
          () => screen.queryByRole('button', { name: /^Who answers:/ }) !== null,
          { waitingFor: 'Start page answerer ready' },
        );
        await typeInField(messageField(), '/');
        const listOnStart = await waitUntil(
          () => {
            const box = screen.queryByRole('listbox');
            return box && within(box).queryByRole('option', { name: /\/goal/ }) ? box : false;
          },
          { waitingFor: 'slash command suggestions on Start' },
        );
        expect(listOnStart).toBeUndefined();
        const startListbox = screen.getByRole('listbox');
        expect(within(startListbox).queryByRole('option', { name: /\/goal/ })).not.toBeNull();
        expect(within(startListbox).queryByRole('option', { name: /\/help/ })).not.toBeNull();
        expect(within(startListbox).queryByRole('option', { name: /\/(fork|compact|status|context|ultracode|workflows|new)\b/ })).toBeNull();

        const toldBefore = flujo.ai.told.length;
        await typeInField(messageField(), '/fork');
        await act(async () => {
          fireEvent.keyDown(messageField(), { key: 'Enter' });
        });
        await waitUntil(
          () => screen.queryByText('Open or start a chat first.') !== null,
          { waitingFor: '/fork on Start to explain why' },
        );
        expect(flujo.ai.told.length).toBe(toldBefore);
        expect(openedChatInUrl()).toBeNull();
      } finally {
        startPage.unmount();
      }

      const tag = `slash-fit-${chats}`;
      const { ensureTestRole, TEST_ROLE_VERSION_ID } = require('../enduringAgents/fixtures/personaFactory') as typeof import('../enduringAgents/fixtures/personaFactory');
      await ensureTestRole();
      const created = await fetch('/v1/personas', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Mira',
          roleVersionId: TEST_ROLE_VERSION_ID,
          idempotencyKey: `mira-${tag}`,
          coreFlowRef: 'agent',
          autonomyLevel: 'locked',
        }),
      });
      const { persona } = await created.json() as { persona: { id: string; name: string } };
      await flujo.api().sendMessage(chat, {
        clientId: 'seed',
        text: `open ${tag}`,
        when: 'after',
        setup: { answerer: { kind: 'memory', id: persona.id, name: persona.name }, apps: [], level: 'never' },
      });
      const dispatcher = flujo.part<typeof import('@/backend/services/enduringAgents/personaDispatcher')>('backend/services/enduringAgents/personaDispatcher');
      await waitUntil(async () => {
        await dispatcher.reconcilePersonaFlowDispatches();
        return (await dispatcher.listPersonaFlowDispatches()).every(({ state }) => state !== 'queued' && state !== 'running');
      }, { waitingFor: 'Mira turn to settle' });
      await flujo.rest();

      const chatPage = await mountPage({ chatId: chat });
      try {
        await waitUntil(() => talkMessage(`open ${tag}`) !== undefined, { waitingFor: 'opened chat' });

        await typeInField(messageField(), '/');
        await waitUntil(
          () => {
            const box = screen.queryByRole('listbox');
            return box !== null && within(box).queryByRole('option', { name: /\/status/ }) !== null;
          },
          { waitingFor: 'slash command suggestions in memory-agent chat' },
        );
        const memoryListbox = screen.getByRole('listbox');
        expect(within(memoryListbox).queryByRole('option', { name: /\/(compact|fork|ultrateam)\b/ })).toBeNull();

        const toldBefore = flujo.ai.told.length;
        await typeInField(messageField(), '/compact');
        await act(async () => {
          fireEvent.keyDown(messageField(), { key: 'Enter' });
        });
        await waitUntil(
          () => screen.queryByText(/looks after its own memory/) !== null,
          { waitingFor: '/compact in memory-agent chat to explain why' },
        );
        expect(flujo.ai.told.length).toBe(toldBefore);
      } finally {
        chatPage.unmount();
      }
    },
  },
  {
    promise: 'First N characters go with the message, and an earlier saved limit keeps counting',
    run: async () => {
      const { saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
      await saveItem(StorageKey.SPEECH_SETTINGS, { chatAttachments: { maxTextCharacters: 1200 } });
      const tag = `text-limit-${chats}`;
      await flujo.api().sendMessage(chat, {
        clientId: 'seed',
        text: `open ${tag}`,
        when: 'now',
        setup: { answerer: { kind: 'ai', id: 'played', name: 'played' }, apps: [], level: 'never' },
      });
      await flujo.rest();

      const page = await mountPage({ chatId: chat });
      try {
        await waitUntil(() => talkMessage(`open ${tag}`) !== undefined, { waitingFor: 'opened chat' });
        const longText = `HEAD_${tag} ${'x'.repeat(2500)} TAIL_ONLY_${tag}`;
        const file = new File([longText], 'notes.txt', { type: 'text/plain' });
        await act(async () => {
          page.store.addDraftFiles(chat, [file]);
        });
        await waitUntil(
          () => {
            const list = screen.queryByRole('list', { name: 'Files' });
            return list !== null && within(list).queryByText(/the first 1,200 characters go with the message, the AI looks up the rest itself/) !== null;
          },
          { waitingFor: 'shortened text note on file chip' },
        );

        await typeInField(messageField(), `Check notes ${tag}`);
        await act(async () => {
          fireEvent.keyDown(messageField(), { key: 'Enter' });
        });
        await waitUntil(
          () => lastAiHeard(`Check notes ${tag}`).includes(`HEAD_${tag}`),
          { waitingFor: 'AI to receive first 1,200 characters' },
        );
        expect(lastAiHeard(`Check notes ${tag}`)).not.toContain(`TAIL_ONLY_${tag}`);
      } finally {
        page.unmount();
      }
    },
  },
];

describe('promises of talk-1', () => {
  it.each(PROMISE_ROWS)('$promise', async ({ run }) => {
    await run();
  });
});
