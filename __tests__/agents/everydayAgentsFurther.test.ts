/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
/**
 * Second-round everyday combinations for agents, their steps, and agents with memory:
 * the real pages in jsdom against the real FLUJO server, real routes, real runs,
 * real files, two windows, reloads, slow or failing AI, old records, thousands of
 * items, and restarts — only the AI is played.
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
import path from 'node:path';
import { act, cleanup, configure, fireEvent, render, screen, within } from '@testing-library/react';
import type { Deletion, ThingToDelete } from '@/shared/types/deletion';
import type { FileReference, SendMessage } from '@/shared/types/chatPage';
import type { Flow } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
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

configure({ defaultHidden: true, asyncUtilTimeout: 15_000 });
jest.setTimeout(30_000);

const h = React.createElement;

let flujo: RealChatServer;
let restoreMedia: (() => void) | undefined;
let seq = 0;
const nextId = (prefix: string) => `${prefix}-${(seq += 1)}`;

const PLAYED_MODEL: Model = {
  id: 'played',
  name: 'played',
  provider: 'openai',
  adapter: 'openai',
  ApiKey: 'played',
};

function flowSvc() {
  return (require('@/frontend/services/flow') as typeof import('@/frontend/services/flow')).flowService;
}

function deletionsSvc() {
  return (require('@/frontend/services/deletions') as typeof import('@/frontend/services/deletions')).deletionsService;
}

function trashSvc() {
  return (require('@/frontend/services/trash') as typeof import('@/frontend/services/trash')).trashService;
}

async function restartFlujo(): Promise<void> {
  cleanup();
  await flujo.restart();
  flowSvc().forgetFlows();
}

async function personasAtRest(): Promise<void> {
  await flujo.rest();
  const dispatcher = () =>
    flujo.part<typeof import('@/backend/services/enduringAgents/personaDispatcher')>(
      'backend/services/enduringAgents/personaDispatcher',
    );
  await waitUntil(
    async () =>
      (await dispatcher().listPersonaFlowDispatches()).every(
        ({ state }) => state !== 'queued' && state !== 'running',
      ),
    { waitingFor: 'the agents with memory to finish' },
  );
  await flujo
    .part<typeof import('@/backend/services/enduringAgents/behaviorMaintenance')>(
      'backend/services/enduringAgents/behaviorMaintenance',
    )
    .reconcileBehaviorMaintenanceRuns();
  await flujo.rest();
}

async function connectApp(name: string, echoText: string): Promise<void> {
  const saved = await flujo.withApps(apps =>
    apps.updateServerConfig(
      name,
      {
        name,
        transport: 'stdio',
        command: process.execPath,
        args: [path.resolve('__tests__/mcp/fixtures/classicStdioServer.mjs')],
        env: { ECHO: echoText },
        disabled: false,
      } as never,
      { add: true },
    ),
  );
  expect(saved).toMatchObject({ name });
}

function encodedTool(server: string, tool: string): string {
  const names = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
    'backend/execution/flow/handlers/toolNamespace',
  );
  return names.encodeToolName(server, tool);
}

async function connectSecondAi(id: string): Promise<Model> {
  const models = (await (await fetch('/api/model')).json()) as Model[];
  const played = models.find(m => m.id === 'played')!;
  const added: Model = {
    id,
    name: id,
    provider: 'openai',
    adapter: 'openai',
    ApiKey: 'played',
    baseUrl: played.baseUrl,
  };
  const res = await fetch('/api/model', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(added),
  });
  expect(res.status).toBe(201);
  return added;
}

async function uploadFile(name: string, content: string, type = 'text/plain'): Promise<FileReference> {
  const id = randomUUID();
  const res = await fetch(`/api/chat/attachments/${id}?${new URLSearchParams({ name, type })}`, {
    method: 'PUT',
    body: content,
  });
  expect(res.status).toBe(200);
  return (await res.json()) as FileReference;
}

async function deleteWithUndoService(id: string, things: readonly ThingToDelete[]): Promise<Deletion> {
  let last: Deletion | undefined;
  for await (const now of deletionsSvc().delete(id, things)) {
    if (now) last = now;
  }
  return last!;
}

async function talkOf(chatId: string): Promise<string[]> {
  const snap = await flujo.api().openChat(chatId, { limit: 500 });
  return snap.messages.map(({ role, content, flujoNotice }) => flujoNotice ?? `${role}: ${content ?? ''}`);
}

async function waitForAssistant(chatId: string, expected: string): Promise<void> {
  await waitUntil(
    async () => (await talkOf(chatId)).includes(`assistant: ${expected}`),
    { waitingFor: `assistant to say "${expected}" in ${chatId}` },
  );
}

interface MountedView {
  unmount: () => void;
  reload: (address?: string) => Promise<MountedView>;
  restartAndReload: (address?: string) => Promise<MountedView>;
}

async function mountAgentsPage(address = '/flows'): Promise<MountedView> {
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

  const close = () => view.unmount();
  return {
    unmount: close,
    async reload(nextAddress) {
      const target = nextAddress ?? `${window.location.pathname}${window.location.search}`;
      close();
      return mountAgentsPage(target);
    },
    async restartAndReload(nextAddress) {
      const target = nextAddress ?? `${window.location.pathname}${window.location.search}`;
      close();
      await restartFlujo();
      return mountAgentsPage(target);
    },
  };
}

async function mountMemoryAgentPage(agentId: string, search = ''): Promise<MountedView> {
  const address = `/personas/${encodeURIComponent(agentId)}${search}`;
  window.history.replaceState(null, '', address);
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

  const close = () => view.unmount();
  return {
    unmount: close,
    async reload(nextSearch) {
      const targetSearch = nextSearch ?? window.location.search;
      close();
      return mountMemoryAgentPage(agentId, targetSearch);
    },
    async restartAndReload(nextSearch) {
      const targetSearch = nextSearch ?? window.location.search;
      close();
      await restartFlujo();
      return mountMemoryAgentPage(agentId, targetSearch);
    },
  };
}

beforeAll(async () => {
  global.IntersectionObserver = class {
    observe() {}
    disconnect() {}
    unobserve() {}
  } as unknown as typeof IntersectionObserver;
  global.ResizeObserver = class {
    observe() {}
    disconnect() {}
    unobserve() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView = () => undefined;
  window.scrollTo = () => undefined;
  restoreMedia = stubMatchMedia(query => query.includes('min-width'));

  flujo = await RealChatServer.start();
  const { passphrase, unlockPrivateFixtureInCurrentWorkspace } =
    require('../utils/privateProfileFixture') as typeof import('../utils/privateProfileFixture');
  await unlockPrivateFixtureInCurrentWorkspace();
  flujo.passphrase = passphrase;
});

afterEach(async () => {
  cleanup();
  window.localStorage.clear();
  flujo.ai.thinks = false;
  flujo.ai.refusesWith = undefined;
  flujo.ai.finishAll();
  await personasAtRest();
});

afterAll(async () => {
  cleanup();
  restoreMedia?.();
  await flujo.close();
});

interface EverydayRow {
  what: string;
  state: string;
  run: () => Promise<void>;
}

async function wait(check: () => boolean | Promise<boolean>, waitingFor: string, timeoutMs = 10_000): Promise<void> {
  await waitUntil(check, { waitingFor, timeoutMs });
}

async function untilFound<T>(find: () => T | null | undefined | false, waitingFor: string, timeoutMs = 10_000): Promise<T> {
  let found: T | null | undefined | false;
  await waitUntil(() => {
    found = find();
    return Boolean(found);
  }, { waitingFor, timeoutMs });
  return found as T;
}

const rows: EverydayRow[] = [
  {
    what: 'brings back a deleted app from the agent details pane on the Agents list and updates the page at once',
    state: 'agent on the list whose connected app was deleted',
    run: async () => {
      const appName = nextId('details-app');
      await connectApp(appName, 'restored-from-agent-details');

      const { newAgent } = require('@/frontend/components/Agents/create/newAgent') as typeof import('@/frontend/components/Agents/create/newAgent');
      const agent = newAgent('App Watcher', {
        name: 'Ask App',
        model: PLAYED_MODEL,
        instructions: 'Use echo when asked.',
        apps: [{ server: appName, name: appName, tools: ['echo'] }],
      });
      expect((await flowSvc().addFlow(agent)).success).toBe(true);

      const page = await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}`);
      await wait(
        () => screen.queryByRole('heading', { level: 2, name: 'App Watcher' }) !== null,
        'App Watcher details heading',
      );

      // Delete the app in another window through the real app-deletion route; the live Agents list shows the deleted-app line.
      const delRes = await fetch(`/api/mcp/servers/${encodeURIComponent(appName)}?confirm=1`, { method: 'DELETE' });
      expect(delRes.status).toBe(200);

      const bringBackBtn = await untilFound(
        () => screen.queryByRole('button', { name: 'Bring it back' }),
        'Bring it back button for deleted app in AgentDetails',
      );

      await act(async () => {
        fireEvent.click(bringBackBtn);
      });

      await wait(
        () => screen.queryByRole('button', { name: 'Bring it back' }) === null,
        'deleted-app warning in AgentDetails to disappear after Bring it back',
      );
      page.unmount();

      await restartFlujo();
      const chatId = nextId('app-watcher-chat');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chatId, {
        clientId: 'aw-1',
        text: 'Check restored app',
        when: 'after',
        setup: { answerer: { kind: 'agent', id: agent.id, name: agent.name }, apps: [], level: 'never' },
      } satisfies SendMessage);
      await flujo.ai.goOn('Check restored app', [{ name: encodedTool(appName, 'echo'), args: {} }]);
      await flujo.ai.goOn('restored-from-agent-details', 'App works again.');
      await waitForAssistant(chatId, 'App works again.');
    },
  },
  {
    what: 'runs an automation made to start at a later step of a multi-step agent from that step instead of the first',
    state: 'multi-step agent tried from step two and then run as an automation starting at step two',
    run: async () => {
      const { newAgent } = require('@/frontend/components/Agents/create/newAgent') as typeof import('@/frontend/components/Agents/create/newAgent');
      const { addStep, changeStep, makeStep, renameStep, withValues } = require('@/frontend/components/Agents/steps/stepEdits') as typeof import('@/frontend/components/Agents/steps/stepEdits');
      const { draftOf, inputOf } = require('@/frontend/components/automations/form/automationDraft') as typeof import('@/frontend/components/automations/form/automationDraft');
      const { plannedExecutionsService } = require('@/frontend/services/plannedExecutions') as typeof import('@/frontend/services/plannedExecutions');

      const base = newAgent('Two-Stage Digest', {
        name: 'Triage',
        model: PLAYED_MODEL,
        instructions: 'TRIAGE_FIRST_STEP_MARKER: classify incoming mail.',
      });
      const digestStep = makeStep('process', {
        label: 'Digest',
        properties: {
          boundModel: PLAYED_MODEL.id,
          modelName: PLAYED_MODEL.name,
          nameIsCustom: true,
          promptTemplate: 'DIGEST_SECOND_STEP_MARKER: write the daily digest.',
        },
      });
      const triageId = base.nodes.find(n => n.data.type === 'process')!.id;
      const withTriageNamed = changeStep(base, triageId, data => withValues(renameStep(data, 'Triage'), {
        promptTemplate: 'TRIAGE_FIRST_STEP_MARKER: classify incoming mail.',
      }));
      const agent = addStep(withTriageNamed, digestStep);
      expect((await flowSvc().addFlow(agent)).success).toBe(true);

      const page = await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit`);
      await wait(
        () => screen.queryByRole('heading', { level: 1, name: 'Two-Stage Digest' }) !== null
          && screen.queryByText('Digest') !== null,
        'Two-Stage Digest agent page with Triage and Digest steps',
      );
      page.unmount();

      // 1. Trying from Digest in a chat enters at Digest and skips Triage.
      const tryChatId = nextId('start-at-try');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(tryChatId, {
        clientId: 'sa-1',
        text: 'Summarize Friday notes',
        when: 'after',
        setup: {
          answerer: { kind: 'agent', id: agent.id, name: agent.name },
          apps: [],
          level: 'never',
          options: { startAt: digestStep.id },
        },
      } satisfies SendMessage);
      await wait(() => flujo.ai.isThinkingAbout('DIGEST_SECOND_STEP_MARKER'), 'try chat to enter at Digest step');
      expect(flujo.ai.told.at(-1)).not.toContain('TRIAGE_FIRST_STEP_MARKER');
      await flujo.ai.goOn('DIGEST_SECOND_STEP_MARKER', 'Friday digest ready.');
      await waitForAssistant(tryChatId, 'Friday digest ready.');

      // 2. Saving an automation with the same startAt choice and running it now must also enter at Digest on its new run conversation.
      const created = await plannedExecutionsService.create(inputOf({
        ...draftOf(),
        flowId: agent.id,
        given: { options: { startAt: digestStep.id } },
        prompt: 'Automated Monday notes',
      }, 'Monday Digest From Step Two'));
      expect(created.success).toBe(true);
      const executionId = created.execution!.id;

      await restartFlujo();
      flujo.ai.thinks = true;
      const triggered = await (require('@/frontend/services/plannedExecutions') as typeof import('@/frontend/services/plannedExecutions')).plannedExecutionsService.runNow(executionId);
      expect(triggered.success).toBe(true);

      await wait(() => flujo.ai.thinkersAbout('Automated Monday notes') > 0, 'automation AI request');
      expect(flujo.ai.told.at(-1)).toContain('DIGEST_SECOND_STEP_MARKER');
      expect(flujo.ai.told.at(-1)).not.toContain('TRIAGE_FIRST_STEP_MARKER');
      await flujo.ai.goOn('DIGEST_SECOND_STEP_MARKER', 'Monday digest ready.');

      await wait(async () => {
        const loaded = await (require('@/frontend/services/plannedExecutions') as typeof import('@/frontend/services/plannedExecutions')).plannedExecutionsService.loadRuns(executionId);
        return loaded?.runs.some(run => run.status === 'completed') ?? false;
      }, 'automation run to complete');
    },
  },
  {
    what: 'makes an agent with memory from an imported template whose original AI is missing here and keeps the AI chosen in the sheet',
    state: 'New agent with memory sheet opened on a template whose original AI was deleted',
    run: async () => {
      const { ROLE_DEFINITION_SCHEMA_VERSION, ROLE_VERSION_SCHEMA_VERSION } = require('@/shared/types/enduringAgent') as typeof import('@/shared/types/enduringAgent');
      const { buildDefaultRoleBehaviorSlots } = flujo.part<typeof import('@/backend/services/enduringAgents/roleBehaviorDefaults')>(
        'backend/services/enduringAgents/roleBehaviorDefaults',
      );
      const store = flujo.part<typeof import('@/backend/services/enduringAgents/store')>(
        'backend/services/enduringAgents/store',
      );
      const roleId = `role_imported_${Date.now()}`;
      const versionId = `rolever_imported_${Date.now()}`;
      const now = Date.now();
      await store.saveRoleDefinition({
        schemaVersion: ROLE_DEFINITION_SCHEMA_VERSION,
        id: roleId,
        name: 'Imported Field Analyst',
        description: 'Template brought from another computer.',
        currentVersionId: versionId,
        createdAt: now,
        updatedAt: now,
      });
      const slots = buildDefaultRoleBehaviorSlots(roleId, 'Imported Field Analyst');
      const primaryProcess = slots[0].flowTemplate.nodes.find(node => node.data.type === 'process')!;
      primaryProcess.data.properties = { ...primaryProcess.data.properties, boundModel: 'deleted-other-computer-ai' };
      await store.createRoleVersion({
        schemaVersion: ROLE_VERSION_SCHEMA_VERSION,
        id: versionId,
        roleDefinitionId: roleId,
        version: 1,
        name: 'Imported Field Analyst',
        mission: 'Keep track of field reports.',
        defaultModelId: 'deleted-other-computer-ai',
        behaviorSlots: slots,
        createdAt: now,
      });

      await connectSecondAi('zz-backup-ai');

      const page = await mountAgentsPage(`/flows?new=memory&template=${encodeURIComponent(versionId)}`);
      const nameInput = await untilFound(
        () => screen.queryByRole('textbox', { name: /^Name$/i }),
        'Agent with memory Name input',
      );

      // 1. Even though the template named an AI from another computer, the AI model field shows the stand-in AI instead of blank.
      const aiCombo = await untilFound(
        () => screen.queryByRole('combobox', { name: /AI model/i }) as HTMLInputElement | null,
        'AI model combobox on MakeMemoryAgent',
      );
      await wait(
        () => aiCombo.value === 'played',
        'AI model field to show stand-in AI "played" instead of blank',
        4_000,
      );

      // 2. Person switches to zz-backup-ai, then explicitly chooses played (the first/stand-in AI), names the agent, and clicks Create.
      await act(async () => {
        fireEvent.keyDown(aiCombo, { key: 'ArrowDown' });
      });
      const backupOption = await untilFound(() => screen.queryByRole('option', { name: 'zz-backup-ai' }), 'zz-backup-ai option');
      await act(async () => {
        fireEvent.click(backupOption);
      });
      await act(async () => {
        fireEvent.keyDown(aiCombo, { key: 'ArrowDown' });
      });
      const playedOption = await untilFound(() => screen.queryByRole('option', { name: 'played' }), 'played option');
      await act(async () => {
        fireEvent.click(playedOption);
        fireEvent.change(nameInput, { target: { value: 'Nora Analyst' } });
      });

      const createBtn = await untilFound(
        () => {
          const btn = screen.queryByRole('button', { name: 'Create' });
          return btn && !btn.hasAttribute('disabled') ? btn : null;
        },
        'enabled Create button on MakeMemoryAgent',
      );
      await act(async () => {
        fireEvent.click(createBtn);
      });

      await wait(
        () => !window.location.search.includes('new=memory'),
        'NewAgentSheet to finish creating Nora Analyst',
      );
      page.unmount();

      // 3. Connecting an alphabetically earlier AI later must NOT hijack Nora Analyst because her own steps stored "played", not the deleted AI.
      await connectSecondAi('aa-later-ai');
      await restartFlujo();

      const { personasService } = require('@/frontend/services/personas') as typeof import('@/frontend/services/personas');
      const personas = await personasService.list();
      const nora = personas.find(item => item.name === 'Nora Analyst')!;
      expect(nora).toBeDefined();
      const composition = await personasService.getComposition(nora.id);
      const coreProcess = composition.core?.flow?.nodes.find(node => node.data.type === 'process');
      expect(coreProcess?.data.properties?.boundModel).toBe('played');

      await fetch('/api/model?id=aa-later-ai', { method: 'DELETE' });
      await fetch('/api/model?id=zz-backup-ai', { method: 'DELETE' });
    },
  },
];
describe('everyday work with agents, their steps, and agents with memory (second round)', () => {
  it.each(rows)('$what ($state)', async ({ run }) => {
    await run();
  });
});

export { connectApp, connectSecondAi, encodedTool, trashSvc, uploadFile, waitForAssistant, within };
