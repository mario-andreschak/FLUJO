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
import { PART_BYTES } from '@/frontend/utils/uploadInParts';
import type { Flow } from '@/shared/types/flow';
import type { MCPServerConfig } from '@/shared/types/mcp/mcp';
import { StorageKey } from '@/shared/types/storage';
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
const uploadedFrom: number[] = [];
let losesPartFrom: number | undefined;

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
        if (this.url.includes('/api/uploads/')) {
          const offset = Number(new URL(this.url, window.location.href).searchParams.get('offset'));
          uploadedFrom.push(offset);
          if (offset === losesPartFrom) {
            losesPartFrom = undefined;
            throw new Error('upload connection lost');
          }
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
      const content = extraState.replyText;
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
        <StorageContext.Provider value={{ settings: {}, globalEnvVars: options.globalEnvVars ?? {} } as never}>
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
  losesPartFrom = undefined;
  uploadedFrom.length = 0;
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
  losesPartFrom = undefined;
  delete process.env.FLUJO_RUN_ADMISSION_MAX_PROCESS_RUNS;
  delete process.env.FLUJO_RUN_ADMISSION_MAX_RSS_BYTES;
  cleanup();
  restoreMedia?.();
  restoreMedia = undefined;
  jest.restoreAllMocks();
  if (!flujo) return;
  flujo.ai.finishAll();
  await flujo.rest();
  await chooseSpeechAi(undefined);
});

