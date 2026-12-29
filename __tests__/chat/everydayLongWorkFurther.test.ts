/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
/**
 * Second-round everyday combinations in work that goes on for days:
 * the real chat page, Details panel (Goal, Workflows, Helpers, ConnectedChats,
 * Todos, Steps, AI Requests & Cost), WhatGoesOn, SinceLastVisit, NewAnswers,
 * PausedCard, DecisionCard and ChatElsewhere in jsdom against the real FLUJO
 * server, real routes, real runs, real stdio apps, two windows, reloads,
 * slow or failing AI, year-old records, thousands of items, and restarts —
 * only the AI is played.
 */
const nodeGlobal = (Buffer.constructor as FunctionConstructor)('return globalThis')() as Record<string, unknown>;
for (const key of Object.getOwnPropertyNames(nodeGlobal)) {
  if (!(key in globalThis)) {
    const desc = Object.getOwnPropertyDescriptor(nodeGlobal, key);
    if (desc) Object.defineProperty(globalThis, key, desc);
  }
}
for (const nodeKey of ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'AbortController', 'AbortSignal'] as const) {
  Object.defineProperty(globalThis, nodeKey, { value: nodeGlobal[nodeKey], configurable: true, writable: true });
}
(globalThis.performance as unknown as { markResourceTiming?: () => void }).markResourceTiming ??= () => undefined;

import '../../jest.setup.jsdom';
import React from 'react';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { act, cleanup, configure, fireEvent, render, screen, within } from '@testing-library/react';
import { NEW_CHAT, type ChatStore } from '@/frontend/chat/store';
import { textOf } from '@/frontend/chat/talk/messageContent';
import type { ChatSetup, FileReference } from '@/shared/types/chatPage';
import type { Flow } from '@/shared/types/flow';
import type { MCPServerConfig } from '@/shared/types/mcp/mcp';
import { StorageKey } from '@/shared/types/storage';
import { StandInDevice } from '../frontend/chat/standInServer';
import { letTheBrowserMeasure } from '../helpers/browserParts';
import { RealChatServer, realSetup } from '../helpers/realChatServer';
import { stubMatchMedia } from '../helpers/scrollStub';
import { waitUntil } from '../helpers/waitFor';

jest.mock('react', () => {
  const ng = (Buffer.constructor as FunctionConstructor)('return globalThis')() as Record<string, unknown>;
  for (const key of Object.getOwnPropertyNames(ng)) {
    if (!(key in globalThis)) {
      const desc = Object.getOwnPropertyDescriptor(ng, key);
      if (desc) Object.defineProperty(globalThis, key, desc);
    }
  }
  for (const nodeKey of ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'AbortController', 'AbortSignal'] as const) {
    Object.defineProperty(globalThis, nodeKey, { value: ng[nodeKey], configurable: true, writable: true });
    if (typeof window !== 'undefined') {
      Object.defineProperty(window, nodeKey, { value: ng[nodeKey], configurable: true, writable: true });
    }
  }
  (globalThis.performance as unknown as { markResourceTiming?: () => void }).markResourceTiming ??= () => undefined;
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
  return {
    ...actual,
    fetch: (input: RequestInfo | URL, init?: RequestInit & { dispatcher?: unknown }) => {
      if (!init || !('dispatcher' in init)) return globalThis.fetch(input, init);
      const { dispatcher: _dispatcher, ...rest } = init;
      return globalThis.fetch(input, rest);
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
jest.mock('next/navigation', () => {
  const pinnedReact = (((globalThis as Record<string, unknown>).__testPinnedModules ??= {}) as Record<string, unknown>).react as typeof React
    ?? jest.requireActual('react');
  const listeners = new Set<() => void>();
  const tell = () => { for (const listener of listeners) listener(); };
  if (typeof window !== 'undefined' && !(window as unknown as { __flujoNavHooked?: boolean }).__flujoNavHooked) {
    (window as unknown as { __flujoNavHooked?: boolean }).__flujoNavHooked = true;
    window.addEventListener('popstate', tell);
    for (const name of ['pushState', 'replaceState'] as const) {
      const real = window.history[name].bind(window.history);
      window.history[name] = (...args: Parameters<History['pushState']>) => {
        real(...args);
        tell();
      };
    }
  }
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  };
  const router = {
    push: (href: string) => window.history.pushState(null, '', href),
    replace: (href: string) => window.history.replaceState(null, '', href),
    back: () => window.history.back(),
    refresh: () => undefined,
    prefetch: async () => undefined,
  };
  return {
    useRouter: () => router,
    usePathname: () => pinnedReact.useSyncExternalStore(subscribe, () => window.location.pathname),
    useSearchParams: () => new URLSearchParams(pinnedReact.useSyncExternalStore(subscribe, () => window.location.search)),
  };
});
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));

jest.setTimeout(180_000);

