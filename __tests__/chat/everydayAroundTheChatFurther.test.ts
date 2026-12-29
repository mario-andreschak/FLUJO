/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
/**
 * Second-round everyday combinations around the chats: the real Start page,
 * Tickets, "Needs you", Bring in, Packages, Chat list, Search, Filter/Group,
 * Trash & Undo, Projects, Workspaces, and two open windows in jsdom against
 * the real FLUJO server — across reloads, restarts, background agent changes,
 * slow or failing AIs, year-old data, and thousands of items.
 */
const nodeGlobal = (Buffer.constructor as FunctionConstructor)('return globalThis')() as Record<string, unknown>;
for (const key of Object.getOwnPropertyNames(nodeGlobal)) {
  if (!(key in globalThis)) {
    const desc = Object.getOwnPropertyDescriptor(nodeGlobal, key);
    if (desc) Object.defineProperty(globalThis, key, desc);
  }
}
for (const nodeKey of ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'AbortController', 'AbortSignal', 'Blob', 'File'] as const) {
  Object.defineProperty(globalThis, nodeKey, { value: nodeGlobal[nodeKey], configurable: true, writable: true });
}
(globalThis.performance as unknown as { markResourceTiming?: () => void }).markResourceTiming ??= () => undefined;

import '../../jest.setup.jsdom';
import React from 'react';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { act, cleanup, configure, fireEvent, render, within } from '@testing-library/react';
import type { ChatStore } from '@/frontend/chat/store';
import { flowService } from '@/frontend/services/flow';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { isAtWork, type BringingIn, type BringingInNow } from '@/shared/types/broughtChats';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { StorageKey } from '@/shared/types/storage';
import { StandInDevice } from '../frontend/chat/standInServer';
import { letTheBrowserMeasure } from '../helpers/browserParts';
import { RealChatServer } from '../helpers/realChatServer';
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
  for (const nodeKey of ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'AbortController', 'AbortSignal', 'Blob', 'File'] as const) {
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
jest.mock('next/navigation', () => {
  const nav = jest.requireActual('../frontend/components/chatList/navigation') as typeof import('../frontend/components/chatList/navigation');
  return {
    ...nav,
    useRouter: () => ({
      ...nav.useRouter(),
      replace: (href: string) => window.history.replaceState(null, '', href),
      back: () => window.history.back(),
      refresh: () => undefined,
    }),
  };
});
jest.mock('next/link', () => {
  const ReactActual = jest.requireActual('react') as typeof import('react');
  return {
    __esModule: true,
    default: ReactActual.forwardRef<HTMLAnchorElement, React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }>(
      function MockNextLink({ href, onClick, target, ...props }, ref) {
        return ReactActual.createElement('a', {
          ...props,
          ref,
          href,
          target,
          onClick: (event: React.MouseEvent<HTMLAnchorElement>) => {
            onClick?.(event);
            if (!event.defaultPrevented && !target && typeof href === 'string' && href.startsWith('/')) {
              event.preventDefault();
              window.history.pushState(null, '', href);
            }
          },
        });
      },
    ),
  };
});
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));
jest.mock('@/frontend/components/UsageSignalNotice', () => ({ __esModule: true, default: () => null }));

jest.setTimeout(240_000);

const h = React.createElement;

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