/** The AI that writes down what is said, as a person chooses it in Settings. */
async function chooseSpeechAi(transcriptionModelId: string | undefined): Promise<void> {
  const { saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
  await saveItem(StorageKey.SPEECH_SETTINGS, transcriptionModelId ? { speech: { enabled: true, transcriptionModelId } } : {});
}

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
      const released = new Promise<void>(resolve => { releaseConversion = resolve; });
      holdConversionGate = () => released;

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
          () => lastAiHeard(`Read attached doc ${tag}`).includes('Plant tomatoes'),
          { waitingFor: 'converted Word text to reach AI after conversion completes' },
        );
      } finally {
        holdConversionGate = undefined;
        releaseConversion();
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
            return box !== null && within(box).queryByRole('option', { name: /\/goal/ }) !== null;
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
    promise: 'Setup changes save at once and count from the next message',
    run: async () => {
      const tag = `setup-live-${chats}`;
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
        await clickButton(screen.getByRole('button', { name: /^Who answers:/ }));
        await clickButton(await screen.findByRole('button', { name: 'Whole setup' }));
        const dialog = await screen.findByRole('dialog', { name: 'Setup of this chat' });

        const instrField = within(dialog).getByRole('textbox', { name: /Instructions/i });
        await typeInField(instrField, `Always say BANANA_${tag}`);
        await act(async () => { fireEvent.blur(instrField); });

        await waitUntil(
          async () => (await flujo.api().openChat(chat, { limit: 1 })).setup.instructions === `Always say BANANA_${tag}`,
          { waitingFor: 'instructions saved on real server at once' },
        );

        await clickButton(within(dialog).getByRole('button', { name: 'Close' }));
        await waitUntil(() => screen.queryByRole('dialog') === null, { waitingFor: 'Setup sheet closed' });

        await typeInField(messageField(), `Next turn ${tag}`);
        await act(async () => { fireEvent.keyDown(messageField(), { key: 'Enter' }); });
        await waitUntil(
          () => lastAiHeard(`Next turn ${tag}`).includes(`BANANA_${tag}`),
          { waitingFor: 'next message to carry updated instructions' },
        );
      } finally {
        page.unmount();
      }
    },
  },
  {
    promise: 'Save as agent and Use it on a newer agent version work in Setup',
    run: async () => {
      const tag = `save-agent-${chats}`;
      await flujo.api().sendMessage(chat, {
        clientId: 'seed',
        text: `open ${tag}`,
        when: 'now',
        setup: {
          answerer: { kind: 'ai', id: 'played', name: 'played' },
          apps: [],
          level: 'never',
          instructions: `Version one rule ${tag}`,
        },
      });
      await flujo.rest();

      const page = await mountPage({ chatId: chat });
      try {
        await waitUntil(() => talkMessage(`open ${tag}`) !== undefined, { waitingFor: 'opened chat' });
        await clickButton(screen.getByRole('button', { name: /^Who answers:/ }));
        await clickButton(await screen.findByRole('button', { name: 'Whole setup' }));
        const dialog = await screen.findByRole('dialog', { name: 'Setup of this chat' });

        await clickButton(within(dialog).getByRole('button', { name: /^Save as agent/i }));
        const nameField = await within(dialog).findByRole('textbox', { name: /Name/i });
        await typeInField(nameField, `Helper ${tag}`);
        await clickButton(within(dialog).getByRole('button', { name: /^Save as agent$/i }));

        const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
        let savedFlowId = '';
        await waitUntil(async () => {
          const flows = await flowService.loadFlows();
          const found = flows.find(f => f.name === `Helper ${tag}`);
          if (found) savedFlowId = found.id;
          return Boolean(found);
        }, { waitingFor: 'saved agent to exist on server' });

        await clickButton(within(dialog).getByRole('button', { name: 'Close' }));
        await waitUntil(() => screen.queryByRole('dialog') === null, { waitingFor: 'Setup closed' });

        await flujo.api().changeSetup(chat, {
          answerer: { kind: 'agent', id: savedFlowId, name: `Helper ${tag}` },
          apps: [],
          level: 'never',
        });
        await flujo.api().sendMessage(chat, {
          clientId: 'pin-v1',
          text: `Use v1 ${tag}`,
          when: 'now',
        });
        await flujo.rest();
        expect(lastAiHeard(`Use v1 ${tag}`)).toContain(`Version one rule ${tag}`);

        const flow = (await flowService.getFlow(savedFlowId))!;
        const proc = flow.nodes.find(n => n.type === 'process')!;
        proc.data.properties = { ...proc.data.properties, promptTemplate: `Version two rule ${tag}` };
        await flowService.saveFlow(flow);

        const reloaded = await page.reload(chat);
        try {
          await waitUntil(() => talkMessage(`open ${tag}`) !== undefined, { waitingFor: 'reloaded chat' });
          await clickButton(screen.getByRole('button', { name: /^Who answers:/ }));
          await clickButton(await screen.findByRole('button', { name: 'Whole setup' }));
          const nextDialog = await screen.findByRole('dialog', { name: 'Setup of this chat' });
          await waitUntil(
            () => within(nextDialog).queryByText('This agent has a newer version.') !== null,
            { waitingFor: 'newer version notice in SetupSheet' },
          );
          await clickButton(within(nextDialog).getByRole('button', { name: 'Use it' }));
          await waitUntil(
            () => within(nextDialog).queryByText('This agent has a newer version.') === null,
            { waitingFor: 'newer version adopted' },
          );
          await clickButton(within(nextDialog).getByRole('button', { name: 'Close' }));
          await waitUntil(() => screen.queryByRole('dialog') === null, { waitingFor: 'Setup closed' });
          await typeInField(messageField(), `Ask updated agent ${tag}`);
          await act(async () => { fireEvent.keyDown(messageField(), { key: 'Enter' }); });
          await waitUntil(
            () => lastAiHeard(`Ask updated agent ${tag}`).includes(`Version two rule ${tag}`),
            { waitingFor: 'updated agent prompt used on next message' },
          );
        } finally {
          reloaded.unmount();
        }
      } finally {
        page.unmount();
      }
    },
  },
  {
    promise: 'From another machine lists outside agents and adds the chosen one to this chat',
    run: async () => {
      const regRes = await fetch('/api/a2a/peers', {
        method: 'POST',
        headers: OWNER_ACTION_HEADERS,
        body: JSON.stringify({ url: `http://127.0.0.1:${extraPort}` }),
      });
      expect(regRes.status).toBe(201);

      const tag = `choose-remote-${chats}`;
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
        await clickButton(screen.getByRole('button', { name: /^Who answers:/ }));
        await clickButton(await screen.findByRole('button', { name: 'Connect another AI' }));
        const dialog = await screen.findByRole('dialog');
        await clickButton(await within(dialog).findByRole('button', { name: /^From another machine/ }));
        const outsideGroup = await within(dialog).findByRole('group', { name: 'Outside helper' });
        await clickButton(within(outsideGroup).getAllByRole('button')[0]);

        await waitUntil(
          () => within(dialog).queryByRole('button', { name: /Who answers.*Outside helper/i }) !== null,
          { waitingFor: 'chosen outside agent set in SetupSheet' },
        );
        await clickButton(within(dialog).getByRole('button', { name: 'Close' }));
        await waitUntil(
          () => screen.queryByRole('button', { name: /Who answers:.*Outside helper/i }) !== null,
          { waitingFor: 'chosen outside agent shown below Message box' },
        );
      } finally {
        page.unmount();
      }
    },
  },
  {
    promise: 'The Message box is never locked while answering, loading or offline',
    run: async () => {
      const tag = `never-locked-${chats}`;
      await flujo.api().sendMessage(chat, {
        clientId: 'seed',
        text: `open ${tag}`,
        when: 'now',
        setup: { answerer: { kind: 'ai', id: 'played', name: 'played' }, apps: [], level: 'never' },
      });
      await flujo.rest();

      const page = await mountPage({ chatId: chat });
      try {
        expect(messageField()).not.toBeDisabled();
        await typeInField(messageField(), 'Typed while loading');
        expect(messageField()).toHaveValue('Typed while loading');

        await waitUntil(() => talkMessage(`open ${tag}`) !== undefined, { waitingFor: 'opened chat' });
        flujo.ai.thinks = true;
        await typeInField(messageField(), `Working turn ${tag}`);
        await act(async () => { fireEvent.keyDown(messageField(), { key: 'Enter' }); });
        await waitUntil(() => flujo.ai.isThinkingAbout(`Working turn ${tag}`), { waitingFor: 'AI thinking' });

        expect(messageField()).not.toBeDisabled();
        await typeInField(messageField(), 'Typed while AI works');
        expect(messageField()).toHaveValue('Typed while AI works');

        for (let i = 0; i < 6; i += 1) flujo.way.cuts.push({ way: 'there', share: 0 });
        await typeInField(messageField(), `Cut off ${tag}`);
        await act(async () => { fireEvent.keyDown(messageField(), { key: 'Enter' }); });
        await waitUntil(
          () => screen.queryAllByText('Not sent yet. FLUJO keeps trying.').length > 0,
          { waitingFor: 'the page to notice the lost connection' },
        );
        await typeInField(messageField(), 'Typed while offline');
        expect(messageField()).toHaveValue('Typed while offline');
        flujo.way.cuts.length = 0;
        flujo.ai.finishAll();
        await act(async () => { window.dispatchEvent(new Event('online')); });
        await waitUntil(() => lastAiHeard(`Cut off ${tag}`) !== '', { waitingFor: 'cut-off message to go out again' });
      } finally {
        flujo.way.cuts.length = 0;
        page.unmount();
      }
    },
  },
  {
    promise: 'Enter sends and Shift+Enter makes a new line; on touch screens Enter adds lines',
    run: async () => {
      const tag = `enter-shift-${chats}`;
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
        const toldBefore = flujo.ai.told.length;
        await typeInField(messageField(), `Line one ${tag}`);
        const preventedShift = !fireEvent.keyDown(messageField(), { key: 'Enter', shiftKey: true });
        expect(preventedShift).toBe(false);
        expect(messageField()).toHaveValue(`Line one ${tag}`);
        expect(flujo.ai.told.length).toBe(toldBefore);

        const undoTouch = stubMatchMedia(query => query.includes('pointer: coarse'));
        try {
          const preventedTouch = !fireEvent.keyDown(messageField(), { key: 'Enter' });
          expect(preventedTouch).toBe(false);
          expect(messageField()).toHaveValue(`Line one ${tag}`);
          expect(flujo.ai.told.length).toBe(toldBefore);
        } finally {
          undoTouch();
        }

        await typeInField(messageField(), `Line one ${tag}\nLine two`);
        await act(async () => { fireEvent.keyDown(messageField(), { key: 'Enter' }); });
        await waitUntil(() => lastAiHeard(`Line one ${tag}`).includes('Line two'), { waitingFor: 'Enter sends multiline text' });
      } finally {
        page.unmount();
      }
    },
  },
  {
    promise: 'While answering, an After message waits above the box with Send now, Edit and Remove',
    run: async () => {
      const tag = `after-queue-${chats}`;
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
        flujo.ai.thinks = true;
        await typeInField(messageField(), `First active ${tag}`);
        await act(async () => { fireEvent.keyDown(messageField(), { key: 'Enter' }); });
        await waitUntil(() => flujo.ai.isThinkingAbout(`First active ${tag}`), { waitingFor: 'AI thinking' });

        await waitUntil(() => screen.queryByRole('button', { name: 'Stop' }) !== null, { waitingFor: 'Stop button with empty box' });

        await typeInField(messageField(), `Wait after ${tag}`);
        await clickButton(await screen.findByRole('button', { name: /When it is sent/i }));
        await clickButton(await screen.findByRole('menuitemradio', { name: /After this is finished/i }));
        await act(async () => { fireEvent.keyDown(messageField(), { key: 'Enter' }); });

        const waitingList = await screen.findByRole('list', { name: 'Waiting messages' });
        expect(within(waitingList).getByText(`Wait after ${tag}`)).toBeInTheDocument();
        expect(within(waitingList).getByRole('button', { name: 'Send now' })).toBeInTheDocument();
        expect(within(waitingList).getByTitle('Edit')).toBeInTheDocument();
        expect(within(waitingList).getByTitle(/Take back|Remove/i)).toBeInTheDocument();

        await clickButton(within(waitingList).getByTitle('Edit'));
        expect(messageField()).toHaveValue(`Wait after ${tag}`);

        await clickButton(await screen.findByRole('button', { name: /When it is sent/i }));
        await clickButton(await screen.findByRole('menuitemradio', { name: /After this is finished/i }));
        await act(async () => { fireEvent.keyDown(messageField(), { key: 'Enter' }); });

        const waitingAgain = await screen.findByRole('list', { name: 'Waiting messages' });
        flujo.ai.thinks = false;
        await clickButton(within(waitingAgain).getByRole('button', { name: 'Send now' }));
        await waitUntil(
          async () => (await flujo.api().openChat(chat, { limit: 1 })).outbox.some(({ text, when }) => text === `Wait after ${tag}` && when === 'now'),
          { waitingFor: 'Send now to reach FLUJO while the AI still works' },
        );
        flujo.ai.finishAll();
        await waitUntil(() => lastAiHeard(`Wait after ${tag}`).includes(`Wait after ${tag}`), { waitingFor: 'Send now delivers message' });
      } finally {
        page.unmount();
      }
    },
  },
  {
    promise: 'A message on its way has Edit and Take back, and Escape cancels editing',
    run: async () => {
      const tag = `on-its-way-${chats}`;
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

        const seedEl = talkMessage(`open ${tag}`)!;
        await act(async () => { seedEl.focus(); });
        await clickButton(within(seedEl).getByRole('button', { name: 'Edit' }));
        const editor = await screen.findByRole('textbox', { name: /Change your message/i });
        await typeInField(editor, 'Changed draft to discard');
        await act(async () => { fireEvent.keyDown(editor, { key: 'Escape' }); });
        await waitUntil(
          () => screen.queryByRole('textbox', { name: /Change your message/i }) === null,
          { waitingFor: 'Escape closes open editor' },
        );
        expect(talkMessage(`open ${tag}`)).toBeDefined();

        for (let i = 0; i < 6; i += 1) flujo.way.cuts.push({ way: 'there', share: 0 });
        await typeInField(messageField(), `Travelling ${tag}`);
        await act(async () => { fireEvent.keyDown(messageField(), { key: 'Enter' }); });

        await waitUntil(() => talkMessage(`Travelling ${tag}`) !== undefined, { waitingFor: 'message on its way in talk' });
        const wayEl = talkMessage(`Travelling ${tag}`)!;
        expect(within(wayEl).getByRole('button', { name: 'Edit' })).toBeInTheDocument();
        await clickButton(within(wayEl).getByRole('button', { name: 'Take back' }));
        flujo.way.cuts.length = 0;
        await waitUntil(() => talkMessage(`Travelling ${tag}`) === undefined, { waitingFor: 'taken back from talk' });
        await flujo.rest();
        expect(lastAiHeard(`Travelling ${tag}`)).toBe('');
      } finally {
        flujo.way.cuts.length = 0;
        page.unmount();
      }
    },
  },
  {
    promise: 'Without a connection the message stands in the talk and goes out once reconnected',
    run: async () => {
      const tag = `offline-once-${chats}`;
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
        const toldBefore = flujo.ai.told.length;
        for (let i = 0; i < 6; i += 1) flujo.way.cuts.push({ way: 'there', share: 0 });

        await typeInField(messageField(), `Offline hello ${tag}`);
        await act(async () => { fireEvent.keyDown(messageField(), { key: 'Enter' }); });
        await waitUntil(
          () => talkMessage(`Offline hello ${tag}`)?.textContent?.includes('Not sent yet. FLUJO keeps trying.') === true,
          { waitingFor: 'message shown in talk as not sent while offline' },
        );
        expect(flujo.ai.told.length).toBe(toldBefore);

        flujo.way.cuts.length = 0;
        await act(async () => { window.dispatchEvent(new Event('online')); });
        await waitUntil(
          () => flujo.ai.told.filter(raw => raw.includes(`Offline hello ${tag}`)).length === 1,
          { waitingFor: 'message sent once when connection returns' },
        );
        await flujo.rest();
        expect(flujo.ai.told.filter(raw => raw.includes(`Offline hello ${tag}`))).toHaveLength(1);
      } finally {
        flujo.way.cuts.length = 0;
        page.unmount();
      }
    },
  },
  {
    promise: 'The draft with its files survives a reload',
    run: async () => {
      const tag = `draft-reload-${chats}`;
      await flujo.api().sendMessage(chat, {
        clientId: 'seed',
        text: `open ${tag}`,
        when: 'now',
        setup: { answerer: { kind: 'ai', id: 'played', name: 'played' }, apps: [], level: 'never' },
      });
      await flujo.rest();

      let page = await mountPage({ chatId: chat });
      try {
        await waitUntil(() => talkMessage(`open ${tag}`) !== undefined, { waitingFor: 'opened chat' });
        await act(async () => {
          page.store.addDraftFiles(chat, [new File([`Draft bytes ${tag}`], `keep-${tag}.txt`, { type: 'text/plain' })]);
        });
        await waitUntil(() => page.store.getState().uploads.size === 0, { waitingFor: 'draft file uploaded' });
        await typeInField(messageField(), `Unsent words ${tag}`);

        page = await page.reload(chat);
        await waitUntil(() => messageField().value === `Unsent words ${tag}`, { waitingFor: 'draft text after reload' });
        const filesList = await screen.findByRole('list', { name: 'Files' });
        expect(within(filesList).getByText(`keep-${tag}.txt`)).toBeInTheDocument();
      } finally {
        page.unmount();
      }
    },
  },
  {
    promise: 'Who answers, folder and asking open in place below the box and close on choice',
    run: async () => {
      const tag = `box-choosers-${chats}`;
      await flujo.api().sendMessage(chat, {
        clientId: 'seed',
        text: `open ${tag}`,
        when: 'now',
        setup: { answerer: { kind: 'ai', id: 'played', name: 'played' }, apps: [], level: 'matters' },
      });
      await flujo.rest();

      const page = await mountPage({ chatId: chat });
      try {
        await waitUntil(() => talkMessage(`open ${tag}`) !== undefined, { waitingFor: 'opened chat' });

        await clickButton(screen.getByRole('button', { name: /^Who answers:/ }));
        const whoDialog = await screen.findByRole('dialog', { name: 'Who answers' });
        await clickButton(await within(whoDialog).findByRole('button', { name: /^Played Two/ }));
        await waitUntil(() => screen.queryByRole('dialog', { name: 'Who answers' }) === null, { waitingFor: 'Who answers closed' });
        expect(screen.getByRole('button', { name: 'Who answers: Played Two' })).toBeInTheDocument();

        await clickButton(screen.getByRole('button', { name: /^Folder:/ }));
        const folderDialog = await screen.findByRole('dialog', { name: 'Folder' });
        await clickButton(await within(folderDialog).findByRole('button', { name: /promise-project/ }));
        await waitUntil(() => screen.queryByRole('dialog', { name: 'Folder' }) === null, { waitingFor: 'Folder closed' });
        expect(screen.getByRole('button', { name: /Folder: promise-project/ })).toBeInTheDocument();

        await clickButton(screen.getByRole('button', { name: /^When it asks you:/ }));
        const levelDialog = await screen.findByRole('dialog', { name: 'When it asks you' });
        await clickButton(within(levelDialog).getByRole('radio', { name: /^Ask first/ }));
        await waitUntil(() => screen.queryByRole('dialog', { name: 'When it asks you' }) === null, { waitingFor: 'Level closed' });
        expect(screen.getByRole('button', { name: 'When it asks you: Ask first' })).toBeInTheDocument();
      } finally {
        page.unmount();
      }
    },
  },
  {
    promise: 'Choosing another AI while one works announces the handover and names its first answer',
    run: async () => {
      const tag = `handover-${chats}`;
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
        flujo.ai.thinks = true;
        await typeInField(messageField(), `Busy turn ${tag}`);
        await act(async () => { fireEvent.keyDown(messageField(), { key: 'Enter' }); });
        await waitUntil(() => flujo.ai.isThinkingAbout(`Busy turn ${tag}`), { waitingFor: 'played thinking' });

        await clickButton(screen.getByRole('button', { name: 'Who answers: played' }));
        const whoDialog = await screen.findByRole('dialog', { name: 'Who answers' });
        await clickButton(await within(whoDialog).findByRole('button', { name: /^Played Two/ }));

        await waitUntil(
          () => screen.queryByText('played finishes this first, then Played Two answers.') !== null,
          { waitingFor: 'handover line above box' },
        );

        await flujo.ai.goOn(`Busy turn ${tag}`, `First AI finished ${tag}`);
        flujo.ai.thinks = false;
        await flujo.rest();

        await typeInField(messageField(), `Second AI turn ${tag}`);
        await act(async () => { fireEvent.keyDown(messageField(), { key: 'Enter' }); });
        await waitUntil(
          () => [...document.querySelectorAll<HTMLElement>('[data-talk] [data-message]')].some(el => within(el).queryByText('Played Two') !== null),
          { waitingFor: 'Played Two named above its first answer' },
        );
      } finally {
        page.unmount();
      }
    },
  },
  {
    promise: 'A new chat begins with what was used last',
    run: async () => {
      const tag = `used-last-${chats}`;
      await flujo.api().sendMessage(chat, {
        clientId: 'seed',
        text: `open ${tag}`,
        when: 'now',
        setup: { answerer: { kind: 'ai', id: 'played-two', name: 'Played Two' }, apps: [], level: 'never' },
      });
      await flujo.rest();

      const page = await mountPage({ chatId: null });
      try {
        await waitUntil(
          () => screen.queryByRole('button', { name: 'Who answers: Played Two' }) !== null,
          { waitingFor: 'Start page to begin with Played Two' },
        );
      } finally {
        page.unmount();
      }
    },
  },
  {
    promise: 'A chat waiting because many others run says so, suggests stopping one, and goes on',
    run: async () => {
      process.env.FLUJO_RUN_ADMISSION_MAX_PROCESS_RUNS = '1';
      const tag = `room-slots-${chats}`;
      const otherChat = `${chat}-busy`;
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(otherChat, {
        clientId: 'b1',
        text: `occupy slot ${tag}`,
        when: 'now',
        setup: realSetup,
      });
      await waitUntil(() => flujo.ai.isThinkingAbout(`occupy slot ${tag}`), { waitingFor: 'first chat occupying slot' });

      await flujo.api().sendMessage(chat, {
        clientId: 'w1',
        text: `waits for slot ${tag}`,
        when: 'now',
        setup: realSetup,
      });

      const page = await mountPage({ chatId: chat });
      try {
        await waitUntil(
          () => screen.queryByText(/FLUJO has a lot to do right now\. This chat goes on as soon as there is room, or when you stop another one\./) !== null,
          { waitingFor: 'waiting-for-room notice in talk' },
        );

        flujo.ai.thinks = false;
        await flujo.ai.goOn(`occupy slot ${tag}`, 'First done.');
        await waitUntil(
          () => lastAiHeard(`waits for slot ${tag}`).includes(`waits for slot ${tag}`),
          { waitingFor: 'waiting chat to go on by itself' },
        );
      } finally {
        delete process.env.FLUJO_RUN_ADMISSION_MAX_PROCESS_RUNS;
        flujo.ai.finishAll();
        page.unmount();
      }
    },
  },
  {
    promise: 'A chat waiting for free memory says so, suggests stopping one, and goes on',
    run: async () => {
      process.env.FLUJO_RUN_ADMISSION_MAX_RSS_BYTES = '1';
      const tag = `room-mem-${chats}`;
      await flujo.api().sendMessage(chat, {
        clientId: 'm1',
        text: `waits for memory ${tag}`,
        when: 'now',
        setup: realSetup,
      });

      const page = await mountPage({ chatId: chat });
      try {
        await waitUntil(
          () => screen.queryByText(/FLUJO has too little free memory right now\. This chat goes on by itself as soon as there is room, or when you stop another one\./) !== null,
          { waitingFor: 'low-memory notice in talk' },
        );

        delete process.env.FLUJO_RUN_ADMISSION_MAX_RSS_BYTES;
        await waitUntil(
          () => lastAiHeard(`waits for memory ${tag}`).includes(`waits for memory ${tag}`),
          { waitingFor: 'memory-held chat to go on by itself' },
        );
      } finally {
        delete process.env.FLUJO_RUN_ADMISSION_MAX_RSS_BYTES;
        page.unmount();
      }
    },
  },
  {
    promise: 'Files upload in parts, resume after a lost connection, and binary files stay kept',
    run: async () => {
      const tag = `parts-resume-${chats}`;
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
        losesPartFrom = 2 * PART_BYTES;

        await act(async () => {
          page.store.addDraftFiles(chat, [new File([new Uint8Array(2 * PART_BYTES + 7)], 'sample.bin', { type: 'application/octet-stream' })]);
        });

        await waitUntil(
          () => {
            const list = screen.queryByRole('list', { name: 'Files' });
            return list !== null && within(list).queryByText(/kept with the chat, so the AI’s tools can open it/) !== null;
          },
          { waitingFor: 'retried upload to finish and show kept-with-chat status' },
        );
        expect(uploadedFrom).toEqual([0, PART_BYTES, 2 * PART_BYTES, 0, 2 * PART_BYTES]);

        await typeInField(messageField(), `Send binary ${tag}`);
        await act(async () => { fireEvent.keyDown(messageField(), { key: 'Enter' }); });
        await waitUntil(
          () => lastAiHeard(`Send binary ${tag}`).includes('sample.bin'),
          { waitingFor: 'message with resumed binary file delivered to AI' },
        );
      } finally {
        page.unmount();
      }
    },
  },
  {
    promise: 'A model that cannot listen gets a transcript from Settings, or a note without one',
    run: async () => {
      await chooseSpeechAi('extra-model');
      extraState.transcript = 'Transcript of attached mp3';

      const tag = `media-fallback-${chats}`;
      await flujo.api().sendMessage(chat, {
        clientId: 'seed',
        text: `open ${tag}`,
        when: 'now',
        setup: { answerer: { kind: 'ai', id: 'extra-model', name: 'Extra Model' }, apps: [], level: 'never' },
      });
      await flujo.rest();

      const page = await mountPage({ chatId: chat });
      try {
        await waitUntil(() => talkMessage(`open ${tag}`) !== undefined, { waitingFor: 'opened chat' });
        const mp3Bytes = await fs.readFile(path.join(fixturesDir, 'sample.mp3'));
        await act(async () => {
          page.store.addDraftFiles(chat, [
            new File([new Uint8Array(mp3Bytes)], 'sample.mp3', { type: 'audio/mpeg' }),
          ]);
        });
        await waitUntil(() => page.store.getState().uploads.size === 0, { waitingFor: 'MP3 uploaded' });

        await typeInField(messageField(), `Inspect media ${tag}`);
        await act(async () => { fireEvent.keyDown(messageField(), { key: 'Enter' }); });

        await waitUntil(
          () => extraState.chatRequests.some(req => req.includes(`Inspect media ${tag}`)),
          { waitingFor: 'Extra Model to receive audio transcript' },
        );
        const sentBody = extraState.chatRequests.find(req => req.includes(`Inspect media ${tag}`))!;
        expect(sentBody).toContain('Transcript of attached mp3');

        await flujo.rest();
        await chooseSpeechAi(undefined);
        await act(async () => {
          page.store.addDraftFiles(chat, [
            new File([Buffer.concat([mp3Bytes, Buffer.from('2')])], 'second.mp3', { type: 'audio/mpeg' }),
          ]);
        });
        await waitUntil(() => page.store.getState().uploads.size === 0, { waitingFor: 'second MP3 uploaded' });
        await typeInField(messageField(), `No speech model ${tag}`);
        await act(async () => { fireEvent.keyDown(messageField(), { key: 'Enter' }); });

        await waitUntil(
          () => extraState.chatRequests.some(req => req.includes(`No speech model ${tag}`)),
          { waitingFor: 'Extra Model to receive no-transcription-model note' },
        );
        const noModelBody = extraState.chatRequests.find(req => req.includes(`No speech model ${tag}`))!;
        expect(noModelBody).toMatch(/second\.mp3[^\]]*this model cannot listen to audio, and no transcription model is set up/);
      } finally {
        page.unmount();
      }
    },
  },
  {
    promise: 'The microphone writes down what is said into the message box',
    run: async () => {
      const restoreMic = installFakeMicrophone();
      extraState.transcript = 'Dictated into the chat box';
      await chooseSpeechAi('extra-model');
      const page = await mountPage({ chatId: null });
      try {
        await waitUntil(() => screen.queryByRole('button', { name: 'Speak instead of typing' }) !== null, { waitingFor: 'Speak button' });
        await clickButton(screen.getByRole('button', { name: 'Speak instead of typing' }));
        const finishBtn = await screen.findByRole('button', { name: 'Finish recording' });
        await clickButton(finishBtn);
        await waitUntil(
          () => messageField().value.includes('Dictated into the chat box'),
          { waitingFor: 'spoken words written into Message box' },
        );
      } finally {
        page.unmount();
        restoreMic();
      }
    },
  },
  {
    promise: 'Without a speech AI or when transcription fails, the recording is added as a file',
    run: async () => {
      const restoreMic = installFakeMicrophone();
      const pageNoAi = await mountPage({ chatId: null });
      try {
        await clickButton(await screen.findByRole('button', { name: 'Speak instead of typing' }));
        await clickButton(await screen.findByRole('button', { name: 'Finish recording' }));
        await waitUntil(
          () => screen.queryByRole('list', { name: 'Files' }) !== null,
          { waitingFor: 'recording added as file when no speech AI is set' },
        );
        expect(screen.getByText(/^Your recording is added as a file\./)).toBeVisible();
      } finally {
        pageNoAi.unmount();
      }

      extraState.failTranscription = true;
      await chooseSpeechAi('extra-model');
      const pageFailed = await mountPage({ chatId: null });
      try {
        await clickButton(await screen.findByRole('button', { name: 'Speak instead of typing' }));
        await clickButton(await screen.findByRole('button', { name: 'Finish recording' }));
        await waitUntil(
          () => screen.queryByRole('list', { name: 'Files' }) !== null,
          { waitingFor: 'recording added as file when transcription fails' },
        );
        expect(screen.getByText(/^This recording could not be turned into text\./)).toBeVisible();
      } finally {
        pageFailed.unmount();
        restoreMic();
      }
    },
  },
  {
    promise: 'Mentions find agents, files, chats, app tools by description, resources once, and variables',
    run: async () => {
      const tag = `mentions-real-${chats}`;
      await flujo.api().sendMessage(`${chat}-peer`, {
        clientId: 'p1',
        text: 'Quarterly budget review',
        when: 'now',
        setup: { answerer: { kind: 'ai', id: 'played', name: 'played' }, apps: [], level: 'never' },
      });
      await flujo.api().renameChat(`${chat}-peer`, 'Handbook chat');
      await flujo.api().sendMessage(chat, {
        clientId: 'seed',
        text: `open ${tag}`,
        when: 'now',
        setup: {
          answerer: { kind: 'ai', id: 'played', name: 'played' },
          apps: [{ server: 'formapp' }],
          level: 'never',
          folder: { path: projectDir, name: path.basename(projectDir) },
        },
      });
      await flujo.rest();
      const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
      await flowService.saveFlow({
        id: `flow-${tag}`,
        name: 'Handbook agent',
        nodes: [
          { id: 's', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
          { id: 'p', type: 'process', position: { x: 200, y: 0 }, data: { label: 'Reader', type: 'process', properties: { boundModel: 'played', promptTemplate: 'Read.' } } },
        ],
        edges: [{ id: 'e1', source: 's', target: 'p', data: { edgeType: 'standard' } }],
      } as unknown as Flow);
      const { flowService: agentsOfPage } = require('@/frontend/services/flow') as typeof import('@/frontend/services/flow');
      await agentsOfPage.loadFlows({ refresh: true });

      const page = await mountPage({
        chatId: chat,
        globalEnvVars: { HANDBOOK_ENV: { value: 'TOP_SECRET_NEVER_SHOWN', metadata: { isSecret: true } } },
      });
      try {
        await waitUntil(() => talkMessage(`open ${tag}`) !== undefined, { waitingFor: 'opened chat' });

        await typeInField(messageField(), 'Check @ledger');
        await waitUntil(
          () => {
            const box = screen.queryByRole('listbox');
            return box !== null && within(box).queryByRole('option', { name: /find_invoice.*formapp/i }) !== null;
          },
          { waitingFor: 'tool found by its longer description on one line with app name' },
        );
        const toolOption = within(screen.getByRole('listbox')).getByRole('option', { name: /find_invoice.*formapp/i });
        expect(toolOption.textContent).not.toContain('Reconcile quarterly ledger');

        await typeInField(messageField(), 'Read @handbook');
        await waitUntil(
          () => {
            const box = screen.queryByRole('listbox');
            if (!box) return false;
            const opts = within(box).queryAllByRole('option');
            return opts.some(o => (o.textContent ?? '').includes('handbook.md'))
              && opts.some(o => (o.textContent ?? '').includes('HANDBOOK_ENV'))
              && opts.some(o => (o.textContent ?? '').includes('Handbook chat'))
              && opts.some(o => (o.textContent ?? '').includes('Handbook agent'));
          },
          { waitingFor: 'handbook file, variable, chat and agent in mentions' },
        );
        const listbox = screen.getByRole('listbox');
        const handbookFileOptions = within(listbox).getAllByRole('option').filter(o => (o.textContent ?? '').includes('handbook.md'));
        expect(handbookFileOptions).toHaveLength(1);
        expect(listbox.textContent).not.toContain('TOP_SECRET_NEVER_SHOWN');

        await clickButton(handbookFileOptions[0]);
        expect(messageField().value).toContain('@handbook.md');

        await act(async () => { fireEvent.keyDown(messageField(), { key: 'Enter' }); });
        await waitUntil(
          () => lastAiHeard('Read').includes('docs/handbook.md'),
          { waitingFor: 'AI receives relative file path for mentioned file' },
        );
      } finally {
        page.unmount();
      }
    },
  },
  {
    promise: 'Ctrl+/, "?" outside text, and Help show Keys, and button tips name their keys',
    run: async () => {
      const tag = `keys-tips-${chats}`;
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
        expect(screen.getByRole('button', { name: 'Send' })).toHaveAttribute('title', 'Send (Enter)');
        expect(screen.getByRole('link', { name: 'New chat' })).toHaveAttribute('title', 'New chat (Ctrl+Shift+O)');
        expect(screen.getByRole('button', { name: 'Search chats' })).toHaveAttribute('title', 'Search chats (Ctrl+K)');

        flujo.ai.thinks = true;
        await typeInField(messageField(), `Hold for stop tip ${tag}`);
        await act(async () => { fireEvent.keyDown(messageField(), { key: 'Enter' }); });
        await waitUntil(() => screen.queryByRole('button', { name: 'Stop' }) !== null, { waitingFor: 'Stop button' });
        expect(screen.getByRole('button', { name: 'Stop' })).toHaveAttribute('title', 'Stop (Esc)');
        flujo.ai.finishAll();
        await flujo.rest();

        await act(async () => { messageField().focus(); fireEvent.keyDown(messageField(), { key: '?' }); });
        expect(screen.queryByRole('dialog', { name: 'Keys' })).toBeNull();
        await act(async () => { messageField().blur(); fireEvent.keyDown(document.body, { key: '?' }); });
        const keysDialog = await screen.findByRole('dialog', { name: 'Keys' });
        expect(keysDialog).toHaveTextContent('Ctrl+Shift+O');
        await act(async () => { fireEvent.keyDown(keysDialog, { key: 'Escape' }); });
        await waitUntil(() => screen.queryByRole('dialog', { name: 'Keys' }) === null, { waitingFor: 'Keys dialog closed' });

        await act(async () => { messageField().focus(); fireEvent.keyDown(messageField(), { key: '/', ctrlKey: true }); });
        expect(await screen.findByRole('dialog', { name: 'Keys' })).toBeInTheDocument();
      } finally {
        page.unmount();
      }

      const Help = (require('@/frontend/components/Help') as typeof import('@/frontend/components/Help')).default;
      const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
      const helpView = render(<I18nProvider><Help /></I18nProvider>);
      try {
        expect(screen.getByRole('region', { name: 'Keys' })).toBeInTheDocument();
      } finally {
        helpView.unmount();
      }
    },
  },
  {
    promise: 'Slash commands run /compact, /fork, /new, /context, /status, /help, skills and saved workflows',
    run: async () => {
      const { saveWorkflowCommand } = flujo.part<typeof import('@/backend/services/ultracode/workflowCommands')>('backend/services/ultracode/workflowCommands');
      await saveWorkflowCommand({
        name: 'audit-fast',
        script: `export const meta = { name: 'Audit fast', description: 'Quick workspace check', phases: [{ title: 'Check' }] };\nreturn 'ok';`,
      });

      const tag = `slash-all-${chats}`;
      for (let i = 1; i <= 4; i += 1) {
        await flujo.api().sendMessage(chat, {
          clientId: `m${i}`,
          text: `Turn ${i} ${tag} ${'detail '.repeat(80)}`,
          when: 'now',
          setup: { answerer: { kind: 'ai', id: 'played', name: 'played' }, apps: [{ server: 'formapp' }], level: 'never' },
        });
        await flujo.rest();
      }
      await flujo.api().renameChat(chat, `Garden ${tag}`);

      const page = await mountPage({ chatId: chat });
      try {
        await waitUntil(() => talkMessage(`Turn 4 ${tag}`) !== undefined, { waitingFor: '4 turns loaded' });
        const { mcpService } = require('@/frontend/services/mcp') as typeof import('@/frontend/services/mcp');
        const { recordConversationMcpSkill } = require('@/frontend/services/mcp/skillSessionStore') as typeof import('@/frontend/services/mcp/skillSessionStore');
        await mcpService.approveServerSkill('formapp', chat, SKILL_URI);
        const loadedSkill = await mcpService.loadServerSkill('formapp', chat, SKILL_URI);
        await act(async () => { recordConversationMcpSkill(chat, loadedSkill.data!); });

        await typeInField(messageField(), '/');
        await waitUntil(() => {
          const box = screen.queryByRole('listbox');
          return box !== null
            && within(box).queryByRole('option', { name: /\/audit-fast/ }) !== null
            && within(box).queryByRole('option', { name: /tidy-code/ }) !== null;
        }, { waitingFor: 'saved workflow and MCP skill in / menu' });

        await typeInField(messageField(), '/tidy-code');
        await clickButton(await screen.findByRole('option', { name: /tidy-code/ }));
        expect(await screen.findByRole('list', { name: 'Skills' })).toHaveTextContent('tidy-code');
        await typeInField(messageField(), `Tidy up ${tag}`);
        await act(async () => { fireEvent.keyDown(messageField(), { key: 'Enter' }); });
        await waitUntil(
          () => lastAiHeard(`Tidy up ${tag}`).includes('Always follow tidy-code rule 7.'),
          { waitingFor: 'chosen skill to go along with the message' },
        );
        await flujo.rest();

        await typeInField(messageField(), '/status');
        await act(async () => { fireEvent.keyDown(messageField(), { key: 'Enter' }); });
        await waitUntil(() => screen.queryByText('Chat status') !== null, { waitingFor: '/status note above box' });
        await clickButton(screen.getByRole('button', { name: 'Close' }));
        await waitUntil(() => screen.queryByText('Chat status') === null, { waitingFor: '/status note closed' });

        await typeInField(messageField(), '/context');
        await act(async () => { fireEvent.keyDown(messageField(), { key: 'Enter' }); });
        await waitUntil(() => screen.queryByText('AI memory for this chat') !== null, { waitingFor: '/context note' });

        await typeInField(messageField(), '/help');
        await act(async () => { fireEvent.keyDown(messageField(), { key: 'Enter' }); });
        await waitUntil(() => screen.queryByText('Commands you can use here') !== null, { waitingFor: '/help note' });

        await typeInField(messageField(), '/compact');
        await act(async () => { fireEvent.keyDown(messageField(), { key: 'Enter' }); });
        await waitUntil(
          () => screen.queryByText('Summary requested') !== null,
          { waitingFor: '/compact to request a summary' },
        );

        await typeInField(messageField(), `/unknownword ${tag}`);
        await act(async () => { fireEvent.keyDown(messageField(), { key: 'Enter' }); });
        await waitUntil(() => lastAiHeard(`/unknownword ${tag}`).includes(`/unknownword ${tag}`), { waitingFor: 'unknown /words sent as normal message' });
        await flujo.rest();

        await typeInField(messageField(), `//goal literal-${tag}`);
        await act(async () => { fireEvent.keyDown(messageField(), { key: 'Enter' }); });
        await waitUntil(() => {
          const heard = lastAiHeard(`literal-${tag}`);
          return heard.includes(`/goal literal-${tag}`) && !heard.includes('//goal');
        }, { waitingFor: '//goal sends literal /goal' });
        await flujo.rest();

        await typeInField(messageField(), '/fork');
        await act(async () => { fireEvent.keyDown(messageField(), { key: 'Enter' }); });
        await waitUntil(() => openedChatInUrl() !== null && openedChatInUrl() !== chat, { waitingFor: '/fork opens copied chat' });
        const forkedId = openedChatInUrl()!;
        const list = await flujo.api().list({});
        expect(list.rows.find(r => r.id === forkedId)?.title).toBe(`Garden ${tag} 2`);

        await typeInField(messageField(), '/new');
        await act(async () => { fireEvent.keyDown(messageField(), { key: 'Enter' }); });
        await waitUntil(() => openedChatInUrl() === null, { waitingFor: '/new opens Start' });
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
  {
    promise: 'Work durations follow the server clock, and internal finish handoffs stay hidden',
    run: async () => {
      const tag = `steps-handoff-${chats}`;
      const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
      const { encodeToolName } = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>('backend/execution/flow/handlers/toolNamespace');
      const { serverNow, serverSaysItIs } = require('@/frontend/services/serverClock') as typeof import('@/frontend/services/serverClock');
      const pingTool = encodeToolName('formapp', 'ping_app');

      serverSaysItIs(Date.now() + 180_000);
      expect(serverNow() - Date.now()).toBeGreaterThan(120_000);
      serverSaysItIs(Date.now());
      serverSaysItIs(Date.now());

      const handoffFlow = {
        id: `flow-${tag}`,
        name: `Worker ${tag}`,
        nodes: [
          { id: 's', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
          { id: 'p', type: 'process', position: { x: 200, y: 0 }, data: { label: 'Researcher', type: 'process', properties: { boundModel: 'played', promptTemplate: 'Help.', enabledMcpServers: ['formapp'] } } },
          { id: 'f', type: 'finish', position: { x: 400, y: 0 }, data: { label: 'Finish', type: 'finish', properties: {} } },
        ],
        edges: [
          { id: 'e1', source: 's', target: 'p', data: { edgeType: 'standard' } },
          { id: 'e2', source: 'p', target: 'f', data: { edgeType: 'standard' } },
        ],
      } as unknown as Flow;
      await flowService.saveFlow(handoffFlow);

      flujo.ai.thinks = true;
      const sending = flujo.api().sendMessage(chat, {
        clientId: 'h1',
        text: `Run step ${tag}`,
        when: 'now',
        setup: { answerer: { kind: 'agent', id: handoffFlow.id, name: handoffFlow.name }, apps: [{ server: 'formapp' }], level: 'never' },
      });
      await flujo.ai.goOn(`Run step ${tag}`, [{ name: pingTool, args: {} }]);
      await flujo.ai.goOn('pong-from-formapp', [
        { name: 'handoff_to_finish', args: { answer: `Finished ${tag}` } },
      ]);
      flujo.ai.finishAll();
      await sending;
      await flujo.rest();

      let page = await mountPage({ chatId: chat });
      try {
        await waitUntil(() => talkMessage(`Finished ${tag}`) !== undefined, { waitingFor: 'turn rendered' });
        const foldBtn = await screen.findByRole('button', { name: /1 (step|action)/i });
        expect(foldBtn.textContent).not.toContain('handoff_to_finish');
        await clickButton(foldBtn);

        await waitUntil(() => screen.queryByText(/ping app/i) !== null, { waitingFor: 'opened tool step' });
        expect(document.body.textContent).not.toContain('ping_app');
        expect(document.body.textContent).not.toContain('handoff_to_finish');

        page = await page.reload(chat);
        await waitUntil(() => screen.queryByText(/ping app/i) !== null, { waitingFor: 'opened work stays open after reload' });
      } finally {
        page.unmount();
      }
    },
  },
  {
    promise: 'Answers name the step, AI or helper once per speaker change, even after agent deletion',
    run: async () => {
      const tag = `who-wrote-${chats}`;
      const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
      const writerFlow = {
        id: `writer-${tag}`,
        name: `Archivist ${tag}`,
        nodes: [
          { id: 's', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
          { id: 'step_alpha', type: 'process', position: { x: 200, y: 0 }, data: { label: 'Analyst step', type: 'process', properties: { boundModel: 'played', promptTemplate: 'Analyze.' } } },
          { id: 'step_beta', type: 'process', position: { x: 400, y: 0 }, data: { label: 'Reviewer step', type: 'process', properties: { boundModel: 'played', promptTemplate: 'Review.' } } },
        ],
        edges: [
          { id: 'e1', source: 's', target: 'step_alpha', data: { edgeType: 'standard' } },
          { id: 'e2', source: 'step_alpha', target: 'step_beta', data: { edgeType: 'standard' } },
        ],
      } as unknown as Flow;
      await flowService.saveFlow(writerFlow);

      await flujo.api().sendMessage(chat, {
        clientId: 'w1',
        text: `First question ${tag}`,
        when: 'now',
        setup: { answerer: { kind: 'agent', id: writerFlow.id, name: writerFlow.name }, apps: [], level: 'never' },
      });
      await flujo.rest();
      await flujo.api().sendMessage(chat, {
        clientId: 'w2',
        text: `Second question ${tag}`,
        when: 'now',
      });
      await flujo.rest();

      await flowService.deleteFlow(writerFlow.id);

      await flujo.api().changeSetup(chat, {
        answerer: { kind: 'ai', id: 'played-two', name: 'Played Two' },
        apps: [],
        level: 'never',
      });
      await flujo.api().sendMessage(chat, {
        clientId: 'w3',
        text: `Third question ${tag}`,
        when: 'now',
      });
      await flujo.rest();

      const page = await mountPage({ chatId: chat });
      try {
        await waitUntil(() => talkMessage(`Third question ${tag}`) !== undefined, { waitingFor: 'all 3 turns rendered' });
        const talkRegion = document.querySelector<HTMLElement>('[data-talk]')!;
        const analystMatches = within(talkRegion).getAllByText('Analyst step');
        expect(analystMatches).toHaveLength(1);
        expect(within(talkRegion).getAllByText('Played Two')).toHaveLength(1);
        expect(talkRegion.textContent).not.toContain('step_alpha');
      } finally {
        page.unmount();
      }
    },
  },
  {
    promise: 'Picture lightbox enlarges with the wheel, steps through pictures, and offers a download link',
    run: async () => {
      const tag = `pictures-${chats}`;
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chat, {
        clientId: 'pic1',
        text: `Draw two pictures ${tag}`,
        when: 'now',
        setup: { answerer: { kind: 'ai', id: 'played', name: 'played' }, apps: [], level: 'never' },
      });
      await flujo.ai.goOn(`Draw two pictures ${tag}`, { text: `Here are pictures ${tag}`, images: [TINY_PNG, TINY_PNG] });
      flujo.ai.thinks = false;
      await flujo.rest();

      const page = await mountPage({ chatId: chat });
      try {
        await waitUntil(() => talkMessage(`Here are pictures ${tag}`) !== undefined, { waitingFor: 'picture answer rendered' });
        const picButtons = document.querySelectorAll<HTMLButtonElement>('button[data-picture]');
        expect(picButtons.length).toBeGreaterThanOrEqual(2);
        await clickButton(picButtons[0]);

        const dialog = await screen.findByRole('dialog');
        const img = dialog.querySelector('img')!;
        expect(img).not.toBeNull();

        await act(async () => { fireEvent.wheel(img.parentElement!, { deltaY: -300, clientX: 50, clientY: 50 }); });
        expect(img.style.transform).not.toContain('scale(1)');

        const downloadLink = within(dialog).getByRole('link', { name: /Download|Save/i });
        expect(downloadLink).toHaveAttribute('download');

        expect(within(dialog).queryByRole('button', { name: 'Picture before' })).toBeNull();
        await act(async () => { fireEvent.keyDown(dialog, { key: 'ArrowRight' }); });
        expect(within(dialog).getByRole('button', { name: 'Picture before' })).toBeInTheDocument();
      } finally {
        page.unmount();
      }
    },
  },
  {
    promise: 'Tool approvals pause on a card, respect per-chat levels, survive restart, and answer via APIs',
    run: async () => {
      const tag = `approvals-${chats}`;
      const { encodeToolName } = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>('backend/execution/flow/handlers/toolNamespace');
      const pingTool = encodeToolName('formapp', 'ping_app');

      await flujo.api().sendMessage(chat, {
        clientId: 'seed',
        text: `open ${tag}`,
        when: 'now',
        setup: { answerer: { kind: 'ai', id: 'played', name: 'played' }, apps: [{ server: 'formapp' }], level: 'ask' },
      });
      await flujo.rest();

      let page = await mountPage({ chatId: chat });
      try {
        await waitUntil(() => talkMessage(`open ${tag}`) !== undefined, { waitingFor: 'opened chat' });

        flujo.ai.thinks = true;
        await typeInField(messageField(), `Call ping ${tag}`);
        await act(async () => { fireEvent.keyDown(messageField(), { key: 'Enter' }); });
        await flujo.ai.goOn(`Call ping ${tag}`, [{ name: pingTool, args: {} }]);
        flujo.ai.thinks = false;

        await waitUntil(() => screen.queryByRole('button', { name: 'Allow' }) !== null, { waitingFor: 'Approval card Allow button' });
        expect(screen.getByRole('button', { name: 'Always allow here' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Don.t allow/i })).toBeInTheDocument();

        await flujo.api().changeSetup(chat, {
          answerer: { kind: 'ai', id: 'played', name: 'played' },
          apps: [{ server: 'formapp' }],
          level: 'never',
        });
        expect(screen.getByRole('button', { name: 'Allow' })).toBeInTheDocument();

        await flujo.api().changeSetup(chat, {
          answerer: { kind: 'ai', id: 'played', name: 'played' },
          apps: [{ server: 'formapp' }],
          level: 'ask',
        });
        await flujo.rest();

        page = await page.restartAndReload(chat);
        await waitUntil(() => screen.queryByRole('button', { name: 'Always allow here' }) !== null, { waitingFor: 'Approval card after restart' });

        const needsYou = await (await fetch('/api/needs-you')).json() as { matters: Array<{ id: string; chat: string; kind: string }> };
        expect(needsYou.matters.some(m => m.chat === chat && m.kind === 'approval')).toBe(true);

        await clickButton(screen.getByRole('button', { name: 'Always allow here' }));
        await flujo.rest();
        await waitUntil(() => lastAiHeard(`Call ping ${tag}`).includes('pong-from-formapp'), { waitingFor: 'tool executed after Always allow here' });

        const detailsBtn = screen.getByRole('button', { name: 'Details' });
        if (detailsBtn.getAttribute('aria-expanded') !== 'true') await clickButton(detailsBtn);
        await clickButton(await screen.findByRole('tab', { name: /Progress/i }));
        await waitUntil(() => screen.queryByRole('button', { name: /^Take back/i }) !== null, { waitingFor: 'Always allowed here Take back in Details' });
        await clickButton(screen.getByRole('button', { name: /^Take back/i }));
        await waitUntil(() => screen.queryByRole('button', { name: /^Take back/i }) === null, { waitingFor: 'Take back removes permission' });
        await clickButton(screen.getByRole('button', { name: 'Details' }));

        flujo.ai.thinks = true;
        await typeInField(messageField(), `Call ping via api ${tag}`);
        await clickButton(screen.getByRole('button', { name: 'Send' }));
        await flujo.ai.goOn(`Call ping via api ${tag}`, [{ name: pingTool, args: {} }]);
        flujo.ai.thinks = false;

        let matterId = '';
        await waitUntil(async () => {
          const res = await (await fetch('/api/needs-you')).json() as { matters: Array<{ id: string; chat: string; kind: string }> };
          const found = res.matters.find(m => m.chat === chat && m.kind === 'approval');
          if (found) matterId = found.id;
          return Boolean(found);
        }, { waitingFor: 'pending approval listed on /api/needs-you' });
        const approvalsRes = await fetch('/api/approvals');
        expect(approvalsRes.status).toBe(200);

        const pongsHeard = () => lastAiHeard(`Call ping via api ${tag}`).split('pong-from-formapp').length;
        const pongsBefore = pongsHeard();
        const answerRes = await fetch(`/api/needs-you/${encodeURIComponent(matterId)}`, {
          method: 'POST',
          headers: OWNER_ACTION_HEADERS,
          body: JSON.stringify({ action: 'approve' }),
        });
        expect(answerRes.ok).toBe(true);
        await waitUntil(() => pongsHeard() > pongsBefore, { waitingFor: 'API approval runs tool' });
        await flujo.rest();
      } finally {
        page.unmount();
      }
    },
  },
  {
    promise: 'App forms and page requests check input, warn on look-alikes, survive restart, and list',
    run: async () => {
      const tag = `elicit-${chats}`;
      const { encodeToolName } = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>('backend/execution/flow/handlers/toolNamespace');
      const formTool = encodeToolName('formapp', 'ask_form');
      const pageTool = encodeToolName('formapp', 'ask_page');

      await flujo.api().sendMessage(chat, {
        clientId: 'seed',
        text: `open ${tag}`,
        when: 'now',
        setup: { answerer: { kind: 'ai', id: 'played', name: 'played' }, apps: [{ server: 'formapp' }], level: 'never' },
      });
      await flujo.rest();

      let page = await mountPage({ chatId: chat });
      try {
        await waitUntil(() => talkMessage(`open ${tag}`) !== undefined, { waitingFor: 'opened chat' });

        flujo.ai.thinks = true;
        await typeInField(messageField(), `Ask form ${tag}`);
        await act(async () => { fireEvent.keyDown(messageField(), { key: 'Enter' }); });
        await flujo.ai.goOn(`Ask form ${tag}`, [{ name: formTool, args: {} }]);
        flujo.ai.thinks = false;

        await waitUntil(
          () => screen.queryByText(/formapp needs something from you/i) !== null,
          { waitingFor: 'elicitation form card' },
        );

        const approvalsDuringForm = await (await fetch('/api/approvals')).json() as { elicitations: Array<{ conversationId: string }> };
        expect(approvalsDuringForm.elicitations.some(e => e.conversationId === chat)).toBe(true);
        const needsDuringForm = await (await fetch('/api/needs-you')).json() as { matters: Array<{ chat: string; kind: string }> };
        expect(needsDuringForm.matters.some(m => m.chat === chat && m.kind === 'form')).toBe(true);

        await waitUntil(async () => {
          const saved = await fs.readFile(flujo.inDb('conversations', `${chat}.json`), 'utf8').catch(() => '{}');
          return Boolean((JSON.parse(saved) as { pendingInputs?: unknown[] }).pendingInputs?.length);
        }, { waitingFor: 'the waiting form to be on disk' });
        page = await page.restartAndReload(chat);
        await waitUntil(
          () => screen.queryByText(/formapp needs something from you/i) !== null,
          { waitingFor: 'form card after restart' },
        );

        const formCard = screen.getByRole('region', { name: /formapp needs something from you/i });
        await clickButton(within(formCard).getByRole('button', { name: 'Send' }));
        expect(await within(formCard).findByText('Please fill this in.')).toBeInTheDocument();

        const cityInput = screen.getByRole('textbox', { name: /city/i });
        await typeInField(cityInput, 'Lisbon');
        await clickButton(within(formCard).getByRole('button', { name: 'Send' }));
        await waitUntil(() => lastAiHeard('Lisbon').includes('Lisbon'), { waitingFor: 'submitted form city reaches AI' });
        await flujo.rest();

        flujo.ai.thinks = true;
        await typeInField(messageField(), `Ask page ${tag}`);
        await act(async () => { fireEvent.keyDown(messageField(), { key: 'Enter' }); });
        await flujo.ai.goOn(`Ask page ${tag}`, [{ name: pageTool, args: {} }]);
        flujo.ai.thinks = false;

        await waitUntil(
          () => screen.queryByText(/formapp asks you to open a page/i) !== null,
          { waitingFor: 'URL elicitation card' },
        );
        expect(screen.getByText('https://xn--pple-43d.example/authorize?ticket=7')).toBeInTheDocument();
        expect(screen.getByText(/special characters that can imitate/i)).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /I.ve finished/i })).toBeNull();

        await clickButton(screen.getByRole('link', { name: 'Open the page' }));
        const doneBtn = await screen.findByRole('button', { name: /I.ve finished/i });
        await clickButton(doneBtn);
        await waitUntil(() => screen.queryByText(/formapp asks you to open a page/i) === null, { waitingFor: 'URL elicitation completed' });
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
