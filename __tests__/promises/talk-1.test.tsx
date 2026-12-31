/** @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]} */
import '../../jest.setup.jsdom';
import React from 'react';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { act, cleanup, configure, fireEvent, render, screen, within } from '@testing-library/react';
import type { ChatStore } from '@/frontend/chat/store';
import { OWNER_ACTION_HEADERS } from '@/frontend/utils/ownerAction';
import type { Flow } from '@/shared/types/flow';
import type { MCPServerConfig } from '@/shared/types/mcp/mcp';
import { StorageKey, type Settings } from '@/shared/types/storage';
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
jest.mock('next/navigation', () => jest.requireActual('../frontend/components/chatList/navigation'));
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));
jest.mock('@/frontend/components/UsageSignalNotice', () => ({ __esModule: true, default: () => null }));

let holdConversionGate: (() => Promise<void>) | undefined;
let failFirstUploadChunk = false;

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
        if (this.url.includes('/api/uploads/') && failFirstUploadChunk) {
          failFirstUploadChunk = false;
          throw new Error('upload connection lost');
        }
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

const SKILL_URI = 'skill://formapp/tidy-code/SKILL.md';
const SKILL_BODY = [
  '---',
  'name: tidy-code',
  'description: Tidy up code cleanly',
  '---',
  'Always follow tidy-code rule 7.',
].join('\n');
const SKILL_DIGEST = `sha256:${createHash('sha256').update(SKILL_BODY).digest('hex')}` as const;

function buildFormAppSource(handbookFileUri: string): string {
  return `
import { createInterface } from 'node:readline';
const pending = new Map();
let nextId = 9000;
const skillUri = ${JSON.stringify(SKILL_URI)};
const skillBody = ${JSON.stringify(SKILL_BODY)};
const handbookUri = ${JSON.stringify(handbookFileUri)};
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
  } else if (method === 'resources/list') {
    send({ id, result: { resources: [
      { uri: handbookUri, name: 'handbook.md', mimeType: 'text/markdown', description: 'Project handbook' },
      { uri: 'formapp://guide', name: 'Shipping guide', mimeType: 'text/plain', description: 'Zones and rates' },
    ] } });
  } else if (method === 'resources/read') {
    const text = params?.uri === skillUri ? skillBody : 'Shipping guide body';
    send({ id, result: { contents: [{ uri: params?.uri, mimeType: 'text/markdown', text }] } });
  } else if (method === 'tools/list') {
    send({ id, result: { tools: [
      { name: 'ping_app', description: 'Return pong', inputSchema: { type: 'object', properties: {} } },
      { name: 'find_invoice', description: 'Reconcile quarterly ledger statements across suppliers', inputSchema: { type: 'object', properties: {} } },
      { name: 'ask_form', description: 'Ask a shipping form', inputSchema: { type: 'object', properties: {} } },
      { name: 'ask_page', description: 'Ask person to open a page', inputSchema: { type: 'object', properties: {} } },
    ] } });
  } else if (method === 'tools/call' && params.name === 'ping_app') {
    send({ id, result: { content: [{ type: 'text', text: 'pong-from-formapp' }] } });
  } else if (method === 'tools/call' && params.name === 'find_invoice') {
    send({ id, result: { content: [{ type: 'text', text: 'invoice-42' }] } });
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
  } else if (method === 'tools/call' && params.name === 'ask_page') {
    const elicitId = ++nextId;
    pending.set(elicitId, reply => {
      send({ id, result: { content: [{ type: 'text', text: JSON.stringify(reply.result ?? reply.error) }] } });
    });
    send({ id: elicitId, method: 'elicitation/create', params: {
      mode: 'url',
      message: 'Confirm access in your browser',
      url: 'https://xn--pple-43d.example/authorize?ticket=7',
      elicitationId: 'url-elicit-1',
    } });
  } else if (method === 'ping') {
    send({ id, result: {} });
  } else if (id !== undefined) {
    send({ id, error: { code: -32601, message: 'Method not found' } });
  }
}).on('close', () => process.exit(0));
`;
}

