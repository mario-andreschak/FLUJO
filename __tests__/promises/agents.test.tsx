/** @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */

import '../../jest.setup.jsdom';
import '@testing-library/jest-dom';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import React from 'react';
import { act, cleanup, configure, fireEvent, render, screen, within } from '@testing-library/react';
import { flowApiName } from '@/shared/types/flow/apiName';
import type { Flow, FlowNode } from '@/shared/types/flow';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { Model } from '@/shared/types/model';
import type { PlannedExecution } from '@/shared/types/plannedExecution';
import { StorageKey } from '@/shared/types/storage';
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
jest.mock('next/navigation', () => {
  const listeners = new Set<() => void>();
  let installed = false;
  const ensureInstalled = () => {
    if (installed || typeof window === 'undefined') return;
    installed = true;
    const tell = () => listeners.forEach(listener => listener());
    window.addEventListener('popstate', tell);
    for (const name of ['pushState', 'replaceState'] as const) {
      const real = window.history[name].bind(window.history);
      window.history[name] = (...args: Parameters<History['pushState']>) => {
        real(...args);
        tell();
      };
    }
  };
  return {
    useRouter: () => {
      ensureInstalled();
      return {
        push: (address: string) => window.history.pushState(null, '', address),
        replace: (address: string) => window.history.replaceState(null, '', address),
        back: () => window.history.back(),
        refresh: () => undefined,
        prefetch: async () => undefined,
      };
    },
    usePathname: () => {
      ensureInstalled();
      const { useSyncExternalStore } = require('react') as typeof import('react');
      return useSyncExternalStore(
        listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
        () => window.location.pathname,
      );
    },
    useSearchParams: () => {
      ensureInstalled();
      const { useMemo, useSyncExternalStore } = require('react') as typeof import('react');
      const search = useSyncExternalStore(
        listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
        () => window.location.search,
      );
      return useMemo(() => new URLSearchParams(search), [search]);
    },
  };
});

jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));

let lastSlateEditor: (import('slate').BaseEditor & import('slate-react').ReactEditor) | null = null;
jest.mock('slate-react', () => {
  const actual = jest.requireActual('slate-react');
  return {
    ...actual,
    withReact: (editor: import('slate').BaseEditor) => {
      const wrapped = actual.withReact(editor);
      lastSlateEditor = wrapped;
      return wrapped;
    },
  };
});

async function writeInSlateEditor(text: string): Promise<void> {
  const frame = document.querySelector('.global-reference-editor') as HTMLElement | null;
  if (frame) fireEvent.mouseDown(frame);
  await act(async () => {
    const { Editor, Transforms } = require('slate') as typeof import('slate');
    if (!lastSlateEditor) throw new Error('Slate editor not mounted');
    Transforms.select(lastSlateEditor, {
      anchor: Editor.start(lastSlateEditor, []),
      focus: Editor.end(lastSlateEditor, []),
    });
    Transforms.delete(lastSlateEditor);
    for (const ch of text) lastSlateEditor.insertText(ch);
    await Promise.resolve();
  });
}

configure({ defaultHidden: true });

const h = React.createElement;
let flujo: RealChatServer;
let restoreMedia: (() => void) | undefined;
let baseModel!: Model;
let seq = 0;
const nextId = (prefix: string) => `${prefix}-${(seq += 1)}`;

function flowSvc() {
  return (require('@/frontend/services/flow') as typeof import('@/frontend/services/flow')).flowService;
}

function backendFlows() {
  return flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow').flowService;
}

function backendPersonas() {
  return flujo.part<typeof import('@/backend/services/enduringAgents')>('backend/services/enduringAgents');
}

function backendScheduler() {
  return flujo.part<typeof import('@/backend/services/scheduler')>('backend/services/scheduler').getSchedulerService();
}

function backendTrash() {
  return flujo.part<typeof import('@/backend/services/trash')>('backend/services/trash');
}

async function resetWorkspace(): Promise<void> {
  cleanup();
  window.localStorage.clear();
  flujo.ai.thinks = false;
  flujo.ai.refusesWith = undefined;
  flujo.ai.finishAll();
  const { listAllPendingQuestions, declinePendingQuestion } = flujo.part<typeof import('@/backend/services/questionRegistry')>(
    'backend/services/questionRegistry',
  );
  for (const q of listAllPendingQuestions()) {
    declinePendingQuestion(q.conversationId, q.questionId, 'cancel');
  }
  await flujo.rest();

  const dispatcher = flujo.part<typeof import('@/backend/services/enduringAgents/personaDispatcher')>(
    'backend/services/enduringAgents/personaDispatcher',
  );
  await waitUntil(
    async () => (await dispatcher.listPersonaFlowDispatches()).every(({ state }) => state !== 'queued' && state !== 'running'),
    { waitingFor: 'persona dispatches to rest' },
  );

  const { personasService } = require('@/frontend/services/personas') as typeof import('@/frontend/services/personas');
  for (const persona of await backendPersonas().listPersonas()) {
    await personasService.delete(persona.id).catch(() => undefined);
  }
  for (const draft of await personasService.listDrafts()) {
    await fetch(`/api/personas/drafts/${encodeURIComponent(draft.id)}`, { method: 'DELETE' }).catch(() => undefined);
  }
  for (const cfg of await backendScheduler().listConfigs()) {
    await fetch(`/api/planned-executions/${encodeURIComponent(cfg.id)}`, { method: 'DELETE' }).catch(() => undefined);
  }
  const flows = backendFlows();
  for (const f of await flows.loadFlows()) {
    await flows.deleteFlow(f.id).catch(() => undefined);
  }
  const trash = backendTrash();
  for (const item of await trash.readTrashItems()) {
    await trash.deleteTrashItemForGood(item.id).catch(() => undefined);
  }
  const { saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
  await saveItem(StorageKey.MODELS, [baseModel]);
  await flujo.withApps(async apps => {
    const configs = await apps.loadServerConfigs();
    for (const cfg of Array.isArray(configs) ? configs : []) {
      if (cfg.name.startsWith('testapp-') || cfg.name.startsWith('calendar-')) {
        await apps.deleteServerConfig(cfg.name).catch(() => undefined);
      }
    }
  });
  Object.defineProperty(window, 'frameElement', { configurable: true, value: null });
  await (require('@/frontend/services/model') as typeof import('@/frontend/services/model')).modelService.loadModels();
  flowSvc().forgetFlows();
}

function makeFlow(overrides: Partial<Flow> & { id: string; name: string; boundModel?: string | null; prompt?: string }): Flow {
  const { boundModel = 'played', prompt = 'Help the person.', ...rest } = overrides;
  const nodes: FlowNode[] = rest.nodes ?? [
    { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
    {
      id: 'step-1',
      type: 'process',
      position: { x: 240, y: 0 },
      data: {
        label: 'Answer',
        type: 'process',
        properties: {
          ...(boundModel ? { boundModel } : {}),
          promptTemplate: prompt,
        },
      },
    },
    { id: 'finish', type: 'finish', position: { x: 480, y: 0 }, data: { label: 'Finish', type: 'finish', properties: {} } },
  ];
  const edges: Flow['edges'] = rest.edges ?? [
    { id: 'e-start-1', source: 'start', target: 'step-1', data: { edgeType: 'standard' } },
    { id: 'e-1-finish', source: 'step-1', target: 'finish', data: { edgeType: 'standard' } },
  ];
  return {
    description: '',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...rest,
    nodes,
    edges,
  } as Flow;
}

async function saveAgent(overrides: Partial<Flow> & { id?: string; name: string; boundModel?: string | null; prompt?: string }): Promise<Flow> {
  const flow = makeFlow({ id: overrides.id ?? nextId('agent'), ...overrides });
  const res = await fetch('/api/flow', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(flow),
  });
  expect(res.ok).toBe(true);
  flowSvc().forgetFlows();
  return flow;
}

const TEN_TOOLS_MCP_SOURCE = `
import { createInterface } from 'node:readline';
const tools = [
  { name: 'read_alpha', description: 'Read alpha', inputSchema: { type: 'object', properties: { q: { type: 'string' } } }, annotations: { readOnlyHint: true } },
  { name: 'read_beta', description: 'Read beta', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
  { name: 'read_gamma', description: 'Read gamma', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
  { name: 'read_big', description: 'Big log output', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
  { name: 'update_delta', description: 'Change delta', inputSchema: { type: 'object', properties: { tag: { type: 'string' } } }, annotations: { readOnlyHint: false, destructiveHint: false } },
  { name: 'update_epsilon', description: 'Change epsilon', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: false, destructiveHint: false } },
  { name: 'update_zeta', description: 'Change zeta', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: false, destructiveHint: false } },
  { name: 'delete_eta', description: 'Delete eta', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: false, destructiveHint: true } },
  { name: 'delete_theta', description: 'Delete theta', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: false, destructiveHint: true } },
  { name: 'wipe_iota', description: 'Overwrite iota', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: false, destructiveHint: true } },
];
const send = msg => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\\n');
createInterface({ input: process.stdin }).on('line', line => {
  if (!line.trim()) return;
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') {
    send({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {}, resources: {} }, serverInfo: { name: 'tentools', version: '1.0.0' } } });
  } else if (method === 'tools/list') {
    send({ id, result: { tools } });
  } else if (method === 'resources/list') {
    send({ id, result: { resources: [{ uri: 'memo://team/plan.md', name: 'plan.md', mimeType: 'text/markdown' }] } });
  } else if (method === 'tools/call') {
    const text = params?.name === 'read_big' ? 'BIG_CHUNK_'.repeat(3000) : 'tool-ok';
    send({ id, result: { content: [{ type: 'text', text }] } });
  } else if (id !== undefined) {
    send({ id, result: {} });
  }
}).on('close', () => process.exit(0));
`;

async function registerApp(name: string, options: { disabled?: boolean; broken?: boolean; saveOnly?: boolean } = {}): Promise<string> {
  if (options.saveOnly) {
    const { loadItem, saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
    const existing = await loadItem<Record<string, MCPServerConfig>>(StorageKey.MCP_SERVERS, {});
    await saveItem(StorageKey.MCP_SERVERS, {
      ...existing,
      [name]: {
        name,
        transport: 'stdio',
        command: process.execPath,
        args: ['-e', ''],
        env: {},
        disabled: options.disabled ?? false,
      } as unknown as MCPServerConfig,
    });
    return name;
  }
  const folder = flujo.inDb('..', 'mcp-servers', name);
  await fs.mkdir(folder, { recursive: true });
  const program = path.join(folder, 'server.mjs');
  await fs.writeFile(program, options.broken ? 'process.exit(1);\n' : TEN_TOOLS_MCP_SOURCE, 'utf8');
  await flujo.withApps(apps => apps.updateServerConfig(
    name,
    {
      name,
      transport: 'stdio',
      command: process.execPath,
      args: [program],
      env: {},
      disabled: options.disabled ?? false,
    } as unknown as MCPServerConfig,
    { add: true },
  ));
  return name;
}

async function addModel(id: string, displayName = id): Promise<Model> {
  const model: Model = {
    ...baseModel,
    id,
    name: id,
    displayName,
  };
  const res = await fetch('/api/model', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(model),
  });
  expect(res.status).toBe(201);
  return model;
}

async function sendChat(flow: Pick<Flow, 'id' | 'name'>, text: string, chatId = nextId('chat')): Promise<string> {
  await flujo.api().sendMessage(chatId, {
    clientId: nextId('msg'),
    text,
    when: 'after',
    setup: { answerer: { kind: 'agent', id: flow.id, name: flow.name }, apps: [], level: 'never' },
  });
  return chatId;
}

async function createAutomation(flowId: string, name: string): Promise<string> {
  const { plannedExecutionsService } = require('@/frontend/services/plannedExecutions') as typeof import('@/frontend/services/plannedExecutions');
  const { draftOf, inputOf, newStart } = require('@/frontend/components/automations/form/automationDraft') as typeof import('@/frontend/components/automations/form/automationDraft');
  const created = await plannedExecutionsService.create(
    inputOf({ ...draftOf(), flowId, prompt: 'Scheduled check', trigger: newStart('schedule') }, name),
  );
  expect(created.success).toBe(true);
  return created.execution!.id;
}

async function createMemoryAgent(name: string, coreFlowId?: string): Promise<string> {
  const { rolesService } = require('@/frontend/services/roles') as typeof import('@/frontend/services/roles');
  const { personasService } = require('@/frontend/services/personas') as typeof import('@/frontend/services/personas');
  const listed = await rolesService.list();
  const role = listed.roles[0] ?? await rolesService.create({
    name: 'Helper Role',
    prompt: 'Keep track of work.',
  });
  const created = await personasService.create({
    name,
    mission: `${name} mission`,
    roleVersionId: role.currentVersionId,
    idempotencyKey: nextId('idem'),
  });
  if (coreFlowId) {
    const comp = await personasService.getComposition(created.persona.id);
    await personasService.updateComposition(created.persona.id, {
      expectedUpdatedAt: comp.expectedUpdatedAt,
      coreFlowRef: coreFlowId,
    });
  }
  return created.persona.id;
}

async function mountAgentsPage(address = '/flows') {
  window.history.replaceState(null, '', address);
  const { ThemeProvider } = require('@mui/material/styles') as typeof import('@mui/material/styles');
  const { createAppTheme } = require('@/frontend/utils/muiTheme') as typeof import('@/frontend/utils/muiTheme');
  const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
  const { AskFlujoProvider } = require('@/frontend/contexts/AskFlujoContext') as typeof import('@/frontend/contexts/AskFlujoContext');
  const LookOnly = (require('@/frontend/access/LookOnly') as typeof import('@/frontend/access/LookOnly')).default;
  const { SetupServicesContext, createSetupServices } = require('@/frontend/chat/setup/services') as typeof import('@/frontend/chat/setup/services');
  const AgentsPage = (require('@/frontend/components/Agents/AgentsPage') as typeof import('@/frontend/components/Agents/AgentsPage')).default;

  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(
      h(
        I18nProvider,
        null,
        h(
          ThemeProvider,
          { theme: createAppTheme('light') },
          h(
            AskFlujoProvider,
            null,
            h(
              SetupServicesContext.Provider,
              { value: { ...createSetupServices(), subscriptions: async () => [] } },
              h(LookOnly, null, h(AgentsPage)),
            ),
          ),
        ),
      ),
    );
  });
  return view;
}

async function mountAutomationsPage(address = '/automation/triggers') {
  window.history.replaceState(null, '', address);
  const { ThemeProvider } = require('@mui/material/styles') as typeof import('@mui/material/styles');
  const { createAppTheme } = require('@/frontend/utils/muiTheme') as typeof import('@/frontend/utils/muiTheme');
  const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
  const { AskFlujoProvider } = require('@/frontend/contexts/AskFlujoContext') as typeof import('@/frontend/contexts/AskFlujoContext');
  const LookOnly = (require('@/frontend/access/LookOnly') as typeof import('@/frontend/access/LookOnly')).default;
  const AutomationsPage = (require('@/frontend/components/automations/AutomationsPage') as typeof import('@/frontend/components/automations/AutomationsPage')).default;

  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(
      h(
        I18nProvider,
        null,
        h(
          ThemeProvider,
          { theme: createAppTheme('light') },
          h(AskFlujoProvider, null, h(LookOnly, null, h(AutomationsPage))),
        ),
      ),
    );
  });
  return view;
}

async function mountMemoryAgentPage(agentId: string, search = '?area=setup') {
  window.history.replaceState(null, '', `/personas/${encodeURIComponent(agentId)}${search}`);
  const { ThemeProvider } = require('@mui/material/styles') as typeof import('@mui/material/styles');
  const { createAppTheme } = require('@/frontend/utils/muiTheme') as typeof import('@/frontend/utils/muiTheme');
  const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
  const AgentWithMemory = (require('@/frontend/components/AgentWithMemory') as typeof import('@/frontend/components/AgentWithMemory')).default;

  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(
      h(
        I18nProvider,
        null,
        h(
          ThemeProvider,
          { theme: createAppTheme('light') },
          h(AgentWithMemory, { key: agentId, agentId }),
        ),
      ),
    );
  });
  return view;
}

function setViewportWidth(widthPx: number) {
  restoreMedia?.();
  restoreMedia = stubMatchMedia(query => {
    const min = /min-width:\s*([\d.]+)px/.exec(query);
    if (min && widthPx < Number(min[1])) return false;
    const max = /max-width:\s*([\d.]+)px/.exec(query);
    if (max && widthPx > Number(max[1])) return false;
    return Boolean(min || max);
  });
}

async function mountChatPage(address: string, triedAgentId?: string) {
  if (triedAgentId) {
    const fakeFrame = document.createElement('iframe');
    fakeFrame.setAttribute('data-flujo-avatar-panel', 'true');
    fakeFrame.setAttribute('data-tried-agent', triedAgentId);
    Object.defineProperty(window, 'frameElement', { configurable: true, value: fakeFrame });
  }
  window.history.replaceState(null, '', address);
  const { StandInDevice } = require('../frontend/chat/standInServer') as typeof import('../frontend/chat/standInServer');
  const { createChatPageApi } = require('@/frontend/chat/api') as typeof import('@/frontend/chat/api');
  const { createChatStore } = require('@/frontend/chat/store') as typeof import('@/frontend/chat/store');
  const { ChatStoreProvider } = require('@/frontend/chat/store/react') as typeof import('@/frontend/chat/store/react');
  const { FrameWithChats } = require('@/frontend/chat/ChatFrame') as typeof import('@/frontend/chat/ChatFrame');
  const { ChatPage } = require('@/frontend/chat/ChatPage') as typeof import('@/frontend/chat/ChatPage');
  const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
  const StorageContext = (require('@/frontend/contexts/StorageContext') as typeof import('@/frontend/contexts/StorageContext')).default;

  const device = new StandInDevice();
  const store = createChatStore(createChatPageApi(), device.storage());
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(
      h(
        I18nProvider,
        null,
        h(
          StorageContext.Provider,
          { value: { settings: {}, globalEnvVars: {} } as never },
          h(ChatStoreProvider, { create: () => store, children: h(FrameWithChats, null, h(ChatPage)) }),
        ),
      ),
    );
  });
  return { view, store };
}

