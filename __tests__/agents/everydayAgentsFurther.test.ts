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
import '../../jest.setup.jsdom';
import React from 'react';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { act, cleanup, configure, fireEvent, render, screen, within } from '@testing-library/react';
import type { Deletion, ThingToDelete } from '@/shared/types/deletion';
import type { FileReference, SendMessage } from '@/shared/types/chatPage';
import type { Flow } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import { chooseOption } from '../helpers/chooseOption';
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

configure({ defaultHidden: true, asyncUtilTimeout: 60_000 });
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

async function wait(check: () => boolean | Promise<boolean>, waitingFor: string): Promise<void> {
  await waitUntil(check, { waitingFor });
}

async function untilFound<T>(find: () => T | null | undefined | false, waitingFor: string): Promise<T> {
  let found: T | null | undefined | false;
  await waitUntil(() => {
    found = find();
    return Boolean(found);
  }, { waitingFor });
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
  {
    what: 'builds an agent from an idea when the AI fails once, is slow while the sheet is closed, and proposes a start whose automation cannot be saved yet',
    state: 'New agent sheet against a failing and slow AI whose automation start needs finishing by hand',
    run: async () => {
      const page = await mountAgentsPage('/flows?new=agent');
      const ideaField = await untilFound(
        () => screen.queryByRole('textbox', { name: /What should it do/i }),
        'New agent description field',
      );

      await act(async () => {
        fireEvent.change(ideaField, { target: { value: 'Watch feed://example.com/releases.xml and summarize new releases.' } });
      });
      const createBtn = await untilFound(
        () => {
          const btn = screen.queryByRole('button', { name: 'Create' });
          return btn && !btn.hasAttribute('disabled') ? btn : null;
        },
        'enabled Create button on NewAgentSheet',
      );

      flujo.ai.refusesWith = 'Temporary model overload';
      await act(async () => {
        fireEvent.click(createBtn);
      });
      await wait(
        () => screen.queryByText(/The agent could not be built/i) !== null,
        'first build failure to appear on NewAgentSheet',
      );
      expect((ideaField as HTMLTextAreaElement).value).toBe('Watch feed://example.com/releases.xml and summarize new releases.');

      flujo.ai.thinks = true;
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Create' }));
      });
      await wait(
        () => flujo.ai.isThinkingAbout('Watch feed://example.com/releases.xml and summarize new releases.'),
        'visual generator AI request',
      );

      const closeBtn = within(screen.getByRole('dialog')).getAllByRole('button', { name: 'Close' }).at(-1)!;
      await act(async () => {
        fireEvent.click(closeBtn);
      });

      await flujo.ai.goOn('Watch feed://example.com/releases.xml and summarize new releases.', [
        { name: 'create_agent', args: { name: 'Release Watcher', goal: 'Summarize new releases' } },
        {
          name: 'set_start',
          args: {
            type: 'url-watch',
            cron: '0 * * * *',
            url: 'feed://example.com/releases.xml',
            message: 'Summarize the new release.',
          },
        },
      ]);
      await wait(() => flujo.ai.isThinkingAbout('create_agent'), 'next architect turn');
      const createdMatch = /"agentId\\":\\"([^"\\]+)\\"/.exec(flujo.ai.told.at(-1)!);
      expect(createdMatch).not.toBeNull();
      const builtAgentId = createdMatch![1];
      await flujo.ai.goOn('create_agent', [
        {
          name: 'add_step',
          args: { agentId: builtAgentId, stepId: 'summarize', label: 'Summarize', task: 'Summarize the release.' },
        },
      ]);
      for (let turn = 0; turn < 6; turn += 1) {
        await wait(() => flujo.ai.thinkersAbout('') > 0, 'suggestion or finish turn');
        const latest = flujo.ai.told.at(-1)!;
        if (latest.includes('decide_suggestions')) {
          await flujo.ai.goOn('decide_suggestions', 'All steps are ready.');
          break;
        }
        await flujo.ai.goOn('', '{"suggestions":[]}');
      }

      const showBtn = await untilFound(
        () => screen.queryByRole('button', { name: 'Show it' }),
        'Release Watcher is ready banner with Show it button',
      );
      await act(async () => {
        fireEvent.click(showBtn);
      });

      await wait(
        () => screen.queryByRole('heading', { level: 1, name: 'Release Watcher' }) !== null
          && screen.queryByText(/does not start by itself yet, because the automation could not be saved/i) !== null,
        'Release Watcher page with missing-automation BuiltNote warning',
      );
      page.unmount();

      await restartFlujo();
      expect((await flowSvc().readFlow(builtAgentId))?.name).toBe('Release Watcher');
    },
  },
  {
    what: 'flushes unsaved typing on page leave, brings back an open agent deleted elsewhere, recovers an overwritten field from another window, and restores an older version',
    state: 'open agent edited across pagehide, deleted in another window, overwritten concurrently, and rolled back on Versions',
    run: async () => {
      const { newAgent } = require('@/frontend/components/Agents/create/newAgent') as typeof import('@/frontend/components/Agents/create/newAgent');
      const agent = newAgent('Desk Concierge', {
        name: 'First Step',
        model: PLAYED_MODEL,
        instructions: 'Greet the visitor.',
      });
      expect((await flowSvc().addFlow(agent)).success).toBe(true);
      const stepId = agent.nodes.find(n => n.data.type === 'process')!.id;

      // 1. Type into the open step panel and leave immediately via pagehide before the 600ms debounce fires.
      let page = await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit&step=${encodeURIComponent(stepId)}`);
      const stepNameField = await untilFound(
        () => screen.queryByRole('textbox', { name: /Name of this step/i }) as HTMLInputElement | null,
        'Name of this step input',
      );
      await act(async () => {
        fireEvent.change(stepNameField, { target: { value: 'Flushed Before Leaving' } });
        window.dispatchEvent(new Event('pagehide'));
      });
      page.unmount();

      await wait(
        async () => (await flowSvc().readFlow(agent.id))?.nodes.find(n => n.id === stepId)?.data.label === 'Flushed Before Leaving',
        'pagehide flush to persist step rename to server',
      );

      // 2. Restart FLUJO, reopen the agent page, delete the agent in another window, and click "Bring it back".
      await restartFlujo();
      page = await mountAgentsPage(`/flows?flow=${encodeURIComponent(agent.id)}&mode=edit&step=${encodeURIComponent(stepId)}`);
      await wait(
        () => (screen.queryByRole('textbox', { name: /Name of this step/i }) as HTMLInputElement | null)?.value === 'Flushed Before Leaving',
        'reopened agent page to show Flushed Before Leaving',
      );

      await deleteWithUndoService(nextId('del-open'), [{ kind: 'agent', id: agent.id, name: 'Desk Concierge' }]);
      const bringBackBtn = await untilFound(
        () => screen.queryByRole('button', { name: 'Bring it back' }),
        'Bring it back banner on open deleted agent',
      );
      await act(async () => {
        fireEvent.click(bringBackBtn);
      });
      await wait(
        () => screen.queryByRole('button', { name: 'Bring it back' }) === null,
        'deleted warning to clear after Bring it back',
      );

      // 3. Window 1 saves a step rename; Window 2 (still holding beforeConflict) saves a different name over the same place -> Take mine on PutAsideNote.
      const beforeConflict = (await flowSvc().readFlow(agent.id))!;
      const liveField = screen.getByRole('textbox', { name: /Name of this step/i }) as HTMLInputElement;
      await act(async () => {
        fireEvent.change(liveField, { target: { value: 'Window One Choice' } });
      });
      await wait(
        async () => (await flowSvc().readFlow(agent.id))?.nodes.find(n => n.id === stepId)?.data.label === 'Window One Choice',
        'Window 1 edit saved',
      );
      const { changeStep, renameStep } = require('@/frontend/components/Agents/steps/stepEdits') as typeof import('@/frontend/components/Agents/steps/stepEdits');
      await flowSvc().saveChanges(beforeConflict, changeStep(beforeConflict, stepId, data => renameStep(data, 'Other Window Step Name')));

      const takeMineBtn = await untilFound(
        () => screen.queryByRole('button', { name: 'Take mine' }),
        'PutAsideNote Take mine button after concurrent step rename',
      );
      await act(async () => {
        fireEvent.click(takeMineBtn);
      });
      await wait(
        async () => (await flowSvc().readFlow(agent.id))?.nodes.find(n => n.id === stepId)?.data.label === 'Window One Choice',
        'Take mine to restore Window One Choice',
      );

      // 4. Open Versions tab, restore the very first version ("First Step"), and verify it persists across restart.
      const versionsTab = screen.getByRole('tab', { name: 'Versions' });
      await act(async () => {
        fireEvent.click(versionsTab);
      });
      const useVersionBtns = await untilFound(
        () => {
          const btns = screen.queryAllByRole('button', { name: 'Use this version' });
          return btns.length > 0 ? btns : null;
        },
        'Use this version buttons on Versions tab',
      );
      await act(async () => {
        fireEvent.click(useVersionBtns.at(-1)!);
      });
      await wait(
        async () => (await flowSvc().readFlow(agent.id))?.nodes.find(n => n.id === stepId)?.data.label === 'First Step',
        'older version restored on server',
      );
      page.unmount();

      await restartFlujo();
      expect((await flowSvc().readFlow(agent.id))?.nodes.find(n => n.id === stepId)?.data.label).toBe('First Step');
    },
  },
  {
    what: 'searches, chooses several, and changes the AI of agents among over a thousand items while running a year-old legacy agent with a renamed app',
    state: 'Agents list with over a thousand agents, agents with memory, and a year-old legacy agent whose app was renamed',
    run: async () => {
      const oldApp = nextId('legacy-crm');
      const renamedApp = nextId('modern-crm');
      await connectApp(oldApp, 'renamed-crm-echo-ok');
      const secondAi = await connectSecondAi('fast-bulk-ai');

      const { newAgent } = require('@/frontend/components/Agents/create/newAgent') as typeof import('@/frontend/components/Agents/create/newAgent');
      const yearAgo = Date.now() - 400 * 24 * 60 * 60 * 1000;

      const storage = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
      const { StorageKey } = require('@/shared/types/storage') as typeof import('@/shared/types/storage');
      const backendFlowService = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow').flowService;
      await backendFlowService.loadFlows();

      const helperFlow = newAgent('LegacyQuarter Helper', {
        name: 'Helper Worker',
        model: PLAYED_MODEL,
        instructions: 'LEGACY_HELPER_STEP: answer with one item.',
      });
      helperFlow.createdAt = yearAgo;
      helperFlow.updatedAt = yearAgo;

      const legacyMain = newAgent('LegacyQuarter Main', {
        name: 'Legacy Coordinator',
        model: PLAYED_MODEL,
        instructions: 'LEGACY_MAIN_STEP: call tool if asked.',
        apps: [{ server: oldApp, name: oldApp, tools: ['echo'] }],
      });
      legacyMain.createdAt = yearAgo;
      legacyMain.updatedAt = yearAgo;
      legacyMain.nodes.push({
        id: 'legacy-sub',
        type: 'subflow',
        position: { x: -200, y: 330 },
        data: {
          type: 'subflow',
          label: 'Old Subflow',
          properties: { subflowId: helperFlow.id, sequential: true, mapOverList: true },
        },
      });

      const secondTarget = newAgent('LegacyQuarter Companion', {
        name: 'Companion Step',
        model: PLAYED_MODEL,
        instructions: 'Companion instructions.',
      });

      const bulkFlows: Flow[] = [];
      for (let i = 0; i < 1005; i += 1) {
        const item = newAgent(`Catalog Agent ${String(i).padStart(4, '0')}`, {
          name: 'Work',
          model: PLAYED_MODEL,
          instructions: 'Catalog worker.',
        });
        bulkFlows.push(item);
      }
      await Promise.all([helperFlow, legacyMain, secondTarget].map(f => storage.saveCollectionItem(StorageKey.FLOWS, f.id, f)));
      (globalThis as { __flujo_flowsCache?: Flow[] | null; __flujo_flowsCacheByWorkspace?: Map<string, Flow[] | null> }).__flujo_flowsCache = null;
      (globalThis as { __flujo_flowsCacheByWorkspace?: Map<string, Flow[] | null> }).__flujo_flowsCacheByWorkspace?.clear();
      flowSvc().forgetFlows();

      await flujo.withApps(apps =>
        apps.updateServerConfig(
          oldApp,
          {
            name: renamedApp,
            transport: 'stdio',
            command: process.execPath,
            args: [path.resolve('__tests__/mcp/fixtures/classicStdioServer.mjs')],
            env: { ECHO: 'renamed-crm-echo-ok' },
            disabled: false,
          } as never,
        ),
      );

      await restartFlujo();
      const legacyChat = nextId('legacy-year-chat');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(legacyChat, {
        clientId: 'ly-1',
        text: 'Ping the renamed CRM',
        when: 'after',
        setup: { answerer: { kind: 'agent', id: legacyMain.id, name: legacyMain.name }, apps: [], level: 'never' },
      } satisfies SendMessage);
      await wait(() => flujo.ai.isThinkingAbout('LEGACY_MAIN_STEP'), 'legacy year-old agent prompt');
      await flujo.ai.goOn('LEGACY_MAIN_STEP', [{ name: encodedTool(renamedApp, 'echo'), args: {} }]);
      await wait(() => flujo.ai.isThinkingAbout('renamed-crm-echo-ok'), 'renamed app tool output');
      await flujo.ai.goOn('renamed-crm-echo-ok', 'Year-old agent works with renamed app.');
      await waitForAssistant(legacyChat, 'Year-old agent works with renamed app.');

      const postRestartStorage = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
      await Promise.all(bulkFlows.map(f => postRestartStorage.saveCollectionItem(StorageKey.FLOWS, f.id, f)));
      (globalThis as { __flujo_flowsCache?: Flow[] | null; __flujo_flowsCacheByWorkspace?: Map<string, Flow[] | null> }).__flujo_flowsCache = null;
      (globalThis as { __flujo_flowsCacheByWorkspace?: Map<string, Flow[] | null> }).__flujo_flowsCacheByWorkspace?.clear();
      flowSvc().forgetFlows();

      try {
        const page = await mountAgentsPage('/flows');
        const searchBox = await untilFound(
          () => screen.queryByRole('searchbox') as HTMLInputElement | null,
          'Agents list searchbox',
        );
        await act(async () => {
          fireEvent.change(searchBox, { target: { value: 'LegacyQuarter' } });
        });
        await wait(
          () => screen.queryAllByText('LegacyQuarter Main').length > 0
            && screen.queryAllByText('LegacyQuarter Companion').length > 0,
          'search results for LegacyQuarter among 1,000+ agents',
        );

        const listMoreBtn = await untilFound(
          () => screen.queryByRole('button', { name: 'More for this list' }),
          'ListTools More menu button',
        );
        await act(async () => {
          fireEvent.click(listMoreBtn);
        });
        const chooseSeveralItem = await untilFound(
          () => screen.queryByRole('menuitem', { name: 'Choose several' }),
          'Choose several menuitem',
        );
        await act(async () => {
          fireEvent.click(chooseSeveralItem);
        });
        const checkboxes = await untilFound(
          () => {
            const all = screen.queryAllByRole('checkbox');
            return all.length >= 2 ? all : null;
          },
          'row checkboxes in multi-select mode',
        );
        await act(async () => {
          fireEvent.click(checkboxes[0]);
          fireEvent.click(checkboxes[1]);
        });

        const changeAiBtn = await untilFound(
          () => screen.queryByRole('button', { name: 'Change the AI' }),
          'Change the AI bulk action button',
        );
        await act(async () => {
          fireEvent.click(changeAiBtn);
        });

        const dialog = await untilFound(() => screen.queryByRole('dialog'), 'ChangeAiSheet dialog');
        const sheetCombo = within(dialog).getByRole('combobox');
        await act(async () => {
          fireEvent.keyDown(sheetCombo, { key: 'ArrowDown' });
        });
        const fastOpt = await untilFound(() => screen.queryByRole('option', { name: secondAi.name }), 'fast-bulk-ai option');
        await act(async () => {
          fireEvent.click(fastOpt);
        });
        const confirmChangeBtn = within(dialog).getByRole('button', { name: 'Change' });
        await act(async () => {
          fireEvent.click(confirmChangeBtn);
        });

        const undoBtn = await untilFound(
          () => screen.queryByRole('button', { name: 'Undo' }),
          'Undo toast after bulk AI change',
        );
        await act(async () => {
          fireEvent.click(undoBtn);
        });
        await wait(
          async () => (await flowSvc().readFlow(legacyMain.id))?.nodes.find(n => n.data.type === 'process')?.data.properties?.boundModel === 'played',
          'Undo bulk AI change to restore played',
        );
        page.unmount();
      } finally {
        const cleanStorage = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
        await Promise.all(bulkFlows.map(f => cleanStorage.deleteCollectionItem(StorageKey.FLOWS, f.id).catch(() => undefined)));
        (globalThis as { __flujo_flowsCache?: Flow[] | null; __flujo_flowsCacheByWorkspace?: Map<string, Flow[] | null> }).__flujo_flowsCache = null;
        (globalThis as { __flujo_flowsCacheByWorkspace?: Map<string, Flow[] | null> }).__flujo_flowsCacheByWorkspace?.clear();
        flowSvc().forgetFlows();
        await fetch(`/api/model?id=${encodeURIComponent(secondAi.id)}`, { method: 'DELETE' });
      }
    },
  },
  {
    what: 'edits an agent with memory across two windows, merges and resolves over a thousand notes, runs goals and dependent tasks, reviews suggestions, and brings back the deleted agent after a restart',
    state: 'AgentWithMemory page across Setup, Memory with over a thousand notes, Tasks and Goals, Suggestions, History, and deletion recovery',
    run: async () => {
      const { rolesService } = require('@/frontend/services/roles') as typeof import('@/frontend/services/roles');
      const { personasService } = require('@/frontend/services/personas') as typeof import('@/frontend/services/personas');
      const { ENDURING_AGENT_SCHEMA_VERSION } = require('@/shared/types/enduringAgent') as typeof import('@/shared/types/enduringAgent');

      const role = await rolesService.create({
        name: 'Operations Steward',
        prompt: 'Keep operations tidy and report outcomes.',
      });
      const { persona } = await personasService.create({
        name: 'Vera Steward',
        roleVersionId: role.currentVersionId,
        mission: 'Initial mission.',
      });

      let desk = await mountMemoryAgentPage(persona.id, '?area=setup');
      const missionField = await untilFound(
        () => screen.queryByRole('textbox', { name: /What is it for/i }) as HTMLTextAreaElement | null,
        'What is it for SavedField on Setup tab',
      );
      await act(async () => {
        fireEvent.focus(missionField);
        fireEvent.change(missionField, { target: { value: 'Coordinate Q4 operations carefully.' } });
      });
      await personasService.update(persona.id, { folder: 'Ops Team', autonomyLevel: 'auto_apply_validated' });
      await act(async () => {
        fireEvent.blur(missionField);
      });
      await wait(async () => {
        const latest = (await personasService.page(persona.id, '')).persona;
        return latest.mission === 'Coordinate Q4 operations carefully.'
          && latest.folder === 'Ops Team'
          && latest.autonomyLevel === 'auto_apply_validated';
      }, 'concurrent Setup edits in both windows to survive together');

      const store = flujo.part<typeof import('@/backend/services/enduringAgents/store')>(
        'backend/services/enduringAgents/store',
      );
      const yearAgo = Date.now() - 400 * 24 * 60 * 60 * 1000;
      const now = Date.now();
      const seededNotes = Array.from({ length: 1004 }, (_, idx) => ({
        schemaVersion: ENDURING_AGENT_SCHEMA_VERSION,
        id: `memory_bulk_${idx}`,
        personaId: persona.id,
        kind: 'semantic' as const,
        scope: 'persona' as const,
        status: 'active' as const,
        content: `Archive note #${idx} about regional depot ${idx % 17}.`,
        confidence: 0.9,
        importance: 0.5,
        sourceRefs: [{ kind: 'user_statement' as const, id: `seed:${idx}`, observedAt: yearAgo }],
        trust: 'explicit_user' as const,
        createdAt: yearAgo,
        updatedAt: yearAgo,
      }));
      const dupA = {
        ...seededNotes[0],
        id: 'memory_dup_a',
        content: 'Deployments happen every Tuesday morning at 09:00 UTC.',
        createdAt: now - 2000,
        updatedAt: now - 2000,
      };
      const dupB = {
        ...seededNotes[0],
        id: 'memory_dup_b',
        content: 'Deployments happen every Tuesday morning at 09:00 UTC!',
        createdAt: now - 1000,
        updatedAt: now - 1000,
      };
      const conflictA = {
        ...seededNotes[0],
        id: 'memory_conf_a',
        content: 'Primary on-call channel is #ops-pager.',
        conflictsWith: ['memory_conf_b'],
        createdAt: now - 500,
        updatedAt: now - 500,
      };
      const conflictB = {
        ...seededNotes[0],
        id: 'memory_conf_b',
        content: 'Primary on-call channel is #infra-alerts.',
        conflictsWith: ['memory_conf_a'],
        createdAt: now - 400,
        updatedAt: now - 400,
      };
      await store.saveMemoryItems(persona.id, [...seededNotes, dupA, dupB, conflictA, conflictB]);

      desk = await desk.reload('?area=memory');
      const copiesFold = await untilFound(
        () => screen.queryByRole('button', { name: /These say the same/i }),
        'Copies fold on Memory tab',
      );
      await act(async () => {
        fireEvent.click(copiesFold);
      });
      const mergeBtn = await untilFound(
        () => screen.queryByRole('button', { name: 'Make it one note' }),
        'Make it one note button in Copies',
      );
      await act(async () => {
        fireEvent.click(mergeBtn);
      });
      const undoMergeBtn = await untilFound(() => screen.queryByRole('button', { name: 'Undo' }), 'Undo toast after note merge');
      await act(async () => {
        fireEvent.click(undoMergeBtn);
      });
      await wait(async () => (await store.getMemoryItem(persona.id, 'memory_dup_a'))?.status === 'active'
        && (await store.getMemoryItem(persona.id, 'memory_dup_b'))?.status === 'active', 'Undo merge restored both duplicate notes');

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Add a note' }));
      });
      const noteDialog = await untilFound(() => screen.queryByRole('dialog'), 'Add a note dialog');
      const noteInput = within(noteDialog).getAllByRole('textbox')[0];
      await act(async () => {
        fireEvent.change(noteInput, { target: { value: 'Freeze window starts December 20.' } });
      });
      const saveNoteBtn = within(noteDialog).getByRole('button', { name: /^Add|^Save/i });
      await act(async () => {
        fireEvent.click(saveNoteBtn);
      });
      await wait(
        () => screen.queryByText('Freeze window starts December 20.') !== null,
        'newly added note visible on Memory tab',
      );

      desk = await desk.reload('?area=tasks');
      const giveGoalBtn = await untilFound(
        () => screen.queryByRole('button', { name: 'Give it a goal' }),
        'Give it a goal button on Tasks tab',
      );
      flujo.ai.thinks = true;
      await act(async () => {
        fireEvent.click(giveGoalBtn);
      });
      const goalDialog = await untilFound(() => screen.queryByRole('dialog'), 'GoalSheet dialog');
      const goalFields = within(goalDialog).getAllByRole('textbox');
      await act(async () => {
        fireEvent.change(goalFields[0], { target: { value: 'Audit weekly backups' } });
      });
      const submitGoalBtn = within(goalDialog).getByRole('button', { name: /Give|Start|Create|Save/i });
      await act(async () => {
        fireEvent.click(submitGoalBtn);
      });
      await wait(() => screen.queryByRole('heading', { level: 3, name: 'Audit weekly backups' }) !== null, 'GoalItem heading on Tasks tab');

      const pauseGoalBtn = await untilFound(() => screen.queryByRole('button', { name: 'Pause' }), 'Pause button on GoalItem');
      await act(async () => {
        fireEvent.click(pauseGoalBtn);
      });
      flujo.ai.finishAll();
      await wait(
        async () => (await personasService.page(persona.id, '')).workItems.find(w => w.title === 'Audit weekly backups')?.goal?.state === 'paused',
        'Goal paused on server',
      );

      const goalMoreBtn = screen.getByRole('button', { name: 'More for Audit weekly backups' });
      await act(async () => {
        fireEvent.click(goalMoreBtn);
      });
      const stopGoalItem = await untilFound(() => screen.queryByRole('menuitem', { name: 'Stop this goal' }), 'Stop this goal menu item');
      await act(async () => {
        fireEvent.click(stopGoalItem);
      });
      const undoStopBtn = await untilFound(() => screen.queryByRole('button', { name: 'Undo' }), 'Undo toast after stopping goal');
      flujo.ai.thinks = false;
      await act(async () => {
        fireEvent.click(undoStopBtn);
      });
      await wait(
        async () => (await personasService.page(persona.id, '')).workItems.find(w => w.title === 'Audit weekly backups')?.goal?.state === 'active',
        'Undo after Stop this goal resumed the goal',
      );
      const goalId = (await personasService.page(persona.id, '')).workItems.find(w => w.title === 'Audit weekly backups')!.id;
      await personasService.controlWorkItem(persona.id, goalId, 'pause');
      await personasAtRest();

      const task1 = await personasService.createWorkItem(persona.id, {
        title: 'Prepare backup manifest',
        priority: 'normal',
        dependencyIds: [],
      });
      const task2 = await personasService.createWorkItem(persona.id, {
        title: 'Verify off-site snapshot',
        priority: 'normal',
        dependencyIds: [task1.id],
      });
      await expect(
        personasService.assignWorkItem(persona.id, task2.id, { idempotencyKey: 'blocked-try' }),
      ).rejects.toThrow();
      await personasService.updateWorkItem(persona.id, task1.id, { status: 'completed' });
      flujo.ai.thinks = false;
      const assigned2 = await personasService.assignWorkItem(persona.id, task2.id, { idempotencyKey: 'unblocked-try' });
      expect(assigned2.admission).toBeDefined();
      await personasAtRest();

      const enduring = flujo.part<typeof import('@/backend/services/enduringAgents')>('backend/services/enduringAgents');
      const detailNow = await personasService.page(persona.id, '');
      const primaryBinding = detailNow.behaviorBindings.find(b => b.slotKey === 'primary')!;
      const baseRevision = detailNow.behaviorRevisions.find(r => r.id === primaryBinding.activeRevisionId)!;
      await personasService.update(persona.id, { autonomyLevel: 'propose_overrides' });
      await enduring.createBehaviorProposal({
        personaId: persona.id,
        behaviorId: primaryBinding.id,
        baseBehaviorRevisionId: baseRevision.id,
        rationale: 'Verify backup checksums before reporting.',
        evidenceRefs: [{ kind: 'activity', id: 'act_backup_lesson', observedAt: Date.now() }],
        candidateSpec: { lesson: 'verify backup checksums' },
        evals: [{
          id: 'has-checksum-check',
          run: ({ candidateFlow }) => ({
            passed: candidateFlow.nodes.some(n => n.type === 'process' && String(n.data.properties?.promptTemplate ?? '').includes('CHECKSUM_VERIFIED')),
          }),
        }],
        actor: 'maintenance-activity',
      }, {
        compiler: async () => {
          const next = structuredClone(baseRevision.flowSnapshot);
          const proc = next.nodes.find(n => n.type === 'process')!;
          proc.data.properties = { ...proc.data.properties, promptTemplate: 'CHECKSUM_VERIFIED: verify checksums and report.' };
          return { success: true, flow: next, errorCount: 0, warningCount: 0, issues: [] };
        },
      });

      desk = await desk.reload('?area=setup');
      const rejectSuggestionBtn = await untilFound(() => screen.queryByRole('button', { name: 'No, thanks' }), 'No, thanks button on Suggestions');
      await act(async () => {
        fireEvent.click(rejectSuggestionBtn);
      });
      const undoRejectBtn = await untilFound(() => screen.queryByRole('button', { name: 'Undo' }), 'Undo toast after rejecting suggestion');
      await act(async () => {
        fireEvent.click(undoRejectBtn);
      });
      const useSuggestionBtn = await untilFound(() => screen.queryByRole('button', { name: 'Use it' }), 'Use it button restored after Undo');
      await act(async () => {
        fireEvent.click(useSuggestionBtn);
      });
      const stopSuggestionBtn = await untilFound(() => screen.queryByRole('button', { name: 'Go back to before' }), 'Go back to before button on Suggestions');
      await act(async () => {
        fireEvent.click(stopSuggestionBtn);
      });
      await untilFound(() => screen.queryByRole('button', { name: 'Use it' }), 'Use it button available again after stopping suggestion');

      await personasService.update(persona.id, { lifecycleState: 'disabled' });
      const headMoreBtn = screen.getByRole('button', { name: 'More for Vera Steward' });
      await act(async () => {
        fireEvent.click(headMoreBtn);
      });
      const deleteAgentItem = await untilFound(() => screen.queryByRole('menuitem', { name: 'Delete agent' }), 'Delete agent menu item');
      await act(async () => {
        fireEvent.click(deleteAgentItem);
      });
      await untilFound(() => screen.queryByRole('button', { name: 'Bring it back' }), 'AgentGone Bring it back button');

      desk = await desk.restartAndReload('?area=overview');
      const bringBackAfterRestart = await untilFound(
        () => screen.queryByRole('button', { name: 'Bring it back' }),
        'AgentGone Bring it back button after FLUJO restart',
      );
      await act(async () => {
        fireEvent.click(bringBackAfterRestart);
      });

      const turnOnBtn = await untilFound(
        () => screen.queryByRole('button', { name: 'Turn on' }),
        'Turn on button after bringing back disabled deleted agent with memory',
      );
      await act(async () => {
        fireEvent.click(turnOnBtn);
      });
      await wait(
        () => screen.queryByRole('button', { name: 'Chat' }) !== null,
        'Chat button active once Vera Steward is turned back on',
      );
      desk = await desk.reload('?area=history');
      await wait(() => screen.queryByRole('heading', { level: 1, name: 'Vera Steward' }) !== null, 'History tab loaded');
      desk.unmount();
    },
  },
  {
    what: 'writes a template with an app, makes an agent from it, changes it in two windows, goes back to the first version, copies it with what it learned, deletes, and brings back',
    state: 'an app, and a first AI in the list that cannot use apps',
    run: async () => {
      const appName = nextId('reader-app');
      await connectApp(appName, 'a page');
      const { modelService } = require('@/frontend/services/model') as typeof import('@/frontend/services/model');
      const { rolesService } = require('@/frontend/services/roles') as typeof import('@/frontend/services/roles');
      const wordsOnly = await connectSecondAi(nextId('words-only'));
      await modelService.changeModel(wordsOnly.id, { supportsTools: false, before: 'played' });
      const press = async (name: string | RegExp, role = 'button') => {
        const target = await screen.findByRole(role, { name });
        await act(async () => { fireEvent.click(target); });
      };
      const type = async (label: string, value: string, role = 'textbox') => {
        const field = await screen.findByRole(role, { name: label });
        await act(async () => { fireEvent.change(field, { target: { value } }); });
      };
      const openTemplate = async (name: string) => {
        await type('Search templates', name.toUpperCase(), 'searchbox');
        await press(new RegExp(`^${name}`));
        await screen.findByRole('button', { name: 'Create an agent' });
      };

      let page = await mountAgentsPage('/flows?new=template');
      await press('New template');
      await type('Name', 'Reader');
      await type('What it does and how it works', 'You read books aloud.');
      await screen.findByRole('combobox', { name: /^Apps it should have/ });
      await chooseOption(/^Apps it should have/, appName);
      await act(async () => { fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' }); });
      await press('Create');
      await screen.findByText(`Uses these apps: ${appName}`);
      await press('Create an agent');
      await wait(() => new URLSearchParams(window.location.search).has('flow'), 'the page of the new agent');
      const agentId = new URLSearchParams(window.location.search).get('flow')!;
      const agent = (await flowSvc().loadFlows({ refresh: true })).find(({ id }) => id === agentId)!;
      const [step, connected] = ['process', 'mcp'].map(kind => agent.nodes.find(({ type }) => type === kind)?.data.properties);
      expect(step).toMatchObject({ promptTemplate: 'You read books aloud.', boundModel: 'played' });
      expect(connected).toMatchObject({ boundServer: appName, enabledTools: ['echo'] });

      page = await page.reload('/flows?new=template');
      await openTemplate('Reader');
      await press('More for Reader');
      await press('Edit', 'menuitem');
      const template = (await rolesService.list()).roles.find(({ name }) => name === 'Reader')!;
      await rolesService.update(template.id, { name: 'Book reader', expectedCurrentVersionId: template.currentVersionId });
      await type('What it does and how it works', 'You read books aloud and answer questions.');
      await press('Save');
      await screen.findByRole('button', { name: 'More for Book reader' });
      expect((await rolesService.list()).roles.find(({ id }) => id === template.id)).toMatchObject({
        name: 'Book reader', prompt: 'You read books aloud and answer questions.', suggestedApps: [{ mcpServerName: appName }],
      });

      await restartFlujo();
      page = await mountAgentsPage(`/flows?new=template&template=${template.id}`);
      await press('Versions');
      await screen.findByText('Version 3');
      const uses = screen.getAllByRole('button', { name: 'Use this version' });
      await act(async () => { fireEvent.click(uses.at(-1)!); });
      await screen.findByText('Version 4');
      expect((await rolesService.list()).roles.find(({ id }) => id === template.id)).toMatchObject({ name: 'Reader', prompt: 'You read books aloud.' });

      const { addBehaviorToRole } = flujo.part<typeof import('@/backend/services/enduringAgents/roleAdmin')>('backend/services/enduringAgents/roleAdmin');
      const { buildPrimaryRoleBehaviorSlot } =
        flujo.part<typeof import('@/backend/services/enduringAgents/roleBehaviorDefaults')>('backend/services/enduringAgents/roleBehaviorDefaults');
      await addBehaviorToRole(template.id, {
        id: 'rolever_learned', migrationNotes: 'learned',
        behavior: { ...buildPrimaryRoleBehaviorSlot(template.id, 'Reader'), key: 'voices', name: 'Speaks with several voices' },
      });
      await press('More for Reader');
      await press('Duplicate', 'menuitem');
      await screen.findByRole('button', { name: 'More for Reader copy' });
      await press('Abilities');
      expect(screen.getByText('Speaks with several voices')).toBeVisible();
      await press('More for Reader copy');
      await press('Delete', 'menuitem');
      await press('Undo');
      await wait(async () => (await rolesService.list()).roles.some(({ name }) => name === 'Reader copy'), 'the copy to be back');
      expect(await screen.findByRole('button', { name: /^Reader copy/ })).toBeVisible();
      page.unmount();
      await modelService.deleteModel(wordsOnly.id);
    },
  },
];
describe('everyday work with agents, their steps, and agents with memory (second round)', () => {
  it.each(rows)('$what ($state)', async ({ run }) => {
    await run();
  });
});

export { connectApp, connectSecondAi, encodedTool, trashSvc, uploadFile, waitForAssistant, within };