const extraState = {
  transcript: 'Spoken words from microphone',
  failTranscription: false,
  finishReason: 'stop' as 'stop' | 'length',
  replyText: 'Extra reply.',
  chatRequests: [] as string[],
};

let extraProvider: Server;
let extraPort = 0;

async function readStreamText(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks).toString('utf8');
}

function handleExtraProvider(req: IncomingMessage, res: ServerResponse): void {
  void (async () => {
    const url = req.url ?? '/';
    if (url.includes('/audio/transcriptions')) {
      await readStreamText(req);
      if (extraState.failTranscription) {
        res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { message: 'Transcription unavailable' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ text: extraState.transcript }));
      return;
    }
    if (url.includes('/.well-known/agent-card.json') || url.includes('/agent-card.json')) {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        name: 'Outside helper',
        description: 'Answers outside questions',
        url: `http://127.0.0.1:${extraPort}/a2a`,
        version: '1.0.0',
        capabilities: {},
        defaultInputModes: ['text/plain'],
        defaultOutputModes: ['text/plain'],
        skills: [{ id: 'research', name: 'Research papers', description: 'Finds papers' }],
      }));
      return;
    }
    if (url.includes('/chat/completions')) {
      const raw = await readStreamText(req);
      extraState.chatRequests.push(raw);
      const parsed = JSON.parse(raw) as { stream?: boolean; messages?: unknown[] };
      const msgText = JSON.stringify(parsed.messages ?? []);
      const isNaming = msgText.includes(CHAT_NAME_INSTRUCTION);
      const content = isNaming && extraState.replyText === '' ? 'Chat title' : extraState.replyText;
      const reason = isNaming ? 'stop' : extraState.finishReason;
      if (parsed.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ id: 'ex', object: 'chat.completion.chunk', created: 1, model: 'extra', choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ id: 'ex', object: 'chat.completion.chunk', created: 1, model: 'extra', choices: [{ index: 0, delta: {}, finish_reason: reason }] })}\n\n`);
        res.end('data: [DONE]\n\n');
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
          id: 'ex', object: 'chat.completion', created: 1, model: 'extra',
          choices: [{ index: 0, finish_reason: reason, message: { role: 'assistant', content } }],
        }));
      }
      return;
    }
    res.writeHead(404).end();
  })();
}

let flujo: RealChatServer;
let projectDir = '';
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
  globalEnvVars?: Record<string, { value: string; metadata?: { isSecret?: boolean } }>;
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
      const target = atChatId === undefined ? openedChatInUrl() : atChatId;
      close();
      return mountPage({ ...options, chatId: target, device });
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

async function clickButton(element: HTMLElement) {
  await act(async () => {
    fireEvent.pointerDown(element);
    fireEvent.mouseDown(element);
    element.focus();
    fireEvent.click(element);
  });
}

async function ensureModelsAndApp() {
  const { loadItem, saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
  const models = await loadItem<Array<Record<string, unknown>>>(StorageKey.MODELS, []);
  const played = models.find(m => m.id === 'played') ?? models[0];
  const next = [
    played,
    { ...played, id: 'played-two', name: 'Played Two', displayName: 'Played Two' },
    {
      id: 'extra-model',
      name: 'extra-model',
      displayName: 'Extra Model',
      provider: 'openai',
      adapter: 'openai',
      ApiKey: 'extra',
      baseUrl: `http://127.0.0.1:${extraPort}/v1`,
      visionInputCapability: 'supported',
      inputModalities: ['text', 'image'],
    },
  ];
  await saveItem(StorageKey.MODELS, next);
}

