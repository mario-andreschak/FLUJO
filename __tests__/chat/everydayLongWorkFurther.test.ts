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
  await flujo.withApps(async () => {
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
  });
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
            ChatStoreProvider as React.ComponentType<{ create: () => ChatStore; children?: React.ReactNode }>,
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
  const sendBtn = await untilFound(
    () => {
      const btn = screen.queryByRole('button', { name: 'Send' });
      return btn && !btn.hasAttribute('disabled') ? btn : null;
    },
    'enabled Send button',
  );
  await clickButton(sendBtn);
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
  await flujo.withApps(async () => {
    registerLongWorkTools();
    await addSecondModel();
  });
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
if (!second) throw new Error('Verifier unavailable');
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
        await flujo.ai.goOn(`card-verify-${tag}`, { refusal: 'Verifier key rejected', status: 400 });
        await until(async () => (await workflowService.listRuns(chat))[0]?.status === 'failed', 'workflow entered failed status');
        await until(() => flujo.ai.isThinkingAbout('Verifier unavailable'), 'failed workflow reported to chat');
        await flujo.ai.goOn('Verifier unavailable', 'Verifier failed; ready to retry.');
        await until(async () => (await open(chat)).row.status === 'completed', 'failure turn settled');

        const goOnFailedCard = await untilFound(
          () => {
            if (!(wfCard.textContent ?? '').includes('Failed')) return null;
            const btn = within(wfCard).queryByRole('button', { name: 'Go on' });
            return btn && !btn.hasAttribute('disabled') ? btn : null;
          },
          'enabled Go on button on failed WorkflowCard',
          4_000,
        );
        await clickButton(goOnFailedCard);
        await until(() => flujo.ai.isThinkingAbout(`card-verify-${tag}`), 'Verifier resumed from failed WorkflowCard Go on without rerunning Gatherer');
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
  {
    what: 'recovers automatically when FLUJO closes in the middle of a local tool call, and asks the person on Start and in the chat with It happened / Do it again / sameForAll when an external tool call was cut off',
    state: 'real stdio opsapp MCP tools running when FLUJO restarts: level never local check vs three level matters external invoice calls approved on ApprovalCard, cut off mid-flight, and settled on WhatGoesOn and DecisionCard across reload',
    run: async () => {
      const tag = `cutoff-${chats}`;
      const encode = (tool: string) =>
        flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
          'backend/execution/flow/handlers/toolNamespace',
        ).encodeToolName('opsapp', tool);

      // Part A: level 'never' local tool call cut off mid-flight -> FLUJO informs the AI and resumes automatically
      const checkLog = path.join(opsDir, `check-${tag}.log`);
      const holdCheck = path.join(opsDir, `hold-check-${tag}`);
      await fs.writeFile(holdCheck, '1', 'utf8');

      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chat, {
        clientId: 'co1',
        text: `run local hour check ${tag}`,
        when: 'now',
        setup: { answerer: { kind: 'ai', id: 'played', name: 'played' }, apps: [{ server: 'opsapp' }], level: 'never' },
      });
      await until(() => flujo.ai.isThinkingAbout(`run local hour check ${tag}`), 'local check turn thinking');
      await flujo.ai.goOn(`run local hour check ${tag}`, [{ name: encode('run_hour_check'), args: { tag } }]);
      await until(async () => (await fs.readFile(checkLog, 'utf8').catch(() => '')).includes(`STARTED:${tag}`), 'run_hour_check started on opsapp');

      let page = await mountPage({ chatId: chat });
      try {
        page = await page.restartAndReload(chat, async () => {
          await fs.rm(holdCheck, { force: true });
        });

        await until(
          () => flujo.ai.isThinkingAbout('FLUJO was closed while this call ran'),
          'AI informed that local tool call was cut off',
        );
        await flujo.ai.goOn('FLUJO was closed while this call ran', [{ name: encode('run_hour_check'), args: { tag } }]);
        await until(() => flujo.ai.isThinkingAbout(`check-ok:${tag}`), 'AI received re-run local check output');
        await flujo.ai.goOn(`check-ok:${tag}`, `Local check recovered ${tag}.`);
        await until(() => talkMessage(`Local check recovered ${tag}.`) !== undefined, 'recovered local check answer visible on page');
        const checkLines = (await fs.readFile(checkLog, 'utf8')).trim().split(/\r?\n/);
        expect(checkLines.filter(l => l === `DONE:${tag}`)).toHaveLength(1);

        // Part B: Three external send_invoice calls (level 'matters') -> approve on ApprovalCard -> cut off mid-flight!
        const invoicesLog = path.join(opsDir, 'invoices.log');
        await fs.writeFile(invoicesLog, '', 'utf8');
        const invIds = [`inv1-${tag}`, `inv2-${tag}`, `inv3-${tag}`] as const;
        const invChats = [`${chat}-inv1`, `${chat}-inv2`, `${chat}-inv3`] as const;
        for (const id of invIds) await fs.writeFile(path.join(opsDir, `hold-${id}`), '1', 'utf8');

        const mattersSetup: ChatSetup = {
          answerer: { kind: 'ai', id: 'played', name: 'played' },
          apps: [{ server: 'opsapp' }],
          level: 'matters',
        };
        for (let i = 0; i < 3; i++) {
          await flujo.api().sendMessage(invChats[i], {
            clientId: `inv-m-${i}`,
            text: `dispatch invoice ${invIds[i]}`,
            when: 'now',
            setup: mattersSetup,
          });
          await until(() => flujo.ai.isThinkingAbout(`dispatch invoice ${invIds[i]}`), `invoice chat ${i + 1} thinking`);
          await flujo.ai.goOn(`dispatch invoice ${invIds[i]}`, [{ name: encode('send_invoice'), args: { invoiceId: invIds[i] } }]);
        }

        // Mount Start (/chat): WhatGoesOn renders waiting ApprovalCards! Click Allow on all 3 so all 3 external calls are running!
        page = await page.reload(null);
        for (let i = 0; i < 3; i++) {
          const allowBtn = await untilFound(
            () => {
              const goesOn = screen.queryByRole('region', { name: 'Waiting or working' });
              return goesOn ? within(goesOn).queryAllByRole('button', { name: 'Allow' })[0] : null;
            },
            `Allow button ${i + 1} in WhatGoesOn on Start`,
          );
          await clickButton(allowBtn);
          await until(
            async () => {
              const text = await fs.readFile(invoicesLog, 'utf8').catch(() => '');
              return invIds.filter(id => text.includes(`ATTEMPT:${id}`)).length >= i + 1;
            },
            `invoice call ${i + 1} actively running on opsapp`,
          );
        }
        expect(await fs.readFile(invoicesLog, 'utf8')).not.toContain('SENT:');

        // Restart FLUJO while all 3 external invoice calls are in flight (releasing hold only on inv3 so Do it again succeeds)
        page = await page.restartAndReload(null, async () => {
          await fs.rm(path.join(opsDir, `hold-${invIds[2]}`), { force: true });
        });

        // Start page WhatGoesOn must render cut-off DecisionCards ("This was cut off while it ran. Did it happen?")
        const goesOnAfterRestart = await untilFound(
          () => screen.queryByRole('region', { name: 'Waiting or working' }),
          'WhatGoesOn region on Start after mid-tool-call restart',
        );
        await until(
          () => (goesOnAfterRestart.textContent ?? '').includes('This was cut off while it ran. Did it happen?'),
          'Cut-off DecisionCard shown on Start WhatGoesOn',
        );

        // Open invChat3 and click "Do it again" (without checking sameForAll): only inv3 runs again and sends!
        page = await page.reload(invChats[2]);
        const doAgainBtn = await untilFound(
          () => screen.queryByRole('button', { name: 'Do it again' }),
          'Do it again button on invChat3 DecisionCard',
        );
        await clickButton(doAgainBtn);
        await until(() => flujo.ai.isThinkingAbout(`invoice-sent:${invIds[2]}`), 'invChat3 re-ran send_invoice and resumed AI');
        await flujo.ai.goOn(`invoice-sent:${invIds[2]}`, `Invoice ${invIds[2]} confirmed sent.`);
        await until(() => talkMessage(`Invoice ${invIds[2]} confirmed sent.`) !== undefined, 'invChat3 final answer shown');

        // Open invChat1: 2 cut-off steps remain (invChat1 and invChat2). Check "The same answer for all 2 steps..." and click "It happened, go on"!
        page = await page.reload(invChats[0]);
        const sameForAllCheckbox = await untilFound(
          () => screen.queryByRole<HTMLInputElement>('checkbox', { name: /The same answer for all 2 steps that were cut off/i }),
          'sameForAll checkbox for remaining 2 cut-off calls',
        );
        await clickButton(sameForAllCheckbox);
        expect(sameForAllCheckbox.checked).toBe(true);
        await clickButton(screen.getByRole('button', { name: 'It happened, go on' }));

        // Both invChat1 and invChat2 resume WITHOUT re-executing send_invoice!
        await until(
          () => flujo.ai.thinkersAbout('This call was cut off while it ran.') >= 2,
          'both invChat1 and invChat2 resumed with happened receipt',
        );
        await flujo.ai.goOn(`dispatch invoice ${invIds[0]}`, `Recorded ${invIds[0]} without resending.`);
        await flujo.ai.goOn(`dispatch invoice ${invIds[1]}`, `Recorded ${invIds[1]} without resending.`);
        flujo.ai.thinks = false;
        await flujo.rest();

        await until(() => talkMessage(`Recorded ${invIds[0]} without resending.`) !== undefined, 'invChat1 answer visible');
        page = await page.reload(invChats[1]);
        await until(() => talkMessage(`Recorded ${invIds[1]} without resending.`) !== undefined, 'invChat2 answer visible after reload');
        expect(screen.queryByText('This was cut off while it ran. Did it happen?')).toBeNull();

        const finalInvoices = (await fs.readFile(invoicesLog, 'utf8')).trim().split(/\r?\n/);
        expect(finalInvoices.filter(l => l === `ATTEMPT:${invIds[0]}`)).toHaveLength(1);
        expect(finalInvoices.filter(l => l === `ATTEMPT:${invIds[1]}`)).toHaveLength(1);
        expect(finalInvoices.filter(l => l === `SENT:${invIds[0]}`)).toHaveLength(0);
        expect(finalInvoices.filter(l => l === `SENT:${invIds[1]}`)).toHaveLength(0);
        expect(finalInvoices.filter(l => l === `ATTEMPT:${invIds[2]}`)).toHaveLength(2);
        expect(finalInvoices.filter(l => l === `SENT:${invIds[2]}`)).toHaveLength(1);
      } finally {
        page.unmount();
      }
    },
  },
  {
    what: 'starts a goal with a file from Start, steers Change / Pause / Go on / Remove in Details -> Goal across two windows, shows 400 error and quiet-round pauses, auto-resumes on a person message, and reaches GOAL ACHIEVED across restart',
    state: '/goal slash command with file on Start MessageBox, Alongside bar opening Details -> Goal, Window 2 live goal updates, 400 provider error pause, 2-quiet-round no_progress pause with lastNote, mid-round restart, and page reload',
    run: async () => {
      const tag = `goal-ui-${chats}`;
      let page = await mountPage({ chatId: null });
      let win2Leave: (() => void) | undefined;
      try {
        // Start (/chat): attach a spec file and submit /goal from MessageBox!
        flujo.ai.thinks = true;
        await act(async () => {
          page.store.addDraftFiles(NEW_CHAT, [new File([`GOAL_SPEC_${tag}`], `spec-${tag}.txt`, { type: 'text/plain' })]);
        });
        await until(() => page.store.getState().uploads.size === 0, 'Start goal spec uploaded');
        await sendFromBox(`/goal keep going until all suites pass ${tag}`);

        const goalChat = await untilFound(() => openedChatInUrl(), 'Start /goal navigated to new chat');
        await until(() => flujo.ai.isThinkingAbout(`keep going until all suites pass ${tag}`), 'initial goal round thinking');
        expect(lastAiHeard(`keep going until all suites pass ${tag}`)).toContain(`GOAL_SPEC_${tag}`);
        await flujo.ai.goOn(`keep going until all suites pass ${tag}`, `Round 1 progress for ${tag}: fixed 2 of 5 suites.`);
        await until(() => flujo.ai.isThinkingAbout(`keep going until all suites pass ${tag}`), 'Round 2 started automatically');

        // Alongside bar above MessageBox opens Details -> Progress -> Goal when clicked!
        const { chatService } = require('@/frontend/services/chat') as typeof import('@/frontend/services/chat');
        const { createChatPageApi } = require('@/frontend/chat/api') as typeof import('@/frontend/chat/api');
        const { createChatStore } = require('@/frontend/chat/store') as typeof import('@/frontend/chat/store');
        const win2 = createChatStore(createChatPageApi(), page.device.storage());
        win2Leave = win2.start();
        win2.openChat(goalChat);

        const alongsideGoalBtn = await untilFound(
          () => [...document.querySelectorAll<HTMLButtonElement>('button')].find(
            b => !b.closest('#chat-details') && (b.textContent ?? '').includes(`keep going until all suites pass ${tag}`),
          ),
          'Alongside goal button above MessageBox',
        );
        await clickButton(alongsideGoalBtn);
        const goalSection = await untilFound(
          () => document.getElementById('chat-details-goal')?.closest('section'),
          'Details -> Goal section opened from Alongside bar',
        );

        // Pause from Details -> Goal while Round 2 finishes, then Window 2 edits goal text and Window 1 updates live!
        await clickButton(await untilFound(() => within(goalSection).queryByRole('button', { name: 'Pause' }), 'Pause button in Goal'));
        await flujo.ai.goOn(`keep going until all suites pass ${tag}`, `Round 2 finished before pause ${tag}.`);
        await until(() => within(goalSection).queryByRole('button', { name: 'Go on' }) !== null, 'Goal paused in UI');

        await chatService.setChatGoal(goalChat, `window2 updated goal ${tag}`);
        await until(() => (goalSection.textContent ?? '').includes(`window2 updated goal ${tag}`), 'Window 1 Goal synced live from Window 2');
        await until(() => flujo.ai.isThinkingAbout(`window2 updated goal ${tag}`), 'Window 2 setChatGoal started round');
        await flujo.ai.goOn(`window2 updated goal ${tag}`, { refusal: 'Invalid parameter in schema', status: 400 });

        // 400 permanent error pauses the goal and displays the error detail in Details -> Goal!
        await until(
          () => (goalSection.textContent ?? '').includes('Invalid parameter in schema') && within(goalSection).queryByRole('button', { name: 'Go on' }) !== null,
          '400 failure detail and Go on shown in Details -> Goal',
        );

        // Edit goal via Change -> Save in Details -> Goal (saving immediately activates and starts the new goal!)
        await clickButton(within(goalSection).getByRole('button', { name: 'Change' }));
        const goalInput = within(goalSection).getByRole<HTMLTextAreaElement>('textbox');
        await act(async () => {
          fireEvent.change(goalInput, { target: { value: `ui edited goal ${tag}` } });
        });
        await clickButton(within(goalSection).getByRole('button', { name: 'Save' }));
        await until(() => (goalSection.textContent ?? '').includes(`ui edited goal ${tag}`), 'edited goal text shown');
        await until(() => flujo.ai.isThinkingAbout(`ui edited goal ${tag}`), 'Save started new goal round');

        // Agent replies GOAL BLOCKED -> goal pauses waiting for person -> person sends a message -> goal automatically resumes!
        await flujo.ai.goOn(`ui edited goal ${tag}`, `Waiting on staging URL ${tag}.\nGOAL BLOCKED: Need staging URL`);
        await until(
          () => (goalSection.textContent ?? '').includes('Need staging URL') && within(goalSection).queryByRole('button', { name: 'Go on' }) !== null,
          'GOAL BLOCKED paused goal and showed detail in Details -> Goal',
        );

        await sendFromBox(`person nudge resumes goal ${tag}: https://staging.local`);
        await until(() => flujo.ai.isThinkingAbout(`person nudge resumes goal ${tag}`), 'person nudge thinking');
        await flujo.ai.goOn(`person nudge resumes goal ${tag}`, 'Thanks, staging URL received.');

        // Two identical quiet rounds pause with no_progress + lastNote (advance Date.now past the 60s quiet-round backoff without waiting 60 real seconds)
        await until(() => flujo.ai.isThinkingAbout(`ui edited goal ${tag}`), 'quiet round 1 after person nudge');
        await flujo.ai.goOn(`ui edited goal ${tag}`, `QuietSameNote_${tag}`);
        await until(async () => (await chatService.getChatGoal(goalChat))?.quietRounds === 1, 'quietRounds reached 1');

        const realNow = Date.now.bind(Date);
        const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => realNow() + 120_000);
        try {
          void flujo.withApps(() =>
            flujo.part<typeof import('@/backend/services/chatGoals/chatGoalRuntime')>(
              'backend/services/chatGoals/chatGoalRuntime',
            ).checkChatGoal(goalChat),
          );
          await until(() => flujo.ai.isThinkingAbout(`ui edited goal ${tag}`), 'quiet round 2 triggered after backoff');
        } finally {
          nowSpy.mockRestore();
        }
        await flujo.ai.goOn(`ui edited goal ${tag}`, `QuietSameNote_${tag}`);

        await until(
          () => (goalSection.textContent ?? '').includes(`QuietSameNote_${tag}`) && within(goalSection).queryByRole('button', { name: 'Go on' }) !== null,
          '2 quiet rounds paused goal and showed lastNote in Details -> Goal',
        );

        // Click Go on -> restart FLUJO mid-round -> resumed round says GOAL ACHIEVED -> Remove goal and verify reload!
        await clickButton(within(goalSection).getByRole('button', { name: 'Go on' }));
        await until(() => flujo.ai.isThinkingAbout(`ui edited goal ${tag}`), 'resumed round thinking before restart');

        win2Leave();
        win2Leave = undefined;
        page = await page.restartAndReload(goalChat);

        await until(() => flujo.ai.isThinkingAbout(`ui edited goal ${tag}`), 'goal round resumed after FLUJO restart');
        await flujo.ai.goOn(`ui edited goal ${tag}`, `All 5 suites green for ${tag}.\nGOAL ACHIEVED`);
        flujo.ai.thinks = false;
        await flujo.rest();

        const { chatService: reloadedChatService } = require('@/frontend/services/chat') as typeof import('@/frontend/services/chat');
        const reloadedProgress = await openDetailsTab('Progress');
        const reloadedGoal = await untilFound(
          () => reloadedProgress.querySelector('#chat-details-goal')?.closest('section'),
          'Goal section after restart',
        );
        await until(() => /Reached/i.test(reloadedGoal.textContent ?? ''), 'Goal reached status shown in Details -> Goal');

        await clickButton(within(reloadedGoal).getByRole('button', { name: 'Remove' }));
        await until(async () => (await reloadedChatService.getChatGoal(goalChat)) === null, 'Goal removed on server');

        page = await page.reload(goalChat);
        await until(() => talkMessage(`All 5 suites green for ${tag}.`) !== undefined, 'final talk kept after reload');
        const afterRemoveProgress = await openDetailsTab('Progress');
        await until(
          () => within(afterRemoveProgress).queryByRole('button', { name: 'Set a goal' }) !== null
            && within(afterRemoveProgress).queryByRole('button', { name: 'Remove' }) === null,
          'removed goal stays removed after page reload',
        );
      } finally {
        win2Leave?.();
        page.unmount();
      }
    },
  },
  {
    what: 'greets the person next morning on Start with SinceLastVisit, WhatGoesOn Human approval and FailedChats Put all away, NewAnswers unread automations, PausedCard Use another AI, and ChatElsewhere',
    state: '3-hour away visit, waiting Human gate, two failed chats grouped in FailedChats, four unread scheduled automation runs in NewAnswers, usage-limit PausedCard switched to Played Two, and missing~/machine~ ChatElsewhere across reload',
    run: async () => {
      const tag = `morning-${chats}`;
      const { writeWorkspaceUiPreference } = require('@/frontend/hooks/useUiPreference') as typeof import('@/frontend/hooks/useUiPreference');
      writeWorkspaceUiPreference('flujo-ui:visits', { hereAt: Date.now() - 3 * 3_600_000 });
      await flujo.api().list({});

      // 1. Multi-step agent waiting at a Human approval step overnight
      const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
      const mkNode = (id: string, type: string, properties: Record<string, unknown> = {}) =>
        ({ id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } });
      const gateFlowId = `morning-gate-${chats}`;
      await flowService.saveFlow({
        id: gateFlowId,
        name: `Morning Gate ${tag}`,
        nodes: [
          mkNode('start', 'start'),
          mkNode('gate', 'human', { mode: 'approval', prompt: `Ship release ${tag}?`, timeoutMinutes: 120 }),
          mkNode('ship', 'process', { boundModel: 'played', promptTemplate: `Shipped release ${tag}.` }),
        ],
        edges: [
          { id: 'e1', source: 'start', target: 'gate', data: { edgeType: 'standard' } },
          { id: 'e2', source: 'gate', target: 'ship', data: { edgeType: 'standard' } },
        ],
      } as unknown as Flow);

      const gateChat = `${chat}-gate`;
      await flujo.api().sendMessage(gateChat, {
        clientId: 'mg1',
        text: `prepare release ${tag}`,
        when: 'now',
        setup: { answerer: { kind: 'agent', id: gateFlowId, name: `Morning Gate ${tag}` }, apps: [], level: 'never' },
      });
      await flujo.rest();

      // 2. Two chats fail permanently overnight so WhatGoesOn groups them into FailedChats
      const failChat1 = `${chat}-fail1`;
      const failChat2 = `${chat}-fail2`;
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(failChat1, { clientId: 'mf1', text: `fail one ${tag}`, when: 'now', setup: realSetup });
      await until(() => flujo.ai.isThinkingAbout(`fail one ${tag}`), 'failChat1 thinking');
      await flujo.ai.goOn(`fail one ${tag}`, { status: 401, refusal: 'Invalid API key' });
      await flujo.api().sendMessage(failChat2, { clientId: 'mf2', text: `fail two ${tag}`, when: 'now', setup: realSetup });
      await until(() => flujo.ai.isThinkingAbout(`fail two ${tag}`), 'failChat2 thinking');
      await flujo.ai.goOn(`fail two ${tag}`, { status: 401, refusal: 'Invalid API key' });
      await flujo.rest();

      // 3. One chat hits a 2-hour plan usage limit so it parks with resumesAt -> PausedCard!
      const pausedChat = `${chat}-plan`;
      await flujo.api().sendMessage(pausedChat, { clientId: 'mp1', text: `plan exhausted ${tag}`, when: 'now', setup: realSetup });
      await until(() => flujo.ai.isThinkingAbout(`plan exhausted ${tag}`), 'pausedChat thinking');
      await flujo.ai.goOn(`plan exhausted ${tag}`, { status: 403, refusal: 'You have reached your usage limit. Try again in 2 hours.' });
      await flujo.rest();
      expect((await open(pausedChat)).row.resumesAt).toBeGreaterThan(Date.now());

      // 4. Four scheduled automation chats finish overnight while the person is away -> NewAnswers shows 3 + "1 more"!
      flujo.ai.thinks = false;
      const runFlow = flujo.part<typeof import('@/backend/execution/flow/runFlow')>('backend/execution/flow/runFlow').runFlow;
      const autoChats: string[] = [];
      for (let i = 1; i <= 4; i++) {
        const autoChatId = `${chat}-auto-${i}`;
        autoChats.push(autoChatId);
        await flujo.withApps(() =>
          runFlow({
            conversationId: autoChatId,
            flowId: 'agent',
            prompt: `Nightly digest ${i} for ${tag}`,
            source: 'schedule',
            plannedExecutionId: `auto-plan-${tag}-${i}`,
            plannedExecutionName: `Nightly Digest ${i} ${tag}`,
            mode: 'conversation',
            flujo: true,
            userTurn: true,
          }),
        );
      }
      await flujo.rest();

      // Mount Start (/chat) next morning!
      let page = await mountPage({ chatId: null });
      try {
        // SinceLastVisit renders overnight summary link ("...: ... finished, ... waiting, ... failed")
        await untilFound(
          () => [...document.querySelectorAll<HTMLElement>('a')].find(a => /finished|waiting|failed/i.test(a.textContent ?? '') && a.getAttribute('href')?.includes('newsFrom=')),
          'SinceLastVisit summary link on Start',
        );

        // WhatGoesOn renders both the waiting Human gate ("Approve") and FailedChats ("Put all away")!
        const goesOn = await untilFound(
          () => screen.queryByRole('region', { name: 'Waiting or working' }),
          'WhatGoesOn region on Start',
        );
        const approveBtn = await untilFound(
          () => within(goesOn).queryByRole('button', { name: 'Approve' }),
          'Approve button for Human step on Start WhatGoesOn',
        );
        await untilFound(
          () => within(goesOn).queryByRole('button', { name: 'Put all away' }),
          'Put all away button on FailedChats card',
        );
        await clickButton(approveBtn);
        await until(async () => (await open(gateChat)).row.status === 'completed', 'Human gate chat completed after Approve');
        await flujo.rest();

        const putAllAwayBtn = await untilFound(
          () => screen.queryByRole('button', { name: 'Put all away' }),
          'Put all away button on FailedChats card',
        );
        await clickButton(putAllAwayBtn);
        await until(
          () => screen.queryByRole('button', { name: 'Put all away' }) === null,
          'FailedChats dismissed from Start WhatGoesOn after Put all away',
        );

        // NewAnswers renders 3 unread automations + "1 new" link; clicking one opens it and marks it seen!
        const newAnswersRegion = await untilFound(
          () => screen.queryByRole('region', { name: 'New answers' }),
          'NewAnswers region on Start',
        );
        expect(newAnswersRegion.textContent ?? '').toContain('1 new');
        const newestAutoTitle = `Nightly Digest 4 ${tag}`;
        const autoRowBtn = await untilFound(
          () => [...newAnswersRegion.querySelectorAll<HTMLElement>('[role="button"], button')].find(el => (el.textContent ?? '').includes(newestAutoTitle)),
          '4th unread automation row in NewAnswers',
        );
        await clickButton(autoRowBtn);
        await until(() => openedChatInUrl() === autoChats[3], 'clicking NewAnswers item opened automation chat');

        // Return to Start: the opened automation is now seen, so "1 new" is gone (only 3 unread remain)!
        page = await page.reload(null);
        const newAnswersAfterSeen = await untilFound(
          () => screen.queryByRole('region', { name: 'New answers' }),
          'NewAnswers after marking 1 seen',
        );
        await until(() => !(newAnswersAfterSeen.textContent ?? '').includes('1 new'), 'seen automation removed from NewAnswers');

        // Open pausedChat: PausedCard says plan is used up -> click "Use another AI" -> pick "Played Two" -> click "Go on"!
        flujo.ai.thinks = true;
        page = await page.reload(pausedChat);
        const useOtherAiBtn = await untilFound(
          () => screen.queryByRole('button', { name: 'Use another AI' }),
          'Use another AI button on PausedCard',
        );
        await clickButton(useOtherAiBtn);
        const whoCombo = await untilFound(
          () => screen.queryByRole('combobox', { name: /Who answers/i }),
          'Who answers selector in OtherAi',
        );
        await act(async () => {
          fireEvent.mouseDown(whoCombo);
        });
        const playedTwoOption = await untilFound(
          () => screen.queryByRole('option', { name: 'Played Two' }),
          'Played Two option in AnswererField',
        );
        await clickButton(playedTwoOption);
        await clickButton(screen.getByRole('button', { name: 'Go on' }));

        await until(() => flujo.ai.isThinkingAbout(`plan exhausted ${tag}`), 'Paused chat resumed immediately on Played Two');
        await flujo.ai.goOn(`plan exhausted ${tag}`, `Answered by Played Two for ${tag}.`);
        flujo.ai.thinks = false;
        await flujo.rest();
        await until(() => talkMessage(`Answered by Played Two for ${tag}.`) !== undefined, 'Played Two answer shown on page');

        // Open missing~ and remote machine~ conversations to verify ChatElsewhere renders cleanly without crashing!
        page = await page.reload('missing~orphaned-task');
        await until(
          () => screen.queryByText('Nothing to do here any more.') !== null,
          'ChatElsewhere solved status rendered for missing~ conversation',
        );
        expect(screen.queryByRole('button', { name: 'Open it there' })).toBeNull();
        page = await page.reload('m_aaaaaaaaaaaaaaaaaaaaaaaaaa~remote-job');
        await until(
          () => screen.queryByText('Nothing waits for you in this chat.') !== null
            && screen.queryByRole('button', { name: 'Open it there' }) !== null,
          'ChatElsewhere status and Open it there button rendered for linked-machine conversation',
        );
      } finally {
        page.unmount();
      }
    },
  },
  {
    what: 'handles a 1-year-old 3,000-message chat with 25 helpers and a 26-helper workflow in Details LongList Show more, WorkflowDetails big-job note, Steps EarlierWork, and a new turn across two windows',
    state: '1-year-old 3,000-message conversation with 25 helper chats (Show more (5)), 26-helper workflow run (isLargeWorkflow), Steps pagination, and fresh turn synced to a second window across reload',
    run: async () => {
      const tag = `year-3k-${chats}`;
      const oneYearAgo = Date.now() - 366 * 86_400_000;
      const oldChat = `${chat}-year`;

      const { persistConversationAtRest } = flujo.part<typeof import('@/backend/execution/flow/persistConversationState')>(
        'backend/execution/flow/persistConversationState',
      );
      const threeKMessages = Array.from({ length: 3_000 }, (_, i) => ({
        id: `ym-${i + 1}`,
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: `Year-old turn ${i + 1} of 3000 (${tag})`,
        timestamp: oneYearAgo + i * 1_000,
        ...(i % 2 === 1 ? { processNodeId: 'work' } : {}),
      }));
      await persistConversationAtRest(oldChat, {
        conversationId: oldChat,
        title: `Year-Old Project ${tag}`,
        flowId: 'agent',
        source: 'chat',
        status: 'completed',
        messages: threeKMessages,
        createdAt: oneYearAgo,
        updatedAt: oneYearAgo + 3_000_000,
      } as never);

      // Persist 25 child helper conversations so Details -> Progress -> Helpers renders 20 + "Show more (5)"!
      for (let h = 1; h <= 25; h++) {
        const hid = `${oldChat}-h-${h}`;
        await persistConversationAtRest(hid, {
          conversationId: hid,
          parentConversationId: oldChat,
          parentRunId: oldChat,
          rootConversationId: oldChat,
          title: `Helper #${String(h).padStart(2, '0')} ${tag}`,
          flowId: 'agent',
          source: 'subflow',
          status: 'completed',
          messages: [
            { id: `hu-${h}`, role: 'user', content: `helper task ${h}`, timestamp: oneYearAgo + h * 100 },
            { id: `ha-${h}`, role: 'assistant', content: `helper done ${h}`, timestamp: oneYearAgo + h * 100 + 50 },
          ],
          createdAt: oneYearAgo + h * 100,
          updatedAt: oneYearAgo + h * 100 + 50,
        } as never);
      }

      // Save a 26-helper completed workflow run on oldChat so WorkflowDetails renders the large-workflow notice (> 25 helpers)!
      const { saveWorkflowRun } = flujo.part<typeof import('@/backend/execution/flow/ultracode/workflowRunLog')>(
        'backend/execution/flow/ultracode/workflowRunLog',
      );
      const bigRunId = `big-wf-${tag}`;
      await saveWorkflowRun({
        version: 1,
        runId: bigRunId,
        conversationId: oldChat,
        script: 'export const meta = { name: "Mega" };',
        meta: {
          name: `Mega Migration ${tag}`,
          description: '26 parallel helpers',
          phases: [{ title: 'Batch' }],
        },
        args: null,
        budgetTotal: null,
        enteredPhases: ['Batch'],
        status: 'completed',
        helpersStarted: 26,
        ownerId: 'owner-1',
        executions: 1,
        createdAt: oneYearAgo + 10_000,
        updatedAt: oneYearAgo + 20_000,
        finishedAt: oneYearAgo + 20_000,
        usage: { inputTokens: 12_000, outputTokens: 4_000 },
        calls: Array.from({ length: 26 }, (_, idx) => ({
          position: idx,
          key: `h#${idx}`,
          kind: 'agent' as const,
          label: `BatchWorker ${idx + 1}`,
          phase: 'Batch',
          state: 'completed' as const,
          childConversationId: idx < 25 ? `${oldChat}-h-${idx + 1}` : undefined,
          startedAt: oneYearAgo + 10_000 + idx * 10,
          endedAt: oneYearAgo + 11_000 + idx * 10,
          attempts: 1,
          usage: { inputTokens: 400, outputTokens: 150 },
        })),
        logs: [],
      });

      const { createChatPageApi } = require('@/frontend/chat/api') as typeof import('@/frontend/chat/api');
      const { createChatStore } = require('@/frontend/chat/store') as typeof import('@/frontend/chat/store');
      let page = await mountPage({ chatId: oldChat });
      const win2 = createChatStore(createChatPageApi(), new StandInDevice().storage());
      win2.openChat(oldChat);
      const win2Leave = win2.start();
      try {
        await until(() => talkMessage(`Year-old turn 3000 of 3000 (${tag})`) !== undefined, 'newest message of 3,000-message chat loaded');

        // Details -> Progress: Helpers LongList shows 20 rows and "Show more (5)" button -> click it to show all 25!
        const progressPanel = await openDetailsTab('Progress');
        const showMoreHelpersBtn = await untilFound(
          () => within(progressPanel).queryByRole('button', { name: 'Show more (5)' }),
          'Show more (5) button on 25-helper LongList',
        );
        await clickButton(showMoreHelpersBtn);
        await until(
          () => (progressPanel.textContent ?? '').includes(`Helper #01 ${tag}`) && (progressPanel.textContent ?? '').includes(`Helper #25 ${tag}`),
          'all 25 helpers revealed after clicking Show more (5)',
        );

        // Open 26-helper workflow in WorkflowDetails -> verify big-job notice ("This is a big job: many helpers or many tokens.")!
        const megaWfBtn = await untilFound(
          () => [...progressPanel.querySelectorAll<HTMLButtonElement>('button')].find(b => (b.textContent ?? '').includes(`Mega Migration ${tag}`)),
          'Mega Migration workflow card in Details -> Progress',
        );
        await clickButton(megaWfBtn);
        await until(
          () => (detailsPanel()?.textContent ?? '').includes('This is a big job: many helpers or many tokens.'),
          'WorkflowDetails renders large-workflow warning for 26 helpers',
        );
        await clickButton(within(detailsPanel()!).getByRole('button', { name: 'Back' }));

        // Switch to Details -> Steps: verify WorkTree renders and EarlierWork loads older turns of the 3,000-message chat!
        const stepsPanel = await openDetailsTab('Steps');
        const earlierBtn = await untilFound(
          () => [...stepsPanel.querySelectorAll<HTMLButtonElement>('button')].find(b => /earlier|more|older/i.test(b.textContent ?? '')),
          'EarlierWork button in Details -> Steps on 3,000-message chat',
        );
        await clickButton(earlierBtn);

        // Send a brand-new message on the 1-year-old 3,000-message chat while Window 2 watches, then reload!
        await until(
          () => win2.getState().connected
            && (win2.getState().chats.get(oldChat)?.pages.length ?? 0) > 0
            && win2.getState().rows.get(oldChat) !== undefined,
          'Window 2 connected and opened 3,000-message chat',
        );
        const updatedBefore = win2.getState().rows.get(oldChat)!.updatedAt;
        flujo.ai.thinks = true;
        await sendFromBox(`Year-2 follow-up ${tag}`);
        await until(() => flujo.ai.isThinkingAbout(`Year-2 follow-up ${tag}`), '3,001st turn reached AI on server', 30_000);
        await flujo.ai.goOn(`Year-2 follow-up ${tag}`, `Year-2 reply ${tag}.`);
        flujo.ai.thinks = false;
        await flujo.rest();
        await until(() => talkMessage(`Year-2 reply ${tag}.`) !== undefined, 'new turn visible on 1-year-old chat');
        await until(
          () => (win2.getState().rows.get(oldChat)?.updatedAt ?? 0) > updatedBefore
            && win2.getState().chats.get(oldChat)?.pages.some(p => p.messages.some(m => textOf(m).includes(`Year-2 reply ${tag}.`))) === true,
          'Window 2 row and pages received live turn on 3,000-message chat',
        );

        page = await page.reload(oldChat);
        await until(() => talkMessage(`Year-2 follow-up ${tag}`) !== undefined, '3,001st turn preserved after reload');
      } finally {
        win2Leave();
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