beforeAll(async () => {
  global.IntersectionObserver = class {
    observe() {}
    disconnect() {}
    unobserve() {}
  } as unknown as typeof IntersectionObserver;
  (window as unknown as { DOMMatrixReadOnly?: unknown }).DOMMatrixReadOnly ??= class {
    m22 = 1;
    a = 1;
    d = 1;
    m41 = 0;
    m42 = 0;
    e = 0;
    f = 0;
  };
  global.ResizeObserver = class {
    private cb: ResizeObserverCallback;
    constructor(cb: ResizeObserverCallback) {
      this.cb = cb;
    }
    observe(target: Element) {
      if (target instanceof HTMLElement && (target.classList.contains('react-flow') || target.classList.contains('react-flow__node'))) {
        const w = target.classList.contains('react-flow') ? 800 : 210;
        const h = target.classList.contains('react-flow') ? 600 : 72;
        Object.defineProperty(target, 'offsetWidth', { configurable: true, value: w });
        Object.defineProperty(target, 'offsetHeight', { configurable: true, value: h });
        this.cb(
          [{ target, contentRect: { x: 0, y: 0, width: w, height: h, top: 0, left: 0, bottom: h, right: w, toJSON: () => ({}) } } as unknown as ResizeObserverEntry],
          this as unknown as ResizeObserver,
        );
      }
    }
    disconnect() {}
    unobserve() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView = () => undefined;
  window.scrollTo = () => undefined;
  Object.assign(navigator, {
    clipboard: {
      writeText: jest.fn(async () => undefined),
    },
  });
  setViewportWidth(1440);

  flujo = await RealChatServer.start();
  const models = (await (await fetch('/api/model')).json()) as Model[];
  baseModel = { ...models[0], displayName: 'Played AI' };
});

beforeEach(async () => {
  setViewportWidth(1440);
  await resetWorkspace();
});

afterAll(async () => {
  cleanup();
  restoreMedia?.();
  await flujo.close();
});

interface PromiseRow {
  entry: string;
  promise: string;
  run: () => Promise<void>;
}

const rows: PromiseRow[] = [
  {
    entry: 'agents-list',
    promise: 'The page shows the heading "Agents" and the main button "New agent".',
    async run() {
      await saveAgent({ name: 'Daily digest' });
      await mountAgentsPage('/flows');
      expect(await screen.findByRole('heading', { name: 'Agents' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'New agent' })).toBeInTheDocument();
    },
  },
  {
    entry: 'agents-list',
    promise: 'Each agent row shows its name, "with memory" or AI model, and last use.',
    async run() {
      const writer = await saveAgent({ name: 'Report writer' });
      await createMemoryAgent('Mina');
      await sendChat(writer, 'Hello writer');
      await flujo.rest();

      await mountAgentsPage('/flows');
      await waitUntil(() => screen.queryByRole('link', { name: /Report writer/ }) !== null, { waitingFor: 'Report writer row' });
      const writerRow = screen.getByRole('link', { name: /Report writer/ });
      expect(writerRow).toHaveTextContent('Played AI');
      expect(writerRow).toHaveTextContent(/used /i);

      await waitUntil(() => screen.queryByRole('link', { name: /Mina/ }) !== null, { waitingFor: 'Mina row' });
      const minaRow = screen.getByRole('link', { name: /Mina/ });
      expect(minaRow).toHaveTextContent('with memory');
    },
  },
  {
    entry: 'agents-list',
    promise: 'A row shows "working now" or "needs you" while a chat is running or waiting.',
    async run() {
      const worker = await saveAgent({ name: 'Busy worker', prompt: 'BUSY_WORKER_TOKEN' });
      const asker = await saveAgent({
        name: 'Gate keeper',
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
          {
            id: 'ask',
            type: 'human',
            position: { x: 240, y: 0 },
            data: {
              label: 'Approve',
              type: 'human',
              properties: { mode: 'approval', prompt: 'May I go on?' },
            },
          },
          { id: 'finish', type: 'finish', position: { x: 480, y: 0 }, data: { label: 'Finish', type: 'finish', properties: {} } },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 'ask', data: { edgeType: 'standard' } },
          { id: 'e2', source: 'ask', target: 'finish', data: { edgeType: 'standard' } },
        ],
      });

      flujo.ai.thinks = true;
      void sendChat(worker, 'Start working');
      await waitUntil(() => flujo.ai.isThinkingAbout('BUSY_WORKER_TOKEN'), { waitingFor: 'Busy worker AI turn' });

      const gateChat = nextId('gate-chat');
      void sendChat(asker, 'Check gate', gateChat);

      await mountAgentsPage('/flows');
      await waitUntil(
        () => screen.queryByRole('link', { name: /Busy worker/ })?.textContent?.includes('working now') === true,
        { waitingFor: 'working now state on Busy worker' },
      );
      await waitUntil(
        () => screen.queryByRole('link', { name: /Gate keeper/ })?.textContent?.includes('needs you') === true,
        { waitingFor: 'needs you state on Gate keeper' },
      );
      flujo.ai.finishAll();
    },
  },
  {
    entry: 'agents-list',
    promise: 'An empty list explains what an agent is in one sentence and offers "New agent".',
    async run() {
      await mountAgentsPage('/flows');
      expect(await screen.findByText('An agent does a job for you: once, whenever you ask, or by itself.')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'New agent' }));
      expect(await screen.findByRole('dialog', { name: 'New agent' })).toBeInTheDocument();
    },
  },
  {
    entry: 'agents-search-sort',
    promise: '"Search" filters agents, and below it stand the filter and the order.',
    async run() {
      await addModel('model-b', 'Beta Model');
      const alpha = await saveAgent({ name: 'Alpha mail', createdAt: 1_000 });
      await saveAgent({ name: 'Zeta calendar', boundModel: 'model-b', createdAt: 5_000 });
      await createMemoryAgent('Memory helper');

      await sendChat(alpha, 'Use alpha');
      await flujo.rest();

      await mountAgentsPage('/flows');
      await waitUntil(() => screen.queryByRole('link', { name: /Alpha mail/ }) !== null, { waitingFor: 'agents loaded' });

      const searchBox = screen.getByRole('searchbox', { name: /Search/i });
      fireEvent.change(searchBox, { target: { value: 'Zeta' } });
      await waitUntil(() => screen.queryByRole('link', { name: /Alpha mail/ }) === null, { waitingFor: 'Alpha filtered out' });
      expect(screen.getByRole('link', { name: /Zeta calendar/ })).toBeInTheDocument();
      fireEvent.change(searchBox, { target: { value: '' } });

      fireEvent.click(screen.getByRole('button', { name: 'Sort and group' }));
      for (const label of ['My order', 'Name', 'Last used', 'Newest', 'No groups', 'AI', 'Kind']) {
        expect(screen.getByRole('radio', { name: label })).toBeInTheDocument();
      }
      fireEvent.keyDown(screen.getByRole('radiogroup', { name: 'Group by' }), { key: 'Escape' });
      fireEvent.click(screen.getByRole('button', { name: 'Filter' }));
      fireEvent.click(await screen.findByRole('checkbox', { name: /^With memory/ }));
      await waitUntil(() => screen.queryByRole('link', { name: /Memory helper/ }) !== null && screen.queryByRole('link', { name: /Alpha mail/ }) === null, {
        waitingFor: 'With memory filter applied',
      });
    },
  },
  {
    entry: 'agents-search-sort',
    promise: 'The chosen list order stays across opening the page again.',
    async run() {
      await saveAgent({ name: 'Older one', createdAt: 1_000 });
      await saveAgent({ name: 'Newer one', createdAt: 9_000 });
      const firstView = await mountAgentsPage('/flows');
      await waitUntil(() => screen.queryByRole('link', { name: /Older one/ }) !== null, { waitingFor: 'agents loaded' });
      fireEvent.click(screen.getByRole('button', { name: 'Sort and group' }));
      fireEvent.click(screen.getByRole('radio', { name: 'Newest' }));
      expect(screen.getByRole('radio', { name: 'Newest' })).toBeChecked();

      firstView.unmount();
      await mountAgentsPage('/flows');
      await waitUntil(() => screen.queryByRole('link', { name: /Newer one/ }) !== null, { waitingFor: 'reloaded rows' });
      fireEvent.click(screen.getByRole('button', { name: 'Sort and group' }));
      expect(screen.getByRole('radio', { name: 'Newest' })).toBeChecked();
      const rowsInDom = Array.from(document.querySelectorAll('[data-agent-id]')).map(el => el.textContent ?? '');
      expect(rowsInDom.findIndex(t => t.includes('Newer one'))).toBeLessThan(rowsInDom.findIndex(t => t.includes('Older one')));
    },
  },
  {
    entry: 'agents-search-sort',
    promise: 'Starred agents stand first, and agents in a folder stand under their folder name.',
    async run() {
      await saveAgent({ name: 'Zebra starred', favorite: true });
      await saveAgent({ name: 'Apple loose' });
      await saveAgent({ name: 'Billing helper', folder: 'Finance' });

      await mountAgentsPage('/flows');
      await waitUntil(() => screen.queryByRole('heading', { name: /^Finance/ }) !== null, { waitingFor: 'Finance folder heading' });
      const names = Array.from(document.querySelectorAll('[data-agent-id]')).map(el => el.textContent ?? '');
      expect(names[0]).toContain('Zebra starred');
      expect(names[1]).toContain('Apple loose');
      expect(names[2]).toContain('Billing helper');
      expect(screen.getByRole('heading', { name: /^Finance/ })).toBeInTheDocument();
    },
  },
  {
    entry: 'agents-details',
    promise: 'The chosen agent shows "Chat", "Edit", "Last chats" and "Versions, tests and sharing".',
    async run() {
      const helper = await saveAgent({ name: 'Briefing agent', description: 'Summarizes news.' });
      await sendChat(helper, 'Morning news please');
      await flujo.rest();

      await mountAgentsPage(`/flows?flow=${encodeURIComponent(helper.id)}`);
      expect(await screen.findByRole('button', { name: 'Chat' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
      await waitUntil(() => screen.queryByText('Last chats') !== null, { waitingFor: 'Last chats section' });
      expect(screen.getByText('Versions, tests and sharing')).toBeInTheDocument();
    },
  },
  {
    entry: 'agents-details',
    promise: '"Used by" lists automations, helpers, agents with memory, AI teams and outside programs.',
    async run() {
      const target = await saveAgent({ name: 'Shared researcher' });
      await saveAgent({
        name: 'Coordinator agent',
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
          { id: 'sub', type: 'subflow', position: { x: 240, y: 0 }, data: { label: 'Ask researcher', type: 'subflow', properties: { subflowId: target.id } } },
          { id: 'finish', type: 'finish', position: { x: 480, y: 0 }, data: { label: 'Finish', type: 'finish', properties: {} } },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 'sub', data: { edgeType: 'standard' } },
          { id: 'e2', source: 'sub', target: 'finish', data: { edgeType: 'standard' } },
        ],
      });
      await createMemoryAgent('Jim Steward', target.id);
      await createAutomation(target.id, 'Morning briefing');

      const chatId = await sendChat(target, 'Team work');
      await flujo.rest();
      const { createUltrateamRecord } = flujo.part<typeof import('@/backend/services/ultrateam/teamStore')>(
        'backend/services/ultrateam/teamStore',
      );
      await createUltrateamRecord({
        teamId: nextId('team'),
        conversationId: chatId,
        title: 'Launch Squad',
        goal: 'Ship release',
        status: 'working',
        members: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });

      const apiRes = await fetch('/v1/responses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: `flow-${flowApiName(target)}`, input: 'External API ping' }),
      });
      expect(apiRes.ok).toBe(true);
      await flujo.rest();

      await mountAgentsPage(`/flows?flow=${encodeURIComponent(target.id)}`);
      await waitUntil(() => screen.queryByText('Used by') !== null, { waitingFor: 'Used by section' });
      const details = screen.getByRole('region', { name: 'Shared researcher' });
      expect(within(details).getByRole('link', { name: /Morning briefing/ })).toBeInTheDocument();
      expect(within(details).getByRole('link', { name: /Coordinator agent/ })).toBeInTheDocument();
      expect(within(details).getByRole('link', { name: /Jim Steward/ })).toBeInTheDocument();
      expect(within(details).getByRole('link', { name: /Launch Squad/ })).toBeInTheDocument();
      expect(within(details).getByRole('link', { name: /Programs outside FLUJO/ })).toBeInTheDocument();
    },
  },
  {
    entry: 'agents-details',
    promise: 'Each entry under "Used by" leads to the place that uses the agent.',
    async run() {
      const target = await saveAgent({ name: 'Target tool' });
      const caller = await saveAgent({
        name: 'Caller flow',
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
          { id: 'sub', type: 'subflow', position: { x: 240, y: 0 }, data: { label: 'Call', type: 'subflow', properties: { subflowId: target.id } } },
        ],
        edges: [{ id: 'e1', source: 'start', target: 'sub', data: { edgeType: 'standard' } }],
      });
      const personaId = await createMemoryAgent('Clara', target.id);
      const autoId = await createAutomation(target.id, 'Nightly check');
      const chatId = await sendChat(target, 'Start');
      await flujo.rest();
      const { createUltrateamRecord } = flujo.part<typeof import('@/backend/services/ultrateam/teamStore')>(
        'backend/services/ultrateam/teamStore',
      );
      await createUltrateamRecord({
        teamId: nextId('team'),
        conversationId: chatId,
        title: 'Design Team',
        goal: 'Design',
        status: 'working',
        members: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
      const apiRes = await fetch('/v1/responses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: `flow-${flowApiName(target)}`, input: 'Outside call' }),
      });
      expect(apiRes.ok).toBe(true);
      await flujo.rest();

      await mountAgentsPage(`/flows?flow=${encodeURIComponent(target.id)}`);
      await waitUntil(() => screen.queryByText('Used by') !== null, { waitingFor: 'Used by loaded' });
      const details = screen.getByRole('region', { name: 'Target tool' });

      expect(within(details).getByRole('link', { name: /Nightly check/ })).toHaveAttribute('href', `/automation/triggers?automation=${encodeURIComponent(autoId)}`);
      expect(within(details).getByRole('link', { name: /Caller flow/ })).toHaveAttribute('href', expect.stringContaining(caller.id));
      expect(within(details).getByRole('link', { name: /Clara/ })).toHaveAttribute('href', `/personas/${encodeURIComponent(personaId)}?area=setup`);
      expect(within(details).getByRole('link', { name: /Design Team/ })).toHaveAttribute('href', expect.stringContaining(chatId));
      const outsideHref = within(details).getByRole('link', { name: /Programs outside FLUJO/ }).getAttribute('href') ?? '';
      expect(outsideHref).toContain(`flow=${encodeURIComponent(target.id)}`);
      expect(outsideHref).toContain('tab=share');
    },
  },
  {
    entry: 'agents-details',
    promise: 'An agent with a step without an AI says so in its details.',
    async run() {
      const unconfigured = await saveAgent({ name: 'Unfinished draft', boundModel: null });
      await mountAgentsPage(`/flows?flow=${encodeURIComponent(unconfigured.id)}`);
      expect(await screen.findByText('A step has no AI yet. Choose one before it can work.')).toBeInTheDocument();
    },
  },
  {
    entry: 'agents-actions',
    promise: '"More for <name>" offers "Star", "Folder", "Duplicate", "Share or copy", "Copy link" and "Delete".',
    async run() {
      const agent = await saveAgent({ name: 'Inbox triage' });
      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}`);
      fireEvent.click(await screen.findByRole('button', { name: 'More for Inbox triage' }));
      for (const item of ['Star', 'Folder', 'Duplicate', 'Share or copy', 'Copy link', 'Delete']) {
        expect(screen.getByRole('menuitem', { name: item })).toBeInTheDocument();
      }
    },
  },
  {
    entry: 'agents-actions',
    promise: 'Star, Folder, Duplicate, Share or copy, Copy link and Delete each perform their action.',
    async run() {
      const agent = await saveAgent({ name: 'Mail sorter', folder: 'Ops' });
      await saveAgent({ name: 'Door opener', folder: 'Home' });
      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}`);

      fireEvent.click(await screen.findByRole('button', { name: 'More for Mail sorter' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Star' }));
      await waitUntil(async () => (await backendFlows().getFlow(agent.id))?.favorite === true, { waitingFor: 'starred' });

      fireEvent.click(await screen.findByRole('button', { name: 'More for Mail sorter' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Folder' }));
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Home' }));
      await waitUntil(async () => (await backendFlows().getFlow(agent.id))?.folder === 'Home', { waitingFor: 'moved to the other folder' });

      fireEvent.click(await screen.findByRole('button', { name: 'More for Mail sorter' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Copy link' }));
      await waitUntil(() => screen.queryByText('Link copied') !== null, { waitingFor: 'link copied status' });
      expect(navigator.clipboard.writeText).toHaveBeenLastCalledWith(expect.stringContaining(`/flows?flow=${encodeURIComponent(agent.id)}`));

      fireEvent.click(screen.getByRole('button', { name: 'More for Mail sorter' }));
      expect(screen.getByRole('menuitem', { name: 'Share or copy' })).toHaveAttribute('href', expect.stringContaining('tab=share'));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Duplicate' }));
      await waitUntil(() => window.location.search.includes('mode=edit'), { waitingFor: 'duplicate opened on its page' });
      expect(await screen.findByRole('button', { name: 'Mail sorter copy' })).toBeInTheDocument();
      const copyId = new URLSearchParams(window.location.search).get('flow')!;
      expect((await backendFlows().getFlow(copyId))?.name).toBe('Mail sorter copy');

      fireEvent.click((await screen.findAllByRole('button', { name: 'More for Mail sorter copy' }))[0]);
      const copyMenu = await screen.findByRole('menu', { name: 'More for Mail sorter copy' });
      fireEvent.click(within(copyMenu).getByRole('menuitem', { name: 'Delete' }));
      await waitUntil(async () => (await backendFlows().getFlow(copyId)) === null, { waitingFor: 'copy deleted' });
      expect(await backendFlows().getFlow(agent.id)).not.toBeNull();
    },
  },
  {
    entry: 'agents-several',
    promise: '"Choose several" shows checkboxes on rows and a bar with "Choose all" and actions.',
    async run() {
      await saveAgent({ name: 'First helper' });
      await saveAgent({ name: 'Second helper' });
      await mountAgentsPage('/flows');
      fireEvent.click(await screen.findByRole('button', { name: 'More for this list' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Choose several' }));

      expect(screen.getByRole('checkbox', { name: /First helper/ })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Choose all' })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Choose all' }));
      for (const action of ['Star', 'Folder', 'Change the AI', 'Share together', 'Delete']) {
        expect(screen.getByRole('button', { name: action })).toBeInTheDocument();
      }
    },
  },
  {
    entry: 'agents-several',
    promise: 'Star and Folder work on ordinary and memory agents together and offer "Undo".',
    async run() {
      const flow = await saveAgent({ name: 'Ordinary writer' });
      await saveAgent({ name: 'Filed already', folder: 'Home' });
      const personaId = await createMemoryAgent('Memory keeper');
      await mountAgentsPage('/flows');
      await waitUntil(() => screen.queryByRole('link', { name: /Memory keeper/ }) !== null, { waitingFor: 'both rows shown' });

      fireEvent.click(screen.getByRole('button', { name: 'More for this list' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Choose several' }));
      fireEvent.click(screen.getByRole('button', { name: 'Choose all' }));
      fireEvent.click(screen.getByRole('button', { name: 'Star' }));

      await waitUntil(async () => (await backendFlows().getFlow(flow.id))?.favorite === true, { waitingFor: 'flow starred' });
      await waitUntil(async () => {
        const store = flujo.part<typeof import('@/backend/services/enduringAgents/store')>('backend/services/enduringAgents/store');
        return (await store.getPersona(personaId))?.favorite === true;
      }, { waitingFor: 'persona starred' });

      const undoBtn = await screen.findByRole('button', { name: /^Undo/ });
      fireEvent.click(undoBtn);
      await waitUntil(async () => !(await backendFlows().getFlow(flow.id))?.favorite, { waitingFor: 'flow unstarred on Undo' });
      await waitUntil(async () => {
        const store = flujo.part<typeof import('@/backend/services/enduringAgents/store')>('backend/services/enduringAgents/store');
        return !(await store.getPersona(personaId))?.favorite;
      }, { waitingFor: 'persona unstarred on Undo' });

      const foldersNow = async () => {
        const store = flujo.part<typeof import('@/backend/services/enduringAgents/store')>('backend/services/enduringAgents/store');
        return [(await backendFlows().getFlow(flow.id))?.folder, (await store.getPersona(personaId))?.folder];
      };
      fireEvent.click(screen.getByRole('button', { name: 'Folder' }));
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Home' }));
      await waitUntil(async () => (await foldersNow()).every(folder => folder === 'Home'), { waitingFor: 'both moved to the folder' });
      fireEvent.click(await screen.findByRole('button', { name: /^Undo/ }));
      await waitUntil(async () => (await foldersNow()).every(folder => !folder), { waitingFor: 'both out of the folder on Undo' });
    },
  },
  {
    entry: 'agents-several',
    promise: '"Change the AI" and "Share together" work on the ordinary agents among those chosen.',
    async run() {
      await addModel('model-2', 'Second AI');
      const ordinary = await saveAgent({ name: 'Ordinary coder' });
      await createMemoryAgent('Memory planner');
      await mountAgentsPage('/flows');
      await waitUntil(() => screen.queryByRole('link', { name: /Memory planner/ }) !== null, { waitingFor: 'rows loaded' });

      fireEvent.click(screen.getByRole('button', { name: 'More for this list' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Choose several' }));
      fireEvent.click(screen.getByRole('checkbox', { name: /Memory planner/ }));
      expect(screen.queryByRole('button', { name: 'Change the AI' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Share together' })).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('checkbox', { name: /Ordinary coder/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Share together' }));
      const sharing = await screen.findByRole('dialog', { name: 'Share as a package' });
      fireEvent.click(within(sharing).getAllByRole('button', { name: 'Close' })[0]);
      await waitUntil(() => screen.queryByRole('dialog', { name: 'Share as a package' }) === null, { waitingFor: 'sharing closed' });

      fireEvent.click(screen.getByRole('button', { name: 'Change the AI' }));
      const dialog = await screen.findByRole('dialog', { name: 'Change the AI' });
      expect(within(dialog).getByText('In 1 agent')).toBeInTheDocument();
      fireEvent.mouseDown(within(dialog).getByLabelText('Played AI'));
      fireEvent.click(await screen.findByRole('option', { name: 'Second AI' }));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Change' }));
      await waitUntil(async () => (await backendFlows().getFlow(ordinary.id))?.nodes[1].data.properties?.boundModel === 'model-2', {
        waitingFor: 'the ordinary agent to have the other AI',
      });
    },
  },
  {
    entry: 'agents-several',
    promise: 'Deleting chosen agents runs as one background request with one "Undo".',
    async run() {
      const a = await saveAgent({ name: 'Batch one' });
      const b = await saveAgent({ name: 'Batch two' });
      await mountAgentsPage('/flows');
      await waitUntil(() => screen.queryByRole('link', { name: /Batch one/ }) !== null, { waitingFor: 'rows' });

      fireEvent.click(screen.getByRole('button', { name: 'More for this list' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Choose several' }));
      for (const name of [/Batch one/, /Batch two/]) fireEvent.click(screen.getByRole('checkbox', { name }));
      const requests = jest.spyOn(globalThis, 'fetch');
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

      expect(await screen.findByText('2 agents deleted')).toBeInTheDocument();
      await waitUntil(async () => (await backendFlows().getFlow(a.id)) === null && (await backendFlows().getFlow(b.id)) === null, {
        waitingFor: 'both deleted on server',
      });
      const deletions = requests.mock.calls.flatMap(([, init]) => typeof init?.body === 'string' && init.body.includes('"things"')
        ? [JSON.parse(init.body) as { id: string; things: Array<{ id: string }> }]
        : []);
      requests.mockRestore();
      expect(new Set(deletions.map(({ id }) => id)).size).toBe(1);
      expect(deletions[0].things.map(({ id }) => id).sort()).toEqual([a.id, b.id].sort());

      const undoButtons = screen.getAllByRole('button', { name: /^Undo/ });
      expect(undoButtons).toHaveLength(1);
      fireEvent.click(undoButtons[0]);
      await waitUntil(async () => (await backendFlows().getFlow(a.id)) !== null && (await backendFlows().getFlow(b.id)) !== null, {
        waitingFor: 'both restored by one Undo',
      });
    },
  },
  {
    entry: 'agents-several',
    promise: 'Deleting up to ten chosen agents happens at once, and more than ten asks.',
    async run() {
      const names = Array.from({ length: 11 }, (_, i) => `Bulk agent ${String(i + 1).padStart(2, '0')}`);
      for (const name of names) await saveAgent({ name });
      await mountAgentsPage('/flows');
      await waitUntil(() => screen.queryByRole('link', { name: /Bulk agent 11/ }) !== null, { waitingFor: '11 agents loaded' });
      const choose = (chosen: string[]) => {
        fireEvent.click(screen.getByRole('button', { name: 'More for this list' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Choose several' }));
        for (const name of chosen) fireEvent.click(screen.getByRole('checkbox', { name: new RegExp(name) }));
      };

      choose(names);
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

      const confirmDialog = await screen.findByRole('dialog', { name: 'Delete 11 agents?' });
      fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Keep them' }));
      await waitUntil(() => screen.queryByRole('dialog', { name: 'Delete 11 agents?' }) === null, { waitingFor: 'dialog closed' });

      choose(names.slice(0, 10));
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(await screen.findByText('10 agents deleted')).toBeInTheDocument();
    },
  },
  {
    entry: 'agents-several',
    promise: 'In "Choose several", the rows are checkboxes and the Space bar chooses one.',
    async run() {
      await saveAgent({ name: 'Keyboard pick' });
      await mountAgentsPage('/flows');
      fireEvent.click(await screen.findByRole('button', { name: 'More for this list' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Choose several' }));

      const checkbox = screen.getByRole('checkbox', { name: /Keyboard pick/ });
      expect(checkbox.tagName).toBe('BUTTON');
      expect(checkbox).toHaveAttribute('type', 'button');
      expect(checkbox).toHaveAttribute('aria-checked', 'false');
      fireEvent.click(checkbox);
      expect(screen.getByRole('checkbox', { name: /Keyboard pick/ })).toHaveAttribute('aria-checked', 'true');
    },
  },
  {
    entry: 'agents-all-tests',
    promise: '"More for this list" → "All tests" leads to the tests of all agents.',
    async run() {
      await saveAgent({ name: 'Tested agent' });
      await mountAgentsPage('/flows');
      fireEvent.click(await screen.findByRole('button', { name: 'More for this list' }));
      const item = screen.getByRole('menuitem', { name: 'All tests' });
      expect(item.closest('a')).toHaveAttribute('href', '/harness');
    },
  },
  {
    entry: 'agents-change-models',
    promise: '"Change the AI" lists used models, "All AIs", and "Steps without an AI".',
    async run() {
      await addModel('model-2', 'Fast AI');
      await saveAgent({ name: 'With played', boundModel: 'played' });
      await saveAgent({ name: 'Without AI', boundModel: null });

      await mountAgentsPage('/flows');
      await waitUntil(() => screen.queryByRole('link', { name: /Without AI/ }) !== null, { waitingFor: 'agents loaded' });
      fireEvent.click(screen.getByRole('button', { name: 'More for this list' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Choose several' }));
      fireEvent.click(screen.getByRole('button', { name: 'Choose all' }));
      fireEvent.click(screen.getByRole('button', { name: 'Change the AI' }));

      const sheet = await screen.findByRole('dialog', { name: 'Change the AI' });
      expect(within(sheet).getByLabelText('All AIs')).toBeInTheDocument();
      expect(within(sheet).getByLabelText('Steps without an AI')).toBeInTheDocument();
      expect(within(sheet).getByLabelText('Played AI')).toBeInTheDocument();
    },
  },
  {
    entry: 'agents-change-models',
    promise: 'Replacing AI models updates the chosen agents, and "Undo" puts earlier models back.',
    async run() {
      await addModel('model-2', 'Replacement AI');
      const a = await saveAgent({ name: 'Agent A', boundModel: 'played' });
      const b = await saveAgent({ name: 'Agent B', boundModel: null });

      await mountAgentsPage('/flows');
      await waitUntil(() => screen.queryByRole('link', { name: /Agent B/ }) !== null, { waitingFor: 'agents loaded' });
      fireEvent.click(screen.getByRole('button', { name: 'More for this list' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Choose several' }));
      fireEvent.click(screen.getByRole('button', { name: 'Choose all' }));
      fireEvent.click(screen.getByRole('button', { name: 'Change the AI' }));

      const sheet = await screen.findByRole('dialog', { name: 'Change the AI' });
      fireEvent.mouseDown(within(sheet).getByLabelText('All AIs'));
      fireEvent.click(await screen.findByRole('option', { name: 'Replacement AI' }));
      fireEvent.click(within(sheet).getByRole('button', { name: 'Change' }));

      await waitUntil(async () => {
        const flowA = await backendFlows().getFlow(a.id);
        const flowB = await backendFlows().getFlow(b.id);
        return flowA?.nodes[1].data.properties?.boundModel === 'model-2'
          && flowB?.nodes[1].data.properties?.boundModel === 'model-2';
      }, { waitingFor: 'both agents switched to Replacement AI' });

      fireEvent.click(await screen.findByRole('button', { name: /^Undo/ }));
      await waitUntil(async () => {
        const flowA = await backendFlows().getFlow(a.id);
        const flowB = await backendFlows().getFlow(b.id);
        return flowA?.nodes[1].data.properties?.boundModel === 'played'
          && !flowB?.nodes[1].data.properties?.boundModel;
      }, { waitingFor: 'Undo restored earlier models' });
    },
  },
  {
    entry: 'agents-delete-in-use',
    promise: '"Delete" removes an in-use agent at once and says what keeps running or needs replacement.',
    async run() {
      const research = await saveAgent({ name: 'Research', prompt: 'RESEARCH_RUNNING_TOKEN' });
      await createMemoryAgent('Jim', research.id);

      flujo.ai.thinks = true;
      void sendChat(research, 'Look into this');
      await waitUntil(() => flujo.ai.isThinkingAbout('RESEARCH_RUNNING_TOKEN'), { waitingFor: 'Research running chat' });

      await mountAgentsPage(`/flows?flow=${encodeURIComponent(research.id)}`);
      fireEvent.click(await screen.findByRole('button', { name: 'More for Research' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));

      expect(await screen.findByText('“Research” deleted')).toBeInTheDocument();
      await waitUntil(
        () => screen.queryByText(/1 running chat keeps its copy\..*Jim needs a replacement\./) !== null,
        { waitingFor: 'impact notice with running chat and Jim' },
      );
      expect(await backendFlows().getFlow(research.id)).toBeNull();
      flujo.ai.finishAll();
    },
  },
  {
    entry: 'agents-delete-in-use',
    promise: '"Undo" restores deleted agents and reports progress while many come back.',
    async run() {
      const first = await saveAgent({ name: 'Restore one' });
      const second = await saveAgent({ name: 'Restore two' });
      const third = await saveAgent({ name: 'Restore three' });

      await mountAgentsPage('/flows');
      await waitUntil(() => screen.queryByRole('link', { name: /Restore three/ }) !== null, { waitingFor: '3 agents loaded' });
      fireEvent.click(screen.getByRole('button', { name: 'More for this list' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Choose several' }));
      fireEvent.click(screen.getByRole('button', { name: 'Choose all' }));
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

      await waitUntil(async () => (await backendFlows().getFlow(third.id)) === null, { waitingFor: '3 deleted' });
      const undoBtn = await screen.findByRole('button', { name: /^Undo/ });
      let sawProgress = false;
      const observer = new MutationObserver(() => {
        if (/of 3 are back/.test(document.body.textContent ?? '')) sawProgress = true;
      });
      observer.observe(document.body, { childList: true, subtree: true, characterData: true });
      fireEvent.click(undoBtn);
      if (/of 3 are back/.test(document.body.textContent ?? '')) sawProgress = true;

      await waitUntil(
        async () => (await backendFlows().getFlow(first.id)) !== null
          && (await backendFlows().getFlow(second.id)) !== null
          && (await backendFlows().getFlow(third.id)) !== null,
        { waitingFor: 'all 3 restored' },
      );
      observer.disconnect();
      expect(sawProgress).toBe(true);
    },
  },
  {
    entry: 'agents-delete-in-use',
    promise: '"Recently deleted" restores an agent within 30 days with its folder, star and versions.',
    async run() {
      await saveAgent({ name: 'Bystander agent' });
      const research = await saveAgent({ name: 'Research', folder: 'Science', favorite: true, prompt: 'First prompt' });
      await sendChat(research, 'Use v1');
      await flujo.rest();
      const updated = { ...(await backendFlows().getFlow(research.id))!, description: 'Updated v2' };
      await flowSvc().saveChanges((await backendFlows().getFlow(research.id))!, updated);
      const versionsBefore = await backendFlows().listFlowVersions(research.id);
      expect(versionsBefore.length).toBeGreaterThan(0);

      await mountAgentsPage(`/flows?flow=${encodeURIComponent(research.id)}`);
      fireEvent.click(await screen.findByRole('button', { name: 'More for Research' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
      await waitUntil(async () => (await backendFlows().getFlow(research.id)) === null, { waitingFor: 'deleted' });

      fireEvent.click(screen.getByRole('button', { name: 'More for this list' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Recently deleted' }));
      const dialog = await screen.findByRole('dialog', { name: 'Recently deleted' });
      expect(await within(dialog).findByText('Research')).toBeInTheDocument();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Restore' }));

      await waitUntil(async () => (await backendFlows().getFlow(research.id)) !== null, { waitingFor: 'restored' });
      const restored = (await backendFlows().getFlow(research.id))!;
      expect(restored.folder).toBe('Science');
      expect(restored.favorite).toBe(true);
      expect((await backendFlows().listFlowVersions(research.id)).length).toBeGreaterThanOrEqual(versionsBefore.length);
    },
  },
  {
    entry: 'agents-delete-in-use',
    promise: 'After deleting a helper, another agent goes on without it and works again once restored.',
    async run() {
      const helper = await saveAgent({ name: 'Fact checker', prompt: 'HELPER_CHECK_PROMPT' });
      const main = await saveAgent({
        name: 'Lead writer',
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
          {
            id: 'main-step',
            type: 'process',
            position: { x: 240, y: 0 },
            data: { label: 'Write', type: 'process', properties: { boundModel: 'played', promptTemplate: 'LEAD_WRITER_PROMPT' } },
          },
          {
            id: 'sub',
            type: 'subflow',
            position: { x: 240, y: 180 },
            data: { label: 'Fact checker', type: 'subflow', properties: { subflowId: helper.id } },
          },
          { id: 'finish', type: 'finish', position: { x: 480, y: 0 }, data: { label: 'Finish', type: 'finish', properties: {} } },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 'main-step', data: { edgeType: 'standard' } },
          { id: 'e-sub', source: 'main-step', target: 'sub', data: { edgeType: 'standard', bidirectional: true } },
          { id: 'e2', source: 'main-step', target: 'finish', data: { edgeType: 'standard' } },
        ],
      });

      const outcome = await flujo.part<typeof import('@/backend/services/flow/flowDeletion')>(
        'backend/services/flow/flowDeletion',
      ).deleteFlowAndMoveUses(helper.id, null, null);
      expect(outcome.status).toBe('deleted');

      const chat1 = await sendChat(main, 'Write without helper');
      await flujo.rest();
      const snap1 = await flujo.api().openChat(chat1, { limit: 50 });
      expect(snap1.messages.some(m => m.role === 'assistant' && typeof m.content === 'string' && m.content.includes('Done.'))).toBe(true);

      if (outcome.status === 'deleted') {
        await flujo.part<typeof import('@/backend/services/trash/entityRestore')>(
          'backend/services/trash/entityRestore',
        ).restoreDeletedEntity(outcome.deleted.trashId);
      }
      expect(await backendFlows().getFlow(helper.id)).not.toBeNull();

      flujo.ai.thinks = true;
      const chat2 = nextId('chat');
      void sendChat(main, 'Write with helper', chat2);
      await flujo.ai.goOn('LEAD_WRITER_PROMPT', [{ name: 'call_subflow_fact_checker', args: { task: 'Check the facts.' } }]);
      await flujo.ai.goOn('HELPER_CHECK_PROMPT', 'The facts are right.');
      await flujo.ai.goOn('The facts are right.', 'Finished with the helper.');
      flujo.ai.finishAll();
      await flujo.rest();
      const snap2 = await flujo.api().openChat(chat2, { limit: 50 });
      expect(snap2.messages.some(m => m.role === 'assistant' && typeof m.content === 'string' && m.content.includes('Finished with the helper.'))).toBe(true);
    },
  },
  {
    entry: 'agents-delete-in-use',
    promise: 'An automation whose agent was deleted says so and offers "Choose another agent".',
    async run() {
      const research = await saveAgent({ name: 'Research' });
      const autoId = await createAutomation(research.id, 'Morning research');

      const outcome = await flujo.part<typeof import('@/backend/services/flow/flowDeletion')>(
        'backend/services/flow/flowDeletion',
      ).deleteFlowAndMoveUses(research.id, null, null);
      expect(outcome.status).toBe('deleted');

      await mountAutomationsPage(`/automation/triggers?automation=${encodeURIComponent(autoId)}`);
      expect((await screen.findAllByText('Its agent was deleted')).length).toBeGreaterThan(0);
      expect(screen.getByRole('button', { name: 'Choose another agent' })).toBeInTheDocument();
    },
  },
  {
    entry: 'agents-delete-in-use',
    promise: 'An agent with memory whose agent was deleted says in Setup that it is missing.',
    async run() {
      const research = await saveAgent({ name: 'Research' });
      const jimId = await createMemoryAgent('Jim', research.id);

      await flujo.part<typeof import('@/backend/services/flow/flowDeletion')>(
        'backend/services/flow/flowDeletion',
      ).deleteFlowAndMoveUses(research.id, null, null);

      await mountMemoryAgentPage(jimId, '?area=setup');
      await waitUntil(() => screen.queryByText('The agent is missing') !== null, { waitingFor: 'Setup says agent is missing' });
    },
  },
  {
    entry: 'agents-delete-in-use',
    promise: 'Opening the address of a deleted agent offers "Bring it back" and restores it.',
    async run() {
      const research = await saveAgent({ name: 'Research' });
      await flujo.part<typeof import('@/backend/services/flow/flowDeletion')>(
        'backend/services/flow/flowDeletion',
      ).deleteFlowAndMoveUses(research.id, null, null);

      await mountAgentsPage(`/flows?flow=${encodeURIComponent(research.id)}`);
      const bringBack = await screen.findByRole('button', { name: 'Bring it back' });
      fireEvent.click(bringBack);
      await waitUntil(async () => (await backendFlows().getFlow(research.id)) !== null, { waitingFor: 'Research brought back' });
    },
  },
  {
    entry: 'agents-create-ai',
    promise: '"New agent" shows "What should it do?", "Built by" and "Create".',
    async run() {
      await mountAgentsPage('/flows?new=agent');
      const dialog = await screen.findByRole('dialog', { name: 'New agent' });
      expect(within(dialog).getByRole('textbox', { name: 'What should it do?' })).toBeInTheDocument();
      expect(within(dialog).getByLabelText('Built by')).toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: 'Create' })).toBeInTheDocument();
    },
  },
  {
    entry: 'agents-create-ai',
    promise: 'Steps are named while building; closing the sheet shows "<name> is ready" leading there.',
    async run() {
      await mountAgentsPage('/flows?new=agent');
      const field = await screen.findByRole('textbox', { name: 'What should it do?' });
      fireEvent.change(field, { target: { value: 'Summarize incoming invoices.' } });
      await waitUntil(() => !screen.getByRole('button', { name: 'Create' }).hasAttribute('disabled'), { waitingFor: 'Create enabled' });

      flujo.ai.thinks = true;
      fireEvent.click(screen.getByRole('button', { name: 'Create' }));
      await waitUntil(() => flujo.ai.isThinkingAbout('Summarize incoming invoices.'), { waitingFor: 'architect turn 1' });

      await flujo.ai.goOn('Summarize incoming invoices.', [
        { name: 'create_agent', args: { name: 'Invoice Reader', goal: 'Summarize invoices' } },
      ]);
      await waitUntil(() => flujo.ai.isThinkingAbout('create_agent'), { waitingFor: 'architect turn 2' });
      const agentId = /"agentId\\":\\"([^"\\]+)\\"/.exec(flujo.ai.told.at(-1)!)![1];

      await flujo.ai.goOn('create_agent', [
        { name: 'add_step', args: { agentId, stepId: 'read', kind: 'process', label: 'Extract Totals', task: 'Extract invoice totals.' } },
      ]);
      for (let turn = 0; turn < 5; turn += 1) {
        await waitUntil(() => flujo.ai.thinkersAbout('') > 0, { waitingFor: 'suggestion turn before step-added' });
        if (flujo.ai.told.at(-1)!.includes('decide_suggestions')) break;
        await flujo.ai.goOn('', '{"suggestions":[]}');
      }
      await waitUntil(() => screen.queryByText(/Steps so far:.*Extract Totals/i) !== null, { waitingFor: 'Steps so far status' });

      const closeBtn = within(screen.getByRole('dialog', { name: 'New agent' })).getAllByRole('button', { name: 'Close' }).at(-1)!;
      fireEvent.click(closeBtn);
      await waitUntil(() => screen.queryByRole('dialog', { name: 'New agent' }) === null, { waitingFor: 'sheet closed' });

      await flujo.ai.goOn('decide_suggestions', 'Done building.');

      expect(await screen.findByText(/Invoice Reader is ready/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Show it' }));
      await waitUntil(() => window.location.search.includes(`flow=${agentId}`) && window.location.search.includes('mode=edit'), {
        waitingFor: 'navigated to built agent page',
      });
    },
  },
  {
    entry: 'agents-create-ai',
    promise: 'Building with AI makes all step kinds, distinct AIs, yes/no routes and an automation.',
    async run() {
      await addModel('checker-ai', 'Checker AI');
      const subHelper = await saveAgent({ name: 'NotifierSub' });
      await mountAgentsPage('/flows?new=agent');
      const field = await screen.findByRole('textbox', { name: 'What should it do?' });
      fireEvent.change(field, { target: { value: 'Every morning review refunds with every step kind.' } });
      await waitUntil(() => !screen.getByRole('button', { name: 'Create' }).hasAttribute('disabled'), { waitingFor: 'Create enabled' });

      flujo.ai.thinks = true;
      fireEvent.click(screen.getByRole('button', { name: 'Create' }));
      await waitUntil(() => flujo.ai.isThinkingAbout('Every morning review refunds with every step kind.'), { waitingFor: 'turn 1' });

      await flujo.ai.goOn('Every morning review refunds with every step kind.', [
        { name: 'create_agent', args: { name: 'Refund Crew', goal: 'Review refunds' } },
        { name: 'set_start', args: { type: 'schedule', cron: '0 8 * * *', message: 'Check refunds.' } },
      ]);
      await waitUntil(() => flujo.ai.isThinkingAbout('create_agent'), { waitingFor: 'turn 2' });
      const agentId = /"agentId\\":\\"([^"\\]+)\\"/.exec(flujo.ai.told.at(-1)!)![1];

      await flujo.ai.goOn('create_agent', [
        { name: 'add_step', args: { agentId, stepId: 'draft', kind: 'process', label: 'Draft', task: 'Draft reply.' } },
      ]);
      for (let t = 0; t < 5; t += 1) {
        await waitUntil(() => flujo.ai.thinkersAbout('') > 0, { waitingFor: 'draft suggestions' });
        if (flujo.ai.told.at(-1)!.includes('decide_suggestions')) {
          await flujo.ai.goOn('decide_suggestions', [
            { name: 'decide_suggestions', args: { agentId, stepId: 'draft', toolDecisions: [], agentDecisions: [] } },
            { name: 'add_step', args: { agentId, stepId: 'verify', kind: 'process', label: 'Verify', task: 'Verify reply.', settings: { model: 'checker-ai' } } },
          ]);
          break;
        }
        await flujo.ai.goOn('', '{"suggestions":[]}');
      }
      for (let t = 0; t < 5; t += 1) {
        await waitUntil(() => flujo.ai.thinkersAbout('') > 0, { waitingFor: 'verify suggestions' });
        if (flujo.ai.told.at(-1)!.includes('decide_suggestions')) {
          await flujo.ai.goOn('decide_suggestions', [
            { name: 'decide_suggestions', args: { agentId, stepId: 'verify', toolDecisions: [], agentDecisions: [] } },
            { name: 'add_step', args: { agentId, stepId: 'ask', kind: 'human', label: 'Approve', task: 'Send this refund?' } },
            { name: 'add_step', args: { agentId, stepId: 'helper', kind: 'subflow', label: 'Notify', task: 'Notify team.', settings: { flow: subHelper.name } } },
            { name: 'add_step', args: { agentId, stepId: 'fixed', kind: 'static', label: 'Stamp', task: 'Stamp.', settings: { entries: [{ kind: 'message', role: 'user', content: 'Stamped.' }] } } },
            { name: 'add_step', args: { agentId, stepId: 'sig', kind: 'signal', label: 'Emit', task: 'Emit.', settings: { topic: 'refund.done' } } },
            {
              name: 'set_routes',
              args: {
                agentId,
                routes: [
                  { from: 'draft', to: 'verify' },
                  { from: 'verify', to: 'ask' },
                  { from: 'ask', to: 'helper' },
                  { from: 'ask', to: 'draft', humanOutcome: 'rejected' },
                  { from: 'helper', to: 'fixed' },
                  { from: 'fixed', to: 'sig' },
                ],
              },
            },
          ]);
          break;
        }
        await flujo.ai.goOn('', '{"suggestions":[]}');
      }
      await waitUntil(() => flujo.ai.thinkersAbout('') > 0, { waitingFor: 'final finish turn' });
      await flujo.ai.goOn('', 'All built.');

      await waitUntil(async () => (await backendFlows().getFlow(agentId)) !== null, { waitingFor: 'Refund Crew saved' });
      const saved = (await backendFlows().getFlow(agentId))!;
      const types = new Set(saved.nodes.map(n => n.data.type));
      for (const expectedKind of ['process', 'human', 'subflow', 'static', 'signal'] as const) {
        expect(types.has(expectedKind)).toBe(true);
      }
      const draftNode = saved.nodes.find(n => n.data.label === 'Draft')!;
      const verifyNode = saved.nodes.find(n => n.data.label === 'Verify')!;
      const askNode = saved.nodes.find(n => n.data.label === 'Approve')!;
      expect(draftNode.data.properties?.boundModel).toBe('played');
      expect(verifyNode.data.properties?.boundModel).toBe('checker-ai');
      expect(saved.edges.some(e => e.source === askNode.id && (e.data as { humanOutcome?: string })?.humanOutcome === 'rejected' && e.target === draftNode.id)).toBe(true);
      await waitUntil(async () => (await backendScheduler().listConfigs()).some(c => c.flowId === agentId), { waitingFor: 'automation saved' });
    },
  },
  {
    entry: 'agents-create-ai',
    promise: 'A note on the built agent states its start and remaining hand work, linking there.',
    async run() {
      await mountAgentsPage('/flows?new=agent');
      fireEvent.change(await screen.findByRole('textbox', { name: 'What should it do?' }), {
        target: { value: 'Morning check with hand work.' },
      });
      await waitUntil(() => !screen.getByRole('button', { name: 'Create' }).hasAttribute('disabled'), { waitingFor: 'Create enabled' });
      flujo.ai.thinks = true;
      fireEvent.click(screen.getByRole('button', { name: 'Create' }));
      await waitUntil(() => flujo.ai.isThinkingAbout('Morning check with hand work.'), { waitingFor: 'turn 1' });

      await flujo.ai.goOn('Morning check with hand work.', [
        { name: 'create_agent', args: { name: 'Morning Checker', goal: 'Morning check' } },
        { name: 'set_start', args: { type: 'schedule', cron: '0 9 * * *', message: 'Run morning check.' } },
        { name: 'leave_to_person', args: { text: 'Connect Slack in Apps.', place: 'apps' } },
        { name: 'leave_to_person', args: { text: 'Fill in the recipient address in step 1.', place: 'steps' } },
      ]);
      await waitUntil(() => flujo.ai.isThinkingAbout('create_agent'), { waitingFor: 'turn 2' });
      const agentId = /"agentId\\":\\"([^"\\]+)\\"/.exec(flujo.ai.told.at(-1)!)![1];
      await flujo.ai.goOn('create_agent', [
        { name: 'add_step', args: { agentId, stepId: 's1', kind: 'process', label: 'Send', task: 'Send digest.' } },
      ]);
      for (let t = 0; t < 6; t += 1) {
        await waitUntil(() => flujo.ai.thinkersAbout('') > 0, { waitingFor: 'finish turn' });
        if (flujo.ai.told.at(-1)!.includes('decide_suggestions')) {
          await flujo.ai.goOn('decide_suggestions', 'Done.');
          break;
        }
        await flujo.ai.goOn('', '{"suggestions":[]}');
      }

      expect(await screen.findByText(/It starts by itself:/i)).toBeInTheDocument();
      expect(screen.getByText('Connect Slack in Apps.')).toBeInTheDocument();
      expect(screen.getByText('Fill in the recipient address in step 1.')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: /Connect an app/i })).toHaveAttribute('href', '/mcp');
    },
  },
  {
    entry: 'agents-create-ai',
    promise: 'Without an AI model, "New agent" offers "Connect an AI" in place and continues.',
    async run() {
      const { saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
      await saveItem(StorageKey.MODELS, []);
      await (require('@/frontend/services/model') as typeof import('@/frontend/services/model')).modelService.loadModels();

      await mountAgentsPage('/flows?new=agent');
      const dialog = await screen.findByRole('dialog', { name: 'New agent' });
      const field = within(dialog).getByRole('textbox', { name: 'What should it do?' });
      fireEvent.change(field, { target: { value: 'Keep my notes tidy.' } });

      const connectBtn = await within(dialog).findByRole('button', { name: 'Connect an AI' });
      fireEvent.click(connectBtn);
      const addDialog = await screen.findByRole('dialog', { name: 'Add an AI' });
      await waitUntil(() => screen.queryByRole('dialog', { name: 'New agent' }) === null, { waitingFor: 'New agent to make room' });

      await addModel('fresh-ai', 'Fresh AI');
      fireEvent.click(within(addDialog).getAllByRole('button', { name: 'Close' }).at(-1)!);

      const restoredDialog = await screen.findByRole('dialog', { name: 'New agent' });
      expect((within(restoredDialog).getByRole('textbox', { name: 'What should it do?' }) as HTMLTextAreaElement).value)
        .toBe('Keep my notes tidy.');
    },
  },
  {
    entry: 'agents-create-other',
    promise: 'Under "Other ways" stand empty agent, template, ready-made agent and agent with memory.',
    async run() {
      await mountAgentsPage('/flows?new=agent');
      const section = await screen.findByRole('region', { name: 'Other ways' });
      expect(within(section).getByRole('button', { name: /Start with an empty agent/ })).toBeInTheDocument();
      expect(within(section).getByRole('button', { name: /Start from a template/ })).toBeInTheDocument();
      expect(within(section).getByRole('button', { name: /Install a ready-made agent/ })).toBeInTheDocument();
      expect(within(section).getByRole('button', { name: /An agent with memory/ })).toBeInTheDocument();
    },
  },
  {
    entry: 'agents-create-other',
    promise: 'Each choice under "Other ways" opens or creates its kind of agent.',
    async run() {
      await mountAgentsPage('/flows?new=agent');
      const section = await screen.findByRole('region', { name: 'Other ways' });

      fireEvent.click(within(section).getByRole('button', { name: /Start from a template/ }));
      await waitUntil(() => window.location.search.includes('new=template'), { waitingFor: 'template page' });

      window.history.pushState(null, '', '/flows?new=agent');
      const section2 = await screen.findByRole('region', { name: 'Other ways' });
      fireEvent.click(within(section2).getByRole('button', { name: /Install a ready-made agent/ }));
      await waitUntil(() => window.location.search.includes('new=package'), { waitingFor: 'package page' });

      window.history.pushState(null, '', '/flows?new=agent');
      const section3 = await screen.findByRole('region', { name: 'Other ways' });
      fireEvent.click(within(section3).getByRole('button', { name: /An agent with memory/ }));
      await waitUntil(() => window.location.search.includes('new=memory'), { waitingFor: 'memory page' });

      window.history.pushState(null, '', '/flows?new=agent');
      const section4 = await screen.findByRole('region', { name: 'Other ways' });
      fireEvent.click(within(section4).getByRole('button', { name: /Start with an empty agent/ }));
      await waitUntil(() => window.location.search.includes('mode=edit'), { waitingFor: 'empty agent created and opened' });
    },
  },
  {
    entry: 'agents-page',
    promise: 'Clicking the agent name or description changes them and saves automatically.',
    async run() {
      const agent = await saveAgent({ name: 'Draft Name', description: 'Old summary' });
      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit`);

      fireEvent.click(await screen.findByRole('button', { name: 'Draft Name' }));
      const nameInput = screen.getByRole('textbox', { name: 'Name of the agent' });
      fireEvent.change(nameInput, { target: { value: 'Polished Name' } });
      fireEvent.blur(nameInput);

      fireEvent.click(screen.getByRole('button', { name: 'Old summary' }));
      const descInput = screen.getByRole('textbox', { name: 'What this agent does' });
      fireEvent.change(descInput, { target: { value: 'New summary' } });
      fireEvent.blur(descInput);

      await waitUntil(async () => {
        const saved = await backendFlows().getFlow(agent.id);
        return saved?.name === 'Polished Name' && saved.description === 'New summary';
      }, { waitingFor: 'auto-save persisted rename and description' });
    },
  },
  {
    entry: 'agents-page',
    promise: '"Saved", "Saving…" or "Not saved yet. FLUJO tries again by itself." stands beside name.',
    async run() {
      const agent = await saveAgent({ name: 'Save Status Agent' });
      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit`);
      expect(await screen.findByText('Saved')).toBeInTheDocument();

      let rejectSave: ((err: Error) => void) | undefined;
      const spy = jest.spyOn(flowSvc(), 'saveChanges').mockImplementationOnce(
        () => new Promise((_resolve, reject) => { rejectSave = reject; }),
      );

      fireEvent.click(screen.getByRole('button', { name: 'Save Status Agent' }));
      const nameInput = screen.getByRole('textbox', { name: 'Name of the agent' });
      fireEvent.change(nameInput, { target: { value: 'Unsaved Name' } });
      fireEvent.blur(nameInput);

      await waitUntil(() => screen.queryByText('Saving…') !== null, { waitingFor: 'Saving… status' });
      await waitUntil(() => rejectSave !== undefined, { waitingFor: 'debounced saveChanges invoked' });
      rejectSave!(new Error('Network down'));
      await waitUntil(
        () => screen.queryByText('Not saved yet. FLUJO tries again by itself.') !== null,
        { waitingFor: 'Not saved yet status' },
      );
      spy.mockRestore();
      await waitUntil(async () => (await backendFlows().getFlow(agent.id))?.name === 'Unsaved Name', { waitingFor: 'FLUJO to save by itself' });
      expect(await screen.findByText('Saved')).toBeInTheDocument();
    },
  },
  {
    entry: 'agents-page',
    promise: '"Check it" names each problem once with a repair button or opens the step.',
    async run() {
      const flawed = await saveAgent({
        name: 'Flawed Graph',
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
          { id: 'ask', type: 'human', position: { x: 200, y: 0 }, data: { label: 'Approval Gate', type: 'human', properties: { mode: 'approval', prompt: 'Ok?', onReject: 'continue' } } },
          { id: 'ask-both', type: 'human', position: { x: 400, y: 0 }, data: { label: 'Both Gate', type: 'human', properties: { mode: 'approval', prompt: 'Both?' } } },
          { id: 'orphan', type: 'process', position: { x: 400, y: 200 }, data: { label: 'Lonely Step', type: 'process', properties: { boundModel: 'played', promptTemplate: 'Orphan.' } } },
          { id: 'finish', type: 'finish', position: { x: 600, y: 0 }, data: { label: 'Finish', type: 'finish', properties: {} } },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 'ask', data: { edgeType: 'standard' } },
          { id: 'e-same', source: 'ask', target: 'ask-both', data: { bidirectional: true } },
          { id: 'e-fin', source: 'ask-both', target: 'finish', data: { edgeType: 'standard' } },
        ],
      });
      const circling = await saveAgent({
        name: 'Circling Graph',
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
          { id: 'loop-a', type: 'process', position: { x: 200, y: 0 }, data: { label: 'Circle A', type: 'process', properties: { boundModel: 'played', promptTemplate: 'A.' } } },
          { id: 'loop-b', type: 'process', position: { x: 400, y: 0 }, data: { label: 'Circle B', type: 'process', properties: { boundModel: 'played', promptTemplate: 'B.' } } },
        ],
        edges: [
          { id: 'e-start-loop', source: 'start', target: 'loop-a', data: { edgeType: 'standard' } },
          { id: 'e-la', source: 'loop-a', target: 'loop-b', data: { edgeType: 'standard' } },
          { id: 'e-lb', source: 'loop-b', target: 'loop-a', data: { edgeType: 'standard' } },
        ],
      });

      const flawedPage = await mountAgentsPage(`/flows?flow=${encodeURIComponent(flawed.id)}&mode=edit`);
      fireEvent.click(await screen.findByRole('button', { name: 'More for Flawed Graph' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Check it' }));

      const sheet = await screen.findByRole('dialog', { name: 'Check it' });
      await waitUntil(() => within(sheet).queryByText(/Lonely Step/) !== null, { waitingFor: 'check issues loaded' });
      expect(within(sheet).getAllByText(/Lonely Step/)).toHaveLength(1);
      expect(within(sheet).getByRole('button', { name: /Stop after a no/i })).toBeInTheDocument();
      expect(within(sheet).getByRole('button', { name: /Repair: a yes goes on, a no goes back/i })).toBeInTheDocument();

      const openBtns = within(sheet).getAllByRole('button', { name: 'Open the step' });
      fireEvent.click(openBtns[0]);
      await waitUntil(() => window.location.search.includes('step='), { waitingFor: 'opened step requiring decision' });
      flawedPage.unmount();

      await mountAgentsPage(`/flows?flow=${encodeURIComponent(circling.id)}&mode=edit`);
      fireEvent.click(await screen.findByRole('button', { name: 'More for Circling Graph' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Check it' }));
      const circleSheet = await screen.findByRole('dialog', { name: 'Check it' });
      expect(await within(circleSheet).findByText('From “Circle A” on the agent goes round in a circle and never ends.')).toBeInTheDocument();
      expect(within(circleSheet).getAllByText(/goes round in a circle/)).toHaveLength(1);
    },
  },
  {
    entry: 'agents-page',
    promise: '"Change it with AI" reports failures plainly, with program details under "Details".',
    async run() {
      const agent = await saveAgent({ name: 'Unchanged Agent' });
      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit`);
      fireEvent.click(await screen.findByRole('button', { name: 'More for Unchanged Agent' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Change it with AI' }));

      const sheet = await screen.findByRole('dialog', { name: 'Change it with AI' });
      fireEvent.change(await within(sheet).findByRole('textbox', { name: 'What should be different?' }), {
        target: { value: 'Add a broken step' },
      });
      flujo.ai.refusesWith = 'PROVIDER_QUOTA_EXCEEDED_429';
      fireEvent.click(within(sheet).getByRole('button', { name: 'Change it' }));

      expect(await within(sheet).findByText(/The AI could not make this change/i)).toBeInTheDocument();
      fireEvent.click(within(sheet).getByRole('button', { name: 'Details' }));
      expect(await within(sheet).findByText(/PROVIDER_QUOTA_EXCEEDED_429/)).toBeInTheDocument();
    },
  },
  {
    entry: 'agents-page',
    promise: '"More for <name>" offers Undo, Redo, Change with AI, Check, Duplicate, link, Delete.',
    async run() {
      const agent = await saveAgent({ name: 'Menu Agent' });
      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit`);

      fireEvent.click(await screen.findByRole('button', { name: 'Menu Agent' }));
      const nameInput = screen.getByRole('textbox', { name: 'Name of the agent' });
      fireEvent.change(nameInput, { target: { value: 'Renamed Menu Agent' } });
      fireEvent.blur(nameInput);

      fireEvent.click(screen.getByRole('button', { name: 'More for Renamed Menu Agent' }));
      expect(screen.getByRole('menuitem', { name: 'Undo' })).toBeInTheDocument();
      for (const item of ['Change it with AI', 'Check it', 'Duplicate', 'Copy link', 'Delete']) {
        expect(screen.getByRole('menuitem', { name: item })).toBeInTheDocument();
      }
      fireEvent.click(screen.getByRole('menuitem', { name: 'Undo' }));

      fireEvent.click(await screen.findByRole('button', { name: 'More for Menu Agent' }));
      expect(screen.getByRole('menuitem', { name: 'Redo' })).toBeInTheDocument();
    },
  },
  {
    entry: 'agents-page',
    promise: '"Change it with AI" finishes closed, keeps manual edits, and "Undo" reverts only AI.',
    async run() {
      const agent = await saveAgent({ name: 'Collaborative Agent', description: 'Before edits', prompt: 'Before AI prompt.' });
      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit`);

      fireEvent.click(await screen.findByRole('button', { name: 'More for Collaborative Agent' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Change it with AI' }));
      const sheet = await screen.findByRole('dialog', { name: 'Change it with AI' });
      fireEvent.change(await within(sheet).findByRole('textbox', { name: 'What should be different?' }), {
        target: { value: 'Make the prompt formal' },
      });

      flujo.ai.thinks = true;
      fireEvent.click(within(sheet).getByRole('button', { name: 'Change it' }));
      await waitUntil(() => flujo.ai.isThinkingAbout('Make the prompt formal'), { waitingFor: 'improveFlow AI request' });

      fireEvent.click(within(sheet).getAllByRole('button', { name: 'Close' }).at(-1)!);
      await waitUntil(() => screen.queryByRole('dialog', { name: 'Change it with AI' }) === null, { waitingFor: 'sheet closed' });

      fireEvent.click(screen.getByRole('button', { name: 'Before edits' }));
      const descInput = screen.getByRole('textbox', { name: 'What this agent does' });
      fireEvent.change(descInput, { target: { value: 'Manual person description' } });
      fireEvent.blur(descInput);

      const { flowToSpec } = require('@/utils/shared/flowSpecCompiler') as typeof import('@/utils/shared/flowSpecCompiler');
      const aiVersion: Flow = {
        ...agent,
        nodes: agent.nodes.map(n => n.id === 'step-1'
          ? { ...n, data: { ...n.data, properties: { ...n.data.properties, promptTemplate: 'Formal AI prompt.' } } }
          : n),
      };
      await flujo.ai.goOn('Make the prompt formal', JSON.stringify(flowToSpec(aiVersion)));

      const undoBtn = await screen.findByRole('button', { name: /^Undo/ });
      await waitUntil(async () => {
        const saved = await backendFlows().getFlow(agent.id);
        return saved?.description === 'Manual person description'
          && saved.nodes[1].data.properties?.promptTemplate === 'Formal AI prompt.';
      }, { waitingFor: 'both manual and AI edits merged and saved' });

      fireEvent.click(undoBtn);
      await waitUntil(async () => {
        const saved = await backendFlows().getFlow(agent.id);
        return saved?.description === 'Manual person description'
          && saved.nodes[1].data.properties?.promptTemplate === 'Before AI prompt.';
      }, { waitingFor: 'Undo reverted only AI change and kept manual description' });
    },
  },
  {
    entry: 'agents-page',
    promise: '"Delete" on the agent page returns to the list with the same search.',
    async run() {
      await saveAgent({ name: 'Keep Alpha' });
      const doomed = await saveAgent({ name: 'Delete Target' });

      await mountAgentsPage('/flows');
      await waitUntil(() => screen.queryByRole('link', { name: /Delete Target/ }) !== null, { waitingFor: 'list loaded' });
      const searchBox = screen.getByRole('searchbox', { name: /Search/i });
      fireEvent.change(searchBox, { target: { value: 'Delete' } });
      await waitUntil(() => screen.queryByRole('link', { name: /Keep Alpha/ }) === null, { waitingFor: 'filtered to Delete' });

      fireEvent.click(screen.getByRole('link', { name: /Delete Target/ }));
      fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
      await screen.findByRole('button', { name: 'Try it' });
      fireEvent.click(screen.getAllByRole('button', { name: 'More for Delete Target' })[0]);
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));

      await waitUntil(() => !window.location.search.includes('mode=edit'), { waitingFor: 'returned to list' });
      expect((await screen.findByRole('searchbox', { name: /Search/i }) as HTMLInputElement).value).toBe('Delete');
      await waitUntil(async () => (await backendFlows().getFlow(doomed.id)) === null, { waitingFor: 'deleted on server' });
    },
  },
  {
    entry: 'agents-try',
    promise: '"Try it" opens beside steps or over narrow pages, with "Start again" for new.',
    async run() {
      const agent = await saveAgent({ name: 'Tried Agent' });
      const wideView = await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit`);
      fireEvent.click(await screen.findByRole('button', { name: 'Try it' }));

      const aside = await screen.findByRole('complementary', { name: 'Try it' });
      const iframe1 = aside.querySelector('iframe')!;
      expect(iframe1).toBeTruthy();
      fireEvent.click(within(aside).getByRole('button', { name: 'Start again' }));
      await waitUntil(() => ![null, iframe1].includes(aside.querySelector('iframe')), { waitingFor: 'a new chat after Start again' });
      wideView.unmount();

      setViewportWidth(800);
      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit`);
      fireEvent.click(await screen.findByRole('button', { name: 'Try it' }));
      const dialog = await screen.findByRole('dialog', { name: 'Try it' });
      expect(within(dialog).getByRole('button', { name: 'Start again' })).toBeInTheDocument();
    },
  },
  {
    entry: 'agents-try',
    promise: 'The active step is marked, named with its AI, or says "Waits for your answer".',
    async run() {
      const agent = await saveAgent({
        name: 'Two Step Agent',
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
          { id: 's1', type: 'process', position: { x: 200, y: 0 }, data: { label: 'Thinker', type: 'process', properties: { boundModel: 'played', promptTemplate: 'THINKER_TRY_PROMPT' } } },
          { id: 's2', type: 'human', position: { x: 400, y: 0 }, data: { label: 'Approver', type: 'human', properties: { mode: 'approval', prompt: 'Approve draft?' } } },
          { id: 'finish', type: 'finish', position: { x: 600, y: 0 }, data: { label: 'Finish', type: 'finish', properties: {} } },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 's1', data: { edgeType: 'standard' } },
          { id: 'e2', source: 's1', target: 's2', data: { edgeType: 'standard' } },
          { id: 'e3', source: 's2', target: 'finish', data: { edgeType: 'standard' } },
        ],
      });

      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit&try=1`);
      const aside = await screen.findByRole('complementary', { name: 'Try it' });
      const iframe = aside.querySelector('iframe')!;

      act(() => {
        iframe.dispatchEvent(new CustomEvent('flujo-try', {
          detail: { chat: 'c1', run: 'r1', atWork: { step: 's1', ai: 'Played AI', waitsForPerson: false } },
        }));
      });
      expect(await screen.findByText('At work now')).toBeInTheDocument();

      act(() => {
        iframe.dispatchEvent(new CustomEvent('flujo-try', {
          detail: { chat: 'c1', run: 'r1', atWork: { step: 's2', waitsForPerson: true } },
        }));
      });
      expect(await screen.findByText('Waits for your answer')).toBeInTheDocument();

      flujo.ai.thinks = true;
      const tryChatId = nextId('try-live');
      void flujo.api().sendMessage(tryChatId, {
        clientId: nextId('m'),
        text: 'Try run',
        when: 'after',
        setup: { answerer: { kind: 'agent', id: agent.id, name: agent.name }, apps: [], level: 'never', isTry: true },
      });
      await waitUntil(() => flujo.ai.isThinkingAbout('THINKER_TRY_PROMPT'), { waitingFor: 'try AI turn' });
      const { chatRunOf } = flujo.part<typeof import('@/backend/execution/flow/chatWork')>('backend/execution/flow/chatWork');
      expect(chatRunOf(tryChatId)?.at).toMatchObject({ step: 's1', ai: 'Played AI' });
      cleanup();
      await mountChatPage(`/chat?conversation=${encodeURIComponent(tryChatId)}`, agent.id);
      expect(await screen.findByText(/Played AI · Thinking/)).toBeInTheDocument();
      flujo.ai.finishAll();
    },
  },
  {
    entry: 'agents-try',
    promise: '"Try from here" and "Try this step alone" feed input directly and offer earlier inputs.',
    async run() {
      const agent = await saveAgent({
        name: 'Pipeline Agent',
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
          { id: 's1', type: 'process', position: { x: 200, y: 0 }, data: { label: 'Collect', type: 'process', properties: { boundModel: 'played', promptTemplate: 'COLLECT_PROMPT' } } },
          { id: 's2', type: 'process', position: { x: 400, y: 0 }, data: { label: 'Polish', type: 'process', properties: { boundModel: 'played', promptTemplate: 'POLISH_PROMPT' } } },
          { id: 'finish', type: 'finish', position: { x: 600, y: 0 }, data: { label: 'Finish', type: 'finish', properties: {} } },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 's1', data: { edgeType: 'standard' } },
          { id: 'e2', source: 's1', target: 's2', data: { edgeType: 'standard' } },
          { id: 'e3', source: 's2', target: 'finish', data: { edgeType: 'standard' } },
        ],
      });

      flujo.ai.thinks = true;
      const firstTry = nextId('try-full');
      void flujo.api().sendMessage(firstTry, {
        clientId: nextId('m'),
        text: 'Raw notes from meeting',
        when: 'after',
        setup: { answerer: { kind: 'agent', id: agent.id, name: agent.name }, apps: [], level: 'never', isTry: true },
      });
      await flujo.ai.goOn('COLLECT_PROMPT', [{ name: 'handoff_to_s2', args: {} }]);
      await flujo.ai.goOn('POLISH_PROMPT', 'Polished result');
      flujo.ai.thinks = false;
      await flujo.rest();

      const page = await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit`);
      fireEvent.click(await screen.findByRole('button', { name: 'More for Polish' }));
      expect(screen.getByRole('menuitem', { name: 'Try from here' })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('menuitem', { name: 'Try this step alone' }));
      const aside = await screen.findByRole('complementary', { name: 'Try it' });
      const trySrc = aside.querySelector('iframe')!.getAttribute('src')!;
      page.unmount();

      await mountChatPage(trySrc, agent.id);
      expect(await screen.findByText('What you write is what the step gets.')).toBeInTheDocument();
      expect(await screen.findByText('What it got before')).toBeInTheDocument();
      expect(screen.getByText(/Raw notes from meeting/)).toBeInTheDocument();
    },
  },
  {
    entry: 'agents-try',
    promise: 'After changes, tries say so and use the newest version; chats offer "Use it".',
    async run() {
      const agent = await saveAgent({ name: 'Evolving Agent', prompt: 'VERSION_ONE_PROMPT' });
      const tryChat = nextId('try-chat');
      const workChat = nextId('work-chat');

      await flujo.api().sendMessage(tryChat, {
        clientId: nextId('m'),
        text: 'First try',
        when: 'after',
        setup: { answerer: { kind: 'agent', id: agent.id, name: agent.name }, apps: [], level: 'never', isTry: true },
      });
      await sendChat(agent, 'First work', workChat);
      await flujo.rest();

      const current = (await backendFlows().getFlow(agent.id))!;
      await flowSvc().saveChanges(current, {
        ...current,
        nodes: current.nodes.map(n => n.id === 'step-1'
          ? { ...n, data: { ...n.data, properties: { ...n.data.properties, promptTemplate: 'VERSION_TWO_PROMPT' } } }
          : n),
      });

      const mountedTry = await mountChatPage(`/chat?conversation=${encodeURIComponent(tryChat)}`, agent.id);
      expect(await screen.findByText('The agent was changed. Your next message uses its newest version.')).toBeInTheDocument();
      mountedTry.view.unmount();

      const mountedWork = await mountChatPage(`/chat?conversation=${encodeURIComponent(workChat)}`);
      expect(await screen.findByText('This agent has a newer version.')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Use it' })).toBeInTheDocument();
      mountedWork.view.unmount();

      flujo.ai.told.length = 0;
      await flujo.api().sendMessage(tryChat, {
        clientId: nextId('m2'),
        text: 'Second try',
        when: 'after',
        setup: { answerer: { kind: 'agent', id: agent.id, name: agent.name }, apps: [], level: 'never', isTry: true },
      });
      await flujo.rest();
      expect(flujo.ai.told.some(t => t.includes('VERSION_TWO_PROMPT'))).toBe(true);
    },
  },
  {
    entry: 'agents-try',
    promise: 'Tries stay out of chat lists and "Needs you", appearing under "Last tries".',
    async run() {
      const agent = await saveAgent({
        name: 'Gated Try Agent',
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
          { id: 'ask', type: 'human', position: { x: 200, y: 0 }, data: { label: 'Ask', type: 'human', properties: { mode: 'approval', prompt: 'Proceed?' } } },
          { id: 'finish', type: 'finish', position: { x: 400, y: 0 }, data: { label: 'Finish', type: 'finish', properties: {} } },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 'ask', data: { edgeType: 'standard' } },
          { id: 'e2', source: 'ask', target: 'finish', data: { edgeType: 'standard' } },
        ],
      });

      const tryId = nextId('try-hidden');
      void flujo.api().sendMessage(tryId, {
        clientId: nextId('m'),
        text: 'Secret try run',
        when: 'after',
        setup: { answerer: { kind: 'agent', id: agent.id, name: agent.name }, apps: [], level: 'never', isTry: true },
      });
      const { chatStateOf } = require('@/shared/types/chatPage') as typeof import('@/shared/types/chatPage');
      const tryNow = async () => (await flowSvc().agentTries(agent.id)).tries.find(t => t.id === tryId);
      await waitUntil(async () => {
        const found = await tryNow();
        return found !== undefined && chatStateOf(found) === 'needs-you';
      }, { waitingFor: 'the try to wait for the person' });

      const chatList = await (await fetch('/v1/chat/conversations/list')).json() as {
        rows: Array<{ id: string }>;
        groups: { needsYou: Array<{ id: string }>; working: Array<{ id: string }>; automations: Array<{ id: string }> };
      };
      const allListedIds = [
        ...chatList.rows,
        ...chatList.groups.needsYou,
        ...chatList.groups.working,
        ...chatList.groups.automations,
      ].map(r => r.id);
      expect(allListedIds).not.toContain(tryId);

      const { tryAddress } = require('@/frontend/utils/chatAddresses') as typeof import('@/frontend/utils/chatAddresses');
      await mountChatPage(tryAddress(agent.id, {}), agent.id);
      const lastTries = await screen.findByRole('region', { name: 'Last tries' });
      await waitUntil(async () => lastTries.textContent?.includes((await tryNow())!.title) === true, { waitingFor: 'the try under Last tries' });
    },
  },
  {
    entry: 'agents-phone',
    promise: 'On a phone, tapping the name or "Name and description" opens a sheet for both.',
    async run() {
      setViewportWidth(375);
      const agent = await saveAgent({ name: 'Pocket Agent', description: 'On the go' });
      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit`);

      fireEvent.click(await screen.findByRole('button', { name: 'Pocket Agent' }));
      const sheet = await screen.findByRole('dialog', { name: 'Name and description' });
      const nameInput = within(sheet).getByRole('textbox', { name: 'Name of the agent' });
      const descInput = within(sheet).getByRole('textbox', { name: 'What this agent does' });
      fireEvent.change(nameInput, { target: { value: 'Renamed Pocket' } });
      fireEvent.blur(nameInput);
      fireEvent.change(descInput, { target: { value: 'Updated on phone' } });
      fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));

      await waitUntil(async () => {
        const saved = await backendFlows().getFlow(agent.id);
        return saved?.name === 'Renamed Pocket' && saved.description === 'Updated on phone';
      }, { waitingFor: 'phone sheet saved both' });

      fireEvent.click(screen.getByRole('button', { name: 'More for Renamed Pocket' }));
      expect(screen.getByRole('menuitem', { name: 'Name and description' })).toBeInTheDocument();
    },
  },
  {
    entry: 'agents-phone',
    promise: 'On a phone, one button beside the tabs toggles between list and map.',
    async run() {
      setViewportWidth(375);
      const agent = await saveAgent({ name: 'Phone Map Agent' });
      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit`);

      const toMap = await screen.findByRole('button', { name: 'Map' });
      fireEvent.click(toMap);
      await waitUntil(() => window.location.search.includes('view=map'), { waitingFor: 'switched to map view' });

      const toList = await screen.findByRole('button', { name: 'List' });
      fireEvent.click(toList);
      await waitUntil(() => !window.location.search.includes('view=map'), { waitingFor: 'switched back to list view' });
    },
  },
  {
    entry: 'agents-steps',
    promise: 'A single-step agent opens that step at once on the "Build" tab.',
    async run() {
      const single = await saveAgent({ name: 'One Step Only', prompt: 'Just do this one thing.' });
      await mountAgentsPage(`/flows?flow=${encodeURIComponent(single.id)}&mode=edit`);
      expect(await screen.findByRole('textbox', { name: 'Name of this step' })).toHaveValue('Answer');
    },
  },
  {
    entry: 'agents-steps',
    promise: 'With several steps, "For every step" stands first and ended ways say so.',
    async run() {
      const multi = await saveAgent({
        name: 'Two Steps',
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
          { id: 's1', type: 'process', position: { x: 200, y: 0 }, data: { label: 'Router', type: 'process', properties: { boundModel: 'played', promptTemplate: 'First.' } } },
          { id: 's2', type: 'process', position: { x: 400, y: 0 }, data: { label: 'Continue', type: 'process', properties: { boundModel: 'played', promptTemplate: 'Second.' } } },
          { id: 's3', type: 'process', position: { x: 600, y: 0 }, data: { label: 'After', type: 'process', properties: { boundModel: 'played', promptTemplate: 'Third.' } } },
          { id: 'finish', type: 'finish', position: { x: 800, y: 0 }, data: { label: 'Finish', type: 'finish', properties: {} } },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 's1', data: { edgeType: 'standard' } },
          { id: 'e2', source: 's1', target: 's2', data: { edgeType: 'standard' } },
          { id: 'e-early', source: 's1', target: 'finish', data: { edgeType: 'standard' } },
          { id: 'e3', source: 's2', target: 's3', data: { edgeType: 'standard' } },
          { id: 'e4', source: 's3', target: 'finish', data: { edgeType: 'standard' } },
        ],
      });

      const view = await mountAgentsPage(`/flows?flow=${encodeURIComponent(multi.id)}&mode=edit`);
      expect(await screen.findByRole('button', { name: 'Add instructions for every step' })).toBeInTheDocument();
      expect(screen.getAllByText('The agent is done here.').length).toBeGreaterThan(0);
      view.unmount();

      const withShared = {
        ...multi,
        nodes: multi.nodes.map(n => n.id === 'start' ? { ...n, data: { ...n.data, properties: { promptTemplate: 'Always be brief.' } } } : n),
      };
      await flowSvc().saveChanges(multi, withShared);
      flowSvc().forgetFlows();
      await mountAgentsPage(`/flows?flow=${encodeURIComponent(multi.id)}&mode=edit`);
      expect(await screen.findByText('For every step')).toBeInTheDocument();
    },
  },
  {
    entry: 'agents-steps',
    promise: '"Add a step" offers all five step kinds, branching ways, and inserting between steps.',
    async run() {
      const multi = await saveAgent({
        name: 'Addable Steps',
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
          { id: 's1', type: 'process', position: { x: 200, y: 0 }, data: { label: 'First AI', type: 'process', properties: { boundModel: 'played', promptTemplate: 'One.' } } },
          { id: 's2', type: 'human', position: { x: 400, y: 0 }, data: { label: 'Gate', type: 'human', properties: { mode: 'approval', prompt: 'Ok?' } } },
          { id: 'finish', type: 'finish', position: { x: 600, y: 0 }, data: { label: 'Finish', type: 'finish', properties: {} } },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 's1', data: { edgeType: 'standard' } },
          { id: 'e2', source: 's1', target: 's2', data: { edgeType: 'standard' } },
          { id: 'e3', source: 's2', target: 'finish', data: { edgeType: 'standard' } },
        ],
      });

      const view = await mountAgentsPage(`/flows?flow=${encodeURIComponent(multi.id)}&mode=edit`);
      fireEvent.click(await screen.findByRole('button', { name: 'Add a step' }));
      for (const kind of ['AI', 'Ask me', 'Helper', 'Fixed step', 'Start automations']) {
        expect(screen.getByRole('menuitem', { name: new RegExp(`^${kind}`) })).toBeInTheDocument();
      }
      expect(screen.getByRole('menuitem', { name: /After a no/ })).toBeInTheDocument();
      view.unmount();

      await mountAgentsPage(`/flows?flow=${encodeURIComponent(multi.id)}&mode=edit`);
      const betweenBtn = await screen.findByRole('button', { name: 'Add a step after First AI' });
      fireEvent.click(betweenBtn);
      const menu = await screen.findByRole('menu');
      expect(within(menu).getByRole('menuitem', { name: /If … then/ })).toBeInTheDocument();
      fireEvent.click(within(menu).getByRole('menuitem', { name: /^Fixed step/ }));

      await waitUntil(async () => (await backendFlows().getFlow(multi.id))?.nodes.some(n => n.data.type === 'static') === true, {
        waitingFor: 'inserted Fixed step between First AI and Gate',
      });
    },
  },
  {
    entry: 'agents-steps',
    promise: '"More for <step>" moves, duplicates, extracts as an agent or removes, with "Undo".',
    async run() {
      const multi = await saveAgent({
        name: 'Step Menu Agent',
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
          { id: 's1', type: 'process', position: { x: 200, y: 0 }, data: { label: 'Step Alpha', type: 'process', properties: { boundModel: 'played', promptTemplate: 'Alpha.' } } },
          { id: 's2', type: 'process', position: { x: 400, y: 0 }, data: { label: 'Step Beta', type: 'process', properties: { boundModel: 'played', promptTemplate: 'Beta.' } } },
          { id: 'finish', type: 'finish', position: { x: 600, y: 0 }, data: { label: 'Finish', type: 'finish', properties: {} } },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 's1', data: { edgeType: 'standard' } },
          { id: 'e2', source: 's1', target: 's2', data: { edgeType: 'standard' } },
          { id: 'e3', source: 's2', target: 'finish', data: { edgeType: 'standard' } },
        ],
      });

      await mountAgentsPage(`/flows?flow=${encodeURIComponent(multi.id)}&mode=edit`);
      fireEvent.click(await screen.findByRole('button', { name: 'More for Step Beta' }));
      for (const action of ['Move up', 'Duplicate', 'Make it an agent of its own', 'Remove']) {
        expect(screen.getByRole('menuitem', { name: action })).toBeInTheDocument();
      }
      fireEvent.click(screen.getByRole('menuitem', { name: 'Move up' }));

      fireEvent.click(await screen.findByRole('button', { name: 'More for Step Beta' }));
      expect(screen.getByRole('menuitem', { name: 'Move down' })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('menuitem', { name: 'Make it an agent of its own' }));
      await waitUntil(async () => (await backendFlows().loadFlows()).some(({ name }) => name === 'Step Beta'), { waitingFor: 'the step saved as an agent' });

      const undoExtract = await screen.findByRole('button', { name: /^Undo/ });
      fireEvent.click(undoExtract);

      fireEvent.click(await screen.findByRole('button', { name: 'More for Step Alpha' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Remove' }));
      await waitUntil(() => screen.queryByRole('button', { name: 'More for Step Alpha' }) === null, { waitingFor: 'Step Alpha removed' });
      const undoRemove = await screen.findByRole('button', { name: /^Undo/ });
      fireEvent.click(undoRemove);
      expect(await screen.findByRole('button', { name: 'More for Step Alpha' })).toBeInTheDocument();
    },
  },
  {
    entry: 'agents-steps',
    promise: 'Branching steps show where ways lead, crossing ways, and "No way leads here" steps.',
    async run() {
      const branched = await saveAgent({
        name: 'Branching Agent',
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
          { id: 's1', type: 'process', position: { x: 200, y: 0 }, data: { label: 'Router', type: 'process', properties: { boundModel: 'played', promptTemplate: 'Route.' } } },
          { id: 's2', type: 'process', position: { x: 400, y: -100 }, data: { label: 'Left Path', type: 'process', properties: { boundModel: 'played', promptTemplate: 'Left.' } } },
          { id: 's3', type: 'process', position: { x: 400, y: 100 }, data: { label: 'Shared End', type: 'process', properties: { boundModel: 'played', promptTemplate: 'Shared.' } } },
          { id: 's4', type: 'process', position: { x: 400, y: 300 }, data: { label: 'Unreachable Step', type: 'process', properties: { boundModel: 'played', promptTemplate: 'Never.' } } },
          { id: 'finish', type: 'finish', position: { x: 600, y: 0 }, data: { label: 'Finish', type: 'finish', properties: {} } },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 's1', data: { edgeType: 'standard' } },
          { id: 'e2', source: 's1', target: 's2', data: { edgeType: 'standard' } },
          { id: 'e3', source: 's1', target: 's3', data: { edgeType: 'standard' } },
          { id: 'e4', source: 's2', target: 's1', data: { edgeType: 'standard' } },
          { id: 'e5', source: 's3', target: 'finish', data: { edgeType: 'standard' } },
        ],
      });

      await mountAgentsPage(`/flows?flow=${encodeURIComponent(branched.id)}&mode=edit`);
      expect(await screen.findByText(/Goes back to Router/)).toBeInTheDocument();
      expect(screen.getByText('No way leads here, so the agent never does this:')).toBeInTheDocument();
      expect(screen.getByText('Unreachable Step')).toBeInTheDocument();
    },
  },
  {
    entry: 'agents-steps',
    promise: '"When it goes this way" holds the rule and, for an AI, own words.',
    async run() {
      const branched = await saveAgent({
        name: 'Rule Agent',
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
          { id: 's1', type: 'process', position: { x: 200, y: 0 }, data: { label: 'Decider', type: 'process', properties: { boundModel: 'played', promptTemplate: 'Decide.' } } },
          { id: 's2', type: 'process', position: { x: 400, y: -80 }, data: { label: 'Urgent Handler', type: 'process', properties: { boundModel: 'played', promptTemplate: 'Handle urgent.' } } },
          { id: 's3', type: 'process', position: { x: 400, y: 80 }, data: { label: 'Normal Handler', type: 'process', properties: { boundModel: 'played', promptTemplate: 'Handle normal.' } } },
          { id: 'finish', type: 'finish', position: { x: 600, y: 0 }, data: { label: 'Finish', type: 'finish', properties: {} } },
        ],
        edges: [
          { id: 'e-start', source: 'start', target: 's1', data: { edgeType: 'standard' } },
          { id: 'e-urgent', source: 's1', target: 's2', data: { edgeType: 'standard' } },
          { id: 'e-normal', source: 's1', target: 's3', data: { edgeType: 'standard' } },
          { id: 'e-f1', source: 's2', target: 'finish', data: { edgeType: 'standard' } },
          { id: 'e-f2', source: 's3', target: 'finish', data: { edgeType: 'standard' } },
        ],
      });

      await mountAgentsPage(`/flows?flow=${encodeURIComponent(branched.id)}&mode=edit&step=e-urgent`);
      expect(await screen.findByLabelText(/When it goes this way/i)).toBeInTheDocument();
      expect(screen.getByRole('textbox', { name: /When it goes to Urgent Handler/i })).toBeInTheDocument();
    },
  },
  {
    entry: 'agents-steps',
    promise: 'On a phone, "Back" closes the open step before leaving the agent.',
    async run() {
      setViewportWidth(375);
      const multi = await saveAgent({
        name: 'Phone Back Agent',
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
          { id: 's1', type: 'process', position: { x: 200, y: 0 }, data: { label: 'Step One', type: 'process', properties: { boundModel: 'played', promptTemplate: 'One.' } } },
          { id: 's2', type: 'process', position: { x: 400, y: 0 }, data: { label: 'Step Two', type: 'process', properties: { boundModel: 'played', promptTemplate: 'Two.' } } },
          { id: 'finish', type: 'finish', position: { x: 600, y: 0 }, data: { label: 'Finish', type: 'finish', properties: {} } },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 's1', data: { edgeType: 'standard' } },
          { id: 'e2', source: 's1', target: 's2', data: { edgeType: 'standard' } },
          { id: 'e3', source: 's2', target: 'finish', data: { edgeType: 'standard' } },
        ],
      });

      await mountAgentsPage(`/flows?flow=${encodeURIComponent(multi.id)}&mode=edit&step=s1`);
      const backBtns = await screen.findAllByRole('button', { name: 'Back' });
      fireEvent.click(backBtns.at(-1)!);
      await waitUntil(() => !window.location.search.includes('step=s1') && window.location.search.includes('mode=edit'), {
        waitingFor: 'Back closed open step while staying on agent page',
      });
    },
  },
  {
    entry: 'agents-ai-step',
    promise: 'An AI step shows Name, instructions, outgoing ways, AI model, Apps, Files and Helpers.',
    async run() {
      const appName = await registerApp('testapp-full');
      const { withWordsOfWay } = require('@/frontend/components/Agents/steps/instructions') as typeof import('@/frontend/components/Agents/steps/instructions');
      const draft = makeFlow({
        id: nextId('agent'),
        name: 'Full AI Step Agent',
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
          {
            id: 's1',
            type: 'process',
            position: { x: 200, y: 0 },
            data: {
              label: 'Researcher',
              type: 'process',
              properties: { boundModel: 'played', promptTemplate: 'Look up facts.' },
            },
          },
          { id: 's2', type: 'process', position: { x: 450, y: -80 }, data: { label: 'Next A', type: 'process', properties: { boundModel: 'played', promptTemplate: 'A' } } },
          { id: 's3', type: 'process', position: { x: 450, y: 80 }, data: { label: 'Next B', type: 'process', properties: { boundModel: 'played', promptTemplate: 'B' } } },
          { id: 'file-1', type: 'resource', position: { x: 200, y: 180 }, data: { label: 'plan.md', type: 'resource', properties: { boundServer: appName, uri: 'memo://team/plan.md' } } },
          { id: 'finish', type: 'finish', position: { x: 700, y: 0 }, data: { label: 'Finish', type: 'finish', properties: {} } },
        ],
        edges: [
          { id: 'e-start', source: 'start', target: 's1', data: { edgeType: 'standard' } },
          { id: 'e-a', source: 's1', target: 's2', data: { edgeType: 'standard' } },
          { id: 'e-b', source: 's1', target: 's3', data: { edgeType: 'standard' } },
          { id: 'e-file', source: 's1', sourceHandle: 'process-right-resource', target: 'file-1', data: { edgeType: 'resource' } },
          { id: 'e-fa', source: 's2', target: 'finish', data: { edgeType: 'standard' } },
          { id: 'e-fb', source: 's3', target: 'finish', data: { edgeType: 'standard' } },
        ],
      });
      const agent = await saveAgent(withWordsOfWay(draft, 's1', 's2', 'When facts suffice'));

      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit&step=s1`);
      expect(await screen.findByRole('textbox', { name: 'Name of this step' })).toHaveValue('Researcher');
      expect(screen.getByRole('textbox', { name: 'What should it do?' })).toBeInTheDocument();
      expect(screen.getByRole('group', { name: 'When it goes this way' })).toBeInTheDocument();
      expect(screen.getByLabelText('AI model')).toBeInTheDocument();
      expect(screen.getByRole('group', { name: 'Apps' })).toBeInTheDocument();
      expect(screen.getByRole('group', { name: 'Files' })).toBeInTheDocument();
      expect(screen.getByRole('group', { name: 'Helpers' })).toBeInTheDocument();
    },
  },
  {
    entry: 'agents-ai-step',
    promise: 'Typing "/" or "@" lists saved answers, tools and files first, technical items closed.',
    async run() {
      const appName = await registerApp('testapp-refs');
      const agent = await saveAgent({
        name: 'Reference List Agent',
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
          { id: 's1', type: 'process', position: { x: 200, y: 0 }, data: { label: 'Collector', type: 'process', properties: { boundModel: 'played', promptTemplate: 'Collect.', captureVariable: 'collectedSummary' } } },
          { id: 's2', type: 'process', position: { x: 450, y: 0 }, data: { label: 'Writer', type: 'process', properties: { boundModel: 'played', promptTemplate: '' } } },
          { id: 'app-node', type: 'mcp', position: { x: 450, y: 180 }, data: { label: appName, type: 'mcp', properties: { boundServer: appName, enabledTools: ['read_alpha'] } } },
          { id: 'file-node', type: 'resource', position: { x: 450, y: 280 }, data: { label: 'plan.md', type: 'resource', properties: { boundServer: appName, uri: 'memo://team/plan.md' } } },
          { id: 'finish', type: 'finish', position: { x: 700, y: 0 }, data: { label: 'Finish', type: 'finish', properties: {} } },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 's1', data: { edgeType: 'standard' } },
          { id: 'e2', source: 's1', target: 's2', data: { edgeType: 'standard' } },
          { id: 'e-app', source: 's2', sourceHandle: 'process-right-mcp', target: 'app-node', data: { edgeType: 'mcp' } },
          { id: 'e-file', source: 's2', sourceHandle: 'process-right-resource', target: 'file-node', data: { edgeType: 'resource' } },
          { id: 'e3', source: 's2', target: 'finish', data: { edgeType: 'standard' } },
        ],
      });

      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit&step=s2`);
      await screen.findByRole('textbox', { name: 'What should it do?' });
      await writeInSlateEditor('/');

      const listbox = await screen.findByRole('listbox');
      await waitUntil(() => within(listbox).queryByText(/collectedSummary/) !== null, { waitingFor: 'reference hitlist opened on /' });
      expect(within(listbox).getByText(/read_alpha/)).toBeInTheDocument();
      expect(within(listbox).getAllByText(/plan\.md/).length).toBeGreaterThan(0);
      expect(within(listbox).getByText('Facts about the run, AIs, agents and chats')).toBeInTheDocument();
      expect(within(listbox).getByText('Only for special cases')).toBeInTheDocument();
    },
  },
  {
    entry: 'agents-ai-step',
    promise: 'Step instructions stay as written when steps come and go.',
    async run() {
      const agent = await saveAgent({ name: 'Exact Text Agent', prompt: 'Keep these exact words letter for letter.' });
      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit`);
      expect(await screen.findByRole('textbox', { name: 'What should it do?' })).toHaveTextContent('Keep these exact words letter for letter.');

      fireEvent.click(screen.getByRole('button', { name: 'Add a step' }));
      fireEvent.click(await screen.findByRole('menuitem', { name: /^AI/ }));

      fireEvent.click(await screen.findByRole('button', { name: 'More for AI' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Remove' }));

      await waitUntil(
        () => (screen.queryByRole('textbox', { name: 'What should it do?' })?.textContent ?? '').includes('Keep these exact words letter for letter.'),
        { waitingFor: 'original step instructions unchanged after adding and removing a step' },
      );
    },
  },
  {
    entry: 'agents-ai-step',
    promise: '"Connect another AI…" and "Add an app" work right in place on the step.',
    async run() {
      const appName = await registerApp('testapp-inplace');
      const agent = await saveAgent({ name: 'In Place Step Agent' });
      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit`);

      expect(await screen.findByLabelText('AI model')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Add an app' }));
      fireEvent.click(await screen.findByRole('menuitem', { name: new RegExp(appName) }));
      await waitUntil(() => within(screen.getByRole('group', { name: 'Apps' })).queryByRole('button', { name: new RegExp(`^${appName}`) }) !== null, {
        waitingFor: 'app added in place to step',
      });

      fireEvent.mouseDown(screen.getByLabelText('AI model'));
      fireEvent.click(await screen.findByRole('option', { name: 'Connect another AI…' }));
      expect(await screen.findByRole('dialog', { name: 'Add an AI' })).toBeInTheDocument();
      expect(window.location.search).toContain(`flow=${encodeURIComponent(agent.id)}`);
    },
  },
  {
    entry: 'agents-ai-step',
    promise: 'AI, app and helper menus offer search, sort naturally, and mark what fails now.',
    async run() {
      for (const n of [26, 5, 1, 2, 3, 4, 6, 7, 8]) {
        await registerApp(`calendar-${n}`, { disabled: n === 26, saveOnly: true });
        await saveAgent({ name: `helper-${n}` });
        await addModel(`ai-${n}`, `model-${n}`);
      }
      await (require('@/frontend/services/model') as typeof import('@/frontend/services/model')).modelService.loadModels();
      const agent = await saveAgent({ name: 'Sorted Pickers Agent' });
      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit`);

      fireEvent.click(await screen.findByRole('button', { name: 'Add an app' }));
      const appMenu = await screen.findByRole('menu');
      expect(await within(appMenu).findByRole('searchbox', { name: 'Search' })).toBeInTheDocument();
      const appItems = within(appMenu).getAllByRole('menuitem').map(el => el.textContent ?? '');
      expect(appItems.findIndex(t => t.includes('calendar-5'))).toBeLessThan(appItems.findIndex(t => t.includes('calendar-26')));
      expect(appItems.find(t => t.includes('calendar-26'))).toContain('is switched off');
      fireEvent.keyDown(appMenu, { key: 'Escape' });

      fireEvent.click(screen.getByRole('button', { name: 'Add a helper' }));
      const helperMenu = await screen.findByRole('menu', { name: 'Add a helper' });
      expect(await within(helperMenu).findByRole('searchbox', { name: 'Search' })).toBeInTheDocument();
      const helperItems = within(helperMenu).getAllByRole('menuitem').map(el => el.textContent ?? '');
      expect(helperItems.findIndex(t => t.includes('helper-5'))).toBeLessThan(helperItems.findIndex(t => t.includes('helper-26')));
      fireEvent.keyDown(helperMenu, { key: 'Escape' });

      const aiInput = screen.getByLabelText('AI model');
      act(() => { aiInput.focus(); });
      fireEvent.mouseDown(aiInput);
      const modelListbox = await screen.findByRole('listbox');
      const modelItems = within(modelListbox).getAllByRole('option').map(el => el.textContent ?? '');
      expect(modelItems.findIndex(t => t.includes('model-5'))).toBeLessThan(modelItems.findIndex(t => t.includes('model-26')));
      fireEvent.change(aiInput, { target: { value: 'model-26' } });
      expect(within(await screen.findByRole('listbox')).queryByRole('option', { name: /model-5/ })).not.toBeInTheDocument();
      expect(within(screen.getByRole('listbox')).getByRole('option', { name: /model-26/ })).toBeInTheDocument();
    },
  },
  {
    entry: 'agents-ai-step',
    promise: 'Below the AI model stands its fallback or waiting behavior with "Change this".',
    async run() {
      const agent = await saveAgent({ name: 'Fallback Hint Agent' });
      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit`);
      expect(await screen.findByText(/If it cannot answer/i)).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Change this' })).toHaveAttribute('href', expect.stringContaining('played'));
    },
  },
  {
    entry: 'agents-ai-step',
    promise: 'A new step is not red and reports missing values only after leaving.',
    async run() {
      const agent = await saveAgent({ name: 'Fresh Step Agent' });
      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit`);

      fireEvent.click(await screen.findByRole('button', { name: 'Add a step' }));
      fireEvent.click(await screen.findByRole('menuitem', { name: /^Ask me/ }));

      const questionField = await screen.findByRole('textbox', { name: 'Question for the person' });
      expect(questionField).toHaveAttribute('aria-invalid', 'false');
      expect(screen.queryByText('Write the question for the person.')).not.toBeInTheDocument();

      fireEvent.focus(questionField);
      fireEvent.blur(questionField);
      expect(await screen.findByText('Write the question for the person.')).toBeInTheDocument();
    },
  },
  {
    entry: 'agents-ai-step',
    promise: 'Lazy apps look normal, switched-off apps offer "Switch on", silent apps keep all tools.',
    async run() {
      const lazyApp = await registerApp('testapp-lazy');
      const offApp = await registerApp('testapp-off', { disabled: true });
      const silentApp = await registerApp('testapp-silent', { broken: true });
      const agent = await saveAgent({ name: 'App States Agent' });

      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit`);
      fireEvent.click(await screen.findByRole('button', { name: 'Add an app' }));
      const lazyItem = await screen.findByRole('menuitem', { name: new RegExp(`^${lazyApp}`) });
      expect(lazyItem).not.toHaveTextContent('is switched off');
      fireEvent.click(screen.getByRole('menuitem', { name: new RegExp(`^${silentApp}`) }));

      await waitUntil(async () => {
        const saved = await backendFlows().getFlow(agent.id);
        const mcpNode = saved?.nodes.find(n => n.data.properties?.boundServer === silentApp);
        return mcpNode !== undefined && mcpNode.data.properties?.enabledTools === undefined;
      }, { waitingFor: 'silent app added with all tools allowed (enabledTools undefined)' });

      fireEvent.click(screen.getByRole('button', { name: 'Add an app' }));
      fireEvent.click(await screen.findByRole('menuitem', { name: new RegExp(`^${offApp}`) }));
      const appsGroup = screen.getByRole('group', { name: 'Apps' });
      fireEvent.click(await within(appsGroup).findByRole('button', { name: new RegExp(`^${offApp}`) }));
      expect(await screen.findByText('This app is switched off.')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Switch on' })).toBeInTheDocument();
    },
  },
  {
    entry: 'agents-ai-step',
    promise: 'An app on a step with no allowed tools says "no tool is allowed".',
    async run() {
      const appName = await registerApp('testapp-notools');
      const agent = await saveAgent({
        name: 'Zero Tools Agent',
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
          { id: 's1', type: 'process', position: { x: 200, y: 0 }, data: { label: 'Worker', type: 'process', properties: { boundModel: 'played', promptTemplate: 'Work.' } } },
          { id: 'mcp-1', type: 'mcp', position: { x: 200, y: 180 }, data: { label: appName, type: 'mcp', properties: { boundServer: appName, enabledTools: [] } } },
          { id: 'finish', type: 'finish', position: { x: 450, y: 0 }, data: { label: 'Finish', type: 'finish', properties: {} } },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 's1', data: { edgeType: 'standard' } },
          { id: 'e-mcp', source: 's1', sourceHandle: 'process-right-mcp', target: 'mcp-1', data: { edgeType: 'mcp' } },
          { id: 'e2', source: 's1', target: 'finish', data: { edgeType: 'standard' } },
        ],
      });

      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit&step=s1`);
      const appsGroup = await screen.findByRole('group', { name: 'Apps' });
      expect(appsGroup).toHaveTextContent('no tool is allowed');
    },
  },
  {
    entry: 'agents-app-tools',
    promise: 'Step apps group tools into "Only look", "Can change something" and "Can delete or overwrite".',
    async run() {
      const appName = await registerApp('testapp-groups');
      const agent = await saveAgent({
        name: 'Tool Groups Agent',
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
          { id: 's1', type: 'process', position: { x: 200, y: 0 }, data: { label: 'Worker', type: 'process', properties: { boundModel: 'played', promptTemplate: 'Work.' } } },
          { id: 'mcp-1', type: 'mcp', position: { x: 200, y: 180 }, data: { label: appName, type: 'mcp', properties: { boundServer: appName } } },
          { id: 'finish', type: 'finish', position: { x: 450, y: 0 }, data: { label: 'Finish', type: 'finish', properties: {} } },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 's1', data: { edgeType: 'standard' } },
          { id: 'e-mcp', source: 's1', sourceHandle: 'process-right-mcp', target: 'mcp-1', data: { edgeType: 'mcp' } },
          { id: 'e2', source: 's1', target: 'finish', data: { edgeType: 'standard' } },
        ],
      });

      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit&step=mcp-1`);
      const toolsGroup = await screen.findByRole('group', { name: 'Tools it may use' });
      expect(within(toolsGroup).getByRole('group', { name: 'Only look' })).toBeInTheDocument();
      expect(within(toolsGroup).getByRole('group', { name: 'Can change something' })).toBeInTheDocument();
      expect(within(toolsGroup).getByRole('group', { name: 'Can delete or overwrite' })).toBeInTheDocument();
    },
  },
  {
    entry: 'agents-app-tools',
    promise: 'Step apps offer "Allow all", "Allow none", "Search tools", fixed values and longest wait.',
    async run() {
      const appName = await registerApp('testapp-controls');
      const agent = await saveAgent({
        name: 'Tool Controls Agent',
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
          { id: 's1', type: 'process', position: { x: 200, y: 0 }, data: { label: 'Worker', type: 'process', properties: { boundModel: 'played', promptTemplate: 'Work.' } } },
          { id: 'mcp-1', type: 'mcp', position: { x: 200, y: 180 }, data: { label: appName, type: 'mcp', properties: { boundServer: appName } } },
          { id: 'finish', type: 'finish', position: { x: 450, y: 0 }, data: { label: 'Finish', type: 'finish', properties: {} } },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 's1', data: { edgeType: 'standard' } },
          { id: 'e-mcp', source: 's1', sourceHandle: 'process-right-mcp', target: 'mcp-1', data: { edgeType: 'mcp' } },
          { id: 'e2', source: 's1', target: 'finish', data: { edgeType: 'standard' } },
        ],
      });

      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit&step=mcp-1`);
      const toolsGroup = await screen.findByRole('group', { name: 'Tools it may use' });
      expect(within(toolsGroup).getByRole('searchbox', { name: 'Search tools' })).toBeInTheDocument();

      fireEvent.click(within(toolsGroup).getByRole('button', { name: 'Allow none' }));
      expect(await within(toolsGroup).findByRole('button', { name: 'Allow all' })).toBeInTheDocument();
      fireEvent.click(within(toolsGroup).getByRole('button', { name: 'Allow all' }));

      fireEvent.click(screen.getByRole('button', { name: 'More options for this step' }));
      expect(await screen.findByLabelText('Longest wait for a tool (seconds)')).toBeInTheDocument();
      expect(screen.getByText('Fixed values')).toBeInTheDocument();
    },
  },
  {
    entry: 'agents-step-options',
    promise: '"More options for this step" shows its groups, and the one for memory only in an agent with memory.',
    async run() {
      const agent = await saveAgent({ name: 'Options Groups Agent' });
      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit`);
      fireEvent.click(await screen.findByRole('button', { name: 'More options for this step' }));

      for (const heading of [
        'What it gets and passes on',
        'Thinking and limits',
        'How it uses tools',
        'Instructions it gets as well',
        'Keep the answer',
      ]) {
        expect(await screen.findByText(heading)).toBeInTheDocument();
      }
      expect(screen.queryByText('For an agent with memory')).not.toBeInTheDocument();
    },
  },
  {
    entry: 'agents-step-options',
    promise: '"How hard it thinks", "Priority" and "Creativity" appear when supported or set, cleared on switch.',
    async run() {
      const geminiModel: Model = {
        ...baseModel,
        id: 'gemini-thinker',
        name: 'gemini-3-pro',
        displayName: 'Gemini Thinker',
        provider: 'gemini',
        adapter: 'gemini',
      };
      const gptPriority: Model = {
        ...baseModel,
        id: 'gpt-fast',
        name: 'gpt-5',
        displayName: 'GPT Fast',
        provider: 'openai',
        adapter: 'openai',
      };
      await fetch('/api/model', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(geminiModel) });
      await fetch('/api/model', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(gptPriority) });
      await (require('@/frontend/services/model') as typeof import('@/frontend/services/model')).modelService.loadModels();

      const agent = await saveAgent({
        name: 'Thinking Controls Agent',
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
          {
            id: 's1',
            type: 'process',
            position: { x: 200, y: 0 },
            data: {
              label: 'Thinker',
              type: 'process',
              properties: {
                boundModel: 'gemini-thinker',
                promptTemplate: 'Think.',
                thinkingLevel: 'high',
                serviceTier: 'priority',
                temperature: 0.4,
              },
            },
          },
          { id: 'finish', type: 'finish', position: { x: 450, y: 0 }, data: { label: 'Finish', type: 'finish', properties: {} } },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 's1', data: { edgeType: 'standard' } },
          { id: 'e2', source: 's1', target: 'finish', data: { edgeType: 'standard' } },
        ],
      });

      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit`);
      fireEvent.click(await screen.findByRole('button', { name: 'More options for this step' }));

      expect(await screen.findByLabelText('How hard it thinks')).toBeInTheDocument();
      expect(screen.getByLabelText('Priority')).toBeInTheDocument();
      expect(screen.getByLabelText('Creativity')).toBeInTheDocument();

      fireEvent.mouseDown(screen.getByLabelText('AI model'));
      fireEvent.click(await screen.findByRole('option', { name: 'Played AI' }));

      await waitUntil(() => screen.queryByLabelText('How hard it thinks') === null && screen.queryByLabelText('Priority') === null, {
        waitingFor: 'unsupported controls cleared when switching AI',
      });
    },
  },
  {
    entry: 'agents-tool-loading',
    promise: '"May ask you" starts on, "How tools are described" short, and "Scripts" when helpful.',
    async run() {
      const agent = await saveAgent({ name: 'Tool Loading Defaults' });
      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit`);
      fireEvent.click(await screen.findByRole('button', { name: 'More options for this step' }));

      const mayAsk = await screen.findByRole('switch', { name: 'May ask you' });
      expect(mayAsk).toBeChecked();
      expect(screen.getByLabelText('How tools are described')).toHaveTextContent('Short when there are many');
      expect(screen.getByLabelText('Scripts')).toHaveTextContent('When it helps');
    },
  },
  {
    entry: 'agents-tool-loading',
    promise: 'With "May ask you" on, the AI can show a decision card in chat.',
    async run() {
      const agent = await saveAgent({ name: 'Question Card Agent', prompt: 'ASK_CARD_PROMPT' });
      const chatId = nextId('q-card-chat');

      flujo.ai.thinks = true;
      void sendChat(agent, 'Help me pick', chatId);
      await flujo.ai.goOn('ASK_CARD_PROMPT', [
        { name: 'question', args: { questions: [{ prompt: 'Which deployment slot?', options: ['Staging', 'Production'] }] } },
      ]);

      await mountChatPage(`/chat?conversation=${encodeURIComponent(chatId)}`);
      expect(await screen.findByText('Which deployment slot?')).toBeInTheDocument();
      expect(screen.getByRole('radio', { name: 'Staging' })).toBeInTheDocument();
      expect(screen.getByRole('radio', { name: 'Production' })).toBeInTheDocument();

      const { listAllPendingQuestions, resolvePendingQuestion } = flujo.part<typeof import('@/backend/services/questionRegistry')>(
        'backend/services/questionRegistry',
      );
      const pending = listAllPendingQuestions().find(q => q.conversationId === chatId);
      if (pending) resolvePendingQuestion(chatId, pending.questionId, [['Staging']]);
      flujo.ai.finishAll();
    },
  },
  {
    entry: 'agents-tool-result-limit',
    promise: '"Large results of tools" offers Settings, model fit, own kilobyte size and always full.',
    async run() {
      const agent = await saveAgent({ name: 'Result Size UI Agent' });
      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit`);
      fireEvent.click(await screen.findByRole('button', { name: 'More options for this step' }));

      const field = await screen.findByLabelText('Large results of tools');
      expect(field).toHaveTextContent('As in Settings');
      fireEvent.mouseDown(field);
      for (const option of ['As in Settings', 'What fits the AI model', 'Up to a size of your own', 'Always in full']) {
        expect(await screen.findByRole('option', { name: option })).toBeInTheDocument();
      }
      fireEvent.click(screen.getByRole('option', { name: 'Up to a size of your own' }));
      expect(await screen.findByLabelText('Size in kilobytes')).toBeInTheDocument();
    },
  },
  {
    entry: 'agents-tool-result-limit',
    promise: 'Choosing "Always in full" or a custom kilobyte limit governs tool results in runs.',
    async run() {
      const appName = await registerApp('testapp-big');
      const names = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>('backend/execution/flow/handlers/toolNamespace');
      const bigTool = names.encodeToolName(appName, 'read_big');

      const capped = await saveAgent({
        name: 'Capped Result Agent',
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
          {
            id: 's1',
            type: 'process',
            position: { x: 200, y: 0 },
            data: {
              label: 'Reader',
              type: 'process',
              properties: {
                boundModel: 'played',
                promptTemplate: 'READ_BIG_PROMPT',
                toolResultLimit: { mode: 'custom', maxBytes: 4 * 1024 },
              },
            },
          },
          { id: 'mcp-1', type: 'mcp', position: { x: 200, y: 180 }, data: { label: appName, type: 'mcp', properties: { boundServer: appName } } },
          { id: 'finish', type: 'finish', position: { x: 450, y: 0 }, data: { label: 'Finish', type: 'finish', properties: {} } },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 's1', data: { edgeType: 'standard' } },
          { id: 'e-mcp', source: 's1', sourceHandle: 'process-right-mcp', target: 'mcp-1', data: { edgeType: 'mcp' } },
          { id: 'e2', source: 's1', target: 'finish', data: { edgeType: 'standard' } },
        ],
      });

      flujo.ai.thinks = true;
      void sendChat(capped, 'Read log');
      await flujo.ai.goOn('READ_BIG_PROMPT', [{ name: bigTool, args: {} }]);
      await waitUntil(() => flujo.ai.isThinkingAbout('flujo://run/'), { waitingFor: '4 KB custom cap spilled 30 KB result to flujo://run/' });
      await flujo.ai.goOn('flujo://run/', 'Spilled ok.');
      flujo.ai.thinks = false;
      await flujo.rest();

      await flowSvc().saveChanges(capped, {
        ...capped,
        nodes: capped.nodes.map(n => n.id === 's1'
          ? { ...n, data: { ...n.data, properties: { ...n.data.properties, toolResultLimit: { mode: 'off' } } } }
          : n),
      });

      flujo.ai.told.length = 0;
      flujo.ai.thinks = true;
      void sendChat(capped, 'Read full log');
      await flujo.ai.goOn('READ_BIG_PROMPT', [{ name: bigTool, args: {} }]);
      await waitUntil(() => flujo.ai.isThinkingAbout('BIG_CHUNK_BIG_CHUNK_'), { waitingFor: 'Always in full passed whole 30 KB result inline' });
      expect(flujo.ai.told.at(-1)).not.toMatch(/flujo:\/\/run\/[a-z0-9]/i);
      await flujo.ai.goOn('BIG_CHUNK_', 'Full ok.');
      flujo.ai.thinks = false;
    },
  },
  {
    entry: 'agents-system-prompt',
    promise: '"The ones of FLUJO" starts with every part switched on and previews full instructions.',
    async run() {
      const agent = await saveAgent({
        name: 'System Prompt Agent',
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
          { id: 'step-1', type: 'process', position: { x: 200, y: 0 }, data: { label: 'Answer', type: 'process', properties: { boundModel: 'played', promptTemplate: 'STEP_SPECIFIC_LINE' } } },
          { id: 'mcp-flujo', type: 'mcp', position: { x: 200, y: 180 }, data: { label: 'FLUJO', type: 'mcp', properties: { boundServer: 'flujo', enabledTools: ['discover_capabilities'] } } },
          { id: 'finish', type: 'finish', position: { x: 450, y: 0 }, data: { label: 'Finish', type: 'finish', properties: {} } },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 'step-1', data: { edgeType: 'standard' } },
          { id: 'e-mcp', source: 'step-1', sourceHandle: 'process-right-mcp', target: 'mcp-flujo', data: { edgeType: 'mcp' } },
          { id: 'e2', source: 'step-1', target: 'finish', data: { edgeType: 'standard' } },
        ],
      });
      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit`);
      fireEvent.click(await screen.findByRole('button', { name: 'More options for this step' }));

      const masterSwitch = await screen.findByRole('switch', { name: 'The ones of FLUJO' });
      expect(masterSwitch).toBeChecked();
      for (const partLabel of [
        'How to work in FLUJO',
        'Where it stands among the steps',
        'How to give work to helpers',
        'How to ask people',
        'The tools of FLUJO',
        'How to read large results',
      ]) {
        expect(screen.getByRole('checkbox', { name: partLabel })).toBeChecked();
      }

      fireEvent.click(screen.getByRole('button', { name: 'See everything it is told' }));
      expect(await screen.findByText(/# GENERAL INFORMATION:/)).toBeInTheDocument();
      expect(screen.getByText(/## FLUJO tools/)).toBeInTheDocument();

      fireEvent.click(screen.getByRole('checkbox', { name: 'The tools of FLUJO' }));
      await waitUntil(() => screen.queryByText(/## FLUJO tools/) === null, {
        waitingFor: 'toggling off The tools of FLUJO removes it from preview',
      });
    },
  },
  {
    entry: 'agents-human-step',
    promise: '"Ask me" offers "Approve", "Fill in" and "Review and edit", and stops until answered.',
    async run() {
      const agent = await saveAgent({
        name: 'Human Modes Agent',
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
          { id: 'ask', type: 'human', position: { x: 200, y: 0 }, data: { label: 'Ask Person', type: 'human', properties: { mode: 'approval', prompt: 'May I publish?' } } },
          { id: 'after', type: 'process', position: { x: 450, y: 0 }, data: { label: 'Publish', type: 'process', properties: { boundModel: 'played', promptTemplate: 'AFTER_HUMAN_PROMPT' } } },
          { id: 'finish', type: 'finish', position: { x: 700, y: 0 }, data: { label: 'Finish', type: 'finish', properties: {} } },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 'ask', data: { edgeType: 'standard' } },
          { id: 'e2', source: 'ask', target: 'after', data: { edgeType: 'standard' } },
          { id: 'e3', source: 'after', target: 'finish', data: { edgeType: 'standard' } },
        ],
      });

      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit&step=ask`);
      const modes = within(await screen.findByRole('radiogroup', { name: 'What should the person do?' }));
      for (const mode of [/^Fill in/, /^Review and edit/]) expect(modes.getByRole('radio', { name: mode })).toBeInTheDocument();
      expect(modes.getByRole('radio', { name: /^Approve/ })).toBeChecked();

      flujo.ai.told.length = 0;
      const chatId = nextId('human-pause');
      await sendChat(agent, 'Go ahead', chatId);
      await waitUntil(async () => ((await flujo.api().openChat(chatId, { limit: 20 }).catch(() => null))?.matters.length ?? 0) === 1, {
        waitingFor: 'run paused waiting for person',
      });
      expect(flujo.ai.told.some(t => t.includes('AFTER_HUMAN_PROMPT'))).toBe(false);
      await flujo.rest();
    },
  },
  {
    entry: 'agents-human-step',
    promise: 'With a time under "Wait up to", the step offers what happens without an answer.',
    async run() {
      const agent = await saveAgent({
        name: 'Human Timeout Agent',
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
          { id: 'ask', type: 'human', position: { x: 200, y: 0 }, data: { label: 'Timed Gate', type: 'human', properties: { mode: 'approval', prompt: 'Approve soon?' } } },
          { id: 'finish', type: 'finish', position: { x: 450, y: 0 }, data: { label: 'Finish', type: 'finish', properties: {} } },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 'ask', data: { edgeType: 'standard' } },
          { id: 'e2', source: 'ask', target: 'finish', data: { edgeType: 'standard' } },
        ],
      });

      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit&step=ask`);
      expect(await screen.findByLabelText('After a no')).toBeInTheDocument();
      expect(screen.queryByLabelText('Without an answer in time')).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'More options for this step' }));
      const waitInput = await screen.findByLabelText('Wait up to');
      fireEvent.change(waitInput, { target: { value: '2' } });
      fireEvent.blur(waitInput);

      expect(await screen.findByLabelText('Without an answer in time')).toBeInTheDocument();
    },
  },
  {
    entry: 'agents-human-step',
    promise: '"After a no" stops, goes on or goes back, keeping its line apart from yes.',
    async run() {
      const agent = await saveAgent({
        name: 'After No Choices Agent',
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
          { id: 'draft', type: 'process', position: { x: 200, y: 0 }, data: { label: 'Draft', type: 'process', properties: { boundModel: 'played', promptTemplate: 'Draft.' } } },
          { id: 'ask', type: 'human', position: { x: 450, y: 0 }, data: { label: 'Review', type: 'human', properties: { mode: 'approval', prompt: 'Ok?' } } },
          { id: 'send', type: 'process', position: { x: 700, y: 0 }, data: { label: 'Send', type: 'process', properties: { boundModel: 'played', promptTemplate: 'Send.' } } },
          { id: 'finish', type: 'finish', position: { x: 950, y: 0 }, data: { label: 'Finish', type: 'finish', properties: {} } },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 'draft', data: { edgeType: 'standard' } },
          { id: 'e2', source: 'draft', target: 'ask', data: { edgeType: 'standard' } },
          { id: 'e3', source: 'ask', target: 'send', data: { edgeType: 'standard' } },
          { id: 'e4', source: 'send', target: 'finish', data: { edgeType: 'standard' } },
        ],
      });

      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit&step=ask`);
      const afterNo = await screen.findByLabelText('After a no');
      fireEvent.mouseDown(afterNo);
      expect(await screen.findByRole('option', { name: 'Stop with a message' })).toBeInTheDocument();
      expect(screen.getByRole('option', { name: 'Go on anyway' })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('option', { name: 'Go back to Draft' }));

      await waitUntil(async () => {
        const saved = await backendFlows().getFlow(agent.id);
        const yesEdge = saved?.edges.find(e => e.source === 'ask' && e.target === 'send');
        const noEdge = saved?.edges.find(e => e.source === 'ask' && e.target === 'draft' && (e.data as { humanOutcome?: string })?.humanOutcome === 'rejected');
        return Boolean(yesEdge && noEdge);
      }, { waitingFor: 'no route added without changing yes route' });
    },
  },
  {
    entry: 'agents-human-step',
    promise: 'On the list and map, "After a yes", "After a no" and timeout ways appear.',
    async run() {
      const agent = await saveAgent({
        name: 'Three Ways Human Agent',
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
          { id: 'draft', type: 'process', position: { x: 200, y: 0 }, data: { label: 'Draft', type: 'process', properties: { boundModel: 'played', promptTemplate: 'Draft.' } } },
          { id: 'ask', type: 'human', position: { x: 450, y: 0 }, data: { label: 'Check', type: 'human', properties: { mode: 'approval', prompt: 'Ok?', timeoutMinutes: 60 } } },
          { id: 'send', type: 'process', position: { x: 700, y: -80 }, data: { label: 'Send', type: 'process', properties: { boundModel: 'played', promptTemplate: 'Send.' } } },
          { id: 'escalate', type: 'process', position: { x: 700, y: 80 }, data: { label: 'Escalate', type: 'process', properties: { boundModel: 'played', promptTemplate: 'Escalate.' } } },
          { id: 'finish', type: 'finish', position: { x: 950, y: 0 }, data: { label: 'Finish', type: 'finish', properties: {} } },
        ],
        edges: [
          { id: 'e1', source: 'start', sourceHandle: 'start-bottom', target: 'draft', targetHandle: 'process-top', data: { edgeType: 'standard' } },
          { id: 'e2', source: 'draft', sourceHandle: 'process-bottom', target: 'ask', targetHandle: 'human-top', data: { edgeType: 'standard' } },
          { id: 'e-yes', source: 'ask', sourceHandle: 'human-bottom', target: 'send', targetHandle: 'process-top', data: { edgeType: 'standard', humanOutcome: 'accepted' } },
          { id: 'e-no', source: 'ask', sourceHandle: 'human-no', target: 'draft', targetHandle: 'process-top', data: { edgeType: 'standard', humanOutcome: 'rejected' } },
          { id: 'e-to', source: 'ask', sourceHandle: 'human-timeout', target: 'escalate', targetHandle: 'process-top', data: { edgeType: 'standard', humanOutcome: 'timed_out' } },
          { id: 'e-f1', source: 'send', sourceHandle: 'process-bottom', target: 'finish', targetHandle: 'finish-top', data: { edgeType: 'standard' } },
          { id: 'e-f2', source: 'escalate', sourceHandle: 'process-bottom', target: 'finish', targetHandle: 'finish-top', data: { edgeType: 'standard' } },
        ],
      });

      const listView = await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit`);
      expect(await screen.findByRole('group', { name: 'After a yes' })).toBeInTheDocument();
      expect(screen.getByRole('group', { name: 'After a no' })).toBeInTheDocument();
      expect(screen.getByRole('group', { name: 'Without an answer in time' })).toBeInTheDocument();
      listView.unmount();

      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit&view=map`);
      expect((await screen.findAllByText('After a yes')).length).toBeGreaterThan(0);
      expect(screen.getAllByText('After a no').length).toBeGreaterThan(0);
      expect(screen.getAllByText('Without an answer in time').length).toBeGreaterThan(0);
    },
  },
  {
    entry: 'agents-human-step',
    promise: 'An earlier step with one line for both explains what happens and offers repair.',
    async run() {
      const legacy = await saveAgent({
        name: 'Legacy Bidirectional Human',
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
          { id: 'draft', type: 'process', position: { x: 200, y: 0 }, data: { label: 'Draft', type: 'process', properties: { boundModel: 'played', promptTemplate: 'Draft.' } } },
          { id: 'ask', type: 'human', position: { x: 450, y: 0 }, data: { label: 'Gate', type: 'human', properties: { mode: 'approval', prompt: 'Approve?' } } },
          { id: 'finish', type: 'finish', position: { x: 700, y: 0 }, data: { label: 'Finish', type: 'finish', properties: {} } },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 'draft', data: { edgeType: 'standard' } },
          { id: 'e-both', source: 'draft', target: 'ask', data: { bidirectional: true } },
          { id: 'e3', source: 'ask', target: 'finish', data: { edgeType: 'standard' } },
        ],
      });

      await mountAgentsPage(`/flows?flow=${encodeURIComponent(legacy.id)}&mode=edit&step=ask`);
      expect(await screen.findByText(/The line between Draft and this step leads both ways/i)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Repair: a yes goes on, a no goes back' }));

      await waitUntil(async () => {
        const saved = await backendFlows().getFlow(legacy.id);
        return saved?.edges.some(e => e.source === 'ask' && e.target === 'draft' && (e.data as { humanOutcome?: string })?.humanOutcome === 'rejected') === true;
      }, { waitingFor: 'separate yes/no lines saved after repair' });
    },
  },
  {
    entry: 'agents-human-step',
    promise: 'In chat, the card shows the question; "Reject" asks "What should be different?" and retries.',
    async run() {
      const agent = await saveAgent({
        name: 'Reject Loop Agent',
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
          { id: 'draft', type: 'process', position: { x: 200, y: 0 }, data: { label: 'Writer', type: 'process', properties: { boundModel: 'played', promptTemplate: 'DRAFT_LOOP_MARKER' } } },
          { id: 'ask', type: 'human', position: { x: 450, y: 0 }, data: { label: 'Approve Draft', type: 'human', properties: { mode: 'approval', prompt: 'Is this draft ready to send?' } } },
          { id: 'finish', type: 'finish', position: { x: 700, y: 0 }, data: { label: 'Finish', type: 'finish', properties: {} } },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 'draft', data: { edgeType: 'standard' } },
          { id: 'e2', source: 'draft', target: 'ask', data: { edgeType: 'standard' } },
          { id: 'e-yes', source: 'ask', sourceHandle: 'human-yes', target: 'finish', data: { edgeType: 'standard', humanOutcome: 'accepted' } },
          { id: 'e-no', source: 'ask', sourceHandle: 'human-no', target: 'draft', data: { edgeType: 'standard', humanOutcome: 'rejected' } },
        ],
      });

      flujo.ai.thinks = true;
      const chatId = nextId('reject-chat');
      void sendChat(agent, 'Draft release email', chatId);
      await flujo.ai.goOn('DRAFT_LOOP_MARKER', [{ name: 'handoff_to_ask', args: {} }]);

      await mountChatPage(`/chat?conversation=${encodeURIComponent(chatId)}`);
      expect(await screen.findByText('Is this draft ready to send?')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
      const feedbackBox = await screen.findByRole('textbox', { name: 'What should be different?' });
      fireEvent.change(feedbackBox, { target: { value: 'Make the tone warmer.' } });
      fireEvent.click(screen.getByRole('button', { name: 'Reject' }));

      await waitUntil(() => flujo.ai.isThinkingAbout('Make the tone warmer.'), {
        waitingFor: 'previous AI step invoked again with rejection feedback',
      });
      flujo.ai.finishAll();
    },
  },
  {
    entry: 'agents-map',
    promise: '"Map" shows step boxes with "Add a step", "Tidy up", "Larger", "Smaller" and "Show everything".',
    async run() {
      const agent = await saveAgent({ name: 'Canvas Controls Agent' });
      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit&view=map`);

      expect(await screen.findByRole('button', { name: 'Add a step' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Tidy up' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Larger' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Smaller' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Show everything' })).toBeInTheDocument();
      expect(document.querySelectorAll('.react-flow__node').length).toBeGreaterThanOrEqual(2);
    },
  },
  {
    entry: 'agents-map',
    promise: 'Connection dots on map boxes explain what they are for.',
    async run() {
      const agent = await saveAgent({ name: 'Dot Labels Agent' });
      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit&view=map`);
      await screen.findByRole('button', { name: 'Tidy up' });

      expect(document.querySelector('[title="The step before leads here"], [aria-label="The step before leads here"]')).not.toBeNull();
      expect(document.querySelector('[title="Draw a line to the next step"], [aria-label="Draw a line to the next step"]')).not.toBeNull();
    },
  },
  {
    entry: 'agents-map',
    promise: 'Drawing a second line between two steps with a person asks which answer.',
    async run() {
      const agent = await saveAgent({
        name: 'Second Line Agent',
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
          { id: 'draft', type: 'process', position: { x: 200, y: 0 }, data: { label: 'Draft', type: 'process', properties: { boundModel: 'played', promptTemplate: 'Draft.' } } },
          { id: 'ask', type: 'human', position: { x: 450, y: 0 }, data: { label: 'Ask', type: 'human', properties: { mode: 'approval', prompt: 'Ok?', timeoutMinutes: 30 } } },
          { id: 'finish', type: 'finish', position: { x: 700, y: 0 }, data: { label: 'Finish', type: 'finish', properties: {} } },
        ],
        edges: [
          { id: 'e1', source: 'start', sourceHandle: 'start-bottom', target: 'draft', targetHandle: 'process-top', data: { edgeType: 'standard' } },
          { id: 'e2', source: 'draft', sourceHandle: 'process-bottom', target: 'ask', targetHandle: 'human-top', data: { edgeType: 'standard' } },
          { id: 'e3', source: 'ask', sourceHandle: 'human-bottom', target: 'finish', targetHandle: 'finish-top', data: { edgeType: 'standard', humanOutcome: 'accepted' } },
        ],
      });

      const { connectSteps, lineOfPerson } = require('@/frontend/components/Agents/map/mapEdits') as typeof import('@/frontend/components/Agents/map/mapEdits');
      const secondLine = { source: 'draft', sourceHandle: 'process-bottom', target: 'ask', targetHandle: 'human-top' };
      expect(lineOfPerson(agent, secondLine, true)).toEqual({
        person: 'ask',
        to: 'draft',
        answer: undefined,
      });
      expect(connectSteps(agent, secondLine, true)).toBe(agent);

      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit&view=map`);
      await screen.findByRole('button', { name: 'Tidy up' });
      await waitUntil(() => document.querySelector('.react-flow__edge') !== null, {
        waitingFor: 'rendered edge on MapView',
      });
      const edges = Array.from(document.querySelectorAll('.react-flow__edge'));
      const draftToAskEdge = edges.find(el => el.getAttribute('aria-label')?.includes('Ask')) ?? edges[1] ?? edges[0];
      fireEvent.contextMenu(draftToAskEdge, { clientX: 100, clientY: 100 });
      expect(await screen.findByRole('menuitem', { name: 'Go back here after a no' })).toBeInTheDocument();

      const MapMenu = (require('@/frontend/components/Agents/map/MapMenu') as typeof import('@/frontend/components/Agents/map/MapMenu')).default;
      const { HUMAN_ROUTES } = require('@/utils/shared/humanStep') as typeof import('@/utils/shared/humanStep');
      const { setAfterAnswer } = require('@/frontend/components/Agents/steps/wayEdits') as typeof import('@/frontend/components/Agents/steps/wayEdits');
      const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
      let chosenFlow = agent;
      render(
        h(
          I18nProvider,
          null,
          h(MapMenu, {
            at: { x: 120, y: 120 },
            label: 'Which answer is this line for?',
            isQuestion: true,
            items: HUMAN_ROUTES.map(answer => ({
              key: answer,
              label: answer === 'accepted' ? 'After a yes' : answer === 'rejected' ? 'After a no' : 'Without an answer in time',
              onSelect: () => { chosenFlow = setAfterAnswer(agent, 'ask', answer, { step: 'draft' }); },
            })),
            onClose: () => undefined,
          }),
        ),
      );
      expect(await screen.findByText('Which answer is this line for?')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('menuitem', { name: 'After a no' }));
      expect(chosenFlow.edges.some(e => e.source === 'ask' && e.target === 'draft' && (e.data as { humanOutcome?: string })?.humanOutcome === 'rejected')).toBe(true);
    },
  },
  {
    entry: 'agents-map',
    promise: 'Choosing a box on the map opens the same step settings as the list.',
    async run() {
      const agent = await saveAgent({ name: 'Map Box Settings Agent', prompt: 'Map step prompt.' });
      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit&view=map`);
      await screen.findByRole('button', { name: 'Tidy up' });

      const stepBox = Array.from(document.querySelectorAll<HTMLElement>('.react-flow__node')).find(el => el.textContent?.includes('Answer'))!;
      fireEvent.click(stepBox);

      expect(await screen.findByRole('textbox', { name: 'Name of this step' })).toHaveValue('Answer');
      expect(screen.getByRole('textbox', { name: 'What should it do?' })).toHaveTextContent('Map step prompt.');
    },
  },
  {
    entry: 'agents-versions',
    promise: '"Versions" begins with "In use now" and lists every change, when and by whom.',
    async run() {
      const agent = await saveAgent({
        name: 'Versioned Agent',
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
          { id: 'look', type: 'process', position: { x: 200, y: 0 }, data: { label: 'Look', type: 'process', properties: { boundModel: 'played', promptTemplate: 'Initial look.' } } },
          { id: 'finish', type: 'finish', position: { x: 450, y: 0 }, data: { label: 'Finish', type: 'finish', properties: {} } },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 'look', data: { edgeType: 'standard' } },
          { id: 'e2', source: 'look', target: 'finish', data: { edgeType: 'standard' } },
        ],
      });

      await sendChat(agent, 'Trigger use so version is kept');
      await flujo.rest();

      const current = (await backendFlows().getFlow(agent.id))!;
      await flowSvc().saveChanges(current, {
        ...current,
        nodes: current.nodes.map(n => n.id === 'look'
          ? { ...n, data: { ...n.data, properties: { ...n.data.properties, promptTemplate: 'Refined look.' } } }
          : n),
      });

      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit&tab=versions`);
      expect(await screen.findByText(/In use now/)).toBeInTheDocument();
      expect(screen.getByText(/Changed: Instructions in “Look”/)).toBeInTheDocument();
    },
  },
  {
    entry: 'agents-versions',
    promise: '"Compare" shows any two versions with the changed words marked.',
    async run() {
      const agent = await saveAgent({ name: 'Compare Agent', prompt: 'Alpha original words.' });
      await sendChat(agent, 'Run v1');
      await flujo.rest();

      const v1 = (await backendFlows().getFlow(agent.id))!;
      await flowSvc().saveChanges(v1, {
        ...v1,
        nodes: v1.nodes.map(n => n.id === 'step-1'
          ? { ...n, data: { ...n.data, properties: { ...n.data.properties, promptTemplate: 'Beta replacement words.' } } }
          : n),
      });

      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit&tab=versions`);
      fireEvent.click(await screen.findByRole('button', { name: 'Compare' }));

      const sheet = await screen.findByRole('dialog', { name: 'Compare versions' });
      expect(await within(sheet).findByLabelText('This version')).toBeInTheDocument();
      expect(within(sheet).getByLabelText('Compared with')).toBeInTheDocument();
      await waitUntil(() => within(sheet).queryByText(/Alpha/) !== null && within(sheet).queryByText(/Beta/) !== null, {
        waitingFor: 'diff words shown in Compare versions',
      });
      const marked = (tag: 'del' | 'ins') => Array.from(sheet.querySelectorAll(tag), word => word.textContent).join(' ');
      expect(marked('del')).toContain('Alpha');
      expect(marked('ins')).toContain('Beta');
      expect(marked('del') + marked('ins')).not.toContain('words');
    },
  },
  {
    entry: 'agents-versions',
    promise: '"Use this version" restores an older version, and "Undo" returns.',
    async run() {
      const agent = await saveAgent({ name: 'Restore Version Agent', prompt: 'First generation prompt.' });
      await sendChat(agent, 'Run v1');
      await flujo.rest();

      const v1 = (await backendFlows().getFlow(agent.id))!;
      await flowSvc().saveChanges(v1, {
        ...v1,
        nodes: v1.nodes.map(n => n.id === 'step-1'
          ? { ...n, data: { ...n.data, properties: { ...n.data.properties, promptTemplate: 'Second generation prompt.' } } }
          : n),
      });

      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit&tab=versions`);
      fireEvent.click(await screen.findByRole('button', { name: 'Use this version' }));

      await waitUntil(async () => (await backendFlows().getFlow(agent.id))?.nodes[1].data.properties?.promptTemplate === 'First generation prompt.', {
        waitingFor: 'older version restored',
      });

      fireEvent.click(await screen.findByRole('button', { name: /^Undo/ }));
      await waitUntil(async () => (await backendFlows().getFlow(agent.id))?.nodes[1].data.properties?.promptTemplate === 'Second generation prompt.', {
        waitingFor: 'Undo returned to newer version',
      });
    },
  },
  {
    entry: 'agents-versions',
    promise: 'Before restoring, removing or AI replacements overwrite work, FLUJO keeps that state in Versions.',
    async run() {
      const agent = await saveAgent({
        name: 'Pre-Replace Snapshot Agent',
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
          { id: 's1', type: 'process', position: { x: 200, y: 0 }, data: { label: 'Keep', type: 'process', properties: { boundModel: 'played', promptTemplate: 'Keep.' } } },
          { id: 's2', type: 'process', position: { x: 400, y: 0 }, data: { label: 'Removable', type: 'process', properties: { boundModel: 'played', promptTemplate: 'Precious draft before removal.' } } },
          { id: 'finish', type: 'finish', position: { x: 600, y: 0 }, data: { label: 'Finish', type: 'finish', properties: {} } },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 's1', data: { edgeType: 'standard' } },
          { id: 'e2', source: 's1', target: 's2', data: { edgeType: 'standard' } },
          { id: 'e3', source: 's2', target: 'finish', data: { edgeType: 'standard' } },
        ],
      });

      expect(await backendFlows().listFlowVersions(agent.id)).toHaveLength(0);

      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit`);
      fireEvent.click(await screen.findByRole('button', { name: 'More for Removable' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Remove' }));

      await waitUntil(async () => (await backendFlows().getFlow(agent.id))?.nodes.every(({ id }) => id !== 's2') === true, { waitingFor: 'removal saved' });
      const kept = await Promise.all((await backendFlows().listFlowVersions(agent.id))
        .map(({ versionId }) => backendFlows().getFlowVersion(agent.id, versionId)));
      expect(kept.flatMap(version => version?.flow.nodes.map(({ data }) => data.properties?.promptTemplate) ?? []))
        .toContain('Precious draft before removal.');
    },
  },
  {
    entry: 'agents-share',
    promise: '"Share" has "Export or publish…" and opens the package export wizard.',
    async run() {
      const agent = await saveAgent({ name: 'Packaged Agent' });
      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit&tab=share`);

      const exportBtn = await screen.findByRole('button', { name: 'Export or publish…' });
      fireEvent.click(exportBtn);
      expect(await screen.findByRole('dialog', { name: 'Share as a package' })).toBeInTheDocument();
    },
  },
  {
    entry: 'agents-share',
    promise: '"Share" shows "Your other machines" with "Copy there" for linked machines.',
    async run() {
      const { fleetFixture } = require('../fixtures/fleet/fleetFixture') as typeof import('../fixtures/fleet/fleetFixture');
      const { overview } = fleetFixture();
      const realFetch = globalThis.fetch;
      globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url;
        if (url.includes('/api/fleet') && (!init?.method || init.method === 'GET') && !url.includes('/events')) {
          return Promise.resolve(new Response(JSON.stringify(overview), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }
        return realFetch(input, init);
      }) as typeof fetch;

      try {
        const agent = await saveAgent({ name: 'Fleet Shared Agent' });
        await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit&tab=share`);
        expect(await screen.findByText('Your other machines')).toBeInTheDocument();
        expect((await screen.findAllByRole('button', { name: 'Copy there' })).length).toBeGreaterThan(0);
      } finally {
        globalThis.fetch = realFetch;
      }
    },
  },
  {
    entry: 'agents-share',
    promise: '"Share" shows "Other programs" with the exact name under which programs use it.',
    async run() {
      const agent = await saveAgent({ name: 'Invoice Helper' });
      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit&tab=share`);

      expect(await screen.findByText('Other programs')).toBeInTheDocument();
      expect(screen.getByText(`flow-${flowApiName(agent)}`)).toBeInTheDocument();
    },
  },
  {
    entry: 'agents-shared-editing',
    promise: 'Changes from two windows to different fields or sentences are merged together.',
    async run() {
      const agent = await saveAgent({
        name: 'Shared Merge Agent',
        description: 'Original description.',
        prompt: 'First sentence stays here.\nSecond sentence also stays.',
      });

      const base = (await backendFlows().getFlow(agent.id))!;
      const windowOne = {
        ...base,
        description: 'Updated by window one.',
        nodes: base.nodes.map(n => n.id === 'step-1'
          ? { ...n, data: { ...n.data, properties: { ...n.data.properties, promptTemplate: 'First sentence edited in window one.\nSecond sentence also stays.' } } }
          : n),
      };
      const windowTwo = {
        ...base,
        nodes: base.nodes.map(n => n.id === 'step-1'
          ? { ...n, data: { ...n.data, properties: { ...n.data.properties, promptTemplate: 'First sentence stays here.\nSecond sentence edited in window two.' } } }
          : n),
      };

      await flowSvc().saveChanges(base, windowOne);
      const merged = await flowSvc().saveChanges(base, windowTwo);
      expect(merged.description).toBe('Updated by window one.');
      expect(merged.nodes[1].data.properties?.promptTemplate).toContain('First sentence edited in window one.');
      expect(merged.nodes[1].data.properties?.promptTemplate).toContain('Second sentence edited in window two.');
    },
  },
  {
    entry: 'agents-shared-editing',
    promise: 'For conflicting edits to the same sentence, the newest counts and earlier stands in Versions.',
    async run() {
      const agent = await saveAgent({ name: 'Conflict Agent', prompt: 'One single contested line.' });
      const base = (await backendFlows().getFlow(agent.id))!;

      await flowSvc().saveChanges(base, {
        ...base,
        nodes: base.nodes.map(n => n.id === 'step-1'
          ? { ...n, data: { ...n.data, properties: { ...n.data.properties, promptTemplate: 'Window one wrote this line.' } } }
          : n),
      });
      const afterTwo = await flowSvc().saveChanges(base, {
        ...base,
        nodes: base.nodes.map(n => n.id === 'step-1'
          ? { ...n, data: { ...n.data, properties: { ...n.data.properties, promptTemplate: 'Window two overwrote this line.' } } }
          : n),
      });

      expect(afterTwo.nodes[1].data.properties?.promptTemplate).toBe('Window two overwrote this line.');
      const versions = await backendFlows().listFlowVersions(agent.id);
      expect(versions.length).toBeGreaterThan(0);
      const keptRecord = await flowSvc().getFlowVersion(agent.id, versions.find(v => !v.isInUse)!.versionId);
      expect(keptRecord?.flow.nodes[1].data.properties?.promptTemplate).toBe('Window one wrote this line.');
    },
  },
  {
    entry: 'agents-shared-editing',
    promise: 'Overwritten windows see what changed elsewhere with "Take mine" to restore theirs.',
    async run() {
      const agent = await saveAgent({
        name: 'Take Mine Agent',
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
          { id: 'look', type: 'process', position: { x: 200, y: 0 }, data: { label: 'Look', type: 'process', properties: { boundModel: 'played', promptTemplate: 'Initial shared line.' } } },
          { id: 'finish', type: 'finish', position: { x: 450, y: 0 }, data: { label: 'Finish', type: 'finish', properties: {} } },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 'look', data: { edgeType: 'standard' } },
          { id: 'e2', source: 'look', target: 'finish', data: { edgeType: 'standard' } },
        ],
      });

      const base = (await backendFlows().getFlow(agent.id))!;
      await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit`);
      await screen.findByRole('textbox', { name: 'What should it do?' });
      await writeInSlateEditor('My prized instructions.');

      await waitUntil(async () => (await backendFlows().getFlow(agent.id))?.nodes[1].data.properties?.promptTemplate === 'My prized instructions.', {
        waitingFor: 'window 1 change saved',
      });

      await flowSvc().saveChanges(base, {
        ...base,
        nodes: base.nodes.map(n => n.id === 'look'
          ? { ...n, data: { ...n.data, properties: { ...n.data.properties, promptTemplate: 'Other window conflicting instructions.' } } }
          : n),
      });

      const takeMineBtn = await screen.findByRole('button', { name: 'Take mine' });
      expect(screen.getByText(/Instructions in “Look”/)).toBeInTheDocument();
      fireEvent.click(takeMineBtn);

      await waitUntil(async () => (await backendFlows().getFlow(agent.id))?.nodes[1].data.properties?.promptTemplate === 'My prized instructions.', {
        waitingFor: 'Take mine restored my prized instructions',
      });
    },
  },
];

describe('docs/feature-map/agents.md promises', () => {
  it.each(rows)('$promise', async ({ run }) => {
    await run();
  });
});