beforeAll(async () => {
  configure({ getElementError: message => new Error((message ?? 'Element query failed').split('\n')[0]) });
  letTheBrowserMeasure();
  window.PointerEvent ??= class extends MouseEvent {
    readonly pointerId: number;
    constructor(type: string, options: PointerEventInit) {
      super(type, options);
      this.pointerId = options.pointerId ?? 0;
    }
  } as unknown as typeof PointerEvent;
  URL.createObjectURL = jest.fn(() => 'blob:flujo-promise-test');
  URL.revokeObjectURL = jest.fn();
  const nodeGlobal = (Buffer.constructor as FunctionConstructor)('return globalThis')() as typeof globalThis;
  Object.assign(globalThis, {
    XMLHttpRequest: FetchXmlHttpRequest,
    Blob: nodeGlobal.Blob,
    File: nodeGlobal.File,
    FormData: nodeGlobal.FormData,
  });
  Object.assign(window, {
    XMLHttpRequest: FetchXmlHttpRequest,
    Blob: nodeGlobal.Blob,
    File: nodeGlobal.File,
    FormData: nodeGlobal.FormData,
  });

  extraProvider = createServer(handleExtraProvider);
  await new Promise<void>(resolve => extraProvider.listen(0, '127.0.0.1', resolve));
  extraPort = (extraProvider.address() as AddressInfo).port;

  flujo = await RealChatServer.start();
  await ensureModelsAndApp();

  projectDir = flujo.inDb('..', 'promise-project');
  await fs.mkdir(path.join(projectDir, 'docs'), { recursive: true });
  await fs.writeFile(path.join(projectDir, 'docs', 'handbook.md'), '# Project Handbook\nWelcome.', 'utf8');
  await fs.writeFile(path.join(projectDir, 'alpha.ts'), 'export const alpha = 1;\n', 'utf8');
  await fetch('/api/projects', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'add', path: projectDir }),
  });

  const appFolder = flujo.inDb('..', 'mcp-servers', 'formapp');
  await fs.mkdir(appFolder, { recursive: true });
  const program = path.join(appFolder, 'server.mjs');
  const handbookUri = pathToFileURL(path.join(projectDir, 'docs', 'handbook.md')).href;
  await fs.writeFile(program, buildFormAppSource(handbookUri), 'utf8');
  await flujo.withApps(apps => apps.updateServerConfig('formapp', {
    name: 'formapp',
    transport: 'stdio',
    command: process.execPath,
    args: [program],
    rootPath: appFolder,
    disabled: false,
    enableMcpSkills: true,
  } as unknown as MCPServerConfig, { add: true }));
});

afterAll(async () => {
  cleanup();
  await flujo?.close();
  if (extraProvider) {
    extraProvider.closeAllConnections();
    await new Promise<void>(resolve => extraProvider.close(() => resolve()));
  }
});

beforeEach(async () => {
  chat = `promise-talk-1-${chats += 1}`;
  holdConversionGate = undefined;
  failFirstUploadChunk = false;
  extraState.transcript = 'Spoken words from microphone';
  extraState.failTranscription = false;
  extraState.finishReason = 'stop';
  extraState.replyText = 'Extra reply.';
  extraState.chatRequests.length = 0;
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, '', '/chat');
  restoreMedia = stubMatchMedia(query => query.includes('min-width: 1000px'));
  await ensureModelsAndApp();
});

