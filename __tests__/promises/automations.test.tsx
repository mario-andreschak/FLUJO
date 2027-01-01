/** @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
import '../../jest.setup.jsdom';
import React from 'react';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { act, cleanup, configure, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { newAgent } from '@/frontend/components/Agents/create/newAgent';
import { addStep, makeStep } from '@/frontend/components/Agents/steps/stepEdits';
import type { PlannedExecutionListEntry } from '@/frontend/services/plannedExecutions';
import { newsOf } from '@/shared/chat/chatNews';
import type { Flow } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import { rightAfter, type PlannedExecution, type RunRecord } from '@/shared/types/plannedExecution';
import { StorageKey } from '@/shared/types/storage';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { letTheBrowserMeasure } from '../helpers/browserParts';
import { RealChatServer } from '../helpers/realChatServer';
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
  const pinnedReact = (((globalThis as Record<string, unknown>).__testPinnedModules ??= {}) as Record<string, unknown>).react as typeof React
    ?? jest.requireActual('react');
  const listeners = new Set<() => void>();
  const tell = () => { for (const listener of listeners) listener(); };
  if (typeof window !== 'undefined' && !Reflect.get(window, '__flujoPromisesNavHooked')) {
    Reflect.set(window, '__flujoPromisesNavHooked', true);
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
    prefetch: () => undefined,
  };
  return {
    useRouter: () => router,
    usePathname: () => pinnedReact.useSyncExternalStore(subscribe, () => window.location.pathname),
    useSearchParams: () => {
      const search = pinnedReact.useSyncExternalStore(subscribe, () => window.location.search);
      return pinnedReact.useMemo(() => new URLSearchParams(search), [search]);
    },
  };
});
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));

jest.setTimeout(30_000);

const h = React.createElement;
const PLAYED_MODEL: Model = {
  id: 'played',
  name: 'played',
  provider: 'openai',
  adapter: 'openai',
  ApiKey: 'played',
};
const quietHour = (new Date().getHours() + 12) % 24;
const dailyQuiet = { type: 'schedule' as const, cron: `0 ${quietHour} * * *` };

let flujo: RealChatServer;
let defaultAgent: Flow;
let seq = 0;
const nextId = (prefix: string) => `${prefix}-${(seq += 1)}`;

function scheduler() {
  return flujo
    .part<typeof import('@/backend/services/scheduler')>('backend/services/scheduler')
    .getSchedulerService();
}

function pagePlannedExecutions() {
  return (require('@/frontend/services/plannedExecutions') as typeof import('@/frontend/services/plannedExecutions'))
    .plannedExecutionsService;
}

function pageFlowService() {
  return (require('@/frontend/services/flow') as typeof import('@/frontend/services/flow')).flowService;
}

function pageMcpService() {
  return (require('@/frontend/services/mcp') as typeof import('@/frontend/services/mcp')).mcpService;
}

function pagePersonas() {
  return (require('@/frontend/services/personas') as typeof import('@/frontend/services/personas')).personasService;
}

function pageRoles() {
  return (require('@/frontend/services/roles') as typeof import('@/frontend/services/roles')).rolesService;
}

function backendFlows() {
  return flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow').flowService;
}

async function ensureSchedulerStarted(workspace?: string): Promise<void> {
  Reflect.set(globalThis, '__flujo_shutdown_hooks_registered', true);
  const res = await fetch(withWorkspaceUrl('/api/planned-executions/reconcile', workspace), {
    method: 'POST',
  });
  expect(res.status).toBe(200);
}

async function restartFlujo(reconcile = true): Promise<void> {
  await flujo.restart();
  pageFlowService().forgetFlows();
  pageMcpService().clearToolsCache();
  pageMcpService().clearCapabilitiesCache();
  if (reconcile) await ensureSchedulerStarted();
}

async function clearAutomations(): Promise<void> {
  const configs = await scheduler().listConfigs();
  for (const { id } of configs) {
    await scheduler().delete(id).catch(() => undefined);
  }
}

async function entryOf(id: string): Promise<PlannedExecutionListEntry> {
  const { executions } = await pagePlannedExecutions().list({ throwOnError: true });
  const found = executions.find(({ execution }) => execution.id === id);
  if (!found) throw new Error(`Automation ${id} not in list`);
  return found;
}

async function waitForRuns(
  id: string,
  predicate: (runs: RunRecord[]) => boolean,
  waitingFor = `runs of ${id}`,
): Promise<RunRecord[]> {
  let latest: RunRecord[] = [];
  await waitUntil(async () => {
    const page = await pagePlannedExecutions().loadRuns(id);
    latest = page?.runs ?? [];
    return predicate(latest);
  }, { waitingFor });
  return latest;
}

async function newWorkFolder(name: string): Promise<string> {
  const folder = path.join(await fs.realpath(process.env.FLUJO_DATA_DIR!), name);
  await fs.mkdir(folder, { recursive: true });
  await flujo
    .part<typeof import('@/backend/services/projects/projectStore')>('backend/services/projects/projectStore')
    .addProject(folder, false);
  return folder;
}

async function mountWithProviders(element: React.ReactElement, address = '/automation/triggers') {
  window.history.replaceState(null, '', address);
  window.localStorage.setItem('flujo.locale', 'en');
  const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
  const { ThemeProvider } = require('@mui/material/styles') as typeof import('@mui/material/styles');
  const { createAppTheme } = require('@/frontend/utils/muiTheme') as typeof import('@/frontend/utils/muiTheme');

  let rendered!: ReturnType<typeof render>;
  await act(async () => {
    rendered = render(
      h(I18nProvider, null, h(ThemeProvider, { theme: createAppTheme('light') }, element)),
    );
  });
  return rendered;
}

async function mountPage(address = '/automation/triggers') {
  const AutomationsPage = (require('@/frontend/components/automations/AutomationsPage') as typeof import('@/frontend/components/automations/AutomationsPage')).default;
  return mountWithProviders(h(AutomationsPage), address);
}

const rowOf = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('[data-automation-id]')].find(item => item.textContent?.startsWith(name));
const rowIds = () =>
  [...document.querySelectorAll<HTMLElement>('[data-automation-id]')].map(item => item.dataset.automationId);

async function untilFound<T>(find: () => T | null | undefined | false, waitingFor: string): Promise<T> {
  let latest: T | null | undefined | false;
  await waitUntil(() => {
    latest = find();
    return Boolean(latest);
  }, { waitingFor });
  return latest as T;
}

async function clickEl(element: HTMLElement): Promise<void> {
  await act(async () => {
    fireEvent.pointerDown(element);
    fireEvent.mouseDown(element);
    element.focus();
    fireEvent.click(element);
  });
}

async function typeValue(field: HTMLElement, value: string): Promise<void> {
  await act(async () => {
    field.focus();
    fireEvent.change(field, { target: { value } });
  });
}

async function pickSelect(scope: HTMLElement, label: RegExp | string, option: RegExp | string): Promise<void> {
  const combo = await untilFound(() => within(scope).queryByRole('combobox', { name: label }), `combobox ${String(label)}`);
  await act(async () => {
    fireEvent.mouseDown(combo);
  });
  const opt = await untilFound(() => screen.queryByRole('option', { name: option }), `option ${String(option)}`);
  await clickEl(opt);
}

async function makeAuto(overrides: Partial<PlannedExecution> & { name: string }): Promise<PlannedExecution> {
  const created = await pagePlannedExecutions().create({
    enabled: true,
    flowId: defaultAgent.id,
    prompt: `Work on ${overrides.name}`,
    trigger: dailyQuiet,
    ...overrides,
  });
  if (!created.execution) throw new Error(created.error ?? 'Failed to create automation');
  return created.execution;
}

beforeAll(async () => {
  configure({
    defaultHidden: true,
    getElementError: message => new Error((message ?? 'Element query failed').split('\n')[0]),
  });
  letTheBrowserMeasure();
  if (!Reflect.get(SVGElement.prototype, 'getBBox')) {
    Reflect.set(SVGElement.prototype, 'getBBox', () => ({
      x: 0, y: 0, width: 80, height: 20, top: 0, left: 0, right: 80, bottom: 20, toJSON: () => ({}),
    }));
  }
  class StubIntersectionObserver {
    observe() {}
    disconnect() {}
    unobserve() {}
  }
  Reflect.set(globalThis, 'IntersectionObserver', StubIntersectionObserver);
  Object.assign(navigator, {
    clipboard: { writeText: jest.fn(async () => undefined) },
  });
  flujo = await RealChatServer.start();
  const { passphrase, unlockPrivateFixtureInCurrentWorkspace } =
    require('../utils/privateProfileFixture') as typeof import('../utils/privateProfileFixture');
  await unlockPrivateFixtureInCurrentWorkspace();
  flujo.passphrase = passphrase;
  await ensureSchedulerStarted();
  defaultAgent = newAgent('Research Writer', {
    name: 'Write Step',
    model: PLAYED_MODEL,
    instructions: 'Answer concisely.',
  });
  await backendFlows().saveFlow(defaultAgent);
});

afterEach(async () => {
  cleanup();
  window.localStorage.clear();
  flujo.ai.thinks = false;
  flujo.ai.refusesWith = undefined;
  flujo.ai.finishAll();
  await pagePlannedExecutions().setPaused(false);
  await clearAutomations();
  await flujo.rest();
});

afterAll(async () => {
  cleanup();
  await flujo.close();
});

interface PromiseRow {
  promise: string;
  verify: () => Promise<void>;
}

const promises: PromiseRow[] = [
  {
    promise: 'Shows each automation row with name, start, agent, next start, and last run',
    verify: async () => {
      const auto = await makeAuto({ name: 'Morning Digest', prompt: 'Summarize digest' });
      await scheduler().runNow(auto.id);
      const page = await mountPage('/automation/triggers');
      await waitUntil(() => Boolean(rowOf('Morning Digest')?.textContent?.includes('Research Writer')), {
        waitingFor: 'Morning Digest row with agent name',
      });
      const row = rowOf('Morning Digest')!;
      expect(row).toHaveTextContent('Morning Digest');
      expect(row).toHaveTextContent(/Every day at .* · Research Writer/);
      expect(row).toHaveTextContent(/Next: /);
      expect(row).toHaveTextContent(/Last: done/);
      page.unmount();
    },
  },
  {
    promise: 'Shows Working, what it waits for, Paused, or Switched off on the row',
    verify: async () => {
      const prompt = `Working check ${randomUUID()}`;
      const exclusive = await makeAuto({
        name: 'Exclusive Runner',
        prompt,
        superExclusive: true,
        startRestriction: 'exclusive',
      });
      const follower = await makeAuto({ name: 'Waiting Follower', enabled: true });
      const offAuto = await makeAuto({ name: 'Switched Off One', enabled: false });

      flujo.ai.thinks = true;
      const exclusiveRun = scheduler().fire(exclusive, { kind: 'schedule', summary: 'Exclusive schedule' });
      await waitUntil(() => flujo.ai.isThinkingAbout(prompt), { waitingFor: 'exclusive run working' });
      void scheduler().queueFire(follower, { kind: 'schedule', summary: 'Schedule' });
      await waitUntil(async () => Boolean((await entryOf(follower.id)).status.waitsForExclusive), {
        waitingFor: 'follower waiting for exclusive holder',
      });

      let page = await mountPage('/automation/triggers');
      await waitUntil(() => Boolean(rowOf('Exclusive Runner')?.textContent?.includes('Working')), {
        waitingFor: 'Working state on row',
      });
      expect(rowOf('Waiting Follower')).toHaveTextContent(/Waits until “Exclusive Runner” is done/);
      expect(rowOf('Switched Off One')).toHaveTextContent('Switched off');
      page.unmount();

      flujo.ai.thinks = false;
      await flujo.ai.goOn(prompt, 'Exclusive finished.');
      await exclusiveRun;
      await waitForRuns(follower.id, runs => runs.some(r => r.status === 'completed'));

      await pagePlannedExecutions().setPaused(true);
      page = await mountPage('/automation/triggers');
      await waitUntil(() => Boolean(rowOf('Exclusive Runner')?.textContent?.includes('Paused')), {
        waitingFor: 'Paused state on row',
      });
      expect(offAuto.enabled).toBe(false);
      page.unmount();
    },
  },
  {
    promise: 'Shows when a run stands in the debugger until you let it go on',
    verify: async () => {
      const prompt = `Debug run ${randomUUID()}`;
      const auto = await makeAuto({ name: 'Debugger Watch', prompt });

      flujo.ai.thinks = true;
      const page = await mountPage(`/automation/triggers?automation=${auto.id}`);
      const runBtn = await screen.findByRole('button', { name: 'Run now' });
      await clickEl(runBtn);

      await waitUntil(() => flujo.ai.isThinkingAbout(prompt), { waitingFor: 'AI to start run' });
      let conversationId = '';
      await waitUntil(async () => {
        const entry = await entryOf(auto.id);
        conversationId = entry.now?.[0]?.conversationId ?? '';
        return conversationId.length > 0;
      }, { waitingFor: 'live conversation id' });

      const attachRes = await fetch(`/v1/chat/conversations/${encodeURIComponent(conversationId)}/debug/attach`, {
        method: 'POST',
      });
      expect(attachRes.status).toBe(200);

      await flujo.ai.goOn(prompt, 'Paused at debugger boundary.');
      const pausedRuns = await waitForRuns(
        auto.id,
        runs => runs.some(r => r.status === 'needs_approval' && r.pausedInDebugger === true),
        'run record paused in debugger',
      );
      expect(pausedRuns.at(-1)).toMatchObject({ status: 'needs_approval', pausedInDebugger: true });

      page.unmount();
      const reloaded = await mountPage(`/automation/triggers?automation=${auto.id}`);
      await waitUntil(() => Boolean(rowOf('Debugger Watch')), { waitingFor: 'Debugger Watch row' });
      expect(rowOf('Debugger Watch')).toHaveTextContent('Needs you');
      expect(rowOf('Debugger Watch')).toHaveTextContent('It stands in the debugger until you let it go on');

      flujo.ai.thinks = false;
      const continueRes = await fetch(`/v1/chat/conversations/${encodeURIComponent(conversationId)}/debug/continue`, {
        method: 'POST',
      });
      expect(continueRes.status).toBe(200);

      await waitForRuns(auto.id, runs => runs.some(r => r.status === 'completed'), 'completed run after debugger continue');
      await waitUntil(() => {
        const row = rowOf('Debugger Watch');
        return Boolean(
          row?.textContent?.includes('Last: done')
          && !row.textContent.includes('It stands in the debugger'),
        );
      }, { waitingFor: 'row to show completed after debugger continue' });
      reloaded.unmount();
    },
  },
  {
    promise: 'Names waiting starts in line with the time of the oldest one',
    verify: async () => {
      const prompt = `Queue line ${randomUUID()}`;
      const auto = await makeAuto({ name: 'Queued Line', prompt });
      flujo.ai.thinks = true;
      void scheduler().queueFire(auto, { kind: 'schedule', summary: 'First' });
      await waitUntil(() => flujo.ai.isThinkingAbout(prompt), { waitingFor: 'first run working' });
      void scheduler().queueFire(auto, { kind: 'schedule', summary: 'Second' });
      void scheduler().queueFire(auto, { kind: 'schedule', summary: 'Third' });
      await waitUntil(async () => (await entryOf(auto.id)).status.waitingStarts === 2, {
        waitingFor: '2 waiting starts',
      });

      const page = await mountPage('/automation/triggers');
      const row = await untilFound(() => rowOf('Queued Line'), 'Queued Line row');
      expect(row).toHaveTextContent(/2 starts waiting since /);
      page.unmount();
    },
  },
  {
    promise: 'Shows in red why an automation failed or cannot start',
    verify: async () => {
      const auto = await makeAuto({ name: 'Broken Run' });
      flujo.ai.refusesWith = 'Service upstream crashed';
      await scheduler().runNow(auto.id);

      const page = await mountPage('/automation/triggers');
      await waitUntil(() => Boolean(rowOf('Broken Run')?.textContent?.includes('Failed')), {
        waitingFor: 'Broken Run failed state',
      });
      const row = rowOf('Broken Run')!;
      expect(row).toHaveTextContent(/Failed/);
      const failedSpan = [...row.querySelectorAll<HTMLElement>('span')].find(el => el.textContent?.includes('Failed'))!;
      const rgb = window.getComputedStyle(failedSpan).color;
      const [r = 0, g = 0] = (rgb.match(/\d+/g) ?? []).map(Number);
      expect(r).toBeGreaterThan(g);
      page.unmount();
    },
  },
  {
    promise: 'Shows the list at once after restart with hundreds of automations and memory agents',
    verify: async () => {
      const { saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
      const role = await pageRoles().create({ name: nextId('Scale Role'), prompt: 'Keep notes.' });
      const { persona } = await pagePersonas().create({
        name: 'Scale Memory Agent',
        mission: 'Remember hundreds of items.',
        roleVersionId: role.currentVersionId,
        idempotencyKey: nextId('scale-mem'),
      });
      const nowIso = new Date().toISOString();
      const hundreds: PlannedExecution[] = Array.from({ length: 220 }, (_, i) => ({
        id: `scale-auto-${String(i).padStart(3, '0')}`,
        name: `Scale Auto ${String(i).padStart(3, '0')}`,
        enabled: true,
        flowId: defaultAgent.id,
        ...(i === 0 ? { personaId: persona.id } : {}),
        prompt: `Scale prompt ${i}`,
        createdAt: nowIso,
        updatedAt: nowIso,
        trigger: dailyQuiet,
      }));
      try {
        await saveItem(StorageKey.PLANNED_EXECUTIONS, { version: 1, paused: false, executions: hundreds });
        await restartFlujo(false);
        const page = await mountPage('/automation/triggers');
        await waitUntil(() => Boolean(rowOf('Scale Auto 000')), { waitingFor: 'first row immediately after restart' });
        page.unmount();
      } finally {
        await saveItem(StorageKey.PLANNED_EXECUTIONS, { version: 1, paused: false, executions: [] });
        await ensureSchedulerStarted();
      }
    },
  },
  {
    promise: 'Search matches automation name, start description, agent, and message',
    verify: async () => {
      const secondAgent = newAgent('Special Analyst', {
        name: 'Analyze',
        model: PLAYED_MODEL,
        instructions: 'Analyze numbers.',
      });
      await backendFlows().saveFlow(secondAgent);
      await makeAuto({ name: 'Alpha Ledger', prompt: 'Reconcile ledger' });
      await makeAuto({
        name: 'Beta Webhook',
        flowId: secondAgent.id,
        prompt: 'UniqueZetaPromptToken',
        trigger: { type: 'webhook', token: randomUUID() },
      });

      const page = await mountPage('/automation/triggers');
      await waitUntil(() => Boolean(rowOf('Beta Webhook')?.textContent?.includes('Special Analyst')), {
        waitingFor: 'Beta Webhook row with Special Analyst',
      });
      const searchBox = screen.getByRole('searchbox');

      await typeValue(searchBox, 'Alpha Ledger');
      expect(rowIds()).toHaveLength(1);
      expect(rowOf('Alpha Ledger')).toBeDefined();

      await typeValue(searchBox, 'address is called');
      expect(rowIds()).toHaveLength(1);
      expect(rowOf('Beta Webhook')).toBeDefined();

      await typeValue(searchBox, 'Special Analyst');
      expect(rowIds()).toHaveLength(1);
      expect(rowOf('Beta Webhook')).toBeDefined();

      await typeValue(searchBox, 'UniqueZetaPromptToken');
      expect(rowIds()).toHaveLength(1);
      expect(rowOf('Beta Webhook')).toBeDefined();
      page.unmount();
      await backendFlows().deleteFlow(secondAgent.id);
    },
  },
  {
    promise: 'Show offers six list views and remembers the chosen view in this browser',
    verify: async () => {
      await makeAuto({ name: 'Zeta Auto' });
      await makeAuto({ name: 'Alpha Auto', trigger: { type: 'webhook', token: randomUUID() } });

      let page = await mountPage('/automation/triggers');
      await untilFound(() => rowOf('Alpha Auto'), 'Alpha Auto row');
      const showCombo = screen.getByRole('combobox', { name: /Show/ });
      await act(async () => { fireEvent.mouseDown(showCombo); });
      const labels = screen.getAllByRole('option').map(o => o.textContent);
      expect(labels).toEqual([
        'All',
        'By name',
        'Last run first',
        'Newest first',
        'By state',
        'By what starts them',
      ]);
      await clickEl(screen.getByRole('option', { name: 'By what starts them' }));
      expect(await screen.findByRole('heading', { name: 'At a set time' })).toBeInTheDocument();
      page.unmount();

      page = await mountPage('/automation/triggers');
      expect(await screen.findByRole('heading', { name: 'At a set time' })).toBeInTheDocument();
      page.unmount();
    },
  },
  {
    promise: 'Choose several shows row checkboxes and bottom bar with all seven actions',
    verify: async () => {
      await makeAuto({ name: 'First Bulk' });
      await makeAuto({ name: 'Second Bulk' });
      const page = await mountPage('/automation/triggers');
      await untilFound(() => rowOf('First Bulk'), 'First Bulk row');

      await clickEl(screen.getByRole('button', { name: 'More for this list' }));
      await clickEl(await screen.findByRole('menuitem', { name: 'Choose several' }));

      expect(screen.getAllByRole('checkbox')).toHaveLength(2);
      await clickEl(screen.getAllByRole('checkbox')[0]);
      const bar = screen.getByRole('toolbar');
      for (const action of ['Choose all', 'Switch on', 'Switch off', 'Star', 'Folder', 'Delete', 'Done']) {
        expect(within(bar).getByRole('button', { name: action })).toBeInTheDocument();
      }
      page.unmount();
    },
  },
  {
    promise: 'Bulk changes offer Undo restoring every automation to what it had before',
    verify: async () => {
      const a = await makeAuto({ name: 'Bulk On', enabled: true, folder: 'Ops' });
      const b = await makeAuto({ name: 'Bulk Off', enabled: false });

      const page = await mountPage('/automation/triggers');
      await untilFound(() => rowOf('Bulk On'), 'Bulk On row');
      await clickEl(screen.getByRole('button', { name: 'More for this list' }));
      await clickEl(await screen.findByRole('menuitem', { name: 'Choose several' }));
      const bar = screen.getByRole('toolbar');
      await clickEl(within(bar).getByRole('button', { name: 'Choose all' }));
      await clickEl(within(bar).getByRole('button', { name: 'Star' }));
      await waitUntil(async () => Boolean((await entryOf(a.id)).execution.favorite && (await entryOf(b.id)).execution.favorite), {
        waitingFor: 'both starred on server',
      });
      await clickEl(await untilFound(() => screen.queryByRole('button', { name: 'Undo' }), 'Undo bulk star'));
      await waitUntil(async () => !(await entryOf(a.id)).execution.favorite && !(await entryOf(b.id)).execution.favorite, {
        waitingFor: 'both unstarred on server after Undo',
      });
      expect((await entryOf(a.id)).execution.folder).toBe('Ops');
      expect((await entryOf(b.id)).execution.enabled).toBe(false);
      page.unmount();
    },
  },
  {
    promise: 'New automation sheet shows When, What, Runs while open, folds, and auto-filled Name',
    verify: async () => {
      const page = await mountPage('/automation/triggers');
      const addBtn = await untilFound(() => screen.queryAllByRole('button', { name: 'New automation' })[0], 'New automation');
      await clickEl(addBtn);

      const dialog = await untilFound(() => screen.queryByRole('dialog'), 'New automation dialog');
      expect(within(dialog).getByText('When?')).toBeInTheDocument();
      expect(within(dialog).getByText('What should happen?')).toBeInTheDocument();
      expect(within(dialog).getByText('Runs while FLUJO is open on this computer.')).toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: /When you hear from it:/ })).toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: /Start only if/ })).toBeInTheDocument();

      const msgBox = within(dialog).getByRole('textbox', { name: /Message/ });
      await typeValue(msgBox, 'Check all morning shipments.');
      const nameBox = within(dialog).getByRole('textbox', { name: 'Name' });
      expect(nameBox).toHaveAttribute('placeholder', 'Check all morning shipments');
      page.unmount();
    },
  },
  {
    promise: 'Create or Save says in one sentence what is still missing',
    verify: async () => {
      const page = await mountPage('/automation/triggers?add=1');
      const dialog = await untilFound(() => screen.queryByRole('dialog'), 'New automation dialog');
      await clickEl(within(dialog).getByRole('radio', { name: 'When files change' }));
      await clickEl(within(dialog).getByRole('button', { name: 'Create' }));
      const alert = await untilFound(() => within(dialog).queryByRole('alert'), 'missing folder alert');
      expect(alert.textContent).toMatch(/folder/i);
      page.unmount();
    },
  },
  {
    promise: 'New automation begins with new-chat defaults and stands in the list at once',
    verify: async () => {
      const page = await mountPage('/automation/triggers?add=1');
      const dialog = await untilFound(() => screen.queryByRole('dialog'), 'New automation dialog');
      expect(await untilFound(() => within(dialog).queryByRole('button', { name: 'When it asks you: Ask when it matters' }), 'default approval')).toBeInTheDocument();
      await waitUntil(() => (within(dialog).getByRole('combobox', { name: 'Who answers' }) as HTMLInputElement).value.length > 0, {
        waitingFor: 'default worker filled in',
      });
      await typeValue(within(dialog).getByRole('textbox', { name: /Message/ }), 'Immediate list check');
      await clickEl(within(dialog).getByRole('button', { name: 'Create' }));

      const row = await untilFound(() => rowOf('Immediate list check'), 'created row in list');
      expect(row).toBeInTheDocument();
      page.unmount();
    },
  },
  {
    promise: 'Automation step in agent builder names its start and opens the automation',
    verify: async () => {
      const auto = await makeAuto({
        name: 'Builder Linked Start',
        trigger: { type: 'schedule', cron: '0 8 * * 1-5' },
      });
      const triggerStep = makeStep('trigger', {
        label: 'Start',
        properties: { executionId: auto.id },
      });
      const agentWithTrigger = addStep(defaultAgent, triggerStep);
      const { AgentEditorContext } = require('@/frontend/components/Agents/steps/editor') as typeof import('@/frontend/components/Agents/steps/editor');
      const AgentBuilderAutomationForm = (require('@/frontend/components/Agents/steps/forms/AutomationForm') as typeof import('@/frontend/components/Agents/steps/forms/AutomationForm')).default;
      const editor: import('@/frontend/components/Agents/steps/editor').AgentEditor = {
        agent: agentWithTrigger,
        change: () => undefined,
        changeWithUndo: () => false,
        tellFailure: () => undefined,
        agents: [{ id: defaultAgent.id, name: defaultAgent.name, models: [PLAYED_MODEL.id], needsAi: false, missingApps: [] }],
        apps: [],
        open: () => undefined,
        openAgent: () => undefined,
        connectAi: () => undefined,
        save: async () => undefined,
      };
      const view = await mountWithProviders(
        h(AgentEditorContext.Provider, { value: editor }, h(AgentBuilderAutomationForm, { step: triggerStep })),
      );
      expect(await screen.findByText(/Builder Linked Start: Monday to Friday at 8:00 AM/)).toBeInTheDocument();
      const link = screen.getByRole('link', { name: 'Open the automation' });
      expect(link).toHaveAttribute('href', `/automation/triggers?automation=${encodeURIComponent(auto.id)}`);
      view.unmount();
    },
  },
  {
    promise: 'How often offers rhythms, even steps, cron, next three starts, catch-up, and zone fold',
    verify: async () => {
      const page = await mountPage('/automation/triggers?add=1');
      const dialog = await untilFound(() => screen.queryByRole('dialog'), 'New automation dialog');
      const catchUp = within(dialog).getByRole('checkbox', { name: /Make up for a start missed/ });
      expect(catchUp).toBeChecked();

      const howCombo = within(dialog).getByRole('combobox', { name: 'How often' });
      await act(async () => { fireEvent.mouseDown(howCombo); });
      const rhythmOptions = screen.getAllByRole('option').map(o => o.textContent);
      expect(rhythmOptions).toEqual(expect.arrayContaining([
        'Once',
        'Every day',
        'Monday to Friday',
        'Every week',
        'Every other week',
        'Every month',
        'Every year',
        'Every few hours',
        'Every few minutes',
        'Every few seconds',
      ]));
      await clickEl(screen.getByRole('option', { name: 'Every few minutes' }));
      expect(catchUp).not.toBeChecked();

      await pickSelect(dialog, 'How often', 'Every month');
      expect(catchUp).toBeChecked();
      await pickSelect(dialog, 'Day of the month', /First Monday/);
      expect(within(dialog).getByRole('combobox', { name: 'Day' })).toBeInTheDocument();

      expect(within(dialog).getByRole('button', { name: /Time zone/ })).toBeInTheDocument();
      await waitUntil(() => {
        const status = within(dialog).queryByRole('status')?.textContent ?? '';
        return status.startsWith('Next:') && status.split(' · ').length === 3;
      }, { waitingFor: 'next three starts preview' });
      page.unmount();
    },
  },
  {
    promise: 'Website and app watches retry failed changes and show three-failure backoff notice',
    verify: async () => {
      let bodyText = 'version-1';
      const site: Server = createServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/plain' }).end(bodyText);
      });
      await new Promise<void>(resolve => site.listen(0, '127.0.0.1', resolve));
      const siteUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}/feed`;
      let autoId = '';
      try {
        const auto = await makeAuto({
          name: 'Website Watcher',
          trigger: { type: 'url-watch', url: siteUrl, cron: '* * * * * *' },
        });
        autoId = auto.id;
        await waitUntil(async () => {
          const { loadExecutionState } = flujo.part<typeof import('@/backend/services/scheduler/state')>('backend/services/scheduler/state');
          return Boolean((await loadExecutionState(auto.id)).lastHash);
        }, { waitingFor: 'initial url baseline primed' });

        flujo.ai.thinks = true;
        bodyText = 'version-2';
        for (let attempt = 1; attempt <= 3; attempt += 1) {
          await waitUntil(() => flujo.ai.isThinkingAbout('Website Watcher'), { waitingFor: `attempt ${attempt}` });
          await flujo.ai.goOn('Website Watcher', { refusal: 'Bad request', status: 400 });
        }
        flujo.ai.thinks = false;

        await waitUntil(async () => (await entryOf(auto.id)).status.startProblem?.kind === 'keeps-failing', {
          waitingFor: 'keeps-failing start problem after 3 failed runs',
        });

        const page = await mountPage('/automation/triggers');
        const row = await untilFound(() => rowOf('Website Watcher'), 'Website Watcher row');
        expect(row).toHaveTextContent('It failed 3 times. FLUJO keeps trying, with longer pauses');
        page.unmount();
      } finally {
        if (autoId) await scheduler().delete(autoId).catch(() => undefined);
        await new Promise<void>(resolve => site.close(() => resolve()));
      }
    },
  },
  {
    promise: 'Fold offers Take chat messages instead of reports with offline-loss note',
    verify: async () => {
      const page = await mountPage('/automation/triggers?add=1');
      const dialog = await untilFound(() => screen.queryByRole('dialog'), 'New automation dialog');
      await clickEl(within(dialog).getByRole('radio', { name: 'When an app reports something' }));
      await clickEl(within(dialog).getByRole('button', { name: 'How the reports arrive' }));
      expect(within(dialog).getByRole('switch', { name: 'Take chat messages instead of reports' })).toBeInTheDocument();
      expect(dialog.textContent).toMatch(/while FLUJO or the app is off gets lost/i);
      page.unmount();
    },
  },
  {
    promise: 'Fold shows Way with only offered delivery modes and preselects the best',
    verify: async () => {
      const appName = nextId('events-way-app');
      const stateDir = path.join(await fs.realpath(process.env.FLUJO_DATA_DIR!), nextId('events-way-dir'));
      await fs.mkdir(stateDir, { recursive: true });
      try {
        await flujo.withApps(apps =>
          apps.updateServerConfig(
            appName,
            {
              name: appName,
              transport: 'stdio',
              command: process.execPath,
              args: [path.resolve('__tests__/mcp/fixtures/eventSourceServer.mjs'), stateDir],
              disabled: false,
            } as never,
            { add: true },
          ),
        );
        const page = await mountPage('/automation/triggers?add=1');
        const dialog = await untilFound(() => screen.queryByRole('dialog'), 'New automation dialog');
        await clickEl(within(dialog).getByRole('radio', { name: 'When an app reports something' }));

        const appCombo = within(dialog).getByRole('combobox', { name: 'App' });
        await act(async () => { fireEvent.mouseDown(appCombo); });
        await clickEl(await untilFound(() => screen.queryByRole('option', { name: appName }), 'event app option'));

        const eventCombo = await untilFound(() => within(dialog).queryByRole('combobox', { name: 'What the app reports' }), 'What the app reports combobox');
        await waitUntil(() => !eventCombo.hasAttribute('disabled'), { waitingFor: 'What the app reports enabled' });
        await act(async () => { fireEvent.mouseDown(eventCombo); });
        await clickEl(await untilFound(() => screen.queryByRole('option', { name: 'message.received' }), 'message.received option'));

        await clickEl(within(dialog).getByRole('button', { name: 'How the reports arrive' }));
        const wayCombo = await untilFound(() => within(dialog).queryByRole('combobox', { name: 'Way' }), 'Way combobox');
        expect(wayCombo).toHaveTextContent(/connection|stream|open/i);
        await act(async () => { fireEvent.mouseDown(wayCombo); });
        const ways = screen.getAllByRole('option').map(o => o.textContent);
        expect(ways).toHaveLength(2);
        expect(ways.join(' ')).not.toMatch(/webhook|address/i);
        page.unmount();
      } finally {
        await flujo.withApps(apps => apps.deleteServerConfig(appName)).catch(() => undefined);
      }
    },
  },
  {
    promise: 'Starts after any finished work of a memory agent except sorting its notes',
    verify: async () => {
      const role = await pageRoles().create({ name: nextId('Notes Role'), prompt: 'Help and keep notes.' });
      const { persona } = await pagePersonas().create({
        name: 'Memory Worker',
        mission: 'Complete tasks and maintain notes.',
        roleVersionId: role.currentVersionId,
        idempotencyKey: nextId('mem-worker'),
      });
      const comp = await pagePersonas().getComposition(persona.id);
      const coreFlowId = comp.core?.effectiveFlowRef ?? comp.coreFlowRef ?? '';
      const upstream = await makeAuto({
        name: 'Memory Upstream',
        personaId: persona.id,
        flowId: coreFlowId,
        prompt: 'Do primary memory task',
      });
      const follower = await makeAuto({
        name: 'After Memory Agent',
        prompt: 'Follow memory agent completion',
        trigger: { type: 'flow-event', source: { personaId: persona.id }, on: ['completed'] },
      });

      await scheduler().runNow(upstream.id);
      await waitForRuns(follower.id, runs => runs.filter(r => r.status === 'completed').length === 1, 'follower ran once');

      const dispatcher = flujo.part<typeof import('@/backend/services/enduringAgents/personaDispatcher')>(
        'backend/services/enduringAgents/personaDispatcher',
      );
      await waitUntil(async () => {
        await dispatcher.reconcilePersonaFlowDispatches();
        const dispatches = await dispatcher.listPersonaFlowDispatches(persona.id);
        return dispatches.some(d => d.admission.kind === 'maintenance' && d.state === 'completed');
      }, { waitingFor: 'memory agent maintenance completed' });
      await flujo.rest();

      const followerRuns = (await pagePlannedExecutions().loadRuns(follower.id))?.runs ?? [];
      expect(followerRuns.filter(r => r.status === 'completed')).toHaveLength(1);
    },
  },
  {
    promise: 'Send it into a chat that is working accepts a full chat address',
    verify: async () => {
      const appName = nextId('steer-ui-app');
      const stateDir = path.join(await fs.realpath(process.env.FLUJO_DATA_DIR!), nextId('steer-ui-dir'));
      await fs.mkdir(stateDir, { recursive: true });
      try {
        await flujo.withApps(apps =>
          apps.updateServerConfig(
            appName,
            {
              name: appName,
              transport: 'stdio',
              command: process.execPath,
              args: [path.resolve('__tests__/mcp/fixtures/eventSourceServer.mjs'), stateDir],
              disabled: false,
            } as never,
            { add: true },
          ),
        );
        const page = await mountPage('/automation/triggers?add=1');
        const dialog = await untilFound(() => screen.queryByRole('dialog'), 'New automation dialog');
        await clickEl(within(dialog).getByRole('radio', { name: 'When an app reports something' }));
        const appCombo = within(dialog).getByRole('combobox', { name: 'App' });
        await act(async () => { fireEvent.mouseDown(appCombo); });
        await clickEl(await untilFound(() => screen.queryByRole('option', { name: appName }), 'steer app option'));

        await clickEl(within(dialog).getByRole('button', { name: 'How the reports arrive' }));
        await clickEl(within(dialog).getByRole('switch', { name: 'Take chat messages instead of reports' }));
        const steerField = within(dialog).getByRole('textbox', { name: 'Send it into a chat that is working' });
        await typeValue(steerField, 'http://127.0.0.1:4200/chat?conversation=target-chat-99');
        expect(steerField).toHaveValue('target-chat-99');
        page.unmount();
      } finally {
        await flujo.withApps(apps => apps.deleteServerConfig(appName)).catch(() => undefined);
      }
    },
  },
  {
    promise: 'What it should use picks an ability of a memory agent',
    verify: async () => {
      const extraSkillFlow = newAgent('Invoice Ability', {
        name: 'Invoice Step',
        model: PLAYED_MODEL,
        instructions: 'Handle invoices.',
      });
      await backendFlows().saveFlow(extraSkillFlow);
      const role = await pageRoles().create({ name: nextId('Skilled Role'), prompt: 'General work.' });
      const { persona } = await pagePersonas().create({
        name: 'Skilled Memory Agent',
        mission: 'Use specialized abilities.',
        roleVersionId: role.currentVersionId,
        idempotencyKey: nextId('skilled-mem'),
      });
      const updatedComp = await pagePersonas().addBehavior(persona.id, {
        sourceFlowRef: extraSkillFlow.id,
        mode: 'shared',
      });
      const extraCard = updatedComp.behaviorCards.find(c => c.slotKey !== 'primary' && c.name === 'Invoice Ability');
      expect(extraCard).toBeDefined();

      const page = await mountPage('/automation/triggers?add=1');
      const dialog = await untilFound(() => screen.queryByRole('dialog'), 'New automation dialog');
      const whoCombo = within(dialog).getByRole('combobox', { name: 'Who answers' });
      await act(async () => { fireEvent.mouseDown(whoCombo); });
      await clickEl(await untilFound(() => screen.queryByRole('option', { name: /Skilled Memory Agent/ }), 'Skilled Memory Agent'));

      await pickSelect(dialog, 'What it should use', 'Invoice Ability');
      await typeValue(within(dialog).getByRole('textbox', { name: 'Name' }), 'Ability Automation');
      await clickEl(within(dialog).getByRole('button', { name: 'Create' }));

      await waitUntil(async () => {
        const list = (await pagePlannedExecutions().list({ throwOnError: true })).executions;
        return list.some(e => e.execution.name === 'Ability Automation' && e.execution.behaviorSlotKey === extraCard!.slotKey);
      }, { waitingFor: 'saved automation with chosen ability' });
      page.unmount();
    },
  },
  {
    promise: 'Message to the agent is sent at every start together with trigger context',
    verify: async () => {
      const token = randomUUID();
      const auto = await makeAuto({
        name: 'Webhook Context Runner',
        prompt: 'Inspect incoming shipment payload',
        trigger: { type: 'webhook', token },
      });
      const res = await fetch(`/api/webhooks/${encodeURIComponent(auto.id)}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Flujo-Token': token,
          'X-Flujo-Delivery-Id': randomUUID(),
        },
        body: JSON.stringify({ shipmentId: 'SHP-7788' }),
      });
      expect(res.status).toBe(202);
      await waitForRuns(auto.id, runs => runs.some(r => r.status === 'completed'));
      expect(flujo.ai.told.some(t => t.includes('Inspect incoming shipment payload') && t.includes('SHP-7788'))).toBe(true);
    },
  },
  {
    promise: 'Start only if checks plain-words condition with AI or agent up to daily cap',
    verify: async () => {
      const auto = await makeAuto({
        name: 'Condition Capped Auto',
        prompt: 'Execute conditioned work',
        aiGate: {
          mode: 'llm-gate',
          modelId: PLAYED_MODEL.id,
          condition: 'Only when urgent',
          maxCallsPerDay: 1,
        },
      });
      flujo.ai.thinks = true;
      const first = scheduler().fire(auto, { kind: 'schedule', summary: 'First check' });
      await waitUntil(() => flujo.ai.isThinkingAbout('Only when urgent'), { waitingFor: 'condition evaluation' });
      await flujo.ai.goOn('Only when urgent', JSON.stringify({ fire: false, reason: 'Nothing urgent today' }));
      flujo.ai.thinks = false;
      const firstRecord = await first;
      expect(firstRecord).toMatchObject({ status: 'skipped', conditionRejected: true });

      const secondRecord = await scheduler().fire(auto, { kind: 'schedule', summary: 'Second check' });
      expect(secondRecord).toMatchObject({ status: 'error', reason: { kind: 'condition-limit', limit: 1 } });
    },
  },
  {
    promise: 'Exclusive run makes new chats and other automations wait while it works',
    verify: async () => {
      const prompt = `Exclusive hold ${randomUUID()}`;
      const holder = await makeAuto({
        name: 'Exclusive Holder',
        prompt,
        startRestriction: 'exclusive',
        superExclusive: true,
      });
      const other = await makeAuto({ name: 'Held Automation', prompt: 'Run after exclusive' });

      flujo.ai.thinks = true;
      const holderRun = scheduler().fire(holder, { kind: 'schedule', summary: 'Exclusive' });
      await waitUntil(() => flujo.ai.isThinkingAbout(prompt), { waitingFor: 'holder running' });

      const otherQueued = await scheduler().queueFire(other, { kind: 'schedule', summary: 'Held' });
      await waitUntil(async () => Boolean((await entryOf(other.id)).status.waitsForExclusive), {
        waitingFor: 'other waiting for exclusive',
      });
      expect(flujo.ai.isThinkingAbout('Run after exclusive')).toBe(false);

      flujo.ai.thinks = false;
      await flujo.ai.goOn(prompt, 'Exclusive done.');
      await holderRun;
      const otherRes = await otherQueued.completion;
      expect(otherRes).toMatchObject({ status: 'completed' });
    },
  },
  {
    promise: 'Automation details name every rule that somebody set',
    verify: async () => {
      const folder = await newWorkFolder(nextId('rules-folder'));
      const auto = await makeAuto({
        name: 'All Rules Auto',
        workFolder: folder,
        given: { instructions: 'Write in euros.' },
        aiGate: {
          mode: 'llm-gate',
          modelId: PLAYED_MODEL.id,
          condition: 'Invoices arrived',
        },
        approvalPolicy: 'pause',
        tell: 'problems',
        overlapStrategy: 'skip',
        startRestriction: 'exclusive',
        superExclusive: true,
        emergency: true,
      });

      const page = await mountPage(`/automation/triggers?automation=${auto.id}`);
      await untilFound(() => screen.queryByRole('heading', { level: 2, name: 'All Rules Auto' }), 'All Rules Auto heading');
      const body = document.body.textContent ?? '';
      expect(body).toContain(path.basename(folder));
      expect(body).toContain('Write in euros.');
      expect(body).toContain('Invoices arrived');
      expect(body).toMatch(/something is wrong/i);
      expect(body).toMatch(/left out/i);
      page.unmount();
    },
  },
  {
    promise: 'Pause all stops starts, shows top banner with Go on, and resumes queued starts',
    verify: async () => {
      const prompt = `Paused line ${randomUUID()}`;
      const auto = await makeAuto({ name: 'Pause Line Auto', prompt });
      flujo.ai.thinks = true;
      const firstRun = scheduler().queueFire(auto, { kind: 'schedule', summary: 'First running' });
      await waitUntil(() => flujo.ai.isThinkingAbout(prompt), { waitingFor: 'first run working' });
      const queued = await scheduler().queueFire(auto, { kind: 'schedule', summary: 'Already in line' });
      await waitUntil(async () => (await entryOf(auto.id)).status.waitingStarts === 1, {
        waitingFor: 'start already in line before Pause all',
      });

      const page = await mountPage('/automation/triggers');
      await untilFound(() => rowOf('Pause Line Auto'), 'Pause Line Auto row');
      const pauseAllBtn = await untilFound(
        () => screen.queryAllByRole('button', { name: 'Pause all' }).find(b => !b.hasAttribute('disabled')),
        'enabled Pause all button',
      );
      await clickEl(pauseAllBtn);
      expect(await screen.findByText(/All automations are paused\./)).toBeInTheDocument();
      await waitUntil(async () => (await pagePlannedExecutions().list({ throwOnError: true })).paused === true, {
        waitingFor: 'server paused after Pause all',
      });

      await flujo.ai.goOn(prompt, 'First finished while paused.');
      await (await firstRun).completion;
      expect((await entryOf(auto.id)).status.waitingStarts).toBe(1);
      expect((await entryOf(auto.id)).status.running).toBe(false);

      const newWhilePaused = await scheduler().queueFire(auto, { kind: 'schedule', summary: 'New while paused' });
      await waitUntil(async () => (await entryOf(auto.id)).status.waitingStarts === 2, {
        waitingFor: 'new start held while paused',
      });
      expect((await entryOf(auto.id)).status.running).toBe(false);

      flujo.ai.thinks = false;
      flujo.ai.finishAll();
      await clickEl(screen.getByRole('button', { name: 'Go on' }));
      const completed = await queued.completion;
      const completedSecond = await newWhilePaused.completion;
      expect(completed).toMatchObject({ status: 'completed' });
      expect(completedSecond).toMatchObject({ status: 'completed' });
      page.unmount();
    },
  },
  {
    promise: 'Details offer Run now, Edit, switch, and More menu actions with distinct copy secret',
    verify: async () => {
      const secretToken = randomUUID();
      const auto = await makeAuto({
        name: 'Webhook Action Auto',
        enabled: false,
        folder: 'Finance',
        trigger: { type: 'webhook', token: secretToken },
      });

      const page = await mountPage(`/automation/triggers?automation=${auto.id}`);
      await untilFound(() => screen.queryByRole('heading', { level: 2, name: 'Webhook Action Auto' }), 'details heading');
      expect(screen.getByRole('button', { name: 'Run now' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
      expect(screen.getByRole('switch', { name: 'Switched on' })).not.toBeChecked();

      await clickEl(screen.getByRole('button', { name: 'More for Webhook Action Auto' }));
      for (const item of ['Star', 'Folder', 'Duplicate', 'Show on the map', 'Copy link', 'Delete']) {
        expect(await screen.findByRole('menuitem', { name: item })).toBeInTheDocument();
      }
      await clickEl(screen.getByRole('menuitem', { name: 'Duplicate' }));

      const dialog = await untilFound(() => screen.queryByRole('dialog'), 'Duplicate dialog');
      await clickEl(within(dialog).getByRole('button', { name: 'Create' }));

      await waitUntil(async () => {
        const list = (await pagePlannedExecutions().list({ throwOnError: true })).executions;
        return list.length === 2;
      }, { waitingFor: 'duplicate created' });

      const all = (await pagePlannedExecutions().list({ throwOnError: true })).executions;
      const copy = all.find(e => e.execution.id !== auto.id)!.execution;
      expect(copy.folder).toBe('Finance');
      expect(copy.enabled).toBe(false);
      expect(copy.trigger.type).toBe('webhook');
      if (copy.trigger.type === 'webhook') {
        expect(copy.trigger.token).not.toBe(secretToken);
      }
      page.unmount();
    },
  },
  {
    promise: 'Delete works at once without interrupting a running run and offers Undo',
    verify: async () => {
      const prompt = `Delete midrun ${randomUUID()}`;
      const auto = await makeAuto({ name: 'Midrun Delete Auto', prompt });
      flujo.ai.thinks = true;
      const running = scheduler().runNow(auto.id);
      await waitUntil(() => flujo.ai.isThinkingAbout(prompt), { waitingFor: 'AI working on Midrun Delete Auto' });
      await waitUntil(async () => ((await entryOf(auto.id)).now?.length ?? 0) === 1, {
        waitingFor: 'active run in list',
      });

      const page = await mountPage(`/automation/triggers?automation=${auto.id}`);
      await untilFound(() => screen.queryByRole('button', { name: 'More for Midrun Delete Auto' }), 'More button');
      await clickEl(screen.getByRole('button', { name: 'More for Midrun Delete Auto' }));
      await clickEl(await screen.findByRole('menuitem', { name: 'Delete' }));

      expect(await untilFound(() => screen.queryByRole('button', { name: 'Stop it' }), 'Stop it button in toast')).toBeInTheDocument();
      expect(flujo.ai.isThinkingAbout(prompt)).toBe(true);

      await clickEl(await untilFound(() => screen.queryByRole('button', { name: 'Undo' }), 'Undo delete'));
      await waitUntil(async () => {
        const list = (await pagePlannedExecutions().list({ throwOnError: true })).executions;
        return list.some(e => e.execution.id === auto.id);
      }, { waitingFor: 'automation restored by Undo' });

      flujo.ai.thinks = false;
      await flujo.ai.goOn(prompt, 'Completed undisturbed.');
      expect((await running).record).toMatchObject({ status: 'completed' });
      page.unmount();
    },
  },
  {
    promise: 'Skip or pause menu offers Skip next start and Pause until on list and Day',
    verify: async () => {
      const futureHour = (new Date().getHours() + 1) % 24;
      const auto = await makeAuto({
        name: 'Skippable Auto',
        trigger: { type: 'schedule', cron: `0 ${futureHour} * * *` },
      });

      const page = await mountPage(`/automation/triggers?automation=${auto.id}`);
      const menuBtn = await untilFound(() => screen.queryByRole('button', { name: /Skip or pause.*Skippable Auto/ }), 'Skip menu on details');
      await clickEl(menuBtn);
      expect(await screen.findByRole('menuitem', { name: /^Skip the next start \(/ })).toBeInTheDocument();
      expect(screen.getByRole('menuitem', { name: /Pause until/ })).toBeInTheDocument();
      await clickEl(screen.getByRole('menuitem', { name: /Pause until/ }));

      const pauseDialog = await untilFound(() => screen.queryByRole('dialog', { name: /Skippable Auto/ }), 'Pause until sheet');
      await clickEl(within(pauseDialog).getByRole('button', { name: /^Pause/ }));

      await waitUntil(() => Boolean(document.body.textContent?.includes('Paused until')), {
        waitingFor: 'Paused until shown',
      });
      expect(await untilFound(() => screen.queryByRole('button', { name: 'Undo' }), 'Pause Undo')).toBeInTheDocument();

      await clickEl(screen.getByRole('button', { name: /Skip or pause.*Skippable Auto/ }));
      await clickEl(await screen.findByRole('menuitem', { name: 'Go on now' }));
      await waitUntil(async () => !(await entryOf(auto.id)).execution.pausedUntil, {
        waitingFor: 'pausedUntil cleared by Go on now',
      });
      page.unmount();

      const nextRunIso = (await entryOf(auto.id)).status.nextRun!;
      const nextDayKey = nextRunIso.slice(0, 10);
      const exactDayPage = await mountPage(`/automation/triggers?view=day&day=${nextDayKey}`);
      expect(await untilFound(() => screen.queryByRole('button', { name: /Skip or pause.*Skippable Auto/ }), 'Skip menu on Day tab')).toBeInTheDocument();
      exactDayPage.unmount();
    },
  },
  {
    promise: 'Start planned for the very time a pause ends still happens',
    verify: async () => {
      const boundaryIso = new Date(Date.now() + 60_000).toISOString();
      const autoAtBoundary = await makeAuto({
        name: 'Boundary Pause Ends',
        pausedUntil: boundaryIso,
      });
      const { restsUntilLater } = require('@/shared/types/plannedExecution') as typeof import('@/shared/types/plannedExecution');
      expect(restsUntilLater(autoAtBoundary, Date.parse(boundaryIso))).toBe(false);
      expect(restsUntilLater({ pausedUntil: rightAfter(boundaryIso) }, Date.parse(boundaryIso))).toBe(true);
    },
  },
  {
    promise: 'Clear them drops waiting starts with Undo, marks skipped in Last runs, and enters trash',
    verify: async () => {
      const prompt = `Clear waiting ${randomUUID()}`;
      const auto = await makeAuto({ name: 'Clearable Queue', prompt });
      flujo.ai.thinks = true;
      void scheduler().queueFire(auto, { kind: 'schedule', summary: 'Running' });
      await waitUntil(() => flujo.ai.isThinkingAbout(prompt), { waitingFor: 'first run working' });
      void scheduler().queueFire(auto, { kind: 'schedule', summary: 'Waiting 1' });
      void scheduler().queueFire(auto, { kind: 'schedule', summary: 'Waiting 2' });
      await waitUntil(async () => (await entryOf(auto.id)).status.waitingStarts === 2, {
        waitingFor: '2 waiting starts in line',
      });

      const page = await mountPage(`/automation/triggers?automation=${auto.id}`);
      const clearBtn = await untilFound(() => screen.queryByRole('button', { name: /Clear them/ }), 'Clear them button');
      await clickEl(clearBtn);

      await waitUntil(async () => (await entryOf(auto.id)).status.waitingStarts === 0, {
        waitingFor: 'waiting starts cleared',
      });
      await waitUntil(() => Boolean(document.body.textContent?.includes('Cleared by hand while it was waiting')), {
        waitingFor: 'Cleared by hand in Last runs',
      });

      const trashRes = await fetch('/api/trash');
      const trashItems = (await trashRes.json()) as Array<{ kind: string }>;
      expect(trashItems.some(item => item.kind === 'automation-starts')).toBe(true);

      await clickEl(await untilFound(() => screen.queryByRole('button', { name: 'Undo' }), 'Undo clear waiting starts'));
      await waitUntil(async () => (await entryOf(auto.id)).status.waitingStarts === 2, {
        waitingFor: '2 waiting starts restored by Undo',
      });

      const { internalCallTool } = flujo.part<typeof import('@/backend/services/mcp/internalTools')>(
        'backend/services/mcp/internalTools',
      );
      const { mcpService: backendMcp } = flujo.part<typeof import('@/backend/services/mcp')>('backend/services/mcp');
      const toolCleared = await internalCallTool(backendMcp, 'clear_waiting_starts', { execution: 'Clearable Queue' });
      expect((toolCleared.content[0] as { text: string }).text).toContain('"cleared": 2');
      page.unmount();
    },
  },
  {
    promise: 'Recently deleted keeps deleted automations 30 days with Restore and Delete for good',
    verify: async () => {
      const prompt = `Trash restore ${randomUUID()}`;
      const auto = await makeAuto({ name: 'Restorable Auto', prompt });
      await scheduler().runNow(auto.id);

      flujo.ai.thinks = true;
      void scheduler().queueFire(auto, { kind: 'schedule', summary: 'Active before delete' });
      await waitUntil(() => flujo.ai.isThinkingAbout(prompt), { waitingFor: 'active run' });
      void scheduler().queueFire(auto, { kind: 'schedule', summary: 'Queued before delete' });
      await waitUntil(async () => (await entryOf(auto.id)).status.waitingStarts === 1, {
        waitingFor: '1 waiting start before delete',
      });
      flujo.ai.thinks = false;
      await pagePlannedExecutions().setPaused(true);
      await flujo.ai.goOn(prompt, 'Finished active run.');
      await waitUntil(async () => (await entryOf(auto.id)).status.waitingStarts === 1 && !(await entryOf(auto.id)).status.running, {
        waitingFor: '1 waiting start preserved while paused',
      });

      const page = await mountPage('/automation/triggers');
      await untilFound(() => rowOf('Restorable Auto'), 'Restorable Auto row');
      await clickEl(screen.getByRole('button', { name: 'More for Restorable Auto' }));
      await clickEl(await screen.findByRole('menuitem', { name: 'Delete' }));
      await waitUntil(() => rowOf('Restorable Auto') === undefined, { waitingFor: 'row removed after Delete' });

      const trashEntries = (await (await fetch('/api/trash?kind=automation')).json()) as Array<{ deletedAt: number | string; expiresAt: number | string }>;
      expect(trashEntries.length).toBeGreaterThanOrEqual(1);
      expect(Math.round((Number(new Date(trashEntries[0].expiresAt)) - Number(new Date(trashEntries[0].deletedAt))) / (24 * 60 * 60_000))).toBe(30);

      const emptyDeletedBtn = await untilFound(() => screen.queryByRole('button', { name: 'Recently deleted' }), 'Recently deleted button');
      await clickEl(emptyDeletedBtn);
      const trashDialog = await untilFound(() => screen.queryByRole('dialog', { name: /Recently deleted/ }), 'Recently deleted dialog');
      const restorableLabel = await untilFound(() => within(trashDialog).queryByText('Restorable Auto'), 'Restorable Auto in trash');
      const restorableRow = restorableLabel.parentElement!.parentElement!;
      expect(within(restorableRow).getByRole('button', { name: 'Delete for good' })).toBeInTheDocument();
      expect(restorableRow.textContent).toMatch(/Kept until/);
      await clickEl(within(restorableRow).getByRole('button', { name: 'Restore' }));

      await waitUntil(async () => {
        const list = (await pagePlannedExecutions().list({ throwOnError: true })).executions;
        return list.some(e => e.execution.id === auto.id);
      }, { waitingFor: 'Restorable Auto restored from trash' });
      const restoredRuns = (await pagePlannedExecutions().loadRuns(auto.id))?.runs ?? [];
      expect(restoredRuns.length).toBeGreaterThanOrEqual(2);
      expect((await entryOf(auto.id)).status.waitingStarts).toBe(1);
      page.unmount();
    },
  },
  {
    promise: 'Last runs shows live working run with wait reason, Stop, and Open the chat',
    verify: async () => {
      const prompt = `Live retry ${randomUUID()}`;
      const auto = await makeAuto({ name: 'Live Run Auto', prompt });
      flujo.ai.thinks = true;
      const running = scheduler().runNow(auto.id);
      await waitUntil(() => flujo.ai.isThinkingAbout(prompt), { waitingFor: 'AI working' });

      let convId = '';
      await waitUntil(async () => {
        convId = (await entryOf(auto.id)).now?.[0]?.conversationId ?? '';
        return convId.length > 0;
      }, { waitingFor: 'live convId' });

      const retryAt = Date.now() + 120_000;
      flujo
        .part<typeof import('@/backend/execution/flow/engine/ExecutionEventBus')>('backend/execution/flow/engine/ExecutionEventBus')
        .executionEventBus.emit(convId, {
          type: 'recovery:retry',
          attempt: 1,
          waitingSince: Date.now(),
          retryAt,
          failure: { message: 'busy', retryable: true },
        } as never);

      const page = await mountPage(`/automation/triggers?automation=${auto.id}`);
      const region = await untilFound(() => screen.queryByRole('region', { name: 'Last runs' }), 'Last runs section');
      await waitUntil(() => Boolean(region.textContent?.includes('Next try:')), {
        waitingFor: 'Next try wait reason in Last runs',
      });
      expect(within(region).getByRole('link', { name: 'Open the chat' })).toBeInTheDocument();
      const stopBtn = within(region).getByRole('button', { name: 'Stop' });
      await clickEl(stopBtn);

      flujo.ai.thinks = false;
      const outcome = await running;
      expect(outcome.record).toMatchObject({ reason: { kind: 'stopped' } });
      page.unmount();
    },
  },
  {
    promise: 'Ended runs paginate with Show more and open RunSheet with cause, Result, chat, Details',
    verify: async () => {
      const auto = await makeAuto({ name: 'Paginated History Auto' });
      const { record } = await scheduler().runNow(auto.id);
      const { appendRunRecords } = flujo.part<typeof import('@/backend/services/scheduler/runHistory')>(
        'backend/services/scheduler/runHistory',
      );
      const older: RunRecord[] = Array.from({ length: 6 }, (_, i) => ({
        runId: `hist-run-${i}`,
        conversationId: record!.conversationId,
        firedAt: new Date(Date.now() - (10 - i) * 60_000).toISOString(),
        finishedAt: new Date(Date.now() - (10 - i) * 60_000 + 5_000).toISOString(),
        status: i === 5 ? 'error' : 'completed',
        cause: { kind: 'manual' },
        triggerSummary: 'Manual',
        outputText: i === 5 ? 'Partial output before crash' : `Earlier answer number ${i}`,
        ...(i === 5 ? { error: 'Raw stack trace ECONNRESET 9912' } : {}),
      }));
      await appendRunRecords(auto.id, older);

      const page = await mountPage(`/automation/triggers?automation=${auto.id}`);
      const showMore = await untilFound(() => screen.queryByRole('button', { name: 'Show more' }), 'Show more button');
      await clickEl(showMore);
      await waitUntil(() => Boolean(document.body.textContent?.includes('Earlier answer number 0')), {
        waitingFor: 'oldest run revealed after Show more',
      });

      const region = screen.getByRole('region', { name: 'Last runs' });
      const failedBtn = await untilFound(
        () => within(region).queryAllByRole('button').find(b => b.textContent?.includes('Failed')),
        'failed run button in Last runs',
      );
      await clickEl(failedBtn);

      const sheet = await untilFound(() => screen.queryByRole('dialog'), 'RunSheet dialog');
      expect(sheet.textContent).toContain('Started by hand');
      expect(within(sheet).getByRole('region', { name: 'Result' })).toHaveTextContent('Partial output before crash');
      expect(within(sheet).getByRole('link', { name: 'Open the chat' })).toBeInTheDocument();
      const detailsBtn = within(sheet).getByRole('button', { name: 'Details' });
      await clickEl(detailsBtn);
      expect(sheet.textContent).toContain('Raw stack trace ECONNRESET 9912');
      page.unmount();
    },
  },
  {
    promise: 'Left-out starts group same-reason misses into one line with reason and Run it now',
    verify: async () => {
      const auto = await makeAuto({ name: 'Missed Group Auto', prompt: 'Make up missed group' });
      const { appendRunRecords } = flujo.part<typeof import('@/backend/services/scheduler/runHistory')>(
        'backend/services/scheduler/runHistory',
      );
      const baseMs = Date.now() - 30 * 60_000;
      await appendRunRecords(auto.id, [
        {
          runId: 'miss-1',
          conversationId: '',
          firedAt: new Date(baseMs).toISOString(),
          finishedAt: new Date(baseMs).toISOString(),
          status: 'skipped',
          reason: { kind: 'computer-slept' },
          missed: {
            count: 3,
            from: new Date(baseMs - 60_000).toISOString(),
            to: new Date(baseMs).toISOString(),
          },
          triggerSummary: 'Asleep',
        },
      ]);

      const page = await mountPage(`/automation/triggers?automation=${auto.id}`);
      await waitUntil(() => Boolean(document.body.textContent?.includes('3 starts left out')), {
        waitingFor: 'grouped left-out starts line',
      });
      expect(document.body.textContent).toMatch(/asleep/i);
      const runItNow = screen.getByRole('button', { name: 'Run it now' });
      await clickEl(runItNow);
      await waitForRuns(auto.id, runs => runs.some(r => r.status === 'completed'), 'Run it now completed');
      page.unmount();
    },
  },
  {
    promise: 'Frequent automation notifies once until somebody looked',
    verify: async () => {
      const frequentRow = {
        id: 'chat-freq-1',
        flowId: 'flow-1',
        title: 'Frequent Check',
        createdAt: 1_000,
        updatedAt: 5_000,
        finishedAt: 5_000,
        status: 'completed' as const,
        source: 'schedule' as const,
        plannedExecutionId: 'auto-freq',
        automation: {
          tell: 'always' as const,
          newest: 'chat-freq-1',
          isFrequent: true as const,
          answer: 'All green.',
        },
      };
      const news = newsOf(frequentRow);
      expect(news).toMatchObject({ once: true });
      expect(newsOf({ ...frequentRow, seenAt: 5_000 })).toBeUndefined();
    },
  },
  {
    promise: 'Creating automation in chat asks Should FLUJO confirmation with message, Yes, No, and Details',
    verify: async () => {
      const { StandInDevice } = require('../frontend/chat/standInServer') as typeof import('../frontend/chat/standInServer');
      const { createChatPageApi } = require('@/frontend/chat/api') as typeof import('@/frontend/chat/api');
      const { createChatStore } = require('@/frontend/chat/store') as typeof import('@/frontend/chat/store');
      const { ChatStoreProvider } = require('@/frontend/chat/store/react') as typeof import('@/frontend/chat/store/react');

      const device = new StandInDevice();
      const store = createChatStore(createChatPageApi(), device.storage());
      const matter: import('@/shared/types/chatPage').Matter = {
        id: 'matter-create-auto',
        source: 'chat',
        chat: 'chat-1',
        title: 'Invoices',
        kind: 'approval',
        askedAt: Date.now(),
        text: 'create_planned_execution',
        actions: ['approve', 'reject'],
        options: {
          tool: 'create_planned_execution',
          app: 'flujo',
          arguments: JSON.stringify({
            name: 'Monday Open Items',
            cron: '0 9 * * 1',
            prompt: 'Tell me what is open.',
          }),
          asks: {
            own: 'create_planned_execution' as const,
            about: 'Monday Open Items',
            who: 'Research Writer',
            start: { type: 'schedule' as const, cron: '0 9 * * 1' },
          },
        },
      };
      const { ApprovalCard } = require('@/frontend/chat/talk/cards/ApprovalCard') as typeof import('@/frontend/chat/talk/cards/ApprovalCard');
      const StorageContext = (require('@/frontend/contexts/StorageContext') as typeof import('@/frontend/contexts/StorageContext')).default;
      const view = await mountWithProviders(
        h(
          StorageContext.Provider,
          { value: { settings: {}, globalEnvVars: {} } as never },
          h(ChatStoreProvider, { create: () => store, children: h(ApprovalCard, { matter }) }),
        ),
      );
      expect(document.body.textContent).toMatch(/should FLUJO take care of “Monday Open Items”/i);
      expect(document.body.textContent).toContain('Tell me what is open.');
      expect(screen.getByRole('button', { name: 'Yes' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'No' })).toBeInTheDocument();
      expect(document.body.textContent).toMatch(/details/i);
      view.unmount();
    },
  },
  {
    promise: 'Run chat is titled after the automation and shows cause, next run, prompt, Details',
    verify: async () => {
      const auto = await makeAuto({
        name: 'Named Run Chat Auto',
        prompt: 'Check overnight orders.',
      });
      const { record } = await scheduler().runNow(auto.id);
      const chatList = await flujo.api().list({ view: 'all' });
      const allChats = [...Object.values(chatList.groups).flat(), ...chatList.rows];
      expect(allChats.find(c => c.id === record!.conversationId)?.title).toBe('Named Run Chat Auto');
      const opened = await flujo.api().openChat(record!.conversationId, { limit: 50 });
      expect(opened.row.title).toBe('Named Run Chat Auto');

      const { MessageView } = require('@/frontend/chat/talk/MessageView') as typeof import('@/frontend/chat/talk/MessageView');
      const { TalkContext } = require('@/frontend/chat/talk/talkContext') as typeof import('@/frontend/chat/talk/talkContext');
      const firstUserMsg = opened.messages.find(m => m.role === 'user')!;
      const talk: import('@/frontend/chat/talk/talkContext').TalkContextValue = {
        unfolded: new Set(),
        onReadHelper: () => undefined,
        onUnfold: () => undefined,
        onAction: () => undefined,
        onOpenVersion: () => undefined,
      };
      const view = await mountWithProviders(
        h(TalkContext.Provider, { value: talk }, h(MessageView, { message: firstUserMsg, as: 'request' })),
      );
      expect(document.body.textContent).toMatch(/Started by hand · Next: /);
      expect(document.body.textContent).toContain('Check overnight orders.');
      const details = document.querySelector('details');
      expect(details).not.toBeNull();
      expect(details?.open).toBe(false);
      expect(details?.textContent).toContain('Details');
      view.unmount();
    },
  },
  {
    promise: 'Run with reported problems or stuck step shows counts, lists problems, and links tickets',
    verify: async () => {
      const prompt = `Problem report run ${randomUUID()}`;
      const auto = await makeAuto({ name: 'Problem Reporting Auto', prompt, tell: 'always' });
      flujo.ai.thinks = true;
      const runPromise = scheduler().fire(auto, { kind: 'schedule', summary: 'Schedule' });
      await waitUntil(() => flujo.ai.isThinkingAbout(prompt), { waitingFor: 'AI asked on problem run' });
      await flujo.ai.goOn(prompt, [
        {
          name: 'report_problem',
          args: {
            kind: 'tool_failure',
            detail: 'ERP endpoint timed out twice.',
            can_continue: true,
          },
        },
      ]);
      await waitUntil(() => flujo.ai.isThinkingAbout('The owner sees this after the run'), {
        waitingFor: 'report_problem follow-up',
      });
      flujo.ai.thinks = false;
      flujo.ai.finishAll();
      const record = await runPromise;
      expect(record.problemReports).toHaveLength(1);

      const { updateRunRecord } = flujo.part<typeof import('@/backend/services/scheduler/runHistory')>(
        'backend/services/scheduler/runHistory',
      );
      await updateRunRecord(auto.id, record.runId, { stalled: true });

      const page = await mountPage(`/automation/triggers?automation=${auto.id}`);
      const region = await untilFound(() => screen.queryByRole('region', { name: 'Last runs' }), 'Last runs');
      await waitUntil(() => Boolean(region.textContent?.includes('1 problem reported') && region.textContent.includes('got stuck')), {
        waitingFor: 'problem count and got stuck in Last runs',
      });
      const runRowBtn = await untilFound(
        () => within(region).queryAllByRole('button').find(b => b.textContent?.includes('1 problem reported')),
        'problem run button',
      );
      await clickEl(runRowBtn);

      const sheet = await untilFound(() => screen.queryByRole('dialog'), 'RunSheet with problems');
      expect(sheet.textContent).toContain('ERP endpoint timed out twice.');
      const ticketsLink = within(sheet).getByRole('link', { name: 'Show the tickets' });
      expect(ticketsLink).toHaveAttribute('href', '/?tickets=problem-report');
      page.unmount();
    },
  },
  {
    promise: 'Capped run states whether rounds or tool-less handoffs hit limit and shows summary result',
    verify: async () => {
      const cappedStep = makeStep('process', {
        label: 'Bounded Step',
        properties: {
          boundModel: PLAYED_MODEL.id,
          modelName: PLAYED_MODEL.name,
          maxTurns: 1,
        },
      });
      const cappedAgent = addStep(pageFlowService().createNewFlow('Capped Agent'), cappedStep);
      await backendFlows().saveFlow(cappedAgent);

      const prompt = `Cap test ${randomUUID()}`;
      const auto = await makeAuto({
        name: 'Turn Cap Auto',
        flowId: cappedAgent.id,
        prompt,
      });

      flujo.ai.thinks = true;
      const running = scheduler().runNow(auto.id);
      await waitUntil(() => flujo.ai.isThinkingAbout(prompt), { waitingFor: 'first turn of capped agent' });
      await flujo.ai.goOn(prompt, [
        {
          name: 'report_problem',
          args: { kind: 'other', detail: 'Used round one.', can_continue: true },
        },
      ]);
      await waitUntil(() => flujo.ai.isThinkingAbout(prompt), { waitingFor: 'forced summary turn' });
      flujo.ai.thinks = false;
      await flujo.ai.goOn(prompt, 'Completed step A; step B remains.');
      const { record } = await running;
      expect(record).toMatchObject({ status: 'capped', cappedReason: 'maxTurns' });

      const { appendRunRecords } = flujo.part<typeof import('@/backend/services/scheduler/runHistory')>(
        'backend/services/scheduler/runHistory',
      );
      await appendRunRecords(auto.id, [
        {
          runId: 'run-limit-handoffs',
          conversationId: record!.conversationId,
          firedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
          status: 'capped',
          cappedReason: 'runLimit',
          cause: { kind: 'manual' },
          triggerSummary: 'Manual',
          outputText: 'Stopped passing between steps; summary ready.',
        },
      ]);

      const page = await mountPage(`/automation/triggers?automation=${auto.id}`);
      const region = await untilFound(() => screen.queryByRole('region', { name: 'Last runs' }), 'Last runs');
      await waitUntil(() => within(region).queryAllByRole('button').filter(b => b.textContent?.includes('Stopped at its limit')).length === 2, {
        waitingFor: 'both capped runs listed',
      });

      const cappedBtns = within(region).getAllByRole('button').filter(b => b.textContent?.includes('Stopped at its limit'));
      await clickEl(cappedBtns[0]);
      let sheet = await untilFound(() => screen.queryByRole('dialog'), 'runLimit RunSheet');
      expect(sheet.textContent).toContain('The run kept passing between steps without using a tool');
      expect(within(sheet).getByRole('region', { name: 'Result' })).toHaveTextContent('Stopped passing between steps; summary ready.');
      await clickEl(within(sheet).getAllByRole('button', { name: 'Close' })[0]);
      await waitUntil(() => screen.queryByRole('dialog') === null, { waitingFor: 'first sheet closed' });

      await clickEl(within(region).getAllByRole('button').filter(b => b.textContent?.includes('Stopped at its limit'))[1]);
      sheet = await untilFound(() => screen.queryByRole('dialog'), 'maxTurns RunSheet');
      expect(sheet.textContent).toContain('A step used all its rounds, so FLUJO asked it to sum up what it did and what is left.');
      expect(within(sheet).getByRole('region', { name: 'Result' })).toHaveTextContent('Completed step A; step B remains.');
      page.unmount();
      await backendFlows().deleteFlow(cappedAgent.id);
    },
  },
  {
    promise: 'App, missing-app, and tool-error problems show Open app, Choose another app, or Change it',
    verify: async () => {
      const offApp = 'SlackWorkspace';
      try {
        await flujo.withApps(apps =>
          apps.updateServerConfig(
            offApp,
            {
              name: offApp,
              transport: 'stdio',
              command: process.execPath,
              args: [path.resolve('__tests__/mcp/fixtures/classicStdioServer.mjs')],
              disabled: true,
            } as never,
            { add: true },
          ),
        );
        const missingAppAuto = await makeAuto({
          name: 'Missing App While Off',
          enabled: false,
          given: { apps: [{ server: 'vanished-crm' }] },
        });
        const offAppAuto = await makeAuto({
          name: 'Switched Off App Auto',
          enabled: true,
          given: { apps: [{ server: offApp }] },
        });
        const refusedAuto = await makeAuto({ name: 'Refused Tool Auto' });
        scheduler().reportTriggerNotice(refusedAuto.id, 'Tool query invalid', { kind: 'app-refused', app: offApp });

        let page = await mountPage(`/automation/triggers?automation=${missingAppAuto.id}`);
        await waitUntil(() => Boolean(document.body.textContent?.includes('vanished-crm') && document.body.textContent.includes('missing')), {
          waitingFor: 'missing app message while switched off',
        });
        expect(screen.getByRole('button', { name: 'Choose another app' })).toBeInTheDocument();
        page.unmount();

        page = await mountPage(`/automation/triggers?automation=${offAppAuto.id}`);
        expect(await untilFound(() => screen.queryByRole('link', { name: 'Open SlackWorkspace' }), 'Open app link')).toHaveAttribute(
          'href',
          `/mcp?server=${encodeURIComponent(offApp)}`,
        );
        page.unmount();

        page = await mountPage(`/automation/triggers?automation=${refusedAuto.id}`);
        await waitUntil(() => Boolean(document.body.textContent?.includes('SlackWorkspace could not do what the automation asks for')), {
          waitingFor: 'app-refused message',
        });
        expect(screen.getByRole('button', { name: 'Change it' })).toBeInTheDocument();
        page.unmount();
      } finally {
        await flujo.withApps(apps => apps.deleteServerConfig(offApp)).catch(() => undefined);
      }
    },
  },
  {
    promise: 'Disk or transient start failure notes automatic retry or continuation with Details and no button',
    verify: async () => {
      const auto = await makeAuto({ name: 'Disk Busy Auto' });
      scheduler().reportTriggerNotice(auto.id, 'ENOSPC: no space left on device', { kind: 'tries-again' });

      const page = await mountPage(`/automation/triggers?automation=${auto.id}`);
      await waitUntil(() => Boolean(document.body.textContent?.includes('tries again by itself')), {
        waitingFor: 'tries again message',
      });
      const detailsBtn = screen.getByRole('button', { name: 'Details' });
      await clickEl(detailsBtn);
      expect(document.body.textContent).toContain('ENOSPC: no space left on device');
      expect(screen.queryByRole('button', { name: 'Change it' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
      page.unmount();
    },
  },
  {
    promise: 'Run needing approval shows Needs you with Open the chat or fails when unattended',
    verify: async () => {
      const appName = nextId('approval-app');
      try {
        await flujo.withApps(apps =>
          apps.updateServerConfig(
            appName,
            {
              name: appName,
              transport: 'stdio',
              command: process.execPath,
              args: [path.resolve('__tests__/mcp/fixtures/classicStdioServer.mjs')],
              disabled: false,
            } as never,
            { add: true },
          ),
        );
        const appAgent = newAgent('App Approval Agent', {
          name: 'App Step',
          model: PLAYED_MODEL,
          instructions: 'Use echo when asked.',
          apps: [{ server: appName, name: appName, tools: ['echo'] }],
        });
        await backendFlows().saveFlow(appAgent);
        const { encodeToolName } = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
          'backend/execution/flow/handlers/toolNamespace',
        );
        const toolCallName = encodeToolName(appName, 'echo');

        const pausePrompt = `Pause ask ${randomUUID()}`;
        const pauseAuto = await makeAuto({
          name: 'Pause Approval Auto',
          flowId: appAgent.id,
          prompt: pausePrompt,
          approvalPolicy: 'pause',
        });
        flujo.ai.thinks = true;
        void scheduler().queueFire(pauseAuto, { kind: 'schedule', summary: 'Ask' });
        await waitUntil(() => flujo.ai.isThinkingAbout(pausePrompt), { waitingFor: 'pauseAuto thinking' });
        await flujo.ai.goOn(pausePrompt, [
          { name: toolCallName, args: { message: 'hi' } },
        ]);
        await waitUntil(async () => Boolean((await entryOf(pauseAuto.id)).now?.[0]?.asks), {
          waitingFor: 'pauseAuto parked at tool approval',
        });

        const failPrompt = `Fail ask ${randomUUID()}`;
        const failAuto = await makeAuto({
          name: 'Fail Approval Auto',
          flowId: appAgent.id,
          prompt: failPrompt,
          approvalPolicy: 'fail',
        });
        const failRun = scheduler().fire(failAuto, { kind: 'schedule', summary: 'Unattended' });
        await waitUntil(() => flujo.ai.isThinkingAbout(failPrompt), { waitingFor: 'failAuto thinking' });
        await flujo.ai.goOn(failPrompt, [
          { name: toolCallName, args: { message: 'hi' } },
        ]);
        flujo.ai.thinks = false;
        flujo.ai.finishAll();
        const failedRec = await failRun;
        expect(failedRec).toMatchObject({ status: 'needs_approval', reason: { kind: 'had-to-ask' } });

        let page = await mountPage(`/automation/triggers?automation=${pauseAuto.id}`);
        await waitUntil(() => Boolean(rowOf('Pause Approval Auto')?.textContent?.includes('Needs you')), {
          waitingFor: 'Needs you on Pause Approval Auto',
        });
        expect(screen.getAllByRole('link', { name: 'Open the chat' }).length).toBeGreaterThanOrEqual(1);
        page.unmount();

        page = await mountPage(`/automation/triggers?automation=${failAuto.id}`);
        await waitUntil(() => Boolean(rowOf('Fail Approval Auto')?.textContent?.includes('Failed')), {
          waitingFor: 'Failed on unattended approval auto',
        });
        expect(document.body.textContent).toMatch(/nobody/i);
        page.unmount();
        await clearAutomations();
        await backendFlows().deleteFlow(appAgent.id).catch(() => undefined);
      } finally {
        await flujo.withApps(apps => apps.deleteServerConfig(appName)).catch(() => undefined);
      }
    },
  },
  {
    promise: 'Failed run at AI limit shows chat failure sentence, Use another AI, and next start',
    verify: async () => {
      const auto = await makeAuto({
        name: 'Credit Limit Auto',
        flowId: '',
        modelId: PLAYED_MODEL.id,
        prompt: 'Hit quota limit',
      });
      flujo.ai.thinks = true;
      const runPromise = scheduler().runNow(auto.id);
      await waitUntil(() => flujo.ai.isThinkingAbout('Hit quota limit'), { waitingFor: 'quota run started' });
      await flujo.ai.goOn('Hit quota limit', {
        refusal: 'You exceeded your current quota, please check your plan and billing details. (insufficient_quota)',
        status: 402,
      });
      flujo.ai.thinks = false;
      await runPromise;

      const page = await mountPage(`/automation/triggers?automation=${auto.id}`);
      const row = await untilFound(() => rowOf('Credit Limit Auto'), 'Credit Limit Auto row');
      await waitUntil(() => Boolean(row.textContent?.includes('Next:')), {
        waitingFor: 'next start shown beside failure',
      });
      expect(document.body.textContent).toMatch(/credit|quota|limit/i);
      expect(screen.queryByRole('button', { name: 'Use another AI' }) ?? screen.queryByRole('link', { name: 'Use another AI' })).not.toBeNull();
      page.unmount();
    },
  },
  {
    promise: 'App picker names off or unresponsive apps and opens Open app in new tab',
    verify: async () => {
      const offApp = 'DisabledCalendar';
      const brokenApp = 'SilentMailer';
      try {
        await flujo.withApps(async apps => {
          await apps.updateServerConfig(
            offApp,
            {
              name: offApp,
              transport: 'stdio',
              command: process.execPath,
              args: [path.resolve('__tests__/mcp/fixtures/classicStdioServer.mjs')],
              disabled: true,
            } as never,
            { add: true },
          );
          await apps.updateServerConfig(
            brokenApp,
            {
              name: brokenApp,
              transport: 'stdio',
              command: process.execPath,
              args: ['-e', 'process.exit(1)'],
              disabled: false,
            } as never,
            { add: true },
          );
        });

        const page = await mountPage('/automation/triggers?add=1');
        const dialog = await untilFound(() => screen.queryByRole('dialog'), 'New automation dialog');
        await clickEl(within(dialog).getByRole('radio', { name: 'When something is new in an app' }));

        const appCombo = within(dialog).getByRole('combobox', { name: 'App' });
        await act(async () => { fireEvent.mouseDown(appCombo); });
        expect(await untilFound(() => screen.queryByRole('option', { name: /DisabledCalendar.*switched off/i }), 'off app option')).toBeInTheDocument();
        const offOption = screen.getByRole('option', { name: /DisabledCalendar/i });
        await clickEl(offOption);

        const openLink = await untilFound(() => within(dialog).queryByRole('link', { name: 'Open DisabledCalendar' }), 'Open app link in sheet');
        expect(openLink).toHaveAttribute('target', '_blank');
        expect(openLink).toHaveAttribute('href', `/mcp?server=${encodeURIComponent(offApp)}`);
        expect(screen.getByRole('dialog')).toBeInTheDocument();
        page.unmount();
      } finally {
        await flujo.withApps(async apps => {
          await apps.deleteServerConfig(offApp).catch(() => undefined);
          await apps.deleteServerConfig(brokenApp).catch(() => undefined);
        });
      }
    },
  },
  {
    promise: 'Day tab shows Today with now line, past runs above, planned below, and sections',
    verify: async () => {
      const soon = new Date(Date.now() + 2 * 60 * 60_000);
      const plannedAuto = await makeAuto({
        name: 'Today Planned Auto',
        trigger: { type: 'schedule', cron: `${soon.getMinutes()} ${soon.getHours()} * * *` },
      });
      await scheduler().runNow(plannedAuto.id);
      await makeAuto({
        name: 'Frequent Every 5m',
        trigger: { type: 'schedule', cron: '*/5 * * * *' },
      });
      await makeAuto({
        name: 'Webhook Waiting Auto',
        trigger: { type: 'webhook', token: randomUUID() },
      });

      const page = await mountPage('/automation/triggers?view=day');
      expect(await screen.findByRole('heading', { name: 'Today' })).toBeInTheDocument();
      expect(await screen.findByRole('heading', { name: 'Many times a day' })).toBeInTheDocument();
      expect(await screen.findByRole('heading', { name: 'Start when something happens' })).toBeInTheDocument();

      await waitUntil(() => Boolean(document.body.textContent?.includes('Now,')), {
        waitingFor: 'Now line on Today',
      });
      const fullText = document.body.textContent ?? '';
      const firstRunPos = fullText.indexOf('Today Planned Auto');
      const nowLinePos = fullText.indexOf('Now,');
      expect(firstRunPos).toBeGreaterThanOrEqual(0);
      expect(firstRunPos).toBeLessThan(nowLinePos);

      await clickEl(screen.getByRole('button', { name: 'Next day' }));
      expect(await screen.findByRole('heading', { name: 'Starts on this day' })).toBeInTheDocument();
      expect(window.location.search).toContain('day=');

      await clickEl(screen.getByRole('button', { name: 'Today' }));
      expect(await screen.findByRole('heading', { name: 'Today' })).toBeInTheDocument();

      await clickEl(screen.getByRole('button', { name: 'Previous day' }));
      expect(await screen.findByRole('heading', { name: 'Ran on this day' })).toBeInTheDocument();

      const dateButton = screen.getAllByRole('button').find(b => b.getAttribute('aria-haspopup') === 'dialog')!;
      await clickEl(dateButton);
      expect(await screen.findByRole('dialog', { name: /Choose a day/i })).toBeInTheDocument();
      page.unmount();
    },
  },
  {
    promise: 'Day planned entry opens automation, run opens RunSheet with fixes, menu follows on map',
    verify: async () => {
      const upstream = await makeAuto({
        name: 'Day Upstream Auto',
        flowId: '',
        modelId: PLAYED_MODEL.id,
        prompt: 'Day upstream fail',
      });
      await makeAuto({
        name: 'Day Downstream Auto',
        trigger: { type: 'flow-event', source: { executionId: upstream.id }, on: ['completed'] },
      });

      flujo.ai.refusesWith = 'Temporary upstream overload';
      await scheduler().runNow(upstream.id);

      const page = await mountPage('/automation/triggers?view=day');
      await untilFound(() => screen.queryByRole('heading', { name: 'Today' }), 'Today heading');
      const runBtn = await untilFound(
        () => screen.queryAllByRole('button', { name: /Day Upstream Auto/ })[0],
        'failed run row on Day',
      );
      await clickEl(runBtn);

      const runDialog = await untilFound(() => screen.queryByRole('dialog'), 'RunSheet from Day');
      expect(
        within(runDialog).queryByRole('link', { name: 'Use another AI' })
        ?? within(runDialog).queryByRole('button', { name: 'Use another AI' }),
      ).not.toBeNull();
      const autoNameBtn = within(runDialog).getByRole('button', { name: 'Day Upstream Auto' });
      await clickEl(autoNameBtn);

      await untilFound(() => screen.queryByRole('heading', { level: 2, name: 'Day Upstream Auto' }), 'opened automation details');
      await clickEl(screen.getByRole('button', { name: 'More for Day Upstream Auto' }));
      await clickEl(await screen.findByRole('menuitem', { name: 'Show on the map' }));

      await waitUntil(() => window.location.search.includes('view=map') && window.location.search.includes(`automation=${upstream.id}`), {
        waitingFor: 'followed on map URL',
      });
      expect(await screen.findByText(/What follows from “Day Upstream Auto”/)).toBeInTheDocument();
      page.unmount();

      const tomorrow = new Date(Date.now() + 24 * 60 * 60_000).toISOString().slice(0, 10);
      const aheadPage = await mountPage(`/automation/triggers?view=day&day=${tomorrow}`);
      const plannedBtn = await untilFound(
        () => screen.queryAllByRole('button', { name: /Day Upstream Auto/ })[0],
        'planned entry on tomorrow',
      );
      await clickEl(plannedBtn);
      expect(await untilFound(() => screen.queryByRole('heading', { level: 2, name: 'Day Upstream Auto' }), 'opened from planned entry')).toBeInTheDocument();
      aheadPage.unmount();
    },
  },
  {
    promise: 'With packages installed, Day and Map share Everything, Made here, and package filter',
    verify: async () => {
      const pkgAgent = newAgent('Packaged Agent', {
        name: 'Pkg Step',
        model: PLAYED_MODEL,
        instructions: 'Run packaged task.',
      });
      await backendFlows().saveFlow(pkgAgent);
      const pkgAuto = await makeAuto({
        name: 'Packaged Morning Auto',
        flowId: pkgAgent.id,
      });
      const pkgId = nextId('shared-filter-pkg');
      const { packageService } = require('@/frontend/services/packages') as typeof import('@/frontend/services/packages');
      const built = await packageService.build(
        { flowIds: [pkgAgent.id], mcpServerNames: [], plannedExecutionIds: [pkgAuto.id] },
        { id: pkgId, name: 'Shared Filter Package', version: '1.0.0' },
      );

      await scheduler().delete(pkgAuto.id);
      await backendFlows().deleteFlow(pkgAgent.id);

      const dryRes = await fetch('/api/packages/install', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: 'file', manifest: built.package, consentGranted: false }),
      });
      expect(dryRes.status).toBe(200);
      const { reviewDigest } = (await dryRes.json()) as { reviewDigest: string };

      const installRes = await fetch('/api/packages/install', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: 'file',
          manifest: built.package,
          consentGranted: true,
          reviewDigest,
        }),
      });
      expect(installRes.status).toBe(200);

      try {
        const localUpstream = await makeAuto({ name: 'Local Made Auto' });
        await makeAuto({
          name: 'Local Chained Auto',
          trigger: { type: 'flow-event', source: { executionId: localUpstream.id }, on: ['completed'] },
        });

        const page = await mountPage('/automation/triggers?view=day');
        const showFilter = await untilFound(() => screen.queryByRole('combobox', { name: 'Show' }), 'package filter on Day');
        await act(async () => { fireEvent.mouseDown(showFilter); });
        const options = screen.getAllByRole('option').map(o => o.textContent);
        expect(options).toEqual(['Everything', 'Made here', 'Shared Filter Package']);
        await clickEl(screen.getByRole('option', { name: 'Made here' }));

        await clickEl(screen.getByRole('tab', { name: 'Map' }));
        const mapFilter = await untilFound(() => screen.queryByRole('combobox', { name: 'Show' }), 'shared package filter on Map');
        expect(mapFilter).toHaveTextContent('Made here');
        page.unmount();
      } finally {
        await fetch(`/api/packages/${encodeURIComponent(pkgId)}`, { method: 'DELETE' }).catch(() => undefined);
      }
    },
  },
];

describe('automations promises', () => {
  it.each(promises)('$promise', async ({ verify }) => {
    await verify();
  });
});