const OPS_APP_SOURCE = `
import { createInterface } from 'node:readline';
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const dir = process.argv[2];
const cancelled = new Set();
const send = msg => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\\n');

createInterface({ input: process.stdin }).on('line', line => {
  const msg = JSON.parse(line);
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
        capabilities: { tools: {} },
        serverInfo: { name: 'opsapp', version: '1.0.0' },
      },
    });
  } else if (method === 'tools/list') {
    send({
      id,
      result: {
        tools: [
          {
            name: 'run_hour_check',
            description: 'Long local build check that writes progress and holds until finished or stopped',
            inputSchema: { type: 'object', properties: { tag: { type: 'string' }, hold: { type: 'boolean' } } },
          },
          {
            name: 'send_invoice',
            description: 'Send an external customer invoice over the network',
            inputSchema: { type: 'object', properties: { invoiceId: { type: 'string' }, hold: { type: 'boolean' } } },
            annotations: { openWorldHint: true, destructiveHint: true, readOnlyHint: false },
          },
        ],
      },
    });
  } else if (method === 'tools/call' && params.name === 'run_hour_check') {
    const tag = String(params.arguments?.tag ?? 'default');
    appendFileSync(path.join(dir, 'check-' + tag + '.log'), 'STARTED:' + tag + '\\n', 'utf8');
    if (params.arguments?.hold || existsSync(path.join(dir, 'hold-check-' + tag))) {
      const timer = setInterval(() => {
        if (cancelled.has(String(id))) {
          clearInterval(timer);
          send({ id, result: { content: [{ type: 'text', text: 'cancelled' }], isError: true } });
        }
      }, 20);
    } else {
      appendFileSync(path.join(dir, 'check-' + tag + '.log'), 'DONE:' + tag + '\\n', 'utf8');
      send({ id, result: { content: [{ type: 'text', text: 'check-ok:' + tag }] } });
    }
  } else if (method === 'tools/call' && params.name === 'send_invoice') {
    const invoiceId = String(params.arguments?.invoiceId ?? 'inv');
    appendFileSync(path.join(dir, 'invoices.log'), 'ATTEMPT:' + invoiceId + '\\n', 'utf8');
    if (params.arguments?.hold || existsSync(path.join(dir, 'hold-' + invoiceId))) {
      const timer = setInterval(() => {
        if (cancelled.has(String(id))) {
          clearInterval(timer);
          send({ id, result: { content: [{ type: 'text', text: 'cancelled' }], isError: true } });
        }
      }, 20);
    } else {
      appendFileSync(path.join(dir, 'invoices.log'), 'SENT:' + invoiceId + '\\n', 'utf8');
      send({ id, result: { content: [{ type: 'text', text: 'invoice-sent:' + invoiceId }] } });
    }
  } else if (method === 'ping') {
    send({ id, result: {} });
  } else if (id !== undefined) {
    send({ id, error: { code: -32601, message: 'Method not found' } });
  }
}).on('close', () => process.exit(0));
`;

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
let secondAi: ChatSetup;
let opsDir: string;
let chat: string;
let chats = 0;
let restoreMedia: (() => void) | undefined;

function registerLongWorkTools() {
  flujo.part<typeof import('@/backend/execution/flow/ultracode/ultracodeTools')>(
    'backend/execution/flow/ultracode/ultracodeTools',
  ).registerUltracodeToolSets();
}

async function addSecondModel() {
  const { loadItem, saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
  const models = await loadItem<Array<Record<string, unknown>>>(StorageKey.MODELS, []);
  const played = models[0];
  if (!models.some(m => m.id === 'played-two')) {
    await saveItem(StorageKey.MODELS, [
      ...models,
      { ...played, id: 'played-two', name: 'Played Two' },
    ]);
  }
  secondAi = { answerer: { kind: 'ai', id: 'played-two', name: 'Played Two' }, apps: [], level: 'never' };
}

async function registerOpsApp() {
  opsDir = flujo.inDb('..', 'mcp-servers', 'opsapp');
  await fs.mkdir(opsDir, { recursive: true });
  const program = path.join(opsDir, 'server.mjs');
  await fs.writeFile(program, OPS_APP_SOURCE, 'utf8');
  await flujo.withApps(apps => apps.updateServerConfig('opsapp', {
    name: 'opsapp',
    transport: 'stdio',
    command: process.execPath,
    args: [program, opsDir],
    rootPath: opsDir,
    disabled: false,
  } as unknown as MCPServerConfig, { add: true }));
}

async function runStartupSweeps(full = true) {
  registerLongWorkTools();
  const { listKnownWorkspaceNames, runWithWorkspace } = flujo.part<typeof import('@/utils/workspace')>('utils/workspace');
  const workspaces = await listKnownWorkspaceNames();
  for (const ws of workspaces) {
    await runWithWorkspace(ws, async () => {
      await flujo.part<typeof import('@/backend/services/subflowTasks')>('backend/services/subflowTasks').reconcileOrphanedTasks();
      await flujo.part<typeof import('@/backend/services/pendingInputs/goOnAfterRestart')>(
        'backend/services/pendingInputs/goOnAfterRestart',
      ).goOnAfterRestart({ full });
      await flujo.part<typeof import('@/backend/services/humanTasks/humanTaskSweep')>(
        'backend/services/humanTasks/humanTaskSweep',
      ).sweepHumanTasks(new Date(), { full });
      await flujo.part<typeof import('@/backend/services/chatGoals/chatGoalRuntime')>(
        'backend/services/chatGoals/chatGoalRuntime',
      ).sweepChatGoals();
      await flujo.part<typeof import('@/backend/execution/flow/ultracode/workflowEngine')>(
        'backend/execution/flow/ultracode/workflowEngine',
      ).resumeInterruptedWorkflowRuns();
    });
  }
}

async function restartFlujo(meanwhile?: () => Promise<void>) {
  await flujo.restart(meanwhile);
  await runStartupSweeps(true);
}

const upload = async (name: string, content: string | Buffer<ArrayBuffer>, type = 'text/plain'): Promise<FileReference> => {
  const id = randomUUID();
  const response = await fetch(`/api/chat/attachments/${id}?${new URLSearchParams({ name, type })}`, { method: 'PUT', body: content });
  expect(response.status).toBe(200);
  return response.json() as Promise<FileReference>;
};

const open = (id = chat) => flujo.api().openChat(id, { limit: 1_000 });
const openedChatInUrl = () => new URLSearchParams(window.location.search).get('conversation');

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

interface MountedPage {
  store: ChatStore;
  device: StandInDevice;
  unmount: () => void;
  reload: (atAddressOrChatId?: string | null) => Promise<MountedPage>;
  restartAndReload: (atAddressOrChatId?: string | null, meanwhile?: () => Promise<void>) => Promise<MountedPage>;
}

async function mountPage(options: { chatId?: string | null; address?: string; device?: StandInDevice } = {}): Promise<MountedPage> {
  const device = options.device ?? new StandInDevice();
  if (options.address !== undefined) {
    window.history.replaceState(null, '', options.address);
  } else if (options.chatId !== undefined) {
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
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          StorageContext.Provider,
          { value: { settings: {}, globalEnvVars: {} } as never },
          React.createElement(
            ChatStoreProvider,
            { create: () => store },
            React.createElement(FrameWithChats, null, React.createElement(ChatPage)),
          ),
        ),
      ),
    );
  });

  const close = () => {
    rendered.unmount();
  };

  const resolveNext = (atAddressOrChatId?: string | null) => {
    if (atAddressOrChatId === undefined) return { address: `${window.location.pathname}${window.location.search}` };
    if (atAddressOrChatId !== null && atAddressOrChatId.startsWith('/')) return { address: atAddressOrChatId };
    return { chatId: atAddressOrChatId };
  };

  return {
    store,
    device,
    unmount: close,
    async reload(atAddressOrChatId) {
      const next = resolveNext(atAddressOrChatId);
      close();
      return mountPage({ ...next, device });
    },
    async restartAndReload(atAddressOrChatId, meanwhile) {
      const next = resolveNext(atAddressOrChatId);
      close();
      await restartFlujo(meanwhile);
      return mountPage({ ...next, device });
    },
  };
}

