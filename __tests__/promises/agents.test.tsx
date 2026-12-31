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
import type { Flow, FlowEdge, FlowNode } from '@/shared/types/flow';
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

let lastSlateEditor: import('slate').BaseEditor | null = null;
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

configure({ defaultHidden: true, asyncUtilTimeout: 10_000 });
jest.setTimeout(15_000);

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
    await personasService.deleteDraft(draft.id).catch(() => undefined);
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
  const edges: FlowEdge[] = rest.edges ?? [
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
          h(ChatStoreProvider, { create: () => store }, h(FrameWithChats, null, h(ChatPage))),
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
          [{ target, contentRect: { x: 0, y: 0, width: w, height: h, top: 0, left: 0, bottom: h, right: w, toJSON: () => ({}) } } as ResizeObserverEntry],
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
];

describe('docs/feature-map/agents.md promises', () => {
  it.each(rows)('$promise', async ({ run }) => {
    await run();
  });
});
