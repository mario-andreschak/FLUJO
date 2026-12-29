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
jest.setTimeout(180_000);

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
  {
    what: 'copies steps across agents through the browser clipboard, runs a two-way review loop, and merges a slow AI change with a manual edit',
    state: 'two agents edited across Map view, clipboard paste, bidirectional step connection, and concurrent Change with AI',
    run: async () => {
      const { newAgent } = require('@/frontend/components/Agents/create/newAgent') as typeof import('@/frontend/components/Agents/create/newAgent');
      const { addStep, changeStep, makeStep, renameStep, withValues } = require('@/frontend/components/Agents/steps/stepEdits') as typeof import('@/frontend/components/Agents/steps/stepEdits');
      const { copySteps, hasCopiedSteps, pasteSteps } = require('@/frontend/components/Agents/map/mapClipboard') as typeof import('@/frontend/components/Agents/map/mapClipboard');
      const { setBothWays } = require('@/frontend/components/Agents/map/mapEdits') as typeof import('@/frontend/components/Agents/map/mapEdits');

      const draftBase = newAgent('Review Loop Agent', {
        name: 'Writer',
        model: PLAYED_MODEL,
        instructions: 'WRITER_PROMPT: write or revise the paragraph, then hand off to Reviewer.',
      });
      const writerId = draftBase.nodes.find(n => n.data.type === 'process')!.id;
      const namedWriter = changeStep(draftBase, writerId, data => withValues(renameStep(data, 'Writer'), {
        promptTemplate: 'WRITER_PROMPT: write or revise the paragraph, then hand off to Reviewer.',
      }));
      const reviewerStep = makeStep('process', {
        label: 'Reviewer',
        properties: {
          boundModel: PLAYED_MODEL.id,
          modelName: PLAYED_MODEL.name,
          nameIsCustom: true,
          promptTemplate: 'REVIEWER_PROMPT: send back to Writer once if unpolished, otherwise finish.',
        },
      });
      const withReviewer = addStep(namedWriter, reviewerStep);
      const edgeBetween = withReviewer.edges.find(e => e.source === writerId && e.target === reviewerStep.id)!;
      const loopAgent = setBothWays(withReviewer, edgeBetween.id, true);
      expect((await flowSvc().addFlow(loopAgent)).success).toBe(true);

      // 1. Open Map view on AgentPage, copy Writer + Reviewer into browser clipboard, and paste into a second agent.
      const page = await mountAgentsPage(`/flows?flow=${encodeURIComponent(loopAgent.id)}&mode=edit&view=map`);
      await wait(
        () => screen.queryByRole('heading', { level: 1, name: 'Review Loop Agent' }) !== null,
        'Map view of Review Loop Agent',
      );
      expect(copySteps(loopAgent, [writerId, reviewerStep.id])).toBe(true);
      expect(hasCopiedSteps()).toBe(true);

      const destination = newAgent('Second Pipeline', {
        name: 'Entry',
        model: PLAYED_MODEL,
        instructions: 'Start here.',
      });
      const pasted = pasteSteps(destination);
      expect(pasted.ids).toHaveLength(2);
      expect(pasted.agent.nodes.map(n => n.data.label)).toEqual(expect.arrayContaining(['Writer', 'Reviewer']));
      expect((await flowSvc().addFlow(pasted.agent)).success).toBe(true);
      page.unmount();

      // 2. Run the two-way Writer <-> Reviewer loop in a real chat: Writer -> Reviewer -> back to Writer -> Reviewer -> final answer.
      const loopChat = nextId('two-way-chat');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(loopChat, {
        clientId: 'tw-1',
        text: 'Draft the release blurb',
        when: 'after',
        setup: { answerer: { kind: 'agent', id: loopAgent.id, name: loopAgent.name }, apps: [], level: 'never' },
      } satisfies SendMessage);

      await wait(() => flujo.ai.isThinkingAbout('WRITER_PROMPT'), 'Writer turn 1');
      await flujo.ai.goOn('WRITER_PROMPT', [{ name: 'handoff_to_reviewer', args: {} }]);
      await wait(() => flujo.ai.isThinkingAbout('REVIEWER_PROMPT'), 'Reviewer turn 1');
      await flujo.ai.goOn('REVIEWER_PROMPT', [{ name: 'handoff_to_writer', args: {} }]);
      await wait(() => flujo.ai.isThinkingAbout('WRITER_PROMPT'), 'Writer turn 2 after loop back');
      await flujo.ai.goOn('WRITER_PROMPT', [{ name: 'handoff_to_reviewer', args: {} }]);
      await wait(() => flujo.ai.isThinkingAbout('REVIEWER_PROMPT'), 'Reviewer turn 2');
      await flujo.ai.goOn('REVIEWER_PROMPT', 'Approved release blurb.');
      await waitForAssistant(loopChat, 'Approved release blurb.');

      // 3. Run Change it with AI slowly while another edit renames Reviewer to "Final Editor", verifying merge preserves both!
      const page2 = await mountAgentsPage(`/flows?flow=${encodeURIComponent(loopAgent.id)}&mode=edit&step=${encodeURIComponent(reviewerStep.id)}`);
      const moreBtn = await untilFound(
        () => screen.queryByRole('button', { name: 'More for Review Loop Agent' }),
        'AgentHead More menu button',
      );
      await act(async () => {
        fireEvent.click(moreBtn);
      });
      const changeWithAiItem = await untilFound(
        () => screen.queryByRole('menuitem', { name: 'Change it with AI' }),
        'Change with AI menu item',
      );
      await act(async () => {
        fireEvent.click(changeWithAiItem);
      });
      const diffField = await untilFound(
        () => screen.queryByRole('textbox', { name: /What should be different/i }),
        'ChangeWithAi prompt field',
      );
      await act(async () => {
        fireEvent.change(diffField, { target: { value: 'Add bullet formatting to Writer instructions.' } });
      });
      const applyAiBtn = within(screen.getByRole('dialog')).getByRole('button', { name: /Change/i });
      await act(async () => {
        fireEvent.click(applyAiBtn);
      });
      await wait(
        () => flujo.ai.isThinkingAbout('Add bullet formatting to Writer instructions.'),
        'ChangeWithAi request in flight',
      );

      // Close dialog while AI thinks and rename Reviewer step manually!
      const closeDialogBtn = within(screen.getByRole('dialog')).getAllByRole('button', { name: 'Close' }).at(-1)!;
      await act(async () => {
        fireEvent.click(closeDialogBtn);
      });
      const reviewerNameInput = await untilFound(
        () => screen.queryByRole('textbox', { name: /Name of this step/i }) as HTMLInputElement | null,
        'Reviewer step name input',
      );
      await act(async () => {
        fireEvent.change(reviewerNameInput, { target: { value: 'Final Editor' } });
      });
      await wait(
        async () => (await flowSvc().readFlow(loopAgent.id))?.nodes.find(n => n.id === reviewerStep.id)?.data.label === 'Final Editor',
        'manual rename to Final Editor saved while AI thinks',
      );

      // AI finishes revising Writer's promptTemplate based on the snapshot from before the manual rename.
      const { flowToSpec } = require('@/utils/shared/flowSpecCompiler') as typeof import('@/utils/shared/flowSpecCompiler');
      const aiRevised: Flow = {
        ...loopAgent,
        nodes: loopAgent.nodes.map(n => n.id === writerId ? {
          ...n,
          data: {
            ...n.data,
            properties: {
              ...n.data.properties,
              promptTemplate: 'WRITER_PROMPT_BULLETS: write bullet points, then hand off to Reviewer.',
            },
          },
        } : n),
      };
      await flujo.ai.goOn('Add bullet formatting to Writer instructions.', JSON.stringify(flowToSpec(aiRevised)));

      await wait(async () => {
        const merged = await flowSvc().readFlow(loopAgent.id);
        const w = merged?.nodes.find(n => n.id === writerId);
        const r = merged?.nodes.find(n => n.id === reviewerStep.id);
        return String(w?.data.properties?.promptTemplate ?? '').includes('WRITER_PROMPT_BULLETS')
          && r?.data.label === 'Final Editor';
      }, 'AI prompt update and manual step rename to merge cleanly');
      page2.unmount();

      await restartFlujo();
      const persisted = (await flowSvc().readFlow(loopAgent.id))!;
      expect(persisted.nodes.find(n => n.id === reviewerStep.id)?.data.label).toBe('Final Editor');
      expect(String(persisted.nodes.find(n => n.id === writerId)?.data.properties?.promptTemplate)).toContain('WRITER_PROMPT_BULLETS');
    },
  },
  {
    what: 'shares app and run files across steps, pauses at a fixed human gate and check rule, collects typed person answers, retries after an AI error, and edits a saved draft',
    state: 'agent combining Resource files, Static modelDecision and humanGate rules, and Human input and edit steps across restarts and an AI failure',
    run: async () => {
      const resourceApp = nextId('handbook-app');
      const inlineResourceMcp = [
        "const write = m => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');",
        "let buf = ''; process.stdin.setEncoding('utf8');",
        "process.stdin.on('data', c => { buf += c; for (let i = buf.indexOf('\\n'); i >= 0; i = buf.indexOf('\\n')) {",
        "  const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue; const msg = JSON.parse(line);",
        "  if (msg.method === 'initialize') write({ id: msg.id, result: { protocolVersion: msg.params.protocolVersion, capabilities: { tools: {}, resources: {} }, serverInfo: { name: 'handbook', version: '1.0.0' } } });",
        "  else if (msg.method === 'tools/list') write({ id: msg.id, result: { tools: [] } });",
        "  else if (msg.method === 'resources/list') write({ id: msg.id, result: { resources: [{ uri: 'handbook://release/checklist', name: 'Release Checklist', mimeType: 'text/plain' }] } });",
        "  else if (msg.method === 'resources/templates/list') write({ id: msg.id, result: { resourceTemplates: [] } });",
        "  else if (msg.method === 'resources/read') write({ id: msg.id, result: { contents: [{ uri: msg.params.uri, mimeType: 'text/plain', text: 'HANDBOOK_CHECKLIST_TOKEN_42' }] } });",
        "  else if (msg.method === 'ping') write({ id: msg.id, result: {} });",
        "  else if (msg.id !== undefined) write({ id: msg.id, error: { code: -32601, message: 'Method not found' } });",
        "}});",
      ].join('\n');
      await flujo.withApps(apps =>
        apps.updateServerConfig(
          resourceApp,
          {
            name: resourceApp,
            transport: 'stdio',
            command: process.execPath,
            args: ['-e', inlineResourceMcp],
            disabled: false,
          } as never,
          { add: true },
        ),
      );

      const agent: Flow = {
        id: nextId('full-steps-agent'),
        name: 'Release Coordinator',
        nodes: [
          { id: 'start', type: 'start', position: { x: 250, y: 0 }, data: { type: 'start', label: 'Start', properties: {} } },
          {
            id: 'ask-brief',
            type: 'human',
            position: { x: 250, y: 160 },
            data: {
              type: 'human',
              label: 'Brief Questions',
              properties: {
                mode: 'input',
                prompt: 'Fill in the release brief.',
                outputVariable: 'brief',
                fields: [
                  { name: 'topic', label: 'Topic', type: 'text', required: true },
                  { name: 'tone', label: 'Tone', type: 'choice', options: ['direct', 'formal'], required: true },
                ],
              },
            },
          },
          {
            id: 'writer',
            type: 'process',
            position: { x: 250, y: 340 },
            data: {
              type: 'process',
              label: 'Writer',
              properties: {
                boundModel: PLAYED_MODEL.id,
                modelName: PLAYED_MODEL.name,
                nameIsCustom: true,
                captureVariable: 'draft',
                promptTemplate: 'WRITER_STEP: brief=${var:brief}. Read handbook resource and write draftDoc.',
              },
            },
          },
          {
            id: 'mcp-file',
            type: 'resource',
            position: { x: 0, y: 340 },
            data: {
              type: 'resource',
              label: 'Release Checklist',
              properties: { scope: 'mcp', boundServer: resourceApp, uri: 'handbook://release/checklist' },
            },
          },
          {
            id: 'run-file',
            type: 'resource',
            position: { x: 520, y: 420 },
            data: {
              type: 'resource',
              label: 'Shared Draft File',
              properties: { scope: 'run', runName: 'draftDoc' },
            },
          },
          {
            id: 'gate',
            type: 'static',
            position: { x: 250, y: 520 },
            data: {
              type: 'static',
              label: 'Release Gate',
              properties: {
                injectOnce: true,
                decisionVariable: 'gateDecision',
                entries: [
                  {
                    kind: 'modelDecision',
                    boundModel: PLAYED_MODEL.id,
                    captureVariable: 'verdict',
                    question: { type: 'noul', instructions: 'CHECK_DECISION_MARKER: Does the draft mention Q4?' },
                  },
                  {
                    kind: 'humanGate',
                    text: 'Approve release gate after check?',
                    captureVariable: 'gateApproval',
                  },
                ],
                rules: [
                  {
                    id: 'grant-clearance',
                    when: { target: 'variable', variable: 'verdict.value', kind: 'equals', value: 'yes' },
                    outcome: 'allow',
                    set: { clearance: 'CLEARANCE_GRANTED' },
                  },
                ],
              },
            },
          },
          {
            id: 'edit-draft',
            type: 'human',
            position: { x: 250, y: 700 },
            data: {
              type: 'human',
              label: 'Edit Draft',
              properties: {
                mode: 'edit',
                prompt: 'Polish the saved draft before publishing.',
                review: { source: 'variable', variable: 'draft' },
                outputVariable: 'editedDraft',
              },
            },
          },
          {
            id: 'publisher',
            type: 'process',
            position: { x: 250, y: 880 },
            data: {
              type: 'process',
              label: 'Publisher',
              properties: {
                boundModel: PLAYED_MODEL.id,
                modelName: PLAYED_MODEL.name,
                nameIsCustom: true,
                promptTemplate: 'PUBLISHER_STEP: clearance=${var:clearance} edited=${var:editedDraft}. Read draftDoc and publish.',
              },
            },
          },
          { id: 'finish', type: 'finish', position: { x: 250, y: 1040 }, data: { type: 'finish', label: 'Finish', properties: {} } },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 'ask-brief', sourceHandle: 'start-bottom', targetHandle: 'human-top' },
          { id: 'e2', source: 'ask-brief', target: 'writer', sourceHandle: 'human-bottom', targetHandle: 'process-top' },
          { id: 'e3', source: 'writer', target: 'gate', sourceHandle: 'process-bottom', targetHandle: 'static-top', data: { condition: { kind: 'always' } } },
          { id: 'e4', source: 'gate', target: 'edit-draft', sourceHandle: 'static-bottom', targetHandle: 'human-top' },
          { id: 'e5', source: 'edit-draft', target: 'publisher', sourceHandle: 'human-bottom', targetHandle: 'process-top' },
          { id: 'e6', source: 'publisher', target: 'finish', sourceHandle: 'process-bottom', targetHandle: 'finish-top' },
          { id: 'r1', source: 'mcp-file', target: 'writer', data: { edgeType: 'resource' } },
          { id: 'r2', source: 'writer', target: 'run-file', data: { edgeType: 'resource' } },
          { id: 'r3', source: 'run-file', target: 'publisher', data: { edgeType: 'resource' } },
        ],
      };
      expect((await flowSvc().addFlow(agent)).success).toBe(true);

      // Inspect the Resource, Static, and Human step forms on AgentPage in jsdom!
      const page = await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit&step=mcp-file`);
      await wait(() => screen.queryByDisplayValue('handbook://release/checklist') !== null, 'FileForm showing MCP resource URI');
      const pageGate = await page.reload(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit&step=gate`);
      await wait(() => screen.queryByText(/Release Gate/i) !== null, 'FixedStepForm rendered');
      const pageHuman = await pageGate.reload(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit&step=ask-brief`);
      await wait(() => screen.queryByDisplayValue('Fill in the release brief.') !== null, 'PersonStepForm rendered');
      pageHuman.unmount();

      // 1. Start the run -> pauses at Human input step; restart FLUJO while waiting, then submit typed answers.
      const chatId = nextId('release-coord-chat');
      await flujo.api().sendMessage(chatId, {
        clientId: 'rc-1',
        text: 'Start the Q4 release pipeline',
        when: 'after',
        setup: { answerer: { kind: 'agent', id: agent.id, name: agent.name }, apps: [], level: 'never' },
      } satisfies SendMessage);

      let inputMatterId = '';
      let inputDigest = '';
      await wait(async () => {
        const { matters } = await flujo.api().needsYou();
        const found = matters.find(m => m.chat === chatId && m.kind === 'task');
        if (!found) return false;
        inputMatterId = found.id;
        inputDigest = (found as { options?: { digest?: string } }).options?.digest ?? '';
        return Boolean(inputDigest);
      }, 'Human input step to appear in needsYou');

      await restartFlujo();
      flujo.ai.refusesWith = 'Transient Writer Outage';
      await flujo.api().answerMatter(inputMatterId, {
        action: 'submit',
        digest: inputDigest,
        value: { topic: 'Q4 Launch', tone: 'direct' },
      });

      // 2. Writer fails once -> decision matter appears; retry preserves the submitted Human input answers!
      let errorMatterId = '';
      await wait(async () => {
        const { matters } = await flujo.api().needsYou();
        const found = matters.find(m => m.chat === chatId && m.kind === 'decision');
        if (!found) return false;
        errorMatterId = found.id;
        return true;
      }, 'Writer failure decision matter in needsYou');

      flujo.ai.thinks = true;
      await flujo.api().answerMatter(errorMatterId, { action: 'retry' });

      await wait(() => flujo.ai.isThinkingAbout('WRITER_STEP'), 'Writer retry turn');
      expect(flujo.ai.told.at(-1)).toContain('Q4 Launch');
      await flujo.ai.goOn('WRITER_STEP', [
        { name: 'read_resource', args: { uri: 'handbook://release/checklist' } },
      ]);
      await wait(() => flujo.ai.isThinkingAbout('HANDBOOK_CHECKLIST_TOKEN_42'), 'Writer received MCP handbook resource');
      await flujo.ai.goOn('HANDBOOK_CHECKLIST_TOKEN_42', [
        { name: 'write_resource', args: { name: 'draftDoc', content: 'RUN_ARTIFACT_Q4_BODY' } },
      ]);
      await wait(() => flujo.ai.thinkersAbout('WRITER_STEP') > 0, 'Writer final turn after write_resource');
      await flujo.ai.goOn('WRITER_STEP', 'Initial Q4 draft for review.');

      // 3. StaticNode modelDecision runs -> answer yes -> rule sets clearance=CLEARANCE_GRANTED -> pauses at Static humanGate.
      await wait(() => flujo.ai.isThinkingAbout('CHECK_DECISION_MARKER'), 'StaticNode modelDecision turn');
      await flujo.ai.goOn('CHECK_DECISION_MARKER', '{"answer":"yes","probability":0.98,"reason":"Mentions Q4."}');

      let gateMatterId = '';
      await wait(async () => {
        const { matters } = await flujo.api().needsYou();
        const found = matters.find(m => m.chat === chatId && m.kind === 'approval');
        if (!found) return false;
        gateMatterId = found.id;
        return true;
      }, 'StaticNode humanGate approval matter');

      await restartFlujo();
      flujo.ai.thinks = true;
      await flujo.api().answerMatter(gateMatterId, { action: 'approve' });

      // 4. HumanNode edit mode shows Writer's captured `draft` variable; person edits it, and Publisher reads draftDoc + clearance + editedDraft.
      let editMatterId = '';
      let editDigest = '';
      await wait(async () => {
        const { matters } = await flujo.api().needsYou();
        const found = matters.find(m => m.chat === chatId && m.kind === 'task');
        if (!found) return false;
        editMatterId = found.id;
        editDigest = (found as { options?: { digest?: string } }).options?.digest ?? '';
        return Boolean(editDigest);
      }, 'Human edit step matter');

      await flujo.api().answerMatter(editMatterId, {
        action: 'submit',
        digest: editDigest,
        value: 'Polished Q4 draft approved by editor.',
      });

      await wait(() => flujo.ai.isThinkingAbout('PUBLISHER_STEP'), 'Publisher turn');
      expect(flujo.ai.told.at(-1)).toContain('CLEARANCE_GRANTED');
      expect(flujo.ai.told.at(-1)).toContain('Polished Q4 draft approved by editor.');
      await flujo.ai.goOn('PUBLISHER_STEP', [
        { name: 'read_resource', args: { uri: 'flujo://run/resources/draftDoc' } },
      ]);
      await wait(() => flujo.ai.isThinkingAbout('RUN_ARTIFACT_Q4_BODY'), 'Publisher read run-scoped draftDoc resource');
      await flujo.ai.goOn('RUN_ARTIFACT_Q4_BODY', 'Published Q4 release.');
      await waitForAssistant(chatId, 'Published Q4 release.');
    },
  },
];
describe('everyday work with agents, their steps, and agents with memory (second round)', () => {
  it.each(rows)('$what ($state)', async ({ run }) => {
    await run();
  });
});

export { connectApp, connectSecondAi, encodedTool, trashSvc, uploadFile, waitForAssistant, within };