const messageField = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
const detailsPanel = () => document.querySelector<HTMLElement>('#chat-details:not([hidden])');

const until = (reached: () => boolean | Promise<boolean>, waitingFor: string, timeoutMs = 10_000) =>
  waitUntil(reached, { waitingFor, timeoutMs });

async function untilFound<T>(find: () => T | null | undefined | false, waitingFor: string, timeoutMs = 10_000): Promise<T> {
  let latest: T | null | undefined | false;
  await waitUntil(() => {
    latest = find();
    return Boolean(latest);
  }, { waitingFor, timeoutMs });
  return latest as T;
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

async function clickSend() {
  await clickButton(screen.getByRole('button', { name: 'Send' }));
}

async function openDetailsTab(tabName: 'Progress' | 'Files' | 'Steps' | 'AI'): Promise<HTMLElement> {
  if (!detailsPanel()) {
    await clickButton(await untilFound(() => screen.queryByRole('button', { name: 'Details' }), 'Details button'));
  }
  const panel = await untilFound(() => detailsPanel(), 'Details panel open');
  if (within(panel).queryByRole('button', { name: 'Back' })) {
    await clickButton(within(panel).getByRole('button', { name: 'Back' }));
  }
  const tab = await untilFound(() => within(panel).queryByRole('tab', { name: tabName }), `${tabName} tab`);
  if (tab.getAttribute('aria-selected') !== 'true') {
    await clickButton(tab);
  }
  return panel;
}

async function sendFromBox(text: string) {
  await typeInField(messageField(), text);
  await clickSend();
}

beforeAll(async () => {
  configure({ getElementError: message => new Error((message ?? 'Element query failed').split('\n')[0]) });
  letTheBrowserMeasure();
  URL.createObjectURL = jest.fn(() => 'blob:flujo-test');
  URL.revokeObjectURL = jest.fn();
  Object.assign(globalThis, { XMLHttpRequest: FetchXmlHttpRequest });
  Object.assign(window, { XMLHttpRequest: FetchXmlHttpRequest });
  flujo = await RealChatServer.start();
  registerLongWorkTools();
  await addSecondModel();
  await registerOpsApp();
});

afterAll(async () => {
  cleanup();
  await flujo?.close();
});

beforeEach(() => {
  chat = `long-further-${chats += 1}`;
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
  flujo.part<typeof import('@/backend/execution/flow/agentCapacityNow')>(
    'backend/execution/flow/agentCapacityNow',
  ).setAgentCapacitySettings({});
  await flujo.part<typeof import('@/backend/execution/flow/ultracode/workflowEngine')>(
    'backend/execution/flow/ultracode/workflowEngine',
  ).stopWorkflowsOfChat(chat).catch(() => undefined);
  flujo.ai.finishAll();
  await flujo.rest();
  const { saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
  await saveItem(StorageKey.SPEECH_SETTINGS, {});
});

void secondAi;
void upload;
void open;
void realSetup;
void talkMessage;
export type _FlowRef = Flow;

interface EverydayRow {
  what: string;
  state: string;
  run: () => Promise<void>;
}

const rows: EverydayRow[] = [
  {
    what: 'stops and lets a background workflow go on right from its card in the talk, steers it in Details -> Workflows across two windows, and runs its saved /command from the box after reload',
    state: 'chat with /ultracode on from MessageBox, running multi-phase workflow stopped on WorkflowCard and resumed with Go on, second window watching, saved /command run from MessageBox across reload and restart',
    run: async () => {
      const tag = `wf-card-${chats}`;
      await flujo.api().sendMessage(chat, { clientId: 'wc0', text: `seed ${tag}`, when: 'now', setup: realSetup });
      await flujo.rest();

      let page = await mountPage({ chatId: chat });
      let win2Leave: (() => void) | undefined;
      try {
        await until(() => talkMessage(`seed ${tag}`) !== undefined, 'seed message visible');

        // Enable /ultracode on from MessageBox
        await sendFromBox('/ultracode on');
        const { workflowService } = require('@/frontend/services/workflows') as typeof import('@/frontend/services/workflows');
        await until(async () => (await workflowService.getChatUltracode(chat)) === 'on', '/ultracode on saved');

        // Launch a 2-phase workflow and let the launching turn finish while Phase 1 runs in the background
        flujo.ai.thinks = true;
        await sendFromBox(`launch card workflow ${tag}`);
        await until(() => flujo.ai.isThinkingAbout(`launch card workflow ${tag}`), 'launcher turn thinking');
        await flujo.ai.goOn(`launch card workflow ${tag}`, [{
          name: 'run_workflow',
          args: {
            args: { tag },
            script: `export const meta = { name: 'Card Sweep ${tag}', phases: [{ title: 'Gather' }, { title: 'Verify' }] };
phase('Gather');
const first = await agent('card-gather-' + args.tag, { label: 'Gatherer', phase: 'Gather' });
phase('Verify');
const second = await agent('card-verify-' + args.tag, { label: 'Verifier', phase: 'Verify' });
return { first, second };`,
          },
        }]);
        await until(() => flujo.ai.isThinkingAbout(`card-gather-${tag}`), 'Gatherer helper thinking');
        await flujo.ai.goOn(`launch card workflow ${tag}`, 'Card Sweep started in the background.');
        await until(async () => (await open(chat)).row.status === 'completed', 'parent turn completed');

        // Open a second window on the same chat to verify workflow state syncs across windows
        const { createChatStore } = require('@/frontend/chat/store') as typeof import('@/frontend/chat/store');
        const win2 = createChatStore(flujo.api(), page.device.storage());
        win2Leave = win2.start();
        win2.openChat(chat);
        const unfollowWin2 = win2.followWork(chat, 'workflows');
        await until(() => (win2.getState().work.get(chat)?.workflows?.length ?? 0) === 1, 'second window sees workflow');

        // Expand WorkflowCard right in the talk, click Pause -> Go on -> Stop -> and click Go on right on the stopped card!
        const wfToggle = await untilFound(
          () => [...document.querySelectorAll<HTMLElement>('[data-talk] button')].find(b => (b.textContent ?? '').includes(`Card Sweep ${tag}`)),
          'WorkflowCard toggle button in talk',
        );
        await clickButton(wfToggle);
        const wfCard = wfToggle.closest<HTMLElement>('[data-card]') ?? wfToggle.parentElement!;

        const pauseOnCard = await untilFound(
          () => within(wfCard).queryByRole('button', { name: 'Pause' }),
          'Pause button on WorkflowCard',
        );
        await clickButton(pauseOnCard);
        await until(
          () => win2.getState().work.get(chat)?.workflows?.[0]?.status === 'paused',
          'Window 2 observes paused workflow',
        );
        await until(
          () => within(wfCard).queryByRole('button', { name: 'Go on' }) !== null,
          'WorkflowCard shows Go on while paused',
        );

        const stopOnCard = await untilFound(
          () => {
            const btn = within(wfCard).queryByRole('button', { name: 'Stop' });
            return btn && !btn.hasAttribute('disabled') ? btn : null;
          },
          'enabled Stop button on WorkflowCard',
        );
        await clickButton(stopOnCard);
        await until(async () => (await workflowService.listRuns(chat))[0]?.status === 'stopped', 'workflow stopped from card');
        await until(() => !flujo.ai.isThinkingAbout(`card-gather-${tag}`), 'stopped Gatherer aborted');

        // Person clicks "Go on" right on the stopped WorkflowCard in the talk to let it continue!
        const goOnCard = await untilFound(
          () => {
            if (within(wfCard).queryByRole('button', { name: 'Stop' })) return null;
            const btn = within(wfCard).queryByRole('button', { name: 'Go on' });
            return btn && !btn.hasAttribute('disabled') ? btn : null;
          },
          'enabled Go on button on stopped WorkflowCard',
          4_000,
        );
        await clickButton(goOnCard);
        await until(() => flujo.ai.isThinkingAbout(`card-gather-${tag}`), 'Gatherer resumed from WorkflowCard Go on');
        await flujo.ai.goOn(`card-gather-${tag}`, `gathered-${tag}`);
        await until(() => flujo.ai.isThinkingAbout(`card-verify-${tag}`), 'Verifier started in Phase 2');
        await flujo.ai.goOn(`card-verify-${tag}`, `verified-${tag}`);

        await until(() => flujo.ai.isThinkingAbout(`gathered-${tag}`), 'workflow result delivered to chat');
        await flujo.ai.goOn(`gathered-${tag}`, `Card Sweep finished for ${tag}.`);
        flujo.ai.thinks = false;
        await flujo.rest();

        // Click "Show everything" on WorkflowCard -> opens Details -> WorkflowDetails!
        await clickButton(within(wfCard).getByRole('button', { name: 'Show everything' }));
        const panel = await untilFound(() => detailsPanel(), 'Details panel opened on WorkflowDetails');
        await clickButton(await untilFound(() => within(panel).queryByRole('button', { name: 'Show the plan' }), 'Show the plan button'));
        await until(() => (detailsPanel()?.textContent ?? '').includes('card-gather-'), 'script shown in WorkflowDetails');

        // Save workflow as a /command via the form in WorkflowDetails, reload the page, and run /<cmd> from MessageBox!
        const cmdName = `cardsweep-${chats}`;
        await clickButton(within(detailsPanel()!).getByRole('button', { name: 'Save as command' }));
        const cmdField = await untilFound(
          () => within(detailsPanel()!).queryByRole<HTMLInputElement>('textbox', { name: 'Command name' }),
          'Command name input',
        );
        await typeInField(cmdField, cmdName);
        await clickButton(within(detailsPanel()!).getByRole('button', { name: 'Save' }));
        await until(() => (detailsPanel()?.textContent ?? '').includes(`/${cmdName}`), 'saved command confirmation');

        unfollowWin2();
        win2Leave();
        win2Leave = undefined;

        page = await page.restartAndReload(chat);
        await until(() => talkMessage(`Card Sweep finished for ${tag}.`) !== undefined, 'finished talk after restart and reload');
        await until(async () => (await workflowService.listCommands()).some(c => c.name === cmdName), 'saved command persisted across restart');

        await sendFromBox(`/${cmdName} {"tag":"from-cmd-${tag}"}`);
        await flujo.rest();
        await until(async () => (await workflowService.listRuns(chat)).length === 2, 'second workflow run started via /command in MessageBox');
        await until(async () => (await workflowService.listRuns(chat)).every(r => r.status === 'completed'), 'command workflow completed');
      } finally {
        win2Leave?.();
        page.unmount();
      }
    },
  },
  {
    what: 'does not redo completed later workflow phases after a restart when an earlier parallel helper failed, and opens helper talks in Details -> Workflows',
    state: '3-phase Ultracode workflow where one parallel helper failed on a deleted AI, Phase 2 completed, FLUJO restarted during Phase 3, and Details -> WorkflowDetails inspects helper talk across reload',
    run: async () => {
      const tag = `wf-norepeat-${chats}`;
      await flujo.api().sendMessage(chat, { clientId: 'wn0', text: `seed ${tag}`, when: 'now', setup: realSetup });
      await flujo.rest();
      const { workflowService } = require('@/frontend/services/workflows') as typeof import('@/frontend/services/workflows');
      await workflowService.setChatUltracode(chat, 'on');

      let page = await mountPage({ chatId: chat });
      try {
        flujo.ai.thinks = true;
        await sendFromBox(`start 3-phase ${tag}`);
        await until(() => flujo.ai.isThinkingAbout(`start 3-phase ${tag}`), 'launcher thinking');
        await flujo.ai.goOn(`start 3-phase ${tag}`, [{
          name: 'run_workflow',
          args: {
            args: { tag },
            script: `export const meta = { name: 'Three Phase ${tag}', description: 'Resilient release', phases: [{ title: 'Check' }, { title: 'Build' }, { title: 'Ship' }] };
phase('Check');
const [good, bad] = await parallel([
  () => agent('par-good-' + args.tag, { label: 'GoodCheck', phase: 'Check' }),
  () => agent('par-bad-' + args.tag, { label: 'MissingAiCheck', phase: 'Check', model: 'deleted-model-' + args.tag }),
]);
phase('Build');
const built = await agent('expensive-build-' + args.tag, { label: 'ExpensiveBuild', phase: 'Build' });
phase('Ship');
const shipped = await agent('final-ship-' + args.tag, { label: 'FinalShip', phase: 'Ship' });
return { good, bad, built, shipped };`,
          },
        }]);

        await until(() => flujo.ai.isThinkingAbout(`par-good-${tag}`), 'GoodCheck thinking');
        await flujo.ai.goOn(`start 3-phase ${tag}`, 'Three Phase running.');
        await until(async () => (await open(chat)).row.status === 'completed', 'launcher idle');

        // Phase 1 finishes (GoodCheck succeeds, MissingAiCheck fails -> null) -> Phase 2 ExpensiveBuild completes!
        await flujo.ai.goOn(`par-good-${tag}`, `good-ok-${tag}`);
        await until(() => flujo.ai.isThinkingAbout(`expensive-build-${tag}`), 'ExpensiveBuild thinking in Phase 2');
        await flujo.ai.goOn(`expensive-build-${tag}`, `expensive-done-${tag}`);

        // Phase 3 FinalShip starts; ensure ExpensiveBuild is persisted as completed on disk, then restart FLUJO!
        await until(() => flujo.ai.isThinkingAbout(`final-ship-${tag}`), 'FinalShip thinking in Phase 3');
        const runId = (await workflowService.listRuns(chat))[0]!.runId;
        await until(async () => {
          await flujo.part<typeof import('@/backend/execution/flow/ultracode/workflowRunLog')>(
            'backend/execution/flow/ultracode/workflowRunLog',
          ).workflowRunStored(runId);
          const disk = JSON.parse(await fs.readFile(flujo.inDb('conversation-workflows', `${runId}.json`), 'utf8')) as {
            calls?: Array<{ label?: string; state?: string }>;
          };
          return Boolean(disk.calls?.some(c => c.label === 'ExpensiveBuild' && c.state === 'completed'));
        }, 'ExpensiveBuild persisted as completed before restart');

        const expensiveCallsBeforeRestart = flujo.ai.told.filter(t => t.includes(`expensive-build-${tag}`)).length;
        expect(expensiveCallsBeforeRestart).toBe(1);

        page = await page.restartAndReload(chat);

        // After restart, FinalShip must resume WITHOUT re-running ExpensiveBuild!
        await until(() => flujo.ai.isThinkingAbout(`final-ship-${tag}`), 'FinalShip resumed after restart', 6_000);
        expect(flujo.ai.told.filter(t => t.includes(`expensive-build-${tag}`)).length).toBe(1);

        await flujo.ai.goOn(`final-ship-${tag}`, `shipped-done-${tag}`);
        await until(() => flujo.ai.isThinkingAbout(`good-ok-${tag}`), 'workflow result delivered');
        await flujo.ai.goOn(`good-ok-${tag}`, `All three phases settled for ${tag}.`);
        flujo.ai.thinks = false;
        await flujo.rest();

        // Open Details -> Progress -> Workflows -> Three Phase, inspect ExpensiveBuild's talk in panel, and navigate Back!
        const panel = await openDetailsTab('Progress');
        const wfCardBtn = await untilFound(
          () => [...panel.querySelectorAll<HTMLButtonElement>('button')].find(b => (b.textContent ?? '').includes(`Three Phase ${tag}`)),
          'Three Phase card in Details -> Workflows',
        );
        await clickButton(wfCardBtn);

        const expensiveHelperBtn = await untilFound(
          () => within(detailsPanel()!).queryByRole('button', { name: 'ExpensiveBuild' }),
          'ExpensiveBuild helper link in WorkflowDetails',
        );
        expect(detailsPanel()?.textContent ?? '').toContain('from the run log');
        await clickButton(expensiveHelperBtn);
        await until(
          () => (detailsPanel()?.textContent ?? '').includes(`expensive-done-${tag}`),
          'ExpensiveBuild child talk rendered inside Details panel',
        );

        await clickButton(within(detailsPanel()!).getByRole('button', { name: 'Back' }));
        await until(
          () => within(detailsPanel()!).queryByRole('button', { name: 'ExpensiveBuild' }) !== null,
          'Back returned to WorkflowDetails',
        );

        page = await page.reload(chat);
        const runs = await workflowService.listRuns(chat);
        expect(runs[0]).toMatchObject({
          status: 'completed',
          result: {
            good: `good-ok-${tag}`,
            bad: null,
            built: `expensive-done-${tag}`,
            shipped: `shipped-done-${tag}`,
          },
        });
      } finally {
        page.unmount();
      }
    },
  },
  {
    what: 'continues a background prompt helper across a restart when its parent waits, marks one on a resting parent interrupted instead of stopped for Go on in Details -> Helpers, and lets the person write to a helper directly',
    state: 'parent chat with startHelper(deliverToParent: true) and handed-down checklist in Details -> Todos, Helpers, and ConnectedChats across FLUJO restart, plus writing a file message on the helper chat page and clicking Asked by back',
    run: async () => {
      const tag = `hlp-page-${chats}`;
      let page = await mountPage({ chatId: chat });
      try {
        flujo.ai.thinks = true;
        await flujo.api().sendMessage(chat, { clientId: 'hp1', text: `coordinate helpers ${tag}`, when: 'now', setup: realSetup });
        await until(() => flujo.ai.isThinkingAbout(`coordinate helpers ${tag}`), 'parent turn thinking');

        const startHelper = () =>
          flujo.part<typeof import('@/backend/execution/flow/helperAgents/startHelper')>(
            'backend/execution/flow/helperAgents/startHelper',
          ).startHelper;

        // Launch HelperA with deliverToParent: true and a handed-down checklist while parent is running!
        void startHelper()({
          parentConversationId: chat,
          prompt: `helperA-scan-${tag}`,
          label: `EndpointScanner ${tag}`,
          checklist: ['Scan endpoints', 'Verify migrations'],
          deliverToParent: true,
        });
        await until(() => flujo.ai.isThinkingAbout(`helperA-scan-${tag}`), 'HelperA thinking');

        // Parent finishes its model step and enters waitForActiveSubflows while HelperA is still working
        await flujo.ai.goOn(`coordinate helpers ${tag}`, 'Waiting for EndpointScanner.');
        await until(async () => (await flujo.api().helpers(chat)).length === 1, 'HelperA visible in helpers API');
        const helperAId = (await flujo.api().helpers(chat))[0]!.id;

        // Check Details -> Progress: Todos shows handed-down checklist, Helpers shows EndpointScanner, ConnectedChats shows map!
        const panel = await openDetailsTab('Progress');
        await until(
          () => (panel.textContent ?? '').includes(`EndpointScanner ${tag}`) && (panel.textContent ?? '').includes('To do'),
          'Details -> Progress shows Todos and EndpointScanner helper',
        );
        await clickButton(await untilFound(() => within(panel).queryByRole('button', { name: 'Show all of them' }), 'Show all of them map button'));
        await until(
          () => (detailsPanel()?.textContent ?? '').includes('Main chat') && (detailsPanel()?.textContent ?? '').includes(`EndpointScanner ${tag}`),
          'ConnectedChats map shows Main chat and EndpointScanner',
        );
        await clickButton(within(detailsPanel()!).getByRole('button', { name: 'Back' }));

        // Ensure parent's waitForActiveSubflows saved launchedTaskIds before restart, then restart FLUJO!
        await until(async () => {
          const diskParent = JSON.parse(await fs.readFile(flujo.inDb('conversations', `${chat}.json`), 'utf8')) as {
            launchedTaskIds?: string[];
          };
          return (diskParent.launchedTaskIds?.length ?? 0) >= 1;
        }, 'parent saved launchedTaskIds before restart');

        page = await page.restartAndReload(chat);

        // After restart (goOnAfterRestart: true), parent resumes waiting for EndpointScanner and HelperA goes on by itself!
        await until(() => flujo.ai.isThinkingAbout(`helperA-scan-${tag}`), 'HelperA resumed after restart', 6_000);
        await flujo.ai.goOn(`helperA-scan-${tag}`, `EndpointsVerified_${tag}`);
        await until(() => flujo.ai.isThinkingAbout(`EndpointsVerified_${tag}`), 'HelperA result delivered to resumed parent');
        await flujo.ai.goOn(`EndpointsVerified_${tag}`, `Parent received scan ${tag}.`);
        flujo.ai.thinks = false;
        await flujo.rest();
        expect((await open(chat)).row.status).toBe('completed');
        expect((await open(helperAId)).row.recovery?.classification).not.toBe('cancelled');

        // Part 2: With parent genuinely at rest, launch HelperB (deliverToParent: true) and restart FLUJO while HelperB is thinking!
        flujo.ai.thinks = true;
        const startHelperNow = () =>
          flujo.part<typeof import('@/backend/execution/flow/helperAgents/startHelper')>(
            'backend/execution/flow/helperAgents/startHelper',
          ).startHelper;
        flujo.withApps(() => {
          void startHelperNow()({
            parentConversationId: chat,
            prompt: `helperB-audit-${tag}`,
            label: `NightAuditor ${tag}`,
            deliverToParent: true,
          });
        });
        await until(() => flujo.ai.isThinkingAbout(`helperB-audit-${tag}`), 'HelperB thinking on resting parent');
        const helperBId = (await flujo.api().helpers(chat)).find(h => h.id !== helperAId)!.id;

        page = await page.restartAndReload(chat);

        // HelperB on resting parent must be classified 'interrupted' (NOT falsely 'cancelled' / 'Stopped'), and Go on in Details -> Helpers resumes it!
        const helpersAfter = await flujo.api().helpers(chat);
        const helperBAfter = helpersAfter.find(h => h.id === helperBId)!;
        expect(helperBAfter.recovery?.classification).toBe('interrupted');

        const reloadedPanel = await openDetailsTab('Progress');
        const helperBCard = await untilFound(
          () => [...reloadedPanel.querySelectorAll<HTMLElement>('li')].find(li => (li.textContent ?? '').includes(`NightAuditor ${tag}`)),
          'NightAuditor card in Details -> Helpers',
        );
        expect(helperBCard.textContent ?? '').not.toContain('Stopped');
        await clickButton(await untilFound(() => within(helperBCard).queryByRole('button', { name: 'Go on' }), 'Go on button on NightAuditor'));

        await until(() => flujo.ai.isThinkingAbout(`helperB-audit-${tag}`), 'NightAuditor resumed from Details -> Helpers Go on');
        await flujo.ai.goOn(`helperB-audit-${tag}`, `NightAuditResult_${tag}`);
        await until(() => flujo.ai.isThinkingAbout(`NightAuditResult_${tag}`), 'NightAuditor delivered result to resting parent');
        await flujo.ai.goOn(`NightAuditResult_${tag}`, `Parent logged night audit ${tag}.`);
        flujo.ai.thinks = false;
        await flujo.rest();

        // Person opens NightAuditor's own chat page, sees "Asked by ...", writes a follow-up with a file directly to the helper, and clicks back!
        page = await page.reload(helperBId);
        const askedByBtn = await untilFound(
          () => [...document.querySelectorAll<HTMLButtonElement>('header button')].find(b => /Asked by/i.test(b.textContent ?? '')),
          'Asked by parent button in helper ChatHead',
        );
        await act(async () => {
          page.store.addDraftFiles(helperBId, [new File([`HelperNote_${tag}`], `note-${tag}.txt`, { type: 'text/plain' })]);
          page.store.changeDraft(helperBId, { text: `Direct question for helper ${tag}` });
        });
        await until(() => page.store.getState().uploads.size === 0, 'helper attachment uploaded');
        await clickSend();
        await flujo.rest();
        await until(() => lastAiHeard(`Direct question for helper ${tag}`).includes(`HelperNote_${tag}`), 'helper AI heard words and file');

        await clickButton(askedByBtn);
        await until(() => openedChatInUrl() === chat, 'Asked by button navigated back to parent chat');
        await until(() => talkMessage(`Parent logged night audit ${tag}.`) !== undefined, 'parent talk visible after returning from helper');
      } finally {
        page.unmount();
      }
    },
  },
  {
    what: 'finishes shortening the chat after FLUJO restarts right in the middle of /compact summarization, retries a 529 AI overload, and shows usage, retried requests, and steps in Details',
    state: 'multi-turn chat with Day-1 rule, file, and BMP picture shortened with /compact from MessageBox, FLUJO restarted while <folded-turns> runs, 529 overload retried, archive read via read_resource, and Details -> AI & Steps inspected across reload',
    run: async () => {
      const tag = `compact-mid-${chats}`;
      const bmp1x1 = Buffer.from(
        'Qk06AAAAAAAAADYAAAAoAAAAAQAAAAEAAAABABgAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAA////AA==',
        'base64',
      );
      const day1File = await upload(`ledger-${tag}.sql`, `CREATE TABLE ledger_${tag} (id INT PRIMARY KEY);`, 'text/plain');
      const day1Pic = await upload(`chart-${tag}.bmp`, bmp1x1, 'image/bmp');

      await flujo.api().sendMessage(chat, {
        clientId: 'cm-0',
        text: `Standing rule DAY1_RULE_${tag}: keep every audit row; Ticket_${tag}=INV-7781.`,
        when: 'now',
        files: [day1File, day1Pic],
        setup: realSetup,
      });
      await flujo.rest();

      for (let round = 1; round <= 4; round++) {
        await flujo.api().sendMessage(chat, {
          clientId: `cm-${round}`,
          text: `Round ${round} migration output for ${tag}: ${'Verified table checksum ok. '.repeat(80)}`,
          when: 'now',
        });
        await flujo.rest();
      }

      let page = await mountPage({ chatId: chat });
      try {
        await until(() => talkMessage(`Round 4 migration output for ${tag}`) !== undefined, 'Round 4 visible on page');

        // Person types /compact in MessageBox; notice confirms shortening is queued for the next turn
        await sendFromBox('/compact');
        await until(async () => {
          const disk = JSON.parse(await fs.readFile(flujo.inDb('conversations', `${chat}.json`), 'utf8')) as {
            compactionRequest?: { requestedAt?: number; attemptedAt?: number };
          };
          return typeof disk.compactionRequest?.requestedAt === 'number' && disk.compactionRequest.attemptedAt === undefined;
        }, '/compact request saved on conversation');

        // Person attaches a Day-2 file and sends a follow-up; wait until FLUJO is right in the middle of <folded-turns> shortening!
        flujo.ai.thinks = true;
        await act(async () => {
          page.store.addDraftFiles(chat, [new File([`DAY2_FILE_BODY_${tag}`], `day2-${tag}.txt`, { type: 'text/plain' })]);
          page.store.changeDraft(chat, { text: `Day 2 check ${tag}: confirm Ticket_${tag}` });
        });
        await until(() => page.store.getState().uploads.size === 0, 'Day-2 attachment uploaded');
        await clickSend();

        await until(() => flujo.ai.isThinkingAbout('<folded-turns>'), 'summarizer <folded-turns> running');
        // Second window renames the chat while <folded-turns> is taking its time, then FLUJO restarts mid-shortening!
        await flujo.api().renameChat(chat, `Ledger Audit ${tag}`);

        page = await page.restartAndReload(chat);

        // After restart, /compact must NOT be lost: <folded-turns> runs and produces the conversation checkpoint & archive!
        await until(
          () => flujo.ai.isThinkingAbout('<folded-turns>'),
          'interrupted /compact <folded-turns> resumed after restart instead of being lost',
          6_000,
        );
        await flujo.ai.goOn('<folded-turns>', `Summary: Standing rule DAY1_RULE_${tag} keep every audit row.`);

        // Main model call hits one transient 529 Overloaded error, automatically retries (attempt 2), hears summary + Day-2 file, and searches archive!
        await until(() => flujo.ai.isThinkingAbout(`Day 2 check ${tag}`), 'main Day 2 call reached AI after compaction');
        await flujo.ai.goOn(`Day 2 check ${tag}`, { refusal: 'Overloaded, please retry shortly', status: 529 });
        await until(() => flujo.ai.isThinkingAbout(`Day 2 check ${tag}`), 'main Day 2 call retried after 529 overload');

        const heardOnRetry = lastAiHeard(`Day 2 check ${tag}`);
        expect(heardOnRetry).toContain(`Summary: Standing rule DAY1_RULE_${tag}`);
        expect(heardOnRetry).toContain(`DAY2_FILE_BODY_${tag}`);

        const diskAfterFold = JSON.parse(await fs.readFile(flujo.inDb('conversations', `${chat}.json`), 'utf8')) as {
          contextCheckpoints?: Record<string, { archiveUri?: string }>;
        };
        const checkpoints = Object.values(diskAfterFold.contextCheckpoints ?? {});
        expect(checkpoints.length).toBeGreaterThan(0);
        const archiveUri = (checkpoints.find(c => c.archiveUri)?.archiveUri ?? /flujo:\/\/run\/[^\s)"'\]]+/.exec(heardOnRetry)?.[0] ?? '').replace(/[.,;]+$/, '');
        expect(archiveUri).toMatch(/^flujo:\/\/run\//);

        await flujo.ai.goOn(`Day 2 check ${tag}`, [{
          name: 'read_resource',
          args: { uri: archiveUri, search_text: `Ticket_${tag}` },
        }]);
        await until(() => flujo.ai.isThinkingAbout('INV-7781'), 'read_resource recovered INV-7781 from folded archive');
        await flujo.ai.goOn('INV-7781', `Day 2 complete ${tag}: ticket is INV-7781.`);
        flujo.ai.thinks = false;
        await flujo.rest();

        await until(() => talkMessage(`Day 2 complete ${tag}: ticket is INV-7781.`) !== undefined, 'Day 2 final answer visible');

        // Inspect Details -> AI (Requests.tsx, Cost.tsx / useUsage.ts, RequestDetails.tsx) and Details -> Steps (Steps.tsx)
        const aiPanel = await openDetailsTab('AI');
        await until(
          () => (aiPanel.textContent ?? '').includes('played') && aiPanel.querySelectorAll('li button').length >= 2,
          'Details -> AI shows answerer, usage, and request cards',
        );
        const newestCardBtn = await untilFound(
          () => aiPanel.querySelector<HTMLButtonElement>('li button'),
          'newest request card button in Details -> AI',
        );
        await clickButton(newestCardBtn);
        await until(
          () => {
            const text = detailsPanel()?.textContent ?? '';
            return text.includes('INV-7781') && text.includes(`Day 2 complete ${tag}: ticket is INV-7781.`);
          },
          'RequestDetails shows folded/tool messages and What the AI answered',
        );
        await clickButton(within(detailsPanel()!).getByRole('button', { name: 'Back' }));

        const stepsPanel = await openDetailsTab('Steps');
        await until(
          () => (stepsPanel.textContent ?? '').includes(`Day 2 check ${tag}`),
          'Details -> Steps WorkTree shows turns',
        );

        // Reload directly at ?details=ai and confirm Details opens straight on the AI tab
        page = await page.reload(`/chat?conversation=${encodeURIComponent(chat)}&details=ai`);
        await until(
          () => (detailsPanel()?.querySelectorAll('li button').length ?? 0) >= 2,
          'Details -> AI tab restored directly from URL after reload',
        );
      } finally {
        page.unmount();
      }
    },
  },
];

describe('everyday work that goes on for days — second round on the page', () => {
  it.each(rows)('$what ($state)', async ({ run }) => {
    await run();
  });
});