const FORM_APP_SOURCE = `
import { createInterface } from 'node:readline';
const pending = new Map();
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
  if (method === 'initialize') {
    send({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'formapp', version: '1.0.0' } } });
  } else if (method === 'tools/list') {
    send({ id, result: { tools: [
      { name: 'ask_form', description: 'Ask a shipping form', inputSchema: { type: 'object', properties: {} } },
      { name: 'ping_app', description: 'Ping helper', inputSchema: { type: 'object', properties: {} } },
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
let realFetch: typeof fetch;
let hasPersonaDispatches = false;
let restoreMedia: (() => void) | undefined;
let seq = 0;
const nextId = (prefix: string) => `${prefix}-${(seq += 1)}`;
const createdWorkspaces: string[] = [];
const tempDirs: string[] = [];

function mkNode(id: string, type: string, properties: Record<string, unknown> = {}) {
  return { id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } };
}

async function addSecondModel(): Promise<void> {
  const { loadItem, saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
  const models = await loadItem<Array<Record<string, unknown>>>(StorageKey.MODELS, []);
  const played = models[0];
  await saveItem(StorageKey.MODELS, [...models, { ...played, id: 'played-two', name: 'Played Two' }]);
}

async function registerFormApp(): Promise<void> {
  const folder = flujo.inDb('..', 'mcp-servers', 'formapp');
  await fs.mkdir(folder, { recursive: true });
  const program = path.join(folder, 'server.mjs');
  await fs.writeFile(program, FORM_APP_SOURCE, 'utf8');
  await flujo.withApps(apps =>
    apps.updateServerConfig(
      'formapp',
      {
        name: 'formapp',
        transport: 'stdio',
        command: process.execPath,
        args: [program],
        rootPath: folder,
        disabled: false,
      } as unknown as MCPServerConfig,
      { add: true },
    ),
  );
}

function lastAiHeard(tag: string): string {
  const candidates = flujo.ai.told.map(raw => {
    try {
      const messages = JSON.parse(raw) as Array<{ content?: unknown }>;
      return messages.map(m => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n');
    } catch {
      return raw;
    }
  });
  return candidates.findLast(said => said.includes(tag)) ?? '';
}

const open = (id: string, limit = 1_000) => flujo.api().openChat(id, { limit });

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `flujo-around2-${prefix}-`));
  tempDirs.push(dir);
  return dir;
}

function gitIn(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Lena',
      GIT_AUTHOR_EMAIL: 'lena@example.com',
      GIT_COMMITTER_NAME: 'Lena',
      GIT_COMMITTER_EMAIL: 'lena@example.com',
    },
  }).trim();
}

async function createPersona(name: string): Promise<{ id: string; name: string }> {
  hasPersonaDispatches = true;
  const { ensureTestRole, TEST_ROLE_VERSION_ID } = require('../enduringAgents/fixtures/personaFactory') as typeof import('../enduringAgents/fixtures/personaFactory');
  await ensureTestRole();
  const created = await fetch('/v1/personas', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name,
      roleVersionId: TEST_ROLE_VERSION_ID,
      idempotencyKey: `key-${name}-${randomUUID()}`,
      autonomyLevel: 'locked',
    }),
  });
  expect(created.status).toBe(201);
  return ((await created.json()) as { persona: { id: string; name: string } }).persona;
}

async function settlePersonas(): Promise<void> {
  if (!hasPersonaDispatches) return;
  const dispatcher = flujo.part<typeof import('@/backend/services/enduringAgents/personaDispatcher')>(
    'backend/services/enduringAgents/personaDispatcher',
  );
  await waitUntil(
    async () => {
      await dispatcher.reconcilePersonaFlowDispatches();
      return (await dispatcher.listPersonaFlowDispatches()).every(
        ({ state }) => state !== 'queued' && state !== 'running',
      );
    },
    { waitingFor: 'persona dispatches to settle' },
  );
  await flujo
    .part<typeof import('@/backend/services/enduringAgents/behaviorMaintenance')>(
      'backend/services/enduringAgents/behaviorMaintenance',
    )
    .reconcileBehaviorMaintenanceRuns();
  await flujo.rest();
}

async function withWorkspace<T>(workspace: string, work: () => Promise<T>): Promise<T> {
  const prevFetch = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    if (typeof input === 'string' && (input.startsWith('/api/') || input.startsWith('/v1/'))) {
      return realFetch(withWorkspaceUrl(input, workspace), init);
    }
    return realFetch(input, init);
  }) as typeof fetch;
  flowService.forgetFlows();
  try {
    return await work();
  } finally {
    globalThis.fetch = prevFetch;
    flowService.forgetFlows();
  }
}

async function createWorkspace(title: string): Promise<string> {
  const res = await realFetch('/api/workspaces', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: title }),
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as { workspace: { name: string } };
  createdWorkspaces.push(body.workspace.name);
  return body.workspace.name;
}

async function waitForImportFinished(): Promise<BringingIn> {
  let latest: BringingIn | undefined;
  await waitUntil(
    async () => {
      const res = await fetch('/api/chat-imports', { cache: 'no-store' });
      const body = (await res.json()) as BringingInNow;
      latest = body.imports[0];
      return latest !== undefined && !isAtWork(latest);
    },
    { waitingFor: 'chat import job to finish' },
  );
  return latest!;
}

async function restartFlujo(meanwhile?: () => Promise<void>): Promise<void> {
  await flujo.restart(meanwhile);
  realFetch = globalThis.fetch;
  flowService.forgetFlows();
}

const openedChatInUrl = () => new URLSearchParams(window.location.search).get('conversation');

interface MountedChatWindow {
  container: HTMLElement;
  store: ChatStore;
  device: StandInDevice;
  unmount: () => void;
  reload: (atUrl?: string) => Promise<MountedChatWindow>;
  restartAndReload: (atUrl?: string) => Promise<MountedChatWindow>;
}

async function mountChatWindow(options: {
  url?: string;
  device?: StandInDevice;
  separateContainer?: boolean;
} = {}): Promise<MountedChatWindow> {
  const device = options.device ?? new StandInDevice();
  if (options.url !== undefined) {
    window.history.replaceState(null, '', options.url);
  }
  const { createChatPageApi } = require('@/frontend/chat/api') as typeof import('@/frontend/chat/api');
  const { createChatStore } = require('@/frontend/chat/store') as typeof import('@/frontend/chat/store');
  const { ChatStoreProvider } = require('@/frontend/chat/store/react') as typeof import('@/frontend/chat/store/react');
  const { FrameWithChats } = require('@/frontend/chat/ChatFrame') as typeof import('@/frontend/chat/ChatFrame');
  const { ChatPage } = require('@/frontend/chat/ChatPage') as typeof import('@/frontend/chat/ChatPage');
  const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
  const StorageContext = (require('@/frontend/contexts/StorageContext') as typeof import('@/frontend/contexts/StorageContext')).default;

  const hostEl = options.separateContainer ? document.body.appendChild(document.createElement('div')) : undefined;
  const store = createChatStore(createChatPageApi(), device.storage());
  let rendered!: ReturnType<typeof render>;
  await act(async () => {
    rendered = render(
      h(
        I18nProvider,
        null,
        h(
          StorageContext.Provider,
          { value: { settings: {}, globalEnvVars: {}, updateSettings: async () => undefined } as never },
          h(ChatStoreProvider, { create: () => store, children: h(FrameWithChats, null, h(ChatPage)) }),
        ),
      ),
      hostEl ? { container: hostEl } : undefined,
    );
  });

  const close = () => {
    rendered.unmount();
    hostEl?.remove();
  };

  return {
    container: rendered.container,
    store,
    device,
    unmount: close,
    async reload(atUrl) {
      const target = atUrl ?? `${window.location.pathname}${window.location.search}`;
      close();
      return mountChatWindow({ url: target, device, separateContainer: options.separateContainer });
    },
    async restartAndReload(atUrl) {
      const target = atUrl ?? `${window.location.pathname}${window.location.search}`;
      close();
      await restartFlujo();
      return mountChatWindow({ url: target, device, separateContainer: options.separateContainer });
    },
  };
}

const until = (reached: () => boolean | Promise<boolean>, waitingFor: string, timeoutMs?: number) =>
  waitUntil(reached, { waitingFor, timeoutMs });

async function untilFound<T>(find: () => T | null | undefined | false, waitingFor: string, timeoutMs?: number): Promise<T> {
  let latest: T | null | undefined | false;
  await waitUntil(() => {
    latest = find();
    return Boolean(latest);
  }, { waitingFor, timeoutMs });
  return latest as T;
}

async function clickButton(element: HTMLElement): Promise<void> {
  await act(async () => {
    fireEvent.pointerDown(element);
    fireEvent.mouseDown(element);
    element.focus();
    fireEvent.click(element);
  });
}

async function typeInField(field: HTMLElement, value: string): Promise<void> {
  await act(async () => {
    field.focus();
    fireEvent.change(field, { target: { value } });
  });
}

beforeAll(async () => {
  configure({ defaultHidden: true, asyncUtilTimeout: 60_000, getElementError: message => new Error((message ?? 'Element query failed').split('\n')[0]) });
  letTheBrowserMeasure();
  URL.createObjectURL = jest.fn(() => 'blob:flujo-around2');
  URL.revokeObjectURL = jest.fn();
  Object.assign(globalThis, { XMLHttpRequest: FetchXmlHttpRequest });
  Object.assign(window, { XMLHttpRequest: FetchXmlHttpRequest });
  flujo = await RealChatServer.start();
  realFetch = globalThis.fetch;
  const { passphrase, unlockPrivateFixtureInCurrentWorkspace } = require('../utils/privateProfileFixture') as typeof import('../utils/privateProfileFixture');
  const { ensureTestRole } = require('../enduringAgents/fixtures/personaFactory') as typeof import('../enduringAgents/fixtures/personaFactory');
  await unlockPrivateFixtureInCurrentWorkspace();
  flujo.passphrase = passphrase;
  await ensureTestRole();
  await addSecondModel();
  await registerFormApp();
});

beforeEach(() => {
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
  flujo.ai.thinks = false;
  flujo.ai.finishAll();
  const openMatters = (await flujo.api().needsYou().catch(() => ({ matters: [] }))).matters;
  for (const m of openMatters) {
    const action = (['reject', 'decline', 'cancel'] as const).find(a => m.actions.includes(a));
    if (action) await flujo.api().answerMatter(m.id, { action }).catch(() => undefined);
  }
  flujo.ai.finishAll();
  await flujo.rest();
  await settlePersonas();
});

afterAll(async () => {
  cleanup();
  for (const ws of createdWorkspaces) {
    await realFetch('/api/workspaces', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: ws }),
    }).catch(() => undefined);
    await realFetch(`/api/workspaces/deleted/${encodeURIComponent(ws)}`, { method: 'DELETE' }).catch(() => undefined);
  }
  await settlePersonas().catch(() => undefined);
  (globalThis as { __flujo_app_installation_cron?: { stop(): void } }).__flujo_app_installation_cron?.stop();
  for (const fn of process.listeners('SIGTERM')) {
    if (String(fn).includes('stopFlujo')) process.off('SIGTERM', fn);
  }
  await flujo?.close();
  for (const dir of tempDirs) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

interface FurtherRow {
  what: string;
  run: () => Promise<void>;
}

const ROWS: FurtherRow[] = [
  {
    what: 'manages tickets on the Start page and in AllTicketsDialog across two open windows while an agent files a ticket meanwhile, filters across 1,050 and year-old tickets by label, clears a label after deleting its last ticket, restores across a restart, and sends Ask FLUJO',
    run: async () => {
      const tag = nextId('tickets-ui');
      const ticketsDir = flujo.inDb('tickets');
      await fs.mkdir(ticketsDir, { recursive: true });
      const yearAgo = Date.now() - 400 * 24 * 60 * 60 * 1000;
      const archiveLabel = `archive-2025-${tag}`;
      const billingLabel = `billing-${tag}`;
      const opsLabel = `ops-${tag}`;

      // Seed 1,050 tickets including a year-old ticket at the very bottom with its own label
      const seededIds: string[] = [];
      await Promise.all(
        Array.from({ length: 1_050 }, async (_, idx) => {
          const id = `seed-${tag}-${String(idx).padStart(4, '0')}`;
          seededIds.push(id);
          const isYearOld = idx === 0;
          const isBilling = idx === 1_049;
          const at = isYearOld ? yearAgo : Date.now() - (1_050 - idx) * 1_000;
          const labels = isYearOld ? [archiveLabel] : isBilling ? [billingLabel] : [opsLabel];
          const title = isYearOld
            ? `Year-old archive ${tag}`
            : isBilling
              ? `Invoice dispute ${tag}`
              : `Routine ops ${idx} ${tag}`;
          await fs.writeFile(
            path.join(ticketsDir, `${id}.json`),
            JSON.stringify({
              id,
              title,
              message: `Details for ${title}`,
              labels,
              status: 'open',
              source: 'person',
              createdAt: at,
              updatedAt: at,
            }),
            'utf8',
          );
        }),
      );

      // Ensure at least one chat exists so TicketsSection shows actions immediately
      const seedChatId = randomUUID();
      await flujo.api().sendMessage(seedChatId, {
        clientId: `seed-chat-${tag}`,
        text: `Hello ${tag}`,
        when: 'now',
        setup: { answerer: { kind: 'ai', id: 'played', name: 'played' }, apps: [], level: 'never' },
      });
      await flujo.rest();

      let win1 = await mountChatWindow({ url: '/chat', separateContainer: true });
      const win2 = await mountChatWindow({ url: '/chat', separateContainer: true });
      try {
        // Both windows show the newest open ticket (Invoice dispute) and total count >= 1,050
        await until(
          () => (win1.container.textContent ?? '').includes(`Invoice dispute ${tag}`),
          'win1 shows newest ticket on Start',
        );
        await until(
          () => (win2.container.textContent ?? '').includes(`Invoice dispute ${tag}`),
          'win2 shows newest ticket on Start',
        );

        // Create a ticket through CreateTicketSheet in Window 1
        const newTicketBtn = await untilFound(
          () => within(win1.container).queryByRole('button', { name: /New ticket|Create ticket/i }),
          'New ticket button on Start',
        );
        await clickButton(newTicketBtn);
        const createDialog = await untilFound(
          () => [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(el => (el.textContent ?? '').includes('What needs doing?')),
          'CreateTicketSheet dialog',
        );
        await typeInField(within(createDialog).getByLabelText(/Name \(optional\)/i), `Window1 created ${tag}`);
        await typeInField(within(createDialog).getByLabelText(/What needs doing\?/i), `Body from win1 ${tag}`);
        await clickButton(within(createDialog).getByRole('button', { name: /^Create$/i }));

        // Window 1 AND Window 2 both update live without reload to show the new newest ticket!
        await until(
          () => (win1.container.textContent ?? '').includes(`Window1 created ${tag}`),
          'win1 shows newly created ticket',
        );
        await until(
          () => (win2.container.textContent ?? '').includes(`Window1 created ${tag}`),
          'win2 updates live when win1 creates a ticket',
        );

        // Meanwhile, an agent / background service files a ticket on the server
        const backendTickets = flujo.part<typeof import('@/backend/services/ticket')>('backend/services/ticket').ticketService;
        const agentFiled = await backendTickets.createTicket({
          title: `Agent filed ${tag}`,
          message: `Background agent noticed anomaly ${tag}`,
          labels: [opsLabel],
          source: 'agent',
          conversationId: seedChatId,
        });
        expect(agentFiled.success).toBe(true);

        // Both open Start pages immediately reflect the agent-filed ticket!
        await until(
          () => (win1.container.textContent ?? '').includes(`Agent filed ${tag}`),
          'win1 updates live when an agent files a ticket meanwhile',
        );
        await until(
          () => (win2.container.textContent ?? '').includes(`Agent filed ${tag}`),
          'win2 updates live when an agent files a ticket meanwhile',
        );

        // Open AllTicketsDialog ("See all (...)") in Window 1
        const seeAllBtn = await untilFound(
          () => within(win1.container).queryByRole('button', { name: /See all/i }),
          'See all tickets button',
        );
        await clickButton(seeAllBtn);
        const allDialog = await untilFound(
          () => [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(el => within(el).queryByLabelText(/Label/i) !== null),
          'AllTicketsDialog',
        );

        // Filter by the year-old ticket's label (archive-2025), even though it is #1,052 beyond the first 100 tickets!
        const labelSelect = within(allDialog).getByLabelText(/Label/i);
        await act(async () => { fireEvent.mouseDown(labelSelect); });
        const archiveOption = await untilFound(
          () => [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(el => (el.textContent ?? '').includes(archiveLabel)),
          'year-old label option in AllTicketsDialog dropdown',
        );
        await clickButton(archiveOption);
        await until(
          () => (allDialog.textContent ?? '').includes(`Year-old archive ${tag}`),
          'year-old ticket shown when filtered by its label',
        );

        // Switch directly from archive-2025 to billing label without resetting first
        await act(async () => { fireEvent.mouseDown(within(allDialog).getByLabelText(/Label/i)); });
        const billingOption = await untilFound(
          () => [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(el => (el.textContent ?? '').includes(billingLabel)),
          'billing label option while filtered by another label',
        );
        await clickButton(billingOption);
        await until(
          () => (allDialog.textContent ?? '').includes(`Invoice dispute ${tag}`),
          'billing ticket shown',
        );

        // Delete the ONLY billing ticket while filtered by billingLabel
        const moreBtn = within(allDialog).getByRole('button', { name: `More for Invoice dispute ${tag}` });
        await clickButton(moreBtn);
        const deleteItem = await untilFound(
          () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => /Delete ticket/i.test((el.textContent ?? '').trim())),
          'Delete menu item on TicketCard',
        );
        await clickButton(deleteItem);

        // The billing list is now empty (showing "No tickets match your filters" + the Undo toast),
        // AND selecting "All labels" must cleanly clear the billing filter!
        await until(
          () => within(allDialog).queryAllByRole('article').length === 0
            && (allDialog.textContent ?? '').includes('No tickets match your filters'),
          'billing ticket card removed from filtered dialog',
        );
        await act(async () => { fireEvent.mouseDown(within(allDialog).getByLabelText(/Label/i)); });
        const allLabelsOption = await untilFound(
          () => [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(el => /All labels/i.test((el.textContent ?? '').trim())),
          'All labels option after deleting last matching ticket',
        );
        await clickButton(allLabelsOption);
        await until(
          () => (allDialog.textContent ?? '').includes(`Agent filed ${tag}`),
          'selecting All labels clears the empty label filter and reveals remaining tickets',
        );

        // Close dialog, restart FLUJO and reload Window 1, then restore the deleted billing ticket via Recently deleted
        win2.unmount();
        win1 = await win1.restartAndReload('/chat');
        const trashMoreBtn = await untilFound(
          () => within(win1.container).queryByRole('button', { name: /^More options$/i }),
          'Recently deleted menu button on TicketsSection after restart',
        );
        await clickButton(trashMoreBtn);
        const recentlyDeletedItem = await untilFound(
          () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => /Recently deleted/i.test(el.textContent ?? '')),
          'Recently deleted menu item',
        );
        await clickButton(recentlyDeletedItem);
        const trashDialog = await untilFound(
          () => [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(el => (el.textContent ?? '').includes(`Invoice dispute ${tag}`)),
          'RecentlyDeletedDialog showing deleted billing ticket',
        );
        await clickButton(within(trashDialog).getByRole('button', { name: /^Restore$/i }));
        await clickButton(within(trashDialog).getByRole('button', { name: /Close/i }));

        // Click "Ask FLUJO" on the newest ticket on Start (which belongs to live seedChatId) ->
        // opens seedChatId directly and attaches the ticket markdown to seedChatId's MessageBox draft!
        const askFlujoBtn = await untilFound(
          () => within(win1.container).queryByRole('button', { name: /Ask FLUJO/i }),
          'Ask FLUJO button on Start page TicketCard',
        );
        await clickButton(askFlujoBtn);
        await until(
          () => openedChatInUrl() === seedChatId
            && (win1.store.getState().drafts.get(seedChatId)?.files.length ?? 0) === 1,
          'Ask FLUJO opens linked live chat and attaches ticket markdown to its draft',
        );
        const box = within(win1.container).getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
        await typeInField(box, `Please handle this ticket ${tag}`);
        await until(
          () => win1.store.getState().drafts.get(seedChatId)?.files[0]?.reference !== undefined,
          'ticket attachment finished uploading',
        );
        await clickButton(within(win1.container).getByRole('button', { name: /^Send$/i }));
        await until(
          () => lastAiHeard(`Please handle this ticket ${tag}`).includes(`Background agent noticed anomaly ${tag}`),
          'AI receives follow-up message and attached ticket markdown',
        );
        await flujo.rest();
      } finally {
        win1.unmount();
        win2.unmount();
        // Clean up seeded tickets so subsequent rows stay fast
        await Promise.all(
          seededIds.map(id => fs.rm(path.join(ticketsDir, `${id}.json`), { force: true }).catch(() => undefined)),
        );
      }
    },
  },
  {
    what: 'renames an agent with memory between two chats and updates both chats in Group by Agent, Filter by Agent, Elsewhere in FLUJO search, two open windows, and after a restart',
    run: async () => {
      const tag = nextId('mem-rename');
      const oldName = `Memory Before ${tag}`;
      const newName = `Memory Renamed ${tag}`;
      const persona = await createPersona(oldName);

      const memChat1 = randomUUID();
      await flujo.api().sendMessage(memChat1, {
        clientId: `m1-${tag}`,
        text: `First memory question ${tag}`,
        when: 'now',
        setup: { answerer: { kind: 'memory', id: persona.id, name: persona.name }, apps: [], level: 'never' },
      });
      await settlePersonas();
      await until(async () => (await open(memChat1)).row.status === 'completed', 'memChat1 completed');

      let win1 = await mountChatWindow({ url: `/chat?conversation=${encodeURIComponent(memChat1)}`, separateContainer: true });
      const win2 = await mountChatWindow({ url: `/chat?conversation=${encodeURIComponent(memChat1)}`, separateContainer: true });
      try {
        await until(() => win1.store.getState().chats.get(memChat1)?.setup?.answerer.name === oldName, 'win1 initial persona name');
        await until(() => win2.store.getState().chats.get(memChat1)?.setup?.answerer.name === oldName, 'win2 initial persona name');

        // Rename the agent with memory while both windows are open
        const patchRes = await fetch(`/v1/personas/${encodeURIComponent(persona.id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: newName }),
        });
        expect(patchRes.status).toBe(200);
        // Both open windows update the open chat's setup answerer name live
        await until(() => win1.store.getState().chats.get(memChat1)?.setup?.answerer.name === newName, 'win1 setup updated to new persona name');
        await until(() => win2.store.getState().chats.get(memChat1)?.setup?.answerer.name === newName, 'win2 setup updated to new persona name');

        // Start a second chat with the renamed agent with memory
        const memChat2 = randomUUID();
        await flujo.api().sendMessage(memChat2, {
          clientId: `m2-${tag}`,
          text: `Second memory question ${tag}`,
          when: 'now',
          setup: { answerer: { kind: 'memory', id: persona.id, name: newName }, apps: [], level: 'never' },
        });
        await settlePersonas();
        await until(async () => (await open(memChat2)).row.status === 'completed', 'memChat2 completed');

        // Both chats must carry the renamed agentName in both windows' chat stores
        await until(
          () => win1.store.getState().rows.get(memChat1)?.agentName === newName
            && win1.store.getState().rows.get(memChat2)?.agentName === newName,
          'win1 chat list rows updated memChat1 and memChat2 to renamed memory agent',
        );
        await until(
          () => win2.store.getState().rows.get(memChat1)?.agentName === newName
            && win2.store.getState().rows.get(memChat2)?.agentName === newName,
          'win2 chat list rows updated memChat1 and memChat2 to renamed memory agent',
        );

        // Open "Filter and group…" in Window 1's ChatColumn -> Group by Agent & Filter by Agent
        await clickButton(within(win1.container).getByRole('button', { name: 'More for the chat list' }));
        const filterItem = await untilFound(
          () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => (el.textContent ?? '').includes('Filter and group')),
          'Filter and group menu item',
        );
        await clickButton(filterItem);
        const filterDialog = await untilFound(
          () => [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(el => el.getAttribute('aria-label') === 'Filter and group'),
          'FilterPanel dialog',
        );

        const groupBySelect = within(filterDialog).getByLabelText<HTMLSelectElement>('Group by');
        await act(async () => { fireEvent.change(groupBySelect, { target: { value: 'agent' } }); });

        const chatsRegion = within(win1.container).getByRole('region', { name: 'Chats' });
        await until(
          () => [...chatsRegion.querySelectorAll('h3')].some(h3 => (h3.textContent ?? '').includes(newName))
            && ![...chatsRegion.querySelectorAll('h3')].some(h3 => (h3.textContent ?? '').includes(oldName)),
          'Group by Agent places both chats under the renamed memory agent without old group',
        );

        const agentSelect = await untilFound(
          () => within(filterDialog).queryByLabelText<HTMLSelectElement>('Agent'),
          'Agent filter select',
        );
        const optionTexts = [...agentSelect.options].map(opt => opt.textContent ?? '');
        expect(optionTexts).toContain(newName);
        expect(optionTexts).not.toContain(oldName);

        await act(async () => { fireEvent.change(agentSelect, { target: { value: newName } }); });
        await until(
          () => chatsRegion.querySelector(`[data-chat="${memChat1}"]`) !== null
            && chatsRegion.querySelector(`[data-chat="${memChat2}"]`) !== null,
          'Filtering by renamed memory agent shows both pre-rename and post-rename chats',
        );

        // Clear filter and search in ListHead -> AlsoInFlujo ("Elsewhere in FLUJO") finds renamed memory agent
        await clickButton(within(filterDialog).getByRole('button', { name: 'Show all chats' }));
        await act(async () => { fireEvent.keyDown(filterDialog, { key: 'Escape' }); });
        await clickButton(within(win1.container).getByRole('button', { name: 'Search chats' }));
        const searchBox = within(win1.container).getByRole<HTMLInputElement>('searchbox', { name: 'Search chats' });
        await typeInField(searchBox, newName);
        await until(
          () => (chatsRegion.textContent ?? '').includes(newName),
          'AlsoInFlujo search finds renamed memory agent',
        );

        // Restart FLUJO and reload Window 1 -> renamed memory agent persists on both chats and in FilterChoices
        win2.unmount();
        win1 = await win1.restartAndReload(`/chat?conversation=${encodeURIComponent(memChat1)}`);
        await until(
          () => win1.store.getState().rows.get(memChat1)?.agentName === newName
            && win1.store.getState().rows.get(memChat2)?.agentName === newName,
          'after restart both chats still belong to renamed memory agent',
        );
        const choicesAfterRestart = await flujo.api().filterChoices();
        expect(choicesAfterRestart.agent.map(c => c.name)).toContain(newName);
        expect(choicesAfterRestart.agent.map(c => c.name)).not.toContain(oldName);

        // Re-read memChat1 from disk (whose saved snapshot still has oldName) and rename the memory agent back to oldName:
        // the open window must still receive the live change back to oldName!
        await flujo.part<typeof import('@/backend/execution/flow/conversationIndex')>('backend/execution/flow/conversationIndex')
          .refreshConversationInIndex(memChat1);
        const revertRes = await fetch(`/v1/personas/${encodeURIComponent(persona.id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: oldName }),
        });
        expect(revertRes.status).toBe(200);
        await until(
          () => win1.store.getState().rows.get(memChat1)?.agentName === oldName
            && win1.store.getState().rows.get(memChat2)?.agentName === oldName,
          'open window updates live when memory agent is renamed back to its original snapshot name',
        );
      } finally {
        win1.unmount();
        win2.unmount();
      }
    },
  },
  {
    what: 'creates and switches Git branches and separate worktree copies in SetupSheet across two open windows sharing a project while work goes on, and keeps each chat on its branch after a restart',
    run: async () => {
      const tag = nextId('proj-ui');
      const repoDir = await makeTempDir(`repo-${tag}`);
      gitIn(repoDir, 'init', '-b', 'main');
      await fs.writeFile(path.join(repoDir, 'app.ts'), `export const tag = "${tag}";\n`, 'utf8');
      gitIn(repoDir, 'add', '.');
      gitIn(repoDir, 'commit', '-m', 'Initial commit');
      gitIn(repoDir, 'branch', 'release');

      const addRes = await fetch('/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'add', path: repoDir }),
      });
      expect(addRes.status).toBe(200);
      const repoName = path.basename(repoDir);

      const chatA = randomUUID();
      const chatB = randomUUID();
      for (const [id, label] of [[chatA, 'A'], [chatB, 'B']] as const) {
        await flujo.api().sendMessage(id, {
          clientId: `init-${label}-${tag}`,
          text: `Start ${label} ${tag}`,
          when: 'now',
          setup: {
            answerer: { kind: 'ai', id: 'played', name: 'played' },
            apps: [],
            folder: { path: repoDir, name: repoName },
            level: 'never',
          },
        });
      }
      await flujo.rest();

      const device1 = new StandInDevice();
      const { createChatPageApi } = require('@/frontend/chat/api') as typeof import('@/frontend/chat/api');
      const { createChatStore } = require('@/frontend/chat/store') as typeof import('@/frontend/chat/store');
      const { ChatStoreProvider } = require('@/frontend/chat/store/react') as typeof import('@/frontend/chat/store/react');
      const { ChatHead } = require('@/frontend/chat/ChatHead') as typeof import('@/frontend/chat/ChatHead');
      const { DetailsProvider } = require('@/frontend/chat/details/place') as typeof import('@/frontend/chat/details/place');
      const { SetupSheetOfChat } = require('@/frontend/chat/setup/SetupSheet') as typeof import('@/frontend/chat/setup/SetupSheet');
      const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
      const StorageContext = (require('@/frontend/contexts/StorageContext') as typeof import('@/frontend/contexts/StorageContext')).default;

      const store1 = createChatStore(createChatPageApi(), device1.storage());
      const stopStore1 = store1.start();
      store1.openChat(chatA);
      const host1 = document.body.appendChild(document.createElement('div'));
      function ChatAWindow() {
        const [at, setAt] = React.useState<import('@/frontend/chat/setup/SetupSheet').SetupPlace | undefined>();
        return h(DetailsProvider, {
          chatId: chatA,
          children: [
            h(ChatHead, {
              key: 'head',
              chatId: chatA,
              onOpen: () => undefined,
              onFind: () => undefined,
              onToBeginning: () => undefined,
              onOpenSetup: setAt,
              onNotExported: () => undefined,
            }),
            h(SetupSheetOfChat, { key: 'setup', chatId: chatA, at, onClose: () => setAt(undefined) }),
          ],
        });
      }
      let rendered1!: ReturnType<typeof render>;
      await act(async () => {
        rendered1 = render(
          h(
            I18nProvider,
            null,
            h(
              StorageContext.Provider,
              { value: { settings: {}, globalEnvVars: {}, updateSettings: async () => undefined } as never },
              h(ChatStoreProvider, { create: () => store1, children: h(ChatAWindow) }),
            ),
          ),
          { container: host1 },
        );
      });

      let win2 = await mountChatWindow({ url: `/chat?conversation=${encodeURIComponent(chatB)}`, separateContainer: true });
      try {
        // Both windows show repoName and branch "main" in ChatHead
        await until(
          () => within(host1).queryByRole('banner')?.textContent?.includes('main') === true,
          'win1 (chatA) ChatHead shows main branch',
        );
        await until(
          () => within(win2.container).queryByRole('banner')?.textContent?.includes('main') === true,
          'win2 (chatB) ChatHead shows main branch',
        );

        // Open Setup -> Folder in Window 1 (chatA)
        const actionsBtn = await untilFound(
          () => [...within(host1).getByRole('banner').querySelectorAll('button')].at(-1),
          'ChatHead actions button in win1',
        );
        await clickButton(actionsBtn);
        const setupItem = await untilFound(
          () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => /^Setup$/i.test((el.textContent ?? '').trim())),
          'Setup menu item in ChatHead',
        );
        await clickButton(setupItem);
        const setupDialog = await untilFound(
          () => [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(el => (el.textContent ?? '').includes(repoName)),
          'SetupSheet dialog',
        );
        const folderRow = await untilFound(
          () => [...setupDialog.querySelectorAll<HTMLElement>('button, [role="button"]')].find(el => (el.textContent ?? '').includes(repoName)),
          'Folder row in SetupSheet',
        );
        await clickButton(folderRow);

        // In BranchChooser: create a new branch "feat-shared" in the shared folder
        const newBranchInput = await untilFound(
          () => within(setupDialog).queryByLabelText<HTMLInputElement>('New branch'),
          'New branch input in BranchChooser',
        );
        await typeInField(newBranchInput, 'feat-shared');
        const makeBranchBtn = await untilFound(
          () => {
            const btn = within(setupDialog).queryByRole<HTMLButtonElement>('button', { name: 'Start it in this folder' });
            return btn && !btn.disabled ? btn : null;
          },
          'enabled Start it in this folder button',
        );
        await clickButton(makeBranchBtn);

        // Window 1 (chatA) AND Window 2 (chatB in the same shared folder!) must both update live to "feat-shared"
        await until(
          () => within(host1).queryByRole('banner')?.textContent?.includes('feat-shared') === true,
          'win1 ChatHead shows feat-shared',
        );
        await until(
          () => within(win2.container).queryByRole('banner')?.textContent?.includes('feat-shared') === true
            && win2.store.getState().rows.get(chatB)?.folder?.branch === 'feat-shared',
          'win2 ChatHead and chat list row update live to feat-shared when shared folder switches branch',
        );

        // Switch branch to existing "release" branch in BranchChooser (wait until doing.isBusy clears)
        const branchField = await untilFound(
          () => {
            const combo = within(setupDialog).queryByRole('combobox', { name: 'Branch' });
            return combo && combo.getAttribute('aria-disabled') !== 'true' ? combo : null;
          },
          'enabled Branch combobox in BranchChooser',
        );
        await act(async () => { fireEvent.mouseDown(branchField); });
        const releaseOpt = await untilFound(
          () => [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(el => (el.textContent ?? '').trim() === 'release'),
          'release branch option',
        );
        await clickButton(releaseOpt);

        await until(
          () => within(win2.container).queryByRole('banner')?.textContent?.includes('release') === true
            && win2.store.getState().rows.get(chatB)?.folder?.branch === 'release',
          'win2 ChatHead and chat list row update live to release',
        );

        // Make a separate worktree copy "wt-isolated" for chatA -> chatA moves to wt-isolated while chatB stays on release!
        await typeInField(within(setupDialog).getByLabelText<HTMLInputElement>('New branch'), 'wt-isolated');
        await clickButton(await untilFound(
          () => {
            const btn = within(setupDialog).queryByRole<HTMLButtonElement>('button', { name: 'Make a separate copy' });
            return btn && !btn.disabled ? btn : null;
          },
          'enabled Make a separate copy button',
        ));
        await until(
          () => within(host1).queryByRole('banner')?.textContent?.includes('wt-isolated') === true,
          'win1 ChatHead shows wt-isolated worktree branch',
        );
        expect(within(win2.container).queryByRole('banner')?.textContent).toContain('release');

        // Close SetupSheet, send a message in chatB (win2) while AI thinks slowly, then finish
        await clickButton(within(setupDialog).getByRole('button', { name: /^Close$/i }));
        flujo.ai.thinks = true;
        const box = within(win2.container).getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
        await typeInField(box, `Work in shared release ${tag}`);
        await clickButton(within(win2.container).getByRole('button', { name: /^Send$/i }));
        await flujo.ai.goOn(`Work in shared release ${tag}`, `Completed on release ${tag}`);
        flujo.ai.thinks = false;
        await flujo.rest();

        // Restart FLUJO and reload -> chatA stays on wt-isolated and chatB stays on release
        stopStore1();
        rendered1.unmount();
        host1.remove();
        win2 = await win2.restartAndReload(`/chat?conversation=${encodeURIComponent(chatA)}`);
        await until(
          () => within(win2.container).queryByRole('banner')?.textContent?.includes('wt-isolated') === true,
          'chatA still on wt-isolated after restart',
        );
        await until(
          async () => (await open(chatB)).setup.folder?.branch === 'release',
          'chatB still on release after restart',
        );
      } finally {
        flujo.ai.thinks = false;
        stopStore1();
        rendered1.unmount();
        host1.remove();
        win2.unmount();
      }
    },
  },
  {
    what: 'filters across 1,020 and year-old chats, keeps a vanished folder or agent filter truthful and clearable in FilterPanel, searches and jumps into the year-old chat, and bulk-archives with Undo across a restart',
    run: async () => {
      const tag = nextId('filter1k');
      const dirAlpha = await makeTempDir(`alpha-${tag}`);
      const dirBeta = await makeTempDir(`beta-${tag}`);
      for (const dir of [dirAlpha, dirBeta]) {
        const res = await fetch('/api/projects', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'add', path: dir }),
        });
        expect(res.status).toBe(200);
      }
      const nameAlpha = path.basename(dirAlpha);
      const nameBeta = path.basename(dirBeta);

      // Seed 1,020 chats directly in conversations/ + summaries so the list holds >1,000 items including a year-old chat
      const convDir = flujo.inDb('conversations');
      await fs.mkdir(convDir, { recursive: true });
      const yearAgo = Date.now() - 400 * 24 * 60 * 60 * 1000;
      const yearOldChatId = `yearold-${tag}`;
      const needleWord = `archaeopteryx${tag.replace(/[^a-z0-9]/gi, '')}`;

      // Create the year-old chat via real API first so its messages are indexed by conversationSearchWorker, then backdate its timestamp
      await flujo.api().sendMessage(yearOldChatId, {
        clientId: `yo-msg-${tag}`,
        text: `Ancient field notes mentioning ${needleWord} from last year`,
        when: 'now',
        setup: {
          answerer: { kind: 'ai', id: 'played', name: 'played' },
          apps: [],
          folder: { path: dirBeta, name: nameBeta },
          level: 'never',
        },
      });
      await flujo.rest();
      const yoPath = path.join(convDir, `${yearOldChatId}.json`);
      const yoState = JSON.parse(await fs.readFile(yoPath, 'utf8')) as Record<string, unknown>;
      yoState.createdAt = yearAgo;
      yoState.updatedAt = yearAgo;
      yoState.lastUserMessageAt = yearAgo;
      await fs.writeFile(yoPath, JSON.stringify(yoState), 'utf8');
      await flujo.part<typeof import('@/backend/execution/flow/conversationIndex')>('backend/execution/flow/conversationIndex')
        .refreshConversationInIndex(yearOldChatId);

      // Create 1 chat in dirAlpha via real API
      const alphaChatId = randomUUID();
      await flujo.api().sendMessage(alphaChatId, {
        clientId: `alpha-msg-${tag}`,
        text: `Only chat in alpha ${tag}`,
        when: 'now',
        setup: {
          answerer: { kind: 'ai', id: 'played', name: 'played' },
          apps: [],
          folder: { path: dirAlpha, name: nameAlpha },
          level: 'never',
        },
      });
      await flujo.rest();

      // Seed 1,018 lightweight completed chats in parallel and load whole conversation index
      const bulkIds: string[] = [];
      await Promise.all(
        Array.from({ length: 1_018 }, async (_, idx) => {
          const id = `bulk-${tag}-${String(idx).padStart(4, '0')}`;
          bulkIds.push(id);
          const at = Date.now() - (2_000 + idx) * 1_000;
          await fs.writeFile(
            path.join(convDir, `${id}.json`),
            JSON.stringify({
              conversationId: id,
              title: `Bulk talk ${idx} ${tag}`,
              flowId: '__quickchat__',
              status: 'completed',
              source: 'chat',
              createdAt: at,
              updatedAt: at,
              lastUserMessageAt: at,
              messages: [],
            }),
            'utf8',
          );
        }),
      );
      await flujo.part<typeof import('@/backend/execution/flow/conversationIndex')>('backend/execution/flow/conversationIndex')
        .openWholeConversationIndex();

      let win = await mountChatWindow({ url: '/chat', separateContainer: true });
      try {
        await until(() => win.store.getState().list.total >= 1_020, 'chat list loaded 1,020+ chats');

        // Search for the unique word inside the year-old chat and click the hit to jump into it!
        await clickButton(within(win.container).getByRole('button', { name: 'Search chats' }));
        const searchInput = within(win.container).getByRole<HTMLInputElement>('searchbox', { name: 'Search chats' });
        await typeInField(searchInput, needleWord);
        const chatsRegion = within(win.container).getByRole('region', { name: 'Chats' });
        const hitRow = await untilFound(
          () => chatsRegion.querySelector<HTMLElement>(`[data-chat="${yearOldChatId}"] a`),
          'search hit for year-old chat',
        );
        await clickButton(hitRow);
        await until(() => openedChatInUrl() === yearOldChatId, 'jumped into year-old chat from search');
        await clickButton(within(win.container).getByRole('button', { name: 'End the search' }));

        // Open FilterPanel -> filter by State: Done ("done") AND Folder: dirAlpha
        await clickButton(within(win.container).getByRole('button', { name: 'More for the chat list' }));
        await clickButton(await untilFound(
          () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => (el.textContent ?? '').includes('Filter and group')),
          'Filter and group menu item',
        ));
        let filterDialog = await untilFound(
          () => [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(el => el.getAttribute('aria-label') === 'Filter and group'),
          'FilterPanel dialog',
        );
        await act(async () => {
          fireEvent.change(within(filterDialog).getByLabelText<HTMLSelectElement>('State'), { target: { value: 'done' } });
        });
        const folderSelect1 = await untilFound(
          () => within(filterDialog).queryByLabelText<HTMLSelectElement>('Folder'),
          'Folder filter select',
        );
        await act(async () => {
          fireEvent.change(folderSelect1, { target: { value: dirAlpha } });
        });
        await until(() => win.store.getState().list.total === 1, 'filtered to the 1 chat in dirAlpha');

        // Close FilterPanel, move alphaChatId to dirBeta meanwhile so 0 chats remain in dirAlpha!
        await act(async () => { fireEvent.keyDown(filterDialog, { key: 'Escape' }); });
        await flujo.api().changeSetup(alphaChatId, {
          answerer: { kind: 'ai', id: 'played', name: 'played' },
          apps: [],
          folder: { path: dirBeta, name: nameBeta },
          level: 'never',
        });
        await until(
          () => (chatsRegion.textContent ?? '').includes('No chat fits.'),
          'list shows No chat fits after alphaChatId moved to dirBeta',
        );

        // Reopen FilterPanel -> Folder select MUST still display dirAlpha (NOT lie "All" / "") and allow selecting "All" ("")
        // without wiping the State: Done filter!
        await clickButton(within(win.container).getByRole('button', { name: 'More for the chat list' }));
        await clickButton(await untilFound(
          () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => (el.textContent ?? '').includes('Filter and group')),
          'Filter and group menu item reopen',
        ));
        filterDialog = await untilFound(
          () => [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(el => el.getAttribute('aria-label') === 'Filter and group'),
          'FilterPanel dialog reopened',
        );
        const folderSelect2 = await untilFound(
          () => within(filterDialog).queryByLabelText<HTMLSelectElement>('Folder'),
          'Folder filter select when active folder has 0 chats left',
        );
        expect(folderSelect2.value).toBe(dirAlpha);

        // Selecting "All" ("") clears ONLY the Folder filter while keeping State: Done!
        await act(async () => {
          fireEvent.change(folderSelect2, { target: { value: '' } });
        });
        await until(() => win.store.getState().list.total >= 1_020, 'clearing Folder filter reveals all 1,020+ Done chats');
        expect(within(filterDialog).getByLabelText<HTMLSelectElement>('State').value).toBe('done');
        await act(async () => { fireEvent.keyDown(filterDialog, { key: 'Escape' }); });

        // Choose several chats -> pick alphaChatId -> Archive -> Undo via Undos toast -> survives restart!
        await clickButton(within(win.container).getByRole('button', { name: 'More for the chat list' }));
        await clickButton(await untilFound(
          () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => (el.textContent ?? '').includes('Choose several chats')),
          'Choose several chats menu item',
        ));
        const alphaCheck = await untilFound(
          () => chatsRegion.querySelector<HTMLElement>(`[data-chat="${alphaChatId}"] [data-part="check"]`),
          'checkbox on alphaChatId row',
        );
        await clickButton(alphaCheck);
        const archiveBtn = await untilFound(
          () => within(win.container).queryByRole('button', { name: /^Archive$/i }),
          'Archive button on ChoosingBar',
        );
        await clickButton(archiveBtn);
        await until(() => win.store.getState().rows.get(alphaChatId)?.archivedAt !== undefined, 'alphaChatId archived');

        const undoBtn = await untilFound(
          () => within(win.container).queryByRole('button', { name: /^Undo$/i }),
          'Undo button on archive toast',
        );
        await clickButton(undoBtn);
        await until(() => win.store.getState().rows.get(alphaChatId)?.archivedAt === undefined, 'alphaChatId unarchived by Undo');

        win = await win.restartAndReload(`/chat?conversation=${encodeURIComponent(alphaChatId)}`);
        await until(() => win.store.getState().rows.get(alphaChatId)?.archivedAt === undefined, 'alphaChatId still active after restart');
      } finally {
        win.unmount();
        await Promise.all(
          bulkIds.map(id => fs.rm(path.join(convDir, `${id}.json`), { force: true }).catch(() => undefined)),
        );
      }
    },
  },
  {
    what: 'switches a failed chat to another AI directly from the Start page without losing its project folder, answers approval, question, and app-form cards on Start, and replaces, undoes, and brings back a deleted agent across a restart',
    run: async () => {
      const tag = nextId('startcards');
      const dirProj = await makeTempDir(`startproj-${tag}`);
      const addRes = await fetch('/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'add', path: dirProj }),
      });
      expect(addRes.status).toBe(200);

      let apprChatId = '';
      let qChatId = '';
      let formChatId = '';
      let win = await mountChatWindow({ url: '/chat', separateContainer: true });
      try {
        await until(() => win.store.getState().list.loaded, 'Start page initial list loaded');

        // 1. Fail a chat bound to dirProj while the person is on the Start page, so state.chats does NOT hold it
        const failedChatId = randomUUID();
        flujo.ai.refusesWith = `Upstream overloaded ${tag}`;
        await flujo.api().sendMessage(failedChatId, {
          clientId: `fail-msg-${tag}`,
          text: `Finish quarterly ledger ${tag}`,
          when: 'now',
          setup: {
            answerer: { kind: 'ai', id: 'played', name: 'played' },
            apps: [],
            folder: { path: dirProj, name: path.basename(dirProj) },
            level: 'never',
          },
        });
        await flujo.rest();

        // Verify failedChatId is NOT opened in win.store.getState().chats
        expect(win.store.getState().chats.has(failedChatId)).toBe(false);

        const goesOnSection = await untilFound(
          () => within(win.container).queryByRole('region', { name: 'Waiting or working' }),
          'Waiting or working section on Start page',
        );
        const useOtherAiBtn = await untilFound(
          () => within(goesOnSection).queryByRole('button', { name: 'Use another AI' }),
          'Use another AI button on Start page DecisionCard',
        );
        await clickButton(useOtherAiBtn);

        const whoCombo = await untilFound(
          () => within(goesOnSection).queryByLabelText('Who answers from here on'),
          'Who answers from here on select',
        );
        await act(async () => {
          fireEvent.mouseDown(whoCombo);
        });
        const playedTwoOpt = await untilFound(
          () => [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(el => (el.textContent ?? '').trim() === 'Played Two'),
          'Played Two option',
        );
        await clickButton(playedTwoOpt);
        await clickButton(within(goesOnSection).getByRole('button', { name: 'Go on' }));

        await until(
          async () => (await open(failedChatId)).row.status === 'completed',
          'failedChatId retried and completed with Played Two',
        );
        const recoveredSnap = await open(failedChatId);
        expect(recoveredSnap.setup.answerer.id).toBe('played-two');
        expect(recoveredSnap.setup.folder?.path).toBe(dirProj);

        // 2. ApprovalCard (Don't allow with reason), QuestionCard (empty-submit alert -> choose option), and FormCard on Start!
        const { encodeToolName } = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
          'backend/execution/flow/handlers/toolNamespace',
        );
        const writeFileTool = encodeToolName('filesystem', 'write_file');
        const askFormTool = encodeToolName('formapp', 'ask_form');

        const qAgentId = `start-q-agent-${tag}`;
        const backupAgentId = `start-backup-agent-${tag}`;
        await flowService.addFlow({
          id: qAgentId,
          name: `Start Questioner ${tag}`,
          nodes: [
            mkNode('start', 'start'),
            mkNode('work', 'process', { boundModel: 'played', promptTemplate: 'Ask before proceeding.', allowQuestion: true }),
          ],
          edges: [{ id: 'e1', source: 'start', target: 'work', data: { edgeType: 'standard' } }],
        } as never);
        await flowService.addFlow({
          id: backupAgentId,
          name: `Start Backup ${tag}`,
          nodes: [
            mkNode('start', 'start'),
            mkNode('work', 'process', { boundModel: 'played', promptTemplate: 'Backup worker.' }),
          ],
          edges: [{ id: 'e1', source: 'start', target: 'work', data: { edgeType: 'standard' } }],
        } as never);

        apprChatId = randomUUID();
        qChatId = randomUUID();
        formChatId = randomUUID();
        const goOn = async (text: string, said: Parameters<typeof flujo.ai.goOn>[1] = 'Done.') => {
          await until(() => flujo.ai.isThinkingAbout(text), `AI thinking about ${text}`);
          await flujo.ai.goOn(text, said);
        };
        flujo.ai.thinks = true;

        await flujo.api().sendMessage(apprChatId, {
          clientId: `appr-${tag}`,
          text: `write risky file ${tag}`,
          when: 'now',
          setup: {
            answerer: { kind: 'ai', id: 'played', name: 'played' },
            apps: [{ server: 'filesystem' }],
            folder: { path: dirProj, name: path.basename(dirProj) },
            level: 'ask',
          },
        });
        await goOn(`write risky file ${tag}`, [
          { name: writeFileTool, args: { path: path.join(dirProj, 'risky.txt'), content: 'nope', mode: 'overwrite' } },
        ]);

        await flujo.api().sendMessage(qChatId, {
          clientId: `q-${tag}`,
          text: `pick deploy slot ${tag}`,
          when: 'now',
          setup: {
            answerer: { kind: 'agent', id: qAgentId, name: `Start Questioner ${tag}` },
            apps: [],
            level: 'never',
          },
        });
        await goOn(`pick deploy slot ${tag}`, [
          { name: 'question', args: { questions: [{ prompt: `Slot for ${tag}?`, options: ['Tonight', 'Tomorrow'] }] } },
        ]);

        await flujo.api().sendMessage(formChatId, {
          clientId: `form-${tag}`,
          text: `collect shipping city ${tag}`,
          when: 'now',
          setup: {
            answerer: { kind: 'ai', id: 'played', name: 'played' },
            apps: [{ server: 'formapp' }],
            level: 'never',
          },
        });
        await goOn(`collect shipping city ${tag}`, [
          { name: askFormTool, args: {} },
        ]);

        // Answer ApprovalCard on Start: Don't allow + reason
        const startGoesOn = await untilFound(
          () => within(win.container).queryByRole('region', { name: 'Waiting or working' }),
          'Waiting or working section with 3 cards',
        );
        const dontAllowBtn = await untilFound(
          () => within(startGoesOn).queryByRole('button', { name: /Don.t allow/i }),
          'Dont allow button on Start ApprovalCard',
        );
        await clickButton(dontAllowBtn);
        const reasonInput = await untilFound(
          () => within(startGoesOn).queryByLabelText('What should the AI do instead?'),
          'rejection reason input on Start ApprovalCard',
        );
        await typeInField(reasonInput, `Keep existing config (${tag})`);
        await clickButton(within(startGoesOn).getByRole('button', { name: /Don.t allow/i }));
        await goOn(`write risky file ${tag}`, 'Understood, left alone.');
        await until(() => lastAiHeard(`write risky file ${tag}`).includes(`Keep existing config (${tag})`), 'AI heard rejection reason');

        // Answer QuestionCard on Start: empty Send shows validation alert, then choose Tonight + Send
        const qCard = await untilFound(
          () => within(startGoesOn).queryByRole('region', { name: `Slot for ${tag}?` }),
          'QuestionCard on Start',
        );
        await clickButton(within(qCard).getByRole('button', { name: 'Send' }));
        await until(() => within(qCard).queryByRole('alert') !== null, 'empty answer alert shown on QuestionCard');
        const tonightRadio = within(qCard).getByRole('radio', { name: 'Tonight' });
        await clickButton(tonightRadio);
        await clickButton(within(qCard).getByRole('button', { name: 'Send' }));
        await goOn(`pick deploy slot ${tag}`, 'Deploying Tonight.');
        await until(() => lastAiHeard(`pick deploy slot ${tag}`).includes('Tonight'), 'AI heard Tonight');

        // Answer FormCard on Start: fill city -> Send
        const formCard = await untilFound(
          () => [...win.container.querySelectorAll<HTMLElement>('[data-asks], [role="region"]')].find(
            el => el.getAttribute('aria-label') !== 'Waiting or working' && (el.textContent ?? '').includes('Enter shipping city'),
          ),
          'FormCard on Start',
        );
        const cityField = within(formCard).getByLabelText(/city/i);
        await typeInField(cityField, `Zurich-${tag}`);
        await clickButton(within(formCard).getByRole('button', { name: 'Send' }));
        await goOn(`collect shipping city ${tag}`, 'Shipping to Zurich.');
        flujo.ai.thinks = false;
        await flujo.rest();
        expect(lastAiHeard(`collect shipping city ${tag}`)).toContain(`Zurich-${tag}`);

        // 3. Delete agent used by an automation -> MissingCard on Start -> Choose another -> Undo (put-back) -> restart -> Bring it back!
        const { plannedExecutionsService } = require('@/frontend/services/plannedExecutions') as typeof import('@/frontend/services/plannedExecutions');
        const { deletionsService } = require('@/frontend/services/deletions') as typeof import('@/frontend/services/deletions');
        const autoCreated = await plannedExecutionsService.create({
          name: `Nightly Check ${tag}`,
          flowId: qAgentId,
          prompt: `nightly ${tag}`,
          enabled: true,
          trigger: { type: 'schedule', cron: '0 4 * * *' },
        });
        expect(autoCreated.success).toBe(true);

        for await (const _step of deletionsService.delete(`del-agent-${tag}`, [
          { kind: 'agent', id: qAgentId, name: `Start Questioner ${tag}` },
        ])) {
          /* drain deletion stream */
        }

        const missingSection = await untilFound(
          () => within(win.container).queryByRole('region', { name: 'Waiting or working' }),
          'Waiting or working section showing MissingCard',
        );
        const chooseAnotherBtn = await untilFound(
          () => within(missingSection).queryByRole('button', { name: 'Choose another' }),
          'Choose another button on MissingCard',
        );
        await clickButton(chooseAnotherBtn);
        const agentAutoInput = await untilFound(
          () => within(missingSection).queryByLabelText('The agent to use instead'),
          'The agent to use instead autocomplete',
        );
        await typeInField(agentAutoInput, `Start Backup ${tag}`);
        await act(async () => {
          fireEvent.keyDown(agentAutoInput, { key: 'ArrowDown' });
        });
        const backupOpt = await untilFound(
          () => [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(el => (el.textContent ?? '').includes(`Start Backup ${tag}`)),
          'Start Backup option in MissingCard autocomplete',
        );
        await clickButton(backupOpt);

        // Undo toast offers put-back!
        const undoReplaceBtn = await untilFound(
          () => within(win.container).queryByRole('button', { name: /^Undo$/i }),
          'Undo button after replacing missing agent',
        );
        await clickButton(undoReplaceBtn);
        await until(
          () => within(win.container).queryByRole('button', { name: 'Bring it back' }) !== null,
          'MissingCard restored by Undo (put-back)',
        );

        // Restart FLUJO and reload Start page -> MissingCard is still there -> Bring it back restores the agent!
        win = await win.restartAndReload('/chat');
        const bringBackBtn = await untilFound(
          () => within(win.container).queryByRole('button', { name: 'Bring it back' }),
          'Bring it back button on Start after restart',
        );
        await clickButton(bringBackBtn);
        await until(
          async () => (await flowService.readFlows()).some(f => f.id === qAgentId),
          'deleted agent restored by Bring it back',
        );
        await until(
          () => within(win.container).queryByRole('button', { name: 'Bring it back' }) === null,
          'MissingCard disappears once agent is brought back',
        );
      } finally {
        flujo.ai.thinks = false;
        flujo.ai.finishAll();
        for (const id of [apprChatId, qChatId, formChatId]) {
          if (id) await flujo.api().stopChat(id, { messages: [] }).catch(() => undefined);
        }
        flujo.ai.finishAll();
        win.unmount();
      }
    },
  },
  {
    what: 'brings in a year-old Codex session with a helper and a rolled-back turn via BringInLine and BringInSheet, updates live when a brought-in chat is deleted while the sheet is open, undoes with Take back, uploads valid and damaged exports, and continues an imported chat across a restart',
    run: async () => {
      const tag = nextId('bringin');
      const codexDir = process.env.CODEX_HOME!;
      expect(codexDir).toBeTruthy();
      const dirCodexProj = await makeTempDir(`codex-proj-${tag}`);
      const sessionsOldDir = path.join(codexDir, 'sessions', '2025', '11', '01');
      const sessionsNewDir = path.join(codexDir, 'sessions', '2026', '12', '28');
      await fs.mkdir(sessionsOldDir, { recursive: true });
      await fs.mkdir(sessionsNewDir, { recursive: true });

      const parentSessionId = randomUUID();
      const helperSessionId = randomUUID();
      const badSessionId = randomUUID();
      const yearAgoMs = Date.now() - 400 * 24 * 60 * 60 * 1000;
      const yearAgoIso = new Date(yearAgoMs).toISOString();
      const yearAgoDate = new Date(yearAgoMs);

      await fs.writeFile(
        path.join(codexDir, 'session_index.jsonl'),
        `${JSON.stringify({ id: parentSessionId, thread_name: `Legacy Billing Migration ${tag}` })}\n`,
        'utf8',
      );

      const parentFile = path.join(sessionsOldDir, `rollout-2025-11-01T10-00-00-${parentSessionId}.jsonl`);
      await fs.writeFile(
        parentFile,
        [
          JSON.stringify({
            type: 'session_meta',
            payload: { id: parentSessionId, cwd: dirCodexProj, cli_version: '0.42.0', timestamp: yearAgoIso },
          }),
          JSON.stringify({
            type: 'response_item',
            timestamp: yearAgoIso,
            payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `Audit legacy invoices ${tag}` }] },
          }),
          JSON.stringify({
            type: 'response_item',
            timestamp: yearAgoIso,
            payload: { type: 'function_call', call_id: 'call_audit_1', name: 'check_invoices', arguments: '{"year":2025}' },
          }),
          JSON.stringify({
            type: 'response_item',
            timestamp: yearAgoIso,
            payload: { type: 'function_call_output', call_id: 'call_audit_1', output: '3 legacy invoices found' },
          }),
          JSON.stringify({
            type: 'response_item',
            timestamp: yearAgoIso,
            payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `Found 3 legacy invoices ${tag}.` }] },
          }),
          // Rolled-back turn that MUST NOT appear in the imported chat:
          JSON.stringify({
            type: 'response_item',
            timestamp: yearAgoIso,
            payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `DROP TABLE invoices_rolled_back_${tag}` }] },
          }),
          JSON.stringify({
            type: 'response_item',
            timestamp: yearAgoIso,
            payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `Dropping table ${tag}...` }] },
          }),
          JSON.stringify({
            type: 'event_msg',
            timestamp: yearAgoIso,
            payload: { type: 'thread_rolled_back', num_turns: 1 },
          }),
          // Kept turn after rollback:
          JSON.stringify({
            type: 'response_item',
            timestamp: yearAgoIso,
            payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `Migrate 3 invoices safely ${tag}` }] },
          }),
          JSON.stringify({
            type: 'response_item',
            timestamp: yearAgoIso,
            payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `Migrated all 3 safely ${tag}.` }] },
          }),
        ].join('\n') + '\n',
        'utf8',
      );
      await fs.utimes(parentFile, yearAgoDate, yearAgoDate);

      const helperFile = path.join(sessionsOldDir, `rollout-2025-11-01T10-01-00-${helperSessionId}.jsonl`);
      await fs.writeFile(
        helperFile,
        [
          JSON.stringify({
            type: 'session_meta',
            payload: {
              id: helperSessionId,
              cwd: dirCodexProj,
              cli_version: '0.42.0',
              timestamp: yearAgoIso,
              source: { subagent: { thread_spawn: { parent_thread_id: parentSessionId, agent_nickname: `SchemaHelper ${tag}` } } },
            },
          }),
          JSON.stringify({
            type: 'response_item',
            timestamp: yearAgoIso,
            payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `Verify invoice columns ${tag}` }] },
          }),
          JSON.stringify({
            type: 'response_item',
            timestamp: yearAgoIso,
            payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `Columns verified ${tag}.` }] },
          }),
        ].join('\n') + '\n',
        'utf8',
      );
      await fs.utimes(helperFile, yearAgoDate, yearAgoDate);

      const badFile = path.join(sessionsNewDir, `rollout-2026-12-28T10-00-00-${badSessionId}.jsonl`);
      await fs.writeFile(
        badFile,
        [
          JSON.stringify({ type: 'future_header_v99', unsupported: true }),
          JSON.stringify({ type: 'message', role: 'user', content: [{ type: 'input_text', text: `Private future words ${tag}` }] }),
        ].join('\n') + '\n',
        'utf8',
      );

      let win = await mountChatWindow({ url: '/chat', separateContainer: true });
      try {
        // 1. Click BringInLine on the Start page -> opens BringInSheet and dismisses BringInLine permanently
        const bringLineBtn = await untilFound(
          () => within(win.container).queryByRole('button', { name: /Bring in your chats from.*Codex/i }),
          'BringInLine on Start page',
        );
        await clickButton(bringLineBtn);

        const sheet = await untilFound(
          () => within(document.body).queryByRole('dialog', { name: 'Bring in chats' }),
          'BringInSheet dialog',
        );

        // Unreadable session notice appears, and Report it link leaks NO chat content
        await until(
          () => (sheet.textContent ?? '').includes('writes its chats in a way FLUJO cannot read yet'),
          'CannotRead notice in BringInSheet',
        );
        const reportLink = within(sheet).getByRole('link', { name: 'Report it' });
        expect(decodeURIComponent(reportLink.getAttribute('href') ?? '')).not.toContain(`Private future words ${tag}`);

        // Helper sub-chat is NOT listed separately, and 400-day-old parent chat is NOT pre-ticked
        const parentCheckbox1 = await untilFound(
          () => within(sheet).queryByRole<HTMLInputElement>('checkbox', { name: `Legacy Billing Migration ${tag}` }),
          'year-old Codex session checkbox',
        );
        expect(parentCheckbox1.checked).toBe(false);
        expect(within(sheet).queryByText(`SchemaHelper ${tag}`)).toBeNull();

        // Search for Legacy Billing, tick All, and bring in 1 chat!
        const sheetSearch = within(sheet).getByRole('searchbox');
        await typeInField(sheetSearch, `Legacy Billing Migration ${tag}`);
        await clickButton(within(sheet).getByRole('checkbox', { name: 'All' }));
        await clickButton(within(sheet).getByRole('button', { name: 'Bring in 1 chat' }));

        const firstJob = await waitForImportFinished();
        expect(firstJob.state).toBe('finished');
        expect(firstJob.came).toHaveLength(1);
        const broughtCodexId = firstJob.came[0].chat;

        // Verify rolled-back turn was omitted and helper sub-chat was attached!
        const codexSnap = await open(broughtCodexId);
        const codexAllText = JSON.stringify(codexSnap.messages);
        expect(codexAllText).toContain(`Audit legacy invoices ${tag}`);
        expect(codexAllText).toContain('3 legacy invoices found');
        expect(codexAllText).toContain(`Migrate 3 invoices safely ${tag}`);
        expect(codexAllText).not.toContain(`DROP TABLE invoices_rolled_back_${tag}`);
        const codexHelpers = await flujo.api().helpers(broughtCodexId);
        expect(codexHelpers).toHaveLength(1);
        expect(codexHelpers[0].title).toBe(`SchemaHelper ${tag}`);

        // Dismiss the finished job ("Done") -> ChooseChats shows "Already here" link (no checkbox)
        const doneJobBtn = await untilFound(
          () => within(sheet).queryByRole('button', { name: 'Done' }),
          'Done button on Coming card',
        );
        await clickButton(doneJobBtn);
        await until(
          () => within(sheet).queryByRole('link', { name: new RegExp(`Legacy Billing Migration ${tag}.*Already here`) }) !== null,
          'ChooseChats shows Already here link',
        );

        // Delete broughtCodexId in another window / background WHILE BringInSheet stays open -> ChooseChats updates live back to a checkbox!
        await flujo.api().deleteChats([broughtCodexId]);
        const parentCheckboxAgain = await untilFound(
          () => within(sheet).queryByRole<HTMLInputElement>('checkbox', { name: `Legacy Billing Migration ${tag}` }),
          'ChooseChats live-refreshed back to tickable checkbox after background deletion',
        );
        await clickButton(parentCheckboxAgain);
        await clickButton(within(sheet).getByRole('button', { name: 'Bring in 1 chat' }));
        const secondJob = await waitForImportFinished();
        const secondBroughtId = secondJob.came[0].chat;

        // Click "Undo" (Take back) on Coming -> puts the brought-in chat + helper into trash and removes the job!
        const takeBackBtn = await untilFound(
          () => within(sheet).queryByRole('button', { name: 'Undo' }),
          'Undo (Take back) button on Coming card',
        );
        await clickButton(takeBackBtn);
        await until(
          async () => (await flujo.api().list({ view: 'deleted' })).rows.some(r => r.id === secondBroughtId),
          'taken-back Codex chat moved to trash',
        );

        // 2. Upload a corrupt .zip via "From a file" -> shows truthful error, then dismiss ("Done")
        const fileInput1 = await untilFound(
          () => sheet.querySelector<HTMLInputElement>('input[type="file"]'),
          'From a file input for corrupt zip',
        );
        const corruptZip = new File([Buffer.from('not-a-valid-zip-archive')], `damaged-${tag}.zip`, { type: 'application/zip' });
        await act(async () => {
          fireEvent.change(fileInput1, { target: { files: [corruptZip] } });
        });
        await until(
          () => (sheet.textContent ?? '').includes('could not find chats') || (sheet.textContent ?? '').includes('did not work'),
          'truthful error shown for damaged zip export',
        );
        await clickButton(await untilFound(() => within(sheet).queryByRole('button', { name: 'Done' }), 'Done on failed import'));

        // 3. Upload a valid Claude .json export via "From a file", click the imported chat link to open it, and continue chatting with local AI!
        const claudeExport = JSON.stringify([
          {
            uuid: randomUUID(),
            name: `Claude Architecture Review ${tag}`,
            created_at: '2026-10-12T09:00:00.000Z',
            updated_at: '2026-10-12T09:05:00.000Z',
            chat_messages: [
              {
                uuid: randomUUID(),
                sender: 'human',
                text: `Original Claude question about Bluewhales_${tag}`,
                created_at: '2026-10-12T09:00:00.000Z',
              },
              {
                uuid: randomUUID(),
                sender: 'assistant',
                text: `Original Claude answer on Bluewhales_${tag}.`,
                created_at: '2026-10-12T09:01:00.000Z',
              },
            ],
          },
        ]);
        const fileInput2 = await untilFound(
          () => sheet.querySelector<HTMLInputElement>('input[type="file"]'),
          'From a file input for Claude json',
        );
        const claudeFile = new File([claudeExport], `claude-${tag}.json`, { type: 'application/json' });
        await act(async () => {
          fireEvent.change(fileInput2, { target: { files: [claudeFile] } });
        });
        const claudeLink = await untilFound(
          () => within(sheet).queryByRole('link', { name: `Claude Architecture Review ${tag}` }),
          'imported Claude chat link in Coming',
        );
        await clickButton(claudeLink);
        await until(() => openedChatInUrl() !== null, 'navigated into imported Claude chat');
        const claudeChatId = openedChatInUrl()!;

        // Send a follow-up message in the imported Claude chat via ChatPage composer -> local AI hears imported Claude history!
        const composer = await untilFound(
          () => win.container.querySelector<HTMLTextAreaElement>('textarea'),
          'composer in imported Claude chat',
        );
        await typeInField(composer, `Continue our discussion ${tag}`);
        const sendBtn = await untilFound(
          () => within(win.container).queryByRole('button', { name: /^Send/i }),
          'Send button in imported Claude chat',
        );
        await clickButton(sendBtn);
        await until(
          () => lastAiHeard(`Continue our discussion ${tag}`).includes(`Bluewhales_${tag}`),
          'local AI heard both imported Claude history and new message',
        );
        await flujo.rest();

        // Restart FLUJO and reload the imported chat -> both imported history and follow-up turn survive!
        win = await win.restartAndReload(`/chat?conversation=${encodeURIComponent(claudeChatId)}`);
        await until(
          () => (win.container.textContent ?? '').includes(`Original Claude answer on Bluewhales_${tag}`)
            && (win.container.textContent ?? '').includes(`Continue our discussion ${tag}`),
          'imported Claude chat and follow-up message survive restart on page',
        );
      } finally {
        win.unmount();
        await fs.rm(parentFile, { force: true }).catch(() => undefined);
        await fs.rm(helperFile, { force: true }).catch(() => undefined);
        await fs.rm(badFile, { force: true }).catch(() => undefined);
      }
    },
  },
  {
    what: 'shares an agent with its helper, shared value, and automation through PackageWizard, installs and renames it in a second workspace while an open InstalledPackages view updates live, runs the installed agent in a chat, keeps and toggles local automation edits on update, uninstalls and restores from trash live, and survives a restart',
    run: async () => {
      const tag = nextId('pkgui');
      const helperFlowId = `pkg-helper-${tag}`;
      const parentFlowId = `pkg-lead-${tag}`;
      const pkgName = `Invoice Suite ${tag}`;

      const { plannedExecutionsService } = require('@/frontend/services/plannedExecutions') as typeof import('@/frontend/services/plannedExecutions');
      const { changeSharedValues } = require('@/frontend/services/sharedValues') as typeof import('@/frontend/services/sharedValues');
      await changeSharedValues({
        action: 'setAll',
        variables: { [`ORG_CODE_${tag.replace(/[^A-Za-z0-9]/g, '_').toUpperCase()}`]: { value: `ACME-${tag}`, metadata: { isSecret: false } } },
      });
      const sharedKey = `ORG_CODE_${tag.replace(/[^A-Za-z0-9]/g, '_').toUpperCase()}`;

      await flowService.addFlow({
        id: helperFlowId,
        name: `Invoice Helper ${tag}`,
        nodes: [
          mkNode('start', 'start'),
          mkNode('work', 'process', { boundModel: 'played', promptTemplate: `Verify line items (${tag}).` }),
        ],
        edges: [{ id: 'e1', source: 'start', target: 'work', data: { edgeType: 'standard' } }],
      } as never);

      await flowService.addFlow({
        id: parentFlowId,
        name: `Invoice Lead ${tag}`,
        nodes: [
          mkNode('start', 'start'),
          mkNode('sub', 'subflow', { name: 'HelperStep', subflowId: helperFlowId }),
          mkNode('finish-work', 'process', { boundModel: 'played', promptTemplate: `Summarize for \${global:${sharedKey}}: \${var:sub}` }),
        ],
        edges: [
          { id: 'e1', source: 'start', target: 'sub', data: { edgeType: 'standard' } },
          { id: 'e2', source: 'sub', target: 'finish-work', data: { edgeType: 'standard' } },
        ],
      } as never);

      const autoCreated = await plannedExecutionsService.create({
        name: `Morning Invoice Digest ${tag}`,
        flowId: parentFlowId,
        prompt: `Digest v1 ${tag}`,
        enabled: true,
        trigger: { type: 'schedule', cron: '0 6 * * *' },
      });
      expect(autoCreated.success).toBe(true);
      const sourceAutoId = autoCreated.execution!.id;

      // Capture downloaded package JSON blobs from URL.createObjectURL
      const savedBlobs: Blob[] = [];
      const origCreateObjectURL = URL.createObjectURL;
      URL.createObjectURL = jest.fn((obj: Blob | MediaSource) => {
        if (obj instanceof Blob) savedBlobs.push(obj);
        return 'blob:flujo-pkg';
      });

      const mountUi = async (node: React.ReactElement) => {
        const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
        const StorageContext = (require('@/frontend/contexts/StorageContext') as typeof import('@/frontend/contexts/StorageContext')).default;
        const host = document.body.appendChild(document.createElement('div'));
        let rendered!: ReturnType<typeof render>;
        await act(async () => {
          rendered = render(
            h(
              I18nProvider,
              null,
              h(StorageContext.Provider, { value: { settings: {}, globalEnvVars: {}, updateSettings: async () => undefined } as never }, node),
            ),
            { container: host },
          );
        });
        return {
          host,
          unmount: () => {
            rendered.unmount();
            host.remove();
          },
        };
      };

      let pkg10Json = '';
      let pkg11Json = '';
      const PackageWizard = (require('@/frontend/components/Packages/PackageWizard') as typeof import('@/frontend/components/Packages/PackageWizard')).default;
      const wiz = await mountUi(h(PackageWizard, { flowIds: [parentFlowId], onClose: () => undefined }));
      try {
        const wizDialog = await untilFound(
          () => within(document.body).queryByRole('dialog'),
          'PackageWizard dialog',
        );
        // Wait for parts to load, open Automations fold, and tick our automation
        const autoSectionBtn = await untilFound(
          () => within(wizDialog).queryByRole('button', { name: /^Automations/i }),
          'Automations fold in PackageWizard Step 1',
        );
        await clickButton(autoSectionBtn);
        const autoCheckbox = await untilFound(
          () => within(wizDialog).queryByRole<HTMLInputElement>('checkbox', { name: new RegExp(`Morning Invoice Digest ${tag}`) }),
          'automation checkbox in PackageWizard Step 1',
        );
        if (!autoCheckbox.checked) await clickButton(autoCheckbox);

        // Step 1 -> Next -> Step 2 (Wait for Step 2 heading + check & private-text scan to finish so Next appears)
        await clickButton(within(wizDialog).getByRole('button', { name: 'Next' }));
        await until(
          () => (wizDialog.textContent ?? '').includes('2 / 3') || (wizDialog.textContent ?? '').includes('What stays'),
          'PackageWizard reached Step 2',
        );
        const step2Next = await untilFound(
          () => within(wizDialog).queryByRole('button', { name: 'Next' }),
          'Next button on PackageWizard Step 2',
        );
        await clickButton(step2Next);

        // Step 3: Name it and share it -> build 1.0.0
        const nameField = await untilFound(
          () => within(wizDialog).queryByLabelText(/^Name/i),
          'Name field on PackageWizard Step 3',
        );
        await typeInField(nameField, pkgName);
        const versionField = within(wizDialog).getByLabelText(/^Version/i);
        await typeInField(versionField, '1.0.0');
        await clickButton(within(wizDialog).getByRole('button', { name: 'Save as a file' }));
        await until(() => savedBlobs.length >= 1, '1.0.0 package blob downloaded');
        pkg10Json = await savedBlobs.at(-1)!.text();

        // Author updates automation prompt to v2 and exports 1.1.0
        await plannedExecutionsService.update(sourceAutoId, { prompt: `Digest v2 ${tag}` });
        await typeInField(versionField, '1.1.0');
        await clickButton(within(wizDialog).getByRole('button', { name: 'Save as a file' }));
        await until(() => savedBlobs.length >= 2, '1.1.0 package blob downloaded');
        pkg11Json = await savedBlobs.at(-1)!.text();
      } finally {
        wiz.unmount();
        URL.createObjectURL = origCreateObjectURL;
      }

      // 2. Create second workspace ws2 and seed its played AI model
      const { loadItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
      const defaultModels = await loadItem<Array<Record<string, unknown>>>(StorageKey.MODELS, []);
      const ws2 = await createWorkspace(`Pkg Dest ${tag}`);

      await withWorkspace(ws2, async () => {
        window.localStorage.setItem('flujo-ui:workspace', ws2);
        const seedRes = await fetch('/api/storage', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ key: StorageKey.MODELS, data: defaultModels }),
        });
        if (!seedRes.ok) {
          // Seed model via modelService if /api/storage is not used
          const { modelService } = require('@/frontend/services/model') as typeof import('@/frontend/services/model');
          for (const m of defaultModels) await modelService.addModel(m as never).catch(() => undefined);
        }

        const InstalledPackages = (require('@/frontend/components/Agents/create/InstalledPackages') as typeof import('@/frontend/components/Agents/create/InstalledPackages')).default;
        const PackageInstallWizard = (require('@/frontend/components/Packages/PackageInstallWizard') as typeof import('@/frontend/components/Packages/PackageInstallWizard')).default;

        let lastRemovedTrashId = '';
        const installedPanel = await mountUi(
          h(InstalledPackages, {
            onInstall: () => undefined,
            onRemoved: (_name, deleted) => { lastRemovedTrashId = deleted.trashId; },
            onRecentlyDeleted: () => undefined,
          }),
        );
        try {
          await until(
            () => (installedPanel.host.textContent ?? '').includes('Already installed'),
            'InstalledPackages panel mounted in ws2',
          );
          expect(installedPanel.host.textContent ?? '').not.toContain(pkgName);

          // Mount PackageInstallWizard in a second view -> rename agent & automation -> Install 1.0.0!
          const installWiz1 = await mountUi(
            h(PackageInstallWizard, {
              from: { manifest: JSON.parse(pkg10Json) },
              packageName: pkgName,
              onClose: () => undefined,
              onInstalled: () => undefined,
              onShow: () => undefined,
            }),
          );
          try {
            const installDialog1 = await untilFound(
              () => [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(el => (el.textContent ?? '').includes(pkgName)),
              'PackageInstallWizard 1.0.0 dialog',
            );
            await until(
              () => within(installDialog1).queryByRole('button', { name: 'Install' }) !== null,
              'Install button ready in PackageInstallWizard',
            );

            // Fill shared value if requested
            const sharedField = within(installDialog1).queryByLabelText(new RegExp(sharedKey, 'i'));
            if (sharedField) await typeInField(sharedField, `DEST-ACME-${tag}`);

            // Expand "Change names" and rename both the lead agent and the automation
            await clickButton(within(installDialog1).getByRole('button', { name: 'Change names' }));
            const leadRenameField = await untilFound(
              () => within(installDialog1).queryByLabelText(`Invoice Lead ${tag}`),
              'rename field for Invoice Lead',
            );
            await typeInField(leadRenameField, `Local Invoice Lead ${tag}`);
            const autoRenameField = within(installDialog1).getByLabelText(`Morning Invoice Digest ${tag}`);
            await typeInField(autoRenameField, `Local Invoice Digest ${tag}`);

            await clickButton(within(installDialog1).getByRole('button', { name: 'Install' }));
            await until(
              () => within(installDialog1).queryByRole('button', { name: 'Show it' }) !== null,
              '1.0.0 package installed',
            );
          } finally {
            installWiz1.unmount();
          }

          // InstalledPackages panel (already open, with NO manual callback) updates live to show pkgName 1.0.0!
          await until(
            () => (installedPanel.host.textContent ?? '').includes(pkgName) && (installedPanel.host.textContent ?? '').includes('1.0.0'),
            'open InstalledPackages panel live-updated to show 1.0.0',
          );

          // Run the installed & renamed agent (with its helper subflow!) in a real chat in ws2
          const ws2Flows = await flowService.readFlows();
          const installedLead = ws2Flows.find(f => f.name === `Local Invoice Lead ${tag}`)!;
          expect(installedLead).toBeDefined();
          const ws2ChatId = randomUUID();
          await flujo.api().sendMessage(ws2ChatId, {
            clientId: `pkg-run-${tag}`,
            text: `Run packaged invoice lead ${tag}`,
            when: 'now',
            setup: {
              answerer: { kind: 'agent', id: installedLead.id, name: installedLead.name },
              apps: [],
              level: 'never',
            },
          });
          await flujo.rest();
          expect((await open(ws2ChatId)).row.status).toBe('completed');
          expect(lastAiHeard(`DEST-ACME-${tag}`)).toContain(`DEST-ACME-${tag}`);

          // Customize the installed automation prompt locally in ws2, then update to 1.1.0 -> KeptChanges ("Yours stays")!
          const ws2Autos = await plannedExecutionsService.list();
          const installedAuto = ws2Autos.executions.find(e => e.execution.name === `Local Invoice Digest ${tag}`)?.execution;
          expect(installedAuto).toBeDefined();
          await plannedExecutionsService.update(installedAuto!.id, { prompt: `Custom ws2 digest ${tag}` });

          const installWiz2 = await mountUi(
            h(PackageInstallWizard, {
              from: { manifest: JSON.parse(pkg11Json) },
              packageName: pkgName,
              update: true,
              onClose: () => undefined,
              onInstalled: () => undefined,
              onShow: () => undefined,
            }),
          );
          try {
            const installDialog2 = await untilFound(
              () => [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(el => (el.textContent ?? '').includes(pkgName)),
              'PackageInstallWizard 1.1.0 update dialog',
            );
            const updateBtn = await untilFound(
              () => within(installDialog2).queryByRole('button', { name: 'Update' }),
              'Update button in PackageInstallWizard',
            );
            await clickButton(updateBtn);

            const yoursStays = await untilFound(
              () => within(installDialog2).queryByRole('region', { name: 'Yours stays' }),
              'Yours stays section after updating to 1.1.0',
            );
            expect(yoursStays.textContent ?? '').toContain(`Local Invoice Digest ${tag}`);

            // Take the package's prompt -> then Undo back to custom ws2 prompt!
            await clickButton(within(yoursStays).getByRole('button', { name: /Take the package.s/i }));
            await until(
              async () => (await plannedExecutionsService.list()).executions.find(e => e.execution.id === installedAuto!.id)?.execution.prompt === `Digest v2 ${tag}`,
              'automation prompt switched to package 1.1.0 prompt',
            );
            await clickButton(await untilFound(() => within(yoursStays).queryByRole('button', { name: 'Undo' }), 'Undo on KeptChanges'));
            await until(
              async () => (await plannedExecutionsService.list()).executions.find(e => e.execution.id === installedAuto!.id)?.execution.prompt === `Custom ws2 digest ${tag}`,
              'automation prompt reverted back to custom ws2 prompt',
            );
          } finally {
            installWiz2.unmount();
          }

          // InstalledPackages panel updated live to 1.1.0!
          await until(
            () => (installedPanel.host.textContent ?? '').includes('1.1.0'),
            'open InstalledPackages panel live-updated to 1.1.0',
          );

          // Uninstall from InstalledPackages menu -> then restore from trash in background -> InstalledPackages updates live!
          await clickButton(within(installedPanel.host).getByRole('button', { name: `More for ${pkgName}` }));
          const removeMenuItem = await untilFound(
            () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => (el.textContent ?? '').includes('Delete')),
            'Delete menuitem on InstalledPackages',
          );
          await clickButton(removeMenuItem);
          await until(() => Boolean(lastRemovedTrashId) && !(installedPanel.host.textContent ?? '').includes(pkgName), 'package uninstalled from InstalledPackages');

          const restoreRes = await fetch(`/api/trash/${encodeURIComponent(lastRemovedTrashId)}/restore`, { method: 'POST' });
          expect(restoreRes.status).toBe(200);
          await until(
            () => (installedPanel.host.textContent ?? '').includes(pkgName) && (installedPanel.host.textContent ?? '').includes('1.1.0'),
            'open InstalledPackages panel live-updated when package restored from trash',
          );

          // Restart FLUJO and remount InstalledPackages in ws2 -> 1.1.0 package and renamed agent persist!
          installedPanel.unmount();
        } finally {
          installedPanel.unmount();
          window.localStorage.removeItem('flujo-ui:workspace');
        }
      });

      await restartFlujo();
      await withWorkspace(ws2, async () => {
        window.localStorage.setItem('flujo-ui:workspace', ws2);
        const FreshInstalledPackages = (require('@/frontend/components/Agents/create/InstalledPackages') as typeof import('@/frontend/components/Agents/create/InstalledPackages')).default;
        const installedPanel = await mountUi(
          h(FreshInstalledPackages, {
            onInstall: () => undefined,
            onRemoved: () => undefined,
            onRecentlyDeleted: () => undefined,
          }),
        );
        try {
          await until(
            () => (installedPanel.host.textContent ?? '').includes(pkgName) && (installedPanel.host.textContent ?? '').includes('1.1.0'),
            'InstalledPackages still shows 1.1.0 after FLUJO restart',
          );
          const freshFlowService = (require('@/frontend/services/flow') as typeof import('@/frontend/services/flow')).flowService;
          freshFlowService.forgetFlows();
          expect((await freshFlowService.readFlows()).some(f => f.name === `Local Invoice Lead ${tag}`)).toBe(true);
        } finally {
          installedPanel.unmount();
          window.localStorage.removeItem('flujo-ui:workspace');
        }
      });
    },
  },
  {
    what: 'renames, stars, exports, and duplicates a chat from ChatHead, restores a chat deleted in a second window from the open Problem banner, empties the Deleted chats trash view, and manages workspaces with Undo, Recently deleted, and Stay here on WorkspaceElsewhereNotice across a restart',
    run: async () => {
      const tag = nextId('headws');
      const chatId = randomUUID();
      await flujo.api().sendMessage(chatId, {
        clientId: `head-msg-${tag}`,
        text: `Quarterly board memo ${tag}`,
        when: 'now',
        setup: {
          answerer: { kind: 'ai', id: 'played', name: 'played' },
          apps: [],
          level: 'never',
        },
      });
      await flujo.rest();

      // Capture exported Markdown blob via URL.createObjectURL
      const exportedBlobs: Blob[] = [];
      const origCreateObjectURL = URL.createObjectURL;
      URL.createObjectURL = jest.fn((obj: Blob | MediaSource) => {
        if (obj instanceof Blob) exportedBlobs.push(obj);
        return 'blob:flujo-export';
      });

      const wsSel = require('@/frontend/utils/workspaceSelection') as typeof import('@/frontend/utils/workspaceSelection');
      const baseFetch = realFetch;
      const hostPrefix = window.location.origin;
      const bridgedFetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        if (typeof input === 'string' && input.startsWith(hostPrefix)) {
          return baseFetch(input.slice(hostPrefix.length) || '/', init);
        }
        return baseFetch(input, init);
      }) as typeof fetch;
      globalThis.fetch = bridgedFetch;
      window.fetch = bridgedFetch;
      wsSel.__resetWorkspaceSelectionForTests();
      wsSel.initializeWorkspaceSelection();
      globalThis.fetch = window.fetch;

      let win1 = await mountChatWindow({ url: `/chat?conversation=${encodeURIComponent(chatId)}`, separateContainer: true });
      const win2 = await mountChatWindow({ url: `/chat?conversation=${encodeURIComponent(chatId)}`, separateContainer: true });
      let extraNoticeUnmount: (() => void) | undefined;
      try {
        // 1. Inline rename in Window 1's ChatHead -> updates live in Window 2!
        const headTitleBtn = await untilFound(
          () => win1.container.querySelector<HTMLButtonElement>('header h1 button'),
          'inline title button in ChatHead',
        );
        await clickButton(headTitleBtn);
        const renameInput = await untilFound(
          () => win1.container.querySelector<HTMLInputElement>('header input'),
          'NameField input in ChatHead',
        );
        await typeInField(renameInput, `Board Memo Final ${tag}`);
        await act(async () => {
          fireEvent.keyDown(renameInput, { key: 'Enter' });
        });
        await until(
          () => win2.store.getState().rows.get(chatId)?.title === `Board Memo Final ${tag}`,
          'Window 2 received inline rename live',
        );

        // 2. Open ChatHead Actions menu -> Star, Export (Markdown download!), and Duplicate!
        const openHeadActions = async () => {
          const actionsBtn = await untilFound(
            () => {
              const header = win1.container.querySelector('header');
              return header && within(header).queryByRole('button', { name: `Actions for Board Memo Final ${tag}` });
            },
            'ChatHead Actions button',
          );
          await clickButton(actionsBtn);
        };

        await openHeadActions();
        await clickButton(await untilFound(
          () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => (el.textContent ?? '').trim() === 'Star'),
          'Star menu item',
        ));
        await until(() => win2.store.getState().rows.get(chatId)?.pinned === true, 'Window 2 sees starred chat');

        await openHeadActions();
        await clickButton(await untilFound(
          () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => (el.textContent ?? '').trim() === 'Export'),
          'Export menu item',
        ));
        await until(() => exportedBlobs.length >= 1, 'Markdown export blob downloaded');
        const exportedMarkdown = await exportedBlobs.at(-1)!.text();
        expect(exportedMarkdown).toContain(`Board Memo Final ${tag}`);
        expect(exportedMarkdown).toContain(`Quarterly board memo ${tag}`);

        await openHeadActions();
        await clickButton(await untilFound(
          () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => (el.textContent ?? '').trim() === 'Duplicate'),
          'Duplicate menu item',
        ));
        await until(
          () => openedChatInUrl() !== null && openedChatInUrl() !== chatId,
          'navigated to duplicated chat',
        );
        const duplicatedChatId = openedChatInUrl()!;
        expect((await open(duplicatedChatId)).messages.some(m => JSON.stringify(m).includes(`Quarterly board memo ${tag}`))).toBe(true);

        // Return Window 1 & Window 2 to chatId; delete chatId in Window 1 while Window 2 is viewing it -> click Restore on Window 2's Problem banner!
        window.history.pushState(null, '', `/chat?conversation=${encodeURIComponent(chatId)}`);
        await until(() => win2.store.getState().openedChat === chatId, 'Window 2 viewing chatId');
        await win1.store.deleteChats([chatId]);

        const restoreBannerBtn = await untilFound(
          () => {
            const statusP = [...win2.container.querySelectorAll<HTMLElement>('[role="status"]')].find(el =>
              within(el).queryByRole('button', { name: 'Restore' }) !== null,
            );
            return statusP ? within(statusP).getByRole('button', { name: 'Restore' }) : null;
          },
          'Restore button on Window 2 deleted-chat Problem banner',
        );
        await clickButton(restoreBannerBtn);
        await until(
          () => win1.store.getState().rows.get(chatId)?.deletedAt === undefined
            && win2.store.getState().rows.get(chatId)?.deletedAt === undefined,
          'chatId restored in both windows from Window 2 Problem banner',
        );

        // 3. Delete duplicatedChatId, open Deleted chats trash view in Window 1, and click "Delete all for good…" -> confirm "Delete for good"!
        await win1.store.deleteChats([duplicatedChatId]);
        await until(() => win1.store.getState().rows.get(duplicatedChatId)?.deletedAt !== undefined, 'duplicatedChatId in trash');

        await clickButton(within(win1.container).getByRole('button', { name: 'More for the chat list' }));
        await clickButton(await untilFound(
          () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => (el.textContent ?? '').includes('Deleted chats')),
          'Deleted chats menu item',
        ));
        await until(() => win1.store.getState().list.query.view === 'deleted' && win1.store.getState().list.total >= 1, 'Deleted chats view loaded');

        await clickButton(within(win1.container).getByRole('button', { name: 'More for the chat list' }));
        await clickButton(await untilFound(
          () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => (el.textContent ?? '').includes('Delete all for good')),
          'Delete all for good menu item',
        ));
        const confirmEmptyBtn = await untilFound(
          () => [...document.querySelectorAll<HTMLElement>('button')].find(el => !el.hasAttribute('disabled') && (el.textContent ?? '').trim() === 'Delete for good'),
          'enabled Delete for good confirmation button',
        );
        await clickButton(confirmEmptyBtn);
        await until(
          async () => (await flujo.api().list({ view: 'deleted' })).total === 0,
          'trash emptied permanently',
        );

        // 4. WorkspaceMenu: create second workspace, delete it from WorkspaceMenu -> Undo toast restores it -> delete again -> Recently deleted restores it!
        const ws2 = await createWorkspace(`Client Room ${tag}`);
        const wsMenuBtn = await untilFound(
          () => within(win1.container).queryByRole('button', { name: /Workspace/i }),
          'WorkspaceMenu trigger button in sidebar',
        );
        await clickButton(wsMenuBtn);
        let wsDialog = await untilFound(
          () => [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(el => (el.textContent ?? '').includes(`Client Room ${tag}`)),
          'WorkspaceMenu popover listing Client Room',
        );
        const delWsBtn = await untilFound(
          () => within(wsDialog).queryByRole('button', { name: new RegExp(`Delete.*Client Room ${tag}`, 'i') }),
          'Delete workspace button in WorkspaceMenu',
        );
        await clickButton(delWsBtn);

        const undoWsBtn = await untilFound(
          () => [...document.querySelectorAll<HTMLElement>('button')].find(el => (el.textContent ?? '').trim() === 'Undo'),
          'Undo button after deleting workspace',
        );
        await clickButton(undoWsBtn);
        await until(
          async () => {
            const listRes = (await (await realFetch('/api/workspaces')).json()) as { workspaces: Array<{ name: string }> };
            return listRes.workspaces.some(w => w.name === ws2);
          },
          'workspace restored by Undo toast',
        );

        // Delete ws2 again and restore via WorkspaceMenu -> Recently deleted -> Restore!
        await clickButton(within(win1.container).getByRole('button', { name: /Workspace/i }));
        wsDialog = await untilFound(
          () => [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(el => (el.textContent ?? '').includes(`Client Room ${tag}`)),
          'WorkspaceMenu popover reopened',
        );
        await clickButton(within(wsDialog).getByRole('button', { name: new RegExp(`Delete.*Client Room ${tag}`, 'i') }));
        await until(
          async () => {
            const listRes = (await (await realFetch('/api/workspaces')).json()) as { workspaces: Array<{ name: string }> };
            return !listRes.workspaces.some(w => w.name === ws2);
          },
          'workspace deleted second time',
        );

        await clickButton(within(win1.container).getByRole('button', { name: /Workspace/i }));
        const wsDialogForTrash = await untilFound(
          () => [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(el => (el.textContent ?? '').includes('Recently deleted')),
          'WorkspaceMenu popover with Recently deleted',
        );
        await clickButton(within(wsDialogForTrash).getByRole('button', { name: 'Recently deleted' }));
        const restoreWsBtn = await untilFound(
          () => {
            const dlg = within(document.body).queryByRole('dialog', { name: 'Recently deleted' });
            return dlg ? within(dlg).queryByRole('button', { name: 'Restore' }) : null;
          },
          'Restore button in Workspace Recently deleted dialog',
        );
        await clickButton(restoreWsBtn);
        await until(
          async () => {
            const listRes = (await (await realFetch('/api/workspaces')).json()) as { workspaces: Array<{ name: string }> };
            return listRes.workspaces.some(w => w.name === ws2);
          },
          'workspace restored via Recently deleted dialog',
        );

        // 5. WorkspaceElsewhereNotice: type an unsent draft in Window 1, simulate another tab switching workspace, click "Stay here" -> draft preserved!
        const WorkspaceElsewhereNotice = (require('@/frontend/components/WorkspaceElsewhereNotice') as typeof import('@/frontend/components/WorkspaceElsewhereNotice')).default;
        const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
        const noticeHost = document.body.appendChild(document.createElement('div'));
        let noticeRendered!: ReturnType<typeof render>;
        await act(async () => {
          noticeRendered = render(h(I18nProvider, null, h(WorkspaceElsewhereNotice)), { container: noticeHost });
        });
        extraNoticeUnmount = () => {
          noticeRendered.unmount();
          noticeHost.remove();
        };

        const talkComposer = await untilFound(
          () => win1.container.querySelector<HTMLTextAreaElement>('textarea'),
          'composer in Window 1',
        );
        await typeInField(talkComposer, `Unsent board addendum ${tag}`);

        await act(async () => {
          window.dispatchEvent(
            new StorageEvent('storage', {
              key: 'flujo-ui:workspace',
              oldValue: 'default-workspace',
              newValue: ws2,
              storageArea: window.localStorage,
            }),
          );
        });
        const stayHereBtn = await untilFound(
          () => within(noticeHost).queryByRole('button', { name: 'Stay here' }),
          'Stay here button on WorkspaceElsewhereNotice',
        );
        await clickButton(stayHereBtn);
        await until(() => within(noticeHost).queryByRole('button', { name: 'Stay here' }) === null, 'WorkspaceElsewhereNotice dismissed');
        expect(talkComposer.value).toBe(`Unsent board addendum ${tag}`);

        // Restart FLUJO and reload Window 1 -> renamed, starred chat and unsent draft survive!
        win2.unmount();
        wsSel.__resetWorkspaceSelectionForTests();
        globalThis.fetch = baseFetch;
        window.fetch = baseFetch;
        win1 = await win1.restartAndReload(`/chat?conversation=${encodeURIComponent(chatId)}`);
        await until(
          () => win1.store.getState().rows.get(chatId)?.title === `Board Memo Final ${tag}`
            && win1.store.getState().rows.get(chatId)?.pinned === true,
          'renamed and starred chat survives restart',
        );
        await until(
          () => win1.container.querySelector<HTMLTextAreaElement>('textarea')?.value === `Unsent board addendum ${tag}`,
          'unsent draft survives restart after Stay here',
        );
      } finally {
        URL.createObjectURL = origCreateObjectURL;
        extraNoticeUnmount?.();
        win1.unmount();
        win2.unmount();
        const wsReset = require('@/frontend/utils/workspaceSelection') as typeof import('@/frontend/utils/workspaceSelection');
        wsReset.__resetWorkspaceSelectionForTests();
        globalThis.fetch = realFetch;
        window.fetch = realFetch;
      }
    },
  },
];

describe('everyday work around the chats — second round on the real pages', () => {
  it.each(ROWS)('$what', async ({ run }) => {
    await run();
  });
});