afterEach(async () => {
  holdConversionGate = undefined;
  failFirstUploadChunk = false;
  delete process.env.FLUJO_RUN_ADMISSION_MAX_PROCESS_RUNS;
  delete process.env.FLUJO_RUN_ADMISSION_MAX_RSS_BYTES;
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

function installFakeMicrophone(audioBytes = new Uint8Array([1, 2, 3, 4])) {
  const originalMediaDevices = navigator.mediaDevices;
  const originalMediaRecorder = globalThis.MediaRecorder;
  const stopTrack = jest.fn();

  class FakeMediaRecorder {
    static isTypeSupported(mime: string) {
      return mime === 'audio/webm';
    }
    state: 'inactive' | 'recording' = 'inactive';
    mimeType = 'audio/webm';
    stream: { getTracks: () => Array<{ stop: () => void }> };
    ondataavailable?: (event: { data: Blob }) => void;
    onstop?: () => void;
    constructor(stream: { getTracks: () => Array<{ stop: () => void }> }) {
      this.stream = stream;
    }
    start() {
      this.state = 'recording';
      this.ondataavailable?.({ data: new Blob([audioBytes], { type: 'audio/webm' }) });
    }
    stop() {
      this.state = 'inactive';
      this.onstop?.();
    }
  }

  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: async () => ({ getTracks: () => [{ stop: stopTrack }] }),
    },
  });
  Object.defineProperty(globalThis, 'MediaRecorder', {
    configurable: true,
    value: FakeMediaRecorder,
  });

  return () => {
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: originalMediaDevices });
    Object.defineProperty(globalThis, 'MediaRecorder', { configurable: true, value: originalMediaRecorder });
  };
}

const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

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
        await waitUntil(
          () => {
            const box = screen.queryByRole('listbox');
            return box && within(box).queryByRole('option', { name: /\/goal/ }) ? box : false;
          },
          { waitingFor: 'slash command suggestions on Start' },
        );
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
  {
    promise: 'Cut-off answers and answers ending without words show an explanatory line in the talk',
    run: async () => {
      const tag = `cutoff-empty-${chats}`;
      extraState.finishReason = 'length';
      extraState.replyText = `Half answer ${tag}`;
      await flujo.api().sendMessage(chat, {
        clientId: 'c1',
        text: `Write essay ${tag}`,
        when: 'now',
        setup: { answerer: { kind: 'ai', id: 'extra-model', name: 'Extra Model' }, apps: [], level: 'never' },
      });
      await flujo.rest();

      const { OpenAiAdapter } = flujo.part<typeof import('@/backend/services/model/adapters/openaiAdapter')>('backend/services/model/adapters/openaiAdapter');
      const origStream = OpenAiAdapter.prototype.createStreamCompletion;
      const silentSpy = jest.spyOn(OpenAiAdapter.prototype, 'createStreamCompletion').mockImplementation(async function (this: InstanceType<typeof OpenAiAdapter>, input) {
        if (JSON.stringify(input.messages).includes(CHAT_NAME_INSTRUCTION)) {
          return origStream.call(this, input);
        }
        const id = `silent-${tag}`;
        const msg = { id, timestamp: Date.now(), role: 'assistant' as const, content: '' };
        input.onTranscriptMessage?.(msg);
        return {
          liveMessageId: id,
          media: [],
          contextUsage: null,
          transcript: [msg],
          completion: {
            id: 'ex-silent',
            object: 'chat.completion',
            created: 1,
            model: input.model.name,
            choices: [{ index: 0, finish_reason: 'stop', logprobs: null, message: { role: 'assistant', content: '', refusal: null } }],
          },
        };
      });

      let page = await mountPage({ chatId: chat });
      try {
        await waitUntil(
          () => screen.queryByText('The answer was cut off because it hit the length limit. Ask it to continue.') !== null,
          { waitingFor: 'cut-off length limit line in talk' },
        );

        await typeInField(messageField(), `Say nothing ${tag}`);
        await act(async () => { fireEvent.keyDown(messageField(), { key: 'Enter' }); });
        await waitUntil(
          () => screen.queryByText('The AI finished without writing an answer. Ask again.') !== null,
          { waitingFor: 'empty answer remark live in talk' },
        );
        await flujo.rest();

        page = await page.reload(chat);
        await waitUntil(
          () => screen.queryByText('The answer was cut off because it hit the length limit. Ask it to continue.') !== null
            && screen.queryByText('The AI finished without writing an answer. Ask again.') !== null,
          { waitingFor: 'both explanatory lines after reload' },
        );
      } finally {
        silentSpy.mockRestore();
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
