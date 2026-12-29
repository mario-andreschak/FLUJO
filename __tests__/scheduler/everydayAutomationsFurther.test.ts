/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
/**
 * Second-round everyday combinations for automations: the real Automations page,
 * its form, day plan, map, agent/template builders and EarlierRuns sheet in jsdom
 * against the real FLUJO server, real routes, real runs, real files, two windows,
 * reloads and restarts — only the AI is played.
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
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { act, cleanup, configure, fireEvent, render, screen, within } from '@testing-library/react';
import { newAgent } from '@/frontend/components/Agents/create/newAgent';
import type { Deletion, ThingToDelete } from '@/shared/types/deletion';
import type { Model } from '@/shared/types/model';
import type { PlannedExecutionListEntry } from '@/frontend/services/plannedExecutions';
import type { RunRecord } from '@/shared/types/plannedExecution';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { letTheBrowserMeasure } from '../helpers/browserParts';
import { RealChatServer } from '../helpers/realChatServer';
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

jest.setTimeout(180_000);

const h = React.createElement;
const PLAYED_MODEL: Model = {
  id: 'played',
  name: 'played',
  provider: 'openai',
  adapter: 'openai',
  ApiKey: 'played',
};
const quietHour = (new Date().getHours() + 12) % 24;

let flujo: RealChatServer;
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

function pageDeletionsService() {
  return (require('@/frontend/services/deletions') as typeof import('@/frontend/services/deletions')).deletionsService;
}

async function ensureSchedulerStarted(workspace?: string): Promise<void> {
  (globalThis as { __flujo_shutdown_hooks_registered?: boolean }).__flujo_shutdown_hooks_registered = true;
  const res = await fetch(withWorkspaceUrl('/api/planned-executions/reconcile', workspace), {
    method: 'POST',
  });
  expect(res.status).toBe(200);
}

function stopInitCrons(): void {
  for (const root of [globalThis as Record<string, unknown>, nodeGlobal]) {
    for (const [key, val] of Object.entries(root)) {
      if (key.startsWith('__flujo_') && key.endsWith('_cron') && val && typeof (val as { stop?: () => void }).stop === 'function') {
        (val as { stop: () => void }).stop();
        delete root[key];
      }
    }
  }
}

async function restartFlujo(meanwhile?: () => Promise<void>): Promise<void> {
  stopInitCrons();
  await flujo.restart(meanwhile);
  pageFlowService().forgetFlows();
  pageMcpService().clearToolsCache();
  pageMcpService().clearCapabilitiesCache();
  await ensureSchedulerStarted();
}

async function allAtRest(): Promise<void> {
  await flujo.rest();
  const dispatcher = () =>
    flujo.part<typeof import('@/backend/services/enduringAgents/personaDispatcher')>(
      'backend/services/enduringAgents/personaDispatcher',
    );
  await waitUntil(
    async () => {
      await dispatcher().reconcilePersonaFlowDispatches();
      return (await dispatcher().listPersonaFlowDispatches()).every(
        ({ state }) => state !== 'queued' && state !== 'running',
      );
    },
    { waitingFor: 'agents with memory to finish', timeoutMs: 25_000 },
  );
  await flujo
    .part<typeof import('@/backend/services/enduringAgents/behaviorMaintenance')>(
      'backend/services/enduringAgents/behaviorMaintenance',
    )
    .reconcileBehaviorMaintenanceRuns();
  await flujo.rest();
}

async function deleteWithUndo(id: string, things: readonly ThingToDelete[]): Promise<Deletion> {
  let last: Deletion | undefined;
  for await (const now of pageDeletionsService().delete(id, things)) {
    if (now) last = now;
  }
  return last!;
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
  await waitUntil(
    async () => {
      const page = await pagePlannedExecutions().loadRuns(id);
      latest = page?.runs ?? [];
      return predicate(latest);
    },
    { waitingFor, timeoutMs: 25_000 },
  );
  return latest;
}

async function connectStdioApp(name: string, echoText = 'ok', shownName?: string): Promise<void> {
  const saved = await flujo.withApps(apps =>
    apps.updateServerConfig(
      name,
      {
        name,
        ...(shownName ? { shownName } : {}),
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

async function newWorkFolder(name: string): Promise<string> {
  const folder = path.join(await fs.realpath(process.env.FLUJO_DATA_DIR!), name);
  await fs.mkdir(folder, { recursive: true });
  await flujo
    .part<typeof import('@/backend/services/projects/projectStore')>('backend/services/projects/projectStore')
    .addProject(folder, false);
  return folder;
}

async function cleanupAutomations(ids: readonly string[]): Promise<void> {
  for (const id of ids) {
    await scheduler().delete(id).catch(() => undefined);
  }
}

interface MountedAutomationsPage {
  container: HTMLElement;
  unmount: () => void;
  reload: (address?: string) => Promise<MountedAutomationsPage>;
  restartAndReload: (address?: string) => Promise<MountedAutomationsPage>;
}

async function mountAutomationsPage(address?: string): Promise<MountedAutomationsPage> {
  if (address !== undefined) {
    window.history.replaceState(null, '', address);
  } else if (window.location.pathname !== '/automation/triggers') {
    window.history.replaceState(null, '', '/automation/triggers');
  }
  window.localStorage.setItem('flujo.locale', 'en');
  const AutomationsPage = (require('@/frontend/components/automations/AutomationsPage') as typeof import('@/frontend/components/automations/AutomationsPage')).default;
  const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
  const { ThemeProvider } = require('@mui/material/styles') as typeof import('@mui/material/styles');
  const { createAppTheme } = require('@/frontend/utils/muiTheme') as typeof import('@/frontend/utils/muiTheme');

  let rendered!: ReturnType<typeof render>;
  await act(async () => {
    rendered = render(
      h(I18nProvider, null, h(ThemeProvider, { theme: createAppTheme('light') }, h(AutomationsPage))),
    );
  });

  const close = () => {
    rendered.unmount();
  };

  return {
    container: rendered.container,
    unmount: close,
    async reload(nextAddress) {
      const target = nextAddress ?? `${window.location.pathname}${window.location.search}`;
      close();
      return mountAutomationsPage(target);
    },
    async restartAndReload(nextAddress) {
      const target = nextAddress ?? `${window.location.pathname}${window.location.search}`;
      close();
      await restartFlujo();
      return mountAutomationsPage(target);
    },
  };
}

const until = (reached: () => boolean | Promise<boolean>, waitingFor: string, timeoutMs = 20_000) =>
  waitUntil(reached, { waitingFor, timeoutMs });

async function untilFound<T>(find: () => T | null | undefined | false, waitingFor: string, timeoutMs = 20_000): Promise<T> {
  let latest: T | null | undefined | false;
  await waitUntil(() => {
    latest = find();
    return Boolean(latest);
  }, { waitingFor, timeoutMs });
  return latest as T;
}

const rowOf = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('[data-automation-id]')].find(item => item.textContent?.startsWith(name));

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

beforeAll(async () => {
  configure({
    defaultHidden: true,
    getElementError: message => new Error((message ?? 'Element query failed').split('\n')[0]),
  });
  letTheBrowserMeasure();
  (SVGElement.prototype as unknown as { getBBox?: () => DOMRect }).getBBox ??= () =>
    ({ x: 0, y: 0, width: 80, height: 20, top: 0, left: 0, right: 80, bottom: 20, toJSON: () => ({}) }) as DOMRect;
  global.IntersectionObserver = class {
    observe() {}
    disconnect() {}
    unobserve() {}
  } as unknown as typeof IntersectionObserver;
  flujo = await RealChatServer.start();
  const { passphrase, unlockPrivateFixtureInCurrentWorkspace } =
    require('../utils/privateProfileFixture') as typeof import('../utils/privateProfileFixture');
  await unlockPrivateFixtureInCurrentWorkspace();
  flujo.passphrase = passphrase;
  await ensureSchedulerStarted();
});

afterEach(async () => {
  cleanup();
  flujo.ai.thinks = false;
  flujo.ai.refusesWith = undefined;
  flujo.ai.finishAll();
  await pagePlannedExecutions().setPaused(false);
  await allAtRest();
});

afterAll(async () => {
  cleanup();
  stopInitCrons();
  await (globalThis as { __flujo_init_promise?: Promise<void> }).__flujo_init_promise?.catch(() => undefined);
  await (nodeGlobal as { __flujo_init_promise?: Promise<void> }).__flujo_init_promise?.catch(() => undefined);
  stopInitCrons();
  await flujo
    .part<typeof import('@/backend/services/enduringAgents/behaviorMaintenance')>(
      'backend/services/enduringAgents/behaviorMaintenance',
    )
    .admitMissedBehaviorMaintenanceRuns()
    .catch(() => undefined);
  await flujo.close();
});

interface EverydayAutomationFurtherRow {
  what: string;
  state: string;
  run: () => Promise<void>;
}

const rows: EverydayAutomationFurtherRow[] = [
  {
    what: 'creates an automation on the page, leaves and resumes unsaved edits, keeps another window’s changes when saving, and updates live when agents or apps are added, renamed or brought back from Trash',
    state: 'two windows open on the same automation, an agent or second window changing it and renaming workers meanwhile, and a deleted agent brought back from the page',
    run: async () => {
      const createdIds: string[] = [];
      const appName = nextId('desk-app');
      try {
        await connectStdioApp(appName, 'ticket-ok');
        const workDir = await newWorkFolder(nextId('desk-folder'));
        const agentA = newAgent('Morning Briefing', {
          name: 'Brief',
          model: PLAYED_MODEL,
          instructions: 'Write the morning briefing.',
        });
        expect((await pageFlowService().addFlow(agentA)).success).toBe(true);

        // 1. Mount Window 1 on AutomationsPage
        let page = await mountAutomationsPage('/automation/triggers');
        const addBtn = await untilFound(
          () => screen.queryAllByRole('button', { name: 'New automation' })[0],
          'New automation button',
        );
        await clickEl(addBtn);

        const dialog = await untilFound(() => screen.queryByRole('dialog'), 'Add automation dialog');
        const whoInput = await untilFound(
          () => within(dialog).queryByRole('combobox', { name: /Who/i }),
          'Who combobox',
        );
        await act(async () => { fireEvent.mouseDown(whoInput); });
        const agentOption = await untilFound(
          () => screen.queryByRole('option', { name: /Morning Briefing/i }),
          'Morning Briefing option',
        );
        await clickEl(agentOption);

        const msgBox = within(dialog).getByRole('textbox', { name: /Message/i });
        await typeValue(msgBox, 'Draft morning notes alpha-ui');

        // Close sheet without saving -> "Unsaved changes" toast appears -> click Undo to resume!
        const closeBtn = within(dialog).getAllByRole('button', { name: 'Close' })[0];
        await clickEl(closeBtn);
        await until(() => screen.queryByRole('dialog') === null, 'dialog closed with unsaved changes');

        const undoBtn = await untilFound(() => screen.queryByRole('button', { name: 'Undo' }), 'Unsaved changes Undo');
        await clickEl(undoBtn);

        const resumedDialog = await untilFound(() => screen.queryByRole('dialog'), 'resumed Add automation dialog');
        expect((within(resumedDialog).getByRole('textbox', { name: /Message/i }) as HTMLTextAreaElement).value).toBe(
          'Draft morning notes alpha-ui',
        );

        // Choose work folder and custom name, then Create
        const folderFold = within(resumedDialog).getByText(/Folder:/i);
        await clickEl(folderFold);
        const folderOption = await untilFound(
          () => within(resumedDialog).queryByText(path.basename(workDir)),
          'work folder option',
        );
        await clickEl(folderOption);

        // Attach app inside GivenPart
        const appsFold = within(resumedDialog).getByText(/Apps and tools:/i);
        await clickEl(appsFold);
        const appCheckbox = await untilFound(
          () => within(resumedDialog).queryByText(appName),
          'attached app choice',
        );
        await clickEl(appCheckbox);

        const timeInput = within(resumedDialog).getByLabelText('Time');
        await typeValue(timeInput, `${String(quietHour).padStart(2, '0')}:15`);

        const nameField = within(resumedDialog).getByRole('textbox', { name: /^Name$/i });
        await typeValue(nameField, 'Daily Desk Digest');

        await clickEl(within(resumedDialog).getByRole('button', { name: 'Create' }));
        await until(() => screen.queryByRole('dialog') === null, 'automation created and dialog closed');

        const madeId = new URLSearchParams(window.location.search).get('automation')!;
        expect(madeId).toBeTruthy();
        createdIds.push(madeId);

        await untilFound(() => rowOf('Daily Desk Digest'), 'created automation row on page');
        expect(document.body.textContent).toContain(path.basename(workDir));
        expect(document.body.textContent).toContain(appName);

        // Reload Window 1 and verify the page still shows the automation, its agent, folder and app
        page = await page.reload();
        await untilFound(() => rowOf('Daily Desk Digest'), 'automation row after reload');
        await until(
          () => (document.body.textContent ?? '').includes('Morning Briefing'),
          'agent name loaded after reload',
        );

        // 2. Open Edit in Window 1; MEANWHILE a second window / agent updates prompt & folder on the server,
        //    renames Morning Briefing -> Morning Briefing v2, adds a brand-new agent "Afternoon Triage",
        //    adds an agent with memory " Nora ", and renames the app!
        await clickEl(await untilFound(() => screen.queryByRole('button', { name: 'Edit' }), 'Edit button'));
        const editDialog = await untilFound(() => screen.queryByRole('dialog'), 'Edit dialog');

        // Second window / outside caller mutates the server directly over HTTP (bypassing Window 1's memory caches!)
        const patchFromWindow2 = await fetch(`/api/planned-executions/${encodeURIComponent(madeId)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ prompt: 'Updated by teammate beta-ui', folder: 'Ops Team' }),
        });
        expect(patchFromWindow2.status).toBe(200);

        const renameRes = await fetch(`/api/flow/${encodeURIComponent(agentA.id)}/changes`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ base: agentA, mine: { ...agentA, name: 'Morning Briefing v2' } }),
        });
        expect(renameRes.ok).toBe(true);

        const secondWindowAgent = newAgent('Afternoon Triage', {
          name: 'Triage',
          model: PLAYED_MODEL,
        });
        const addSecondRes = await fetch('/api/flow', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(secondWindowAgent),
        });
        expect(addSecondRes.ok).toBe(true);

        const { rolesService } = require('@/frontend/services/roles') as typeof import('@/frontend/services/roles');
        const { personasService } = require('@/frontend/services/personas') as typeof import('@/frontend/services/personas');
        const role = await rolesService.create({ name: nextId('Ops Role'), prompt: 'Watch ops.' });
        await personasService.create({
          name: 'Nora Ops',
          mission: 'Track ops follow-ups.',
          roleVersionId: role.currentVersionId,
          idempotencyKey: nextId('nora-key'),
        });

        const renamedAppName = nextId('desk-suite-renamed');
        const secondWindowApp = nextId('fresh-ops-app');
        await flujo.withApps(async apps => {
          const configs = await apps.loadServerConfigs();
          const current = (configs as Array<{ name: string }>).find(c => c.name === appName)!;
          await apps.updateServerConfig(appName, { ...current, name: renamedAppName } as never);
        });
        await connectStdioApp(secondWindowApp, 'fresh-ok');

        // Window 1 changes ONLY the time in the open Edit dialog and saves
        const editTime = within(editDialog).getByLabelText('Time');
        await typeValue(editTime, `${String(quietHour).padStart(2, '0')}:45`);
        await clickEl(within(editDialog).getByRole('button', { name: 'Save' }));
        await until(() => screen.queryByRole('dialog') === null, 'Edit dialog closed after Save');

        // Teammate's prompt and folder must be preserved alongside Window 1's new schedule!
        const merged = await entryOf(madeId);
        expect(merged.execution.prompt).toBe('Updated by teammate beta-ui');
        expect(merged.execution.folder).toBe('Ops Team');
        expect(merged.execution.trigger).toMatchObject({
          type: 'schedule',
          cron: `45 ${quietHour} * * *`,
        });

        // AND Window 1's live page must reflect the renamed agent ("Morning Briefing v2"), renamed app ("Desk Suite Renamed"),
        // and updated prompt ("Updated by teammate beta-ui") WITHOUT needing a reload!
        await until(
          () => (document.body.textContent ?? '').includes('Updated by teammate beta-ui'),
          'Window 1 shows teammate prompt',
        );
        await until(
          () => (document.body.textContent ?? '').includes('Morning Briefing v2'),
          'Window 1 updates renamed agent name live',
        );
        await until(
          () => (document.body.textContent ?? '').includes(renamedAppName),
          'Window 1 updates renamed app name live',
        );

        // Opening "New automation" in Window 1 now also offers "Afternoon Triage", "Nora Ops" and secondWindowApp created in Window 2!
        await clickEl(screen.getAllByRole('button', { name: 'New automation' })[0]);
        const addAgain = await untilFound(() => screen.queryByRole('dialog'), 'second Add dialog');
        const whoAgain = within(addAgain).getByRole('combobox', { name: /Who/i });
        await act(async () => { fireEvent.mouseDown(whoAgain); });
        await untilFound(() => screen.queryByRole('option', { name: /Afternoon Triage/i }), 'new agent from Window 2 in Who choices');
        await untilFound(() => screen.queryByRole('option', { name: /Nora Ops/i }), 'new memory agent from Window 2 in Who choices');
        await clickEl(within(addAgain).getByRole('radio', { name: /When something is new in an app/i }));
        const appCombo = await untilFound(() => within(addAgain).queryByRole('combobox', { name: /^App$/i }), 'App combobox');
        await act(async () => { fireEvent.mouseDown(appCombo); });
        await untilFound(() => screen.queryByRole('option', { name: new RegExp(secondWindowApp) }), 'new app from Window 2 in AppField');
        await clickEl(within(addAgain).getAllByRole('button', { name: 'Close' })[0]);
        await until(() => screen.queryByRole('dialog') === null, 'second Add dialog closed');

        // 3. Delete the saved agent to Trash -> Window 1 shows "Bring it back" right on AutomationDetails -> click "Bring it back"!
        await deleteWithUndo(nextId('del-agent'), [{ kind: 'agent', id: agentA.id, name: 'Morning Briefing v2' }]);
        const bringBackBtn = await untilFound(
          () => screen.queryByRole('button', { name: 'Bring it back' }),
          'Bring it back button on AutomationDetails',
        );
        await clickEl(bringBackBtn);
        await until(() => screen.queryByRole('button', { name: 'Bring it back' }) === null, 'missing banner cleared after Bring it back');

        // Immediately after "Bring it back", AutomationDetails must show "Morning Briefing v2" under "What happens" again!
        await until(
          () => (document.body.textContent ?? '').includes('Morning Briefing v2'),
          'restored agent name shown on AutomationDetails immediately after Bring it back',
        );

        // Switching the attached app off in another window immediately surfaces the app-off warning on Window 1, and switching it back on clears it!
        await flujo.withApps(async apps => {
          const configs = await apps.loadServerConfigs();
          const current = (configs as Array<{ name: string; disabled?: boolean }>).find(c => c.name === renamedAppName)!;
          await apps.updateServerConfig(renamedAppName, { ...current, disabled: true } as never);
        });
        await until(
          () => (document.body.textContent ?? '').includes(`${renamedAppName} is switched off`),
          'Window 1 shows app-off state live when another window disables the app',
        );
        await flujo.withApps(async apps => {
          const configs = await apps.loadServerConfigs();
          const current = (configs as Array<{ name: string; disabled?: boolean }>).find(c => c.name === renamedAppName)!;
          await apps.updateServerConfig(renamedAppName, { ...current, disabled: false } as never);
        });
        await until(
          () => !(document.body.textContent ?? '').includes(`${renamedAppName} is switched off`),
          'Window 1 clears app-off state live when another window re-enables the app',
        );

        // Click "Run now" on the page -> AI hears teammate's updated prompt and finishes; survives FLUJO restart + reload!
        await clickEl(screen.getByRole('button', { name: 'Run now' }));
        const runs = await waitForRuns(madeId, r => r.some(x => x.status === 'completed'));
        expect(runs.at(-1)?.status).toBe('completed');
        expect(flujo.ai.told.some(t => t.includes('Updated by teammate beta-ui'))).toBe(true);

        page = await page.restartAndReload();
        await untilFound(() => rowOf('Daily Desk Digest'), 'row after FLUJO restart and reload');
        await until(
          () =>
            (document.body.textContent ?? '').includes('Morning Briefing v2') &&
            (document.body.textContent ?? '').includes('Updated by teammate beta-ui'),
          'agent name and prompt loaded after FLUJO restart',
        );
        page.unmount();
      } finally {
        await cleanupAutomations(createdIds);
      }
    },
  },
  {
    what: 'parks a run when the AI plan is used up until a later hour, survives a restart without duplicating work, resumes when the hour arrives, and pauses all automations when the monthly budget is spent',
    state: 'AI plan used up until a certain hour across a schedule and a web-page watch, FLUJO restarted while waiting, and monthly spending limit reached',
    run: async () => {
      const createdIds: string[] = [];
      let siteBody = 'release-v1';
      const site: Server = createServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/plain' }).end(siteBody);
      });
      await new Promise<void>(resolve => site.listen(0, '127.0.0.1', resolve));
      const siteUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}/feed.txt`;
      let page: MountedAutomationsPage | undefined;

      try {
        // 1. Create a scheduled automation and a url-watch automation
        const schedSaved = await pagePlannedExecutions().create({
          name: 'Quota Digest',
          enabled: true,
          flowId: '',
          modelId: PLAYED_MODEL.id,
          prompt: 'Summarize quota digest gamma-plan',
          tell: 'always',
          trigger: { type: 'schedule', cron: `0 ${quietHour} * * *` },
        });
        expect(schedSaved.success).toBe(true);
        const schedId = schedSaved.execution!.id;
        createdIds.push(schedId);

        const urlSaved = await pagePlannedExecutions().create({
          name: 'Release Feed Watch',
          enabled: true,
          flowId: '',
          modelId: PLAYED_MODEL.id,
          prompt: 'Announce release feed delta-plan',
          tell: 'always',
          trigger: { type: 'url-watch', url: siteUrl, cron: `0 ${quietHour} * * *` },
        });
        expect(urlSaved.success).toBe(true);
        const urlId = urlSaved.execution!.id;
        createdIds.push(urlId);

        // Wait for url-watch initial arm fetch to prime lastHash
        await until(
          async () => {
            const { loadExecutionState } = flujo.part<typeof import('@/backend/services/scheduler/state')>(
              'backend/services/scheduler/state',
            );
            return Boolean((await loadExecutionState(urlId)).lastHash);
          },
          'url-watch baseline hash primed',
        );

        // 2. Both automations fire while the AI reports its plan is used up for 2 hours!
        flujo.ai.thinks = true;
        expect((await pagePlannedExecutions().runNow(schedId)).success).toBe(true);
        await until(
          async () => {
            if (flujo.ai.isThinkingAbout('Summarize quota digest gamma-plan')) {
              await flujo.ai.goOn('Summarize quota digest gamma-plan', {
                status: 429,
                refusal: 'You have hit your usage limit. Resets in 2 hours.',
              });
            }
            const cur = await entryOf(schedId);
            return Boolean(cur.now?.[0]?.waits?.retryAt && cur.now[0].waits.retryAt > Date.now() + 3_600_000);
          },
          'Quota Digest parked with multi-hour retryAt',
        );

        // Trigger url-watch change by changing siteBody and re-arming via update
        siteBody = 'release-v2';
        await scheduler().update(urlId, { prompt: 'Announce release feed delta-plan-v2' });
        await until(
          async () => {
            if (flujo.ai.isThinkingAbout('Announce release feed delta-plan-v2')) {
              await flujo.ai.goOn('Announce release feed delta-plan-v2', {
                status: 429,
                refusal: 'You have hit your usage limit. Resets in 2 hours.',
              });
            }
            const cur = await entryOf(urlId);
            return Boolean(cur.now?.[0]?.waits?.retryAt && cur.now[0].waits.retryAt > Date.now() + 3_600_000);
          },
          'Release Feed Watch parked with multi-hour retryAt',
        );
        flujo.ai.thinks = false;
        await flujo.rest();

        // 3. Mount AutomationsPage in jsdom: verify both show Working + retry wait words,
        //    and switching off Quota Digest shows no "still working" stop prompt because it only waits for retryAt
        page = await mountAutomationsPage(`/automation/triggers?automation=${encodeURIComponent(urlId)}`);
        await until(
          () => (document.body.textContent ?? '').includes('Release Feed Watch') && (document.body.textContent ?? '').includes('Working'),
          'AutomationsPage shows Working state for quota-parked url-watch run',
        );

        // Restart FLUJO while BOTH quota-parked runs still have ~2 hours remaining before resumesAt!
        const toldBeforeRestart = flujo.ai.told.filter(t => t.includes('delta-plan-v2')).length;
        expect(toldBeforeRestart).toBeGreaterThanOrEqual(1);

        page = await page.restartAndReload(`/automation/triggers?automation=${encodeURIComponent(urlId)}`);

        // After restart (before resumesAt arrives), url-watch MUST NOT have fired a second duplicate run for release-v2,
        // AND Release Feed Watch must still be tracked as running/waiting!
        await flujo.rest();
        const toldRightAfterRestart = flujo.ai.told.filter(t => t.includes('delta-plan-v2')).length;
        expect(toldRightAfterRestart).toBe(toldBeforeRestart);

        const urlAfterRestart = await entryOf(urlId);
        expect(urlAfterRestart.status.running).toBe(true);
        expect(urlAfterRestart.now?.[0]?.waits?.retryAt).toBeGreaterThan(Date.now() + 3_000_000);

        // 4. Advance the saved pause resumesAt of both parked chats to now (simulating the reset hour arriving)
        //    and let goOnWithLeftWork resume them!
        for (const id of [schedId, urlId]) {
          const entry = await entryOf(id);
          const convId = entry.now![0].conversationId!;
          const { loadConversationState } = flujo.part<typeof import('@/backend/execution/flow/loadConversationState')>(
            'backend/execution/flow/loadConversationState',
          );
          const { persistConversationAtRest } = flujo.part<typeof import('@/backend/execution/flow/persistConversationState')>(
            'backend/execution/flow/persistConversationState',
          );
          const chatState = (await loadConversationState(convId))!;
          for (const input of chatState.pendingInputs ?? []) {
            if (input.kind === 'pause') input.resumesAt = Date.now() - 1_000;
          }
          await persistConversationAtRest(convId, chatState);
        }

        await flujo.goOnWithLeftWork({ full: false });
        await allAtRest();

        const schedRuns = await waitForRuns(schedId, r => r.some(x => x.status === 'completed'), 'Quota Digest completed after reset hour');
        const urlRuns = await waitForRuns(urlId, r => r.some(x => x.status === 'completed'), 'Release Feed Watch completed after reset hour');
        expect(schedRuns.filter(x => x.status === 'completed')).toHaveLength(1);
        expect(urlRuns.filter(x => x.status === 'completed')).toHaveLength(1);
        // Exactly 1 more model call after reset hour (no duplicate 2nd run on restart!)
        expect(flujo.ai.told.filter(t => t.includes('delta-plan-v2'))).toHaveLength(toldBeforeRestart + 1);

        // 5. Monthly spending cap reached with pausesAutomations: true -> pauses all automations until next month and shows banner on page!
        const { appendStatisticsEvent, createStatisticsEvent, flushStatisticsEvents } =
          flujo.part<typeof import('@/backend/services/statistics')>('backend/services/statistics');
        const { setMonthAmount, lookAtMonthAmount } =
          flujo.part<typeof import('@/backend/services/statistics/monthAmount')>('backend/services/statistics/monthAmount');
        await setMonthAmount({ usd: 1, timeZone: 'UTC', pausesAutomations: true });
        await appendStatisticsEvent(
          createStatisticsEvent({
            type: 'model.attempt',
            runId: nextId('cost-run'),
            model: { id: PLAYED_MODEL.id },
            provider: { id: 'openai' },
            attempt: 1,
            outcome: 'completed',
            durationMs: 10,
            usage: { totalTokens: 500, reportedCostUsd: 2.5 },
          }),
        );
        await flushStatisticsEvents();
        await lookAtMonthAmount();

        page = await page.reload('/automation/triggers');
        await until(
          () => (document.body.textContent ?? '').includes('paused') && Boolean(screen.queryByRole('button', { name: 'Go on' })),
          'Monthly budget pause banner with Go on button shown on AutomationsPage',
        );
        await clickEl(screen.getByRole('button', { name: 'Go on' }));
        await until(
          async () => !(await pagePlannedExecutions().list({ throwOnError: true })).paused,
          'Clicking Go on resumes automations after monthly budget pause',
        );
        await setMonthAmount(undefined);
      } finally {
        page?.unmount();
        const { setMonthAmount } =
          flujo.part<typeof import('@/backend/services/statistics/monthAmount')>('backend/services/statistics/monthAmount');
        await setMonthAmount(undefined).catch(() => undefined);
        await new Promise<void>(resolve => site.close(() => resolve()));
        await cleanupAutomations(createdIds);
      }
    },
  },
  {
    what: 'handles a computer sleeping over scheduled starts with and without catch-up, lets the person run a missed start from the page and day plan, and follows chains on the live ReactFlow map',
    state: 'computer asleep over multiple starts, catch-up on versus off, and chained automations on the Day and Map tabs',
    run: async () => {
      const createdIds: string[] = [];
      let page: MountedAutomationsPage | undefined;
      const realDateNow = Date.now.bind(Date);
      let dateNowSpy: jest.SpiedFunction<typeof Date.now> | undefined;

      try {
        const stageOneAgent = newAgent('Sleep Stage One', {
          name: 'Collect',
          model: PLAYED_MODEL,
          instructions: 'Collect overnight items.',
        });
        const stageTwoAgent = newAgent('Sleep Stage Two', {
          name: 'Publish',
          model: PLAYED_MODEL,
          instructions: 'Publish overnight items.',
        });
        expect((await pageFlowService().addFlow(stageOneAgent)).success).toBe(true);
        expect((await pageFlowService().addFlow(stageTwoAgent)).success).toBe(true);

        // 1. Arm two schedules (catchUp: true vs catchUp: false), then simulate the computer waking 3 minutes late!
        const catchUpAuto = (
          await pagePlannedExecutions().create({
            name: 'Wake CatchUp Digest',
            enabled: true,
            flowId: stageOneAgent.id,
            prompt: 'Catch up after sleep epsilon-wake',
            tell: 'always',
            trigger: { type: 'schedule', cron: '*/2 * * * * *', timezone: 'UTC', catchUp: true },
          })
        ).execution!;
        createdIds.push(catchUpAuto.id);

        const noCatchUpAuto = (
          await pagePlannedExecutions().create({
            name: 'Strict Clock Check',
            enabled: true,
            flowId: '',
            modelId: PLAYED_MODEL.id,
            prompt: 'Do not run stale after sleep zeta-wake',
            tell: 'always',
            trigger: { type: 'schedule', cron: '*/2 * * * * *', timezone: 'UTC', catchUp: false },
          })
        ).execution!;
        createdIds.push(noCatchUpAuto.id);

        dateNowSpy = jest.spyOn(Date, 'now').mockImplementation(() => realDateNow() + 180_000);

        const catchUpRuns = await waitForRuns(
          catchUpAuto.id,
          r =>
            r.some(x => x.status === 'completed' && x.cause?.kind === 'schedule-catchup') &&
            r.some(x => x.status === 'skipped' && x.reason?.kind === 'computer-slept'),
          'catchUp:true schedule-catchup + computer-slept records',
        );
        const strictRuns = await waitForRuns(
          noCatchUpAuto.id,
          r => r.some(x => x.status === 'skipped' && x.reason?.kind === 'computer-slept'),
          'catchUp:false computer-slept record',
        );

        dateNowSpy.mockRestore();
        dateNowSpy = undefined;

        const futureHour = (new Date().getHours() + 1) % 24;
        await pagePlannedExecutions().update(catchUpAuto.id, {
          trigger: { type: 'schedule', cron: `30 ${futureHour} * * *`, catchUp: true },
        });
        await pagePlannedExecutions().update(noCatchUpAuto.id, {
          trigger: { type: 'schedule', cron: `45 ${futureHour} * * *`, catchUp: false },
        });
        await allAtRest();

        // catchUp:false MUST NOT have fired any late run when the computer woke up!
        expect(strictRuns.filter(x => x.status === 'completed')).toHaveLength(0);
        expect(flujo.ai.told.some(t => t.includes('zeta-wake'))).toBe(false);
        expect(catchUpRuns.some(x => x.cause?.kind === 'schedule-catchup')).toBe(true);

        // Multi-hour pattern across Europe/Berlin spring-forward DST keeps exact local-clock fire times (08:00 CEST = 06:00Z, not 07:00Z)
        const { startsBetween } = flujo.part<typeof import('@/backend/services/scheduler/triggers/schedule')>(
          'backend/services/scheduler/triggers/schedule',
        );
        const dstMissed = await startsBetween(
          { type: 'schedule', cron: '0 */4 * * *', timezone: 'Europe/Berlin' },
          Date.parse('2026-03-28T22:30:00.000Z'),
          Date.parse('2026-03-29T07:30:00.000Z'),
        );
        expect(dstMissed).toEqual({
          count: 3,
          from: '2026-03-28T23:00:00.000Z',
          to: '2026-03-29T06:00:00.000Z',
        });

        // Chain Stage Two after Wake CatchUp Digest so both Day Plan ("then ...") and Map show the chain!
        const chainedAuto = (
          await pagePlannedExecutions().create({
            name: 'Followup Publisher',
            enabled: true,
            flowId: stageTwoAgent.id,
            prompt: 'Publish chained digest eta-wake',
            tell: 'always',
            trigger: {
              type: 'flow-event',
              source: { executionId: catchUpAuto.id },
              on: ['completed'],
            },
          })
        ).execution!;
        createdIds.push(chainedAuto.id);

        // 2. Mount AutomationsPage on Strict Clock Check: see "The computer was asleep", open RunSheet, and click "Run it now"!
        page = await mountAutomationsPage(`/automation/triggers?automation=${encodeURIComponent(noCatchUpAuto.id)}`);
        await until(
          () => (document.body.textContent ?? '').includes('The computer was asleep'),
          'AutomationDetails shows The computer was asleep',
        );
        const missedRowText = await untilFound(
          () => screen.queryAllByText(/The computer was asleep/i)[0],
          'missed run row text',
        );
        await clickEl(missedRowText);
        const runSheet = await untilFound(() => screen.queryByRole('dialog'), 'RunSheet dialog for missed run');
        const runItBtn = await untilFound(
          () => within(runSheet).queryByRole('button', { name: 'Run it now' }),
          'Run it now button in RunSheet',
        );
        await clickEl(runItBtn);

        await waitForRuns(noCatchUpAuto.id, r => r.some(x => x.status === 'completed'), 'Strict Clock Check run via Run it now');
        expect(flujo.ai.told.some(t => t.includes('zeta-wake'))).toBe(true);

        // 3. Switch to the Day tab: verify today's runs, navigate Next day / Today + MonthGrid
        const dayTab = screen.getByRole('tab', { name: 'Day' });
        await clickEl(dayTab);
        await until(
          () =>
            window.location.search.includes('view=day') &&
            (document.body.textContent ?? '').includes('Wake CatchUp Digest') &&
            (document.body.textContent ?? '').includes('Followup Publisher'),
          'DayPlan shows today runs and waiting chained automation',
        );

        const nextCatchUpStart = (await entryOf(catchUpAuto.id)).status.nextRun!;
        const nextIsTomorrow = new Date(nextCatchUpStart).getDate() !== new Date().getDate();
        if (nextIsTomorrow) {
          await clickEl(screen.getByRole('button', { name: 'Next day' }));
          await until(() => window.location.search.includes('day='), 'Next day updates ?day= in URL');
        }
        const skipMenuBtn = await untilFound(
          () => screen.queryByRole('button', { name: /Skip or pause.*Wake CatchUp Digest/i }),
          'Skip or pause menu on DayPlan',
        );
        await clickEl(skipMenuBtn);
        await clickEl(
          await untilFound(
            () => screen.queryByRole('menuitem', { name: /Skip the next start/i }),
            'Skip the next start menuitem',
          ),
        );
        await until(
          () => (document.body.textContent ?? '').includes('Left out'),
          'DayPlan immediately marks skipped start as Left out',
          2_500,
        );
        const undoSkipBtn = await untilFound(
          () => screen.queryByRole('button', { name: 'Undo' }),
          'Undo button for skipped start',
        );
        await clickEl(undoSkipBtn);
        await until(
          () => !(document.body.textContent ?? '').includes('Left out'),
          'Undo immediately restores skipped start on DayPlan',
          2_500,
        );
        if (!nextIsTomorrow) {
          await clickEl(screen.getByRole('button', { name: 'Next day' }));
          await until(() => window.location.search.includes('day='), 'Next day updates ?day= in URL');
        }
        await clickEl(screen.getByRole('button', { name: 'Today' }));
        await until(() => !window.location.search.includes('day='), 'Today clears ?day= in URL');

        // 4. Open Wake CatchUp Digest and click "Show on map" from its MoreMenu -> live ReactFlow canvas in Simple and Steps views!
        await clickEl(screen.getByRole('tab', { name: 'List' }));
        const stageOneRow = await untilFound(() => rowOf('Wake CatchUp Digest'), 'Wake CatchUp Digest row');
        await clickEl(within(stageOneRow).getByRole('link'));
        const moreBtn = await untilFound(
          () => screen.queryByRole('button', { name: /More.*Wake CatchUp Digest/i }),
          'More menu for Wake CatchUp Digest',
        );
        await clickEl(moreBtn);
        const showOnMapItem = await untilFound(
          () => screen.queryByRole('menuitem', { name: /Show on the map/i }),
          'Show on the map menuitem',
        );
        await clickEl(showOnMapItem);

        const mapCanvas = await untilFound(
          () => screen.queryByTestId('automation-map'),
          'live ReactFlow automation-map mounted',
        );
        await until(
          () =>
            (document.body.textContent ?? '').includes('Sleep Stage One') &&
            (document.body.textContent ?? '').includes('Sleep Stage Two') &&
            screen.queryAllByRole('button', { name: /Show everything/i }).length > 0,
          'ReactFlow map renders chained agent nodes and Following banner',
        );
        expect(mapCanvas.querySelectorAll('.react-flow__node').length).toBeGreaterThanOrEqual(2);
        const showAllBannerBtn = screen
          .getAllByRole('button', { name: /Show everything/i })
          .find(btn => btn.closest('[role="status"]'));
        expect(showAllBannerBtn).toBeDefined();
        await clickEl(showAllBannerBtn!);
        await until(() => !window.location.search.includes('automation='), 'Show everything clears followed automation');

        // Switch map detail mode to "With every step" via the UI select and verify step nodes render on the live ReactFlow canvas
        const detailSelect = screen.getByRole('combobox', { name: /How much to show/i });
        await act(async () => { fireEvent.mouseDown(detailSelect); });
        await clickEl(await untilFound(() => screen.queryByRole('option', { name: /With every step/i }), 'With every step option'));
        await until(
          () =>
            (mapCanvas.textContent ?? '').includes('Collect') &&
            (mapCanvas.textContent ?? '').includes('Publish'),
          'ReactFlow Steps view renders inner step nodes Collect and Publish',
        );

        page = await page.reload('/automation/triggers?view=map');
        const stepsCanvas = await untilFound(() => screen.queryByTestId('automation-map'), 'ReactFlow map after reload in Steps mode');
        await until(
          () =>
            (stepsCanvas.textContent ?? '').includes('Collect') &&
            (stepsCanvas.textContent ?? '').includes('Publish'),
          'ReactFlow Steps view persists after reload',
        );
      } finally {
        dateNowSpy?.mockRestore();
        page?.unmount();
        await cleanupAutomations(createdIds);
      }
    },
  },
  {
    what: 'pauses all automations and stops slow and queued runs (including an agent with memory), retries a failed run, undoes bulk changes, restores from Trash, and preserves chats in EarlierRuns when deleted',
    state: 'slow saved-agent and queued memory-agent runs under Pause all + Stop, one-off failure retried on page, mixed prior states under Choose several + Undo, and live deletion while EarlierRuns is open',
    run: async () => {
      const createdIds: string[] = [];
      let page: MountedAutomationsPage | undefined;

      try {
        const plainAgent = newAgent('Ops Runner', {
          name: 'Ops',
          model: PLAYED_MODEL,
          instructions: 'Handle ops tasks.',
        });
        expect((await pageFlowService().addFlow(plainAgent)).success).toBe(true);

        const { rolesService } = require('@/frontend/services/roles') as typeof import('@/frontend/services/roles');
        const { personasService } = require('@/frontend/services/personas') as typeof import('@/frontend/services/personas');
        const memRole = await rolesService.create({
          name: 'Memory Ops Role',
          prompt: 'Work carefully and remember ops state.',
        });
        const { persona: memPersona } = await personasService.create({
          name: 'Memory Ops Agent',
          roleVersionId: memRole.currentVersionId,
          appRefs: [],
          behaviorFlowRefs: [],
          idempotencyKey: randomUUID(),
          mission: 'Handle ops runs one at a time.',
        });

        const savedAuto = (
          await pagePlannedExecutions().create({
            name: 'Slow Saved Ops',
            enabled: true,
            favorite: true,
            folder: 'Ops',
            flowId: plainAgent.id,
            prompt: 'Run saved ops xi-saved-slow',
            tell: 'always',
            trigger: { type: 'schedule', cron: `10 ${quietHour} * * *` },
          })
        ).execution!;
        createdIds.push(savedAuto.id);

        const memAuto1 = (
          await pagePlannedExecutions().create({
            name: 'Slow Memory Primary',
            enabled: true,
            favorite: false,
            personaId: memPersona.id,
            flowId: memPersona.composition?.coreFlowRef ?? '',
            prompt: 'Run active memory work omicron-mem-active',
            tell: 'always',
            trigger: { type: 'schedule', cron: `20 ${quietHour} * * *` },
          })
        ).execution!;
        createdIds.push(memAuto1.id);

        const memAuto2 = (
          await pagePlannedExecutions().create({
            name: 'Queued Memory Secondary',
            enabled: true,
            favorite: false,
            personaId: memPersona.id,
            flowId: memPersona.composition?.coreFlowRef ?? '',
            prompt: 'Run queued memory work pi-mem-queued',
            tell: 'always',
            trigger: { type: 'schedule', cron: `25 ${quietHour} * * *` },
          })
        ).execution!;
        createdIds.push(memAuto2.id);

        // 1. Start slow runs: savedAuto (running), memAuto1 (running), and memAuto2 (queued behind memAuto1 on the same memory agent!)
        flujo.ai.thinks = true;
        void pagePlannedExecutions().runNow(savedAuto.id);
        void pagePlannedExecutions().runNow(memAuto1.id);
        await until(
          () =>
            flujo.ai.isThinkingAbout('xi-saved-slow') &&
            flujo.ai.isThinkingAbout('omicron-mem-active'),
          'both savedAuto and memAuto1 reach the AI',
        );

        void pagePlannedExecutions().runNow(memAuto2.id);
        await until(
          async () => ((await entryOf(memAuto2.id)).now?.length ?? 0) > 0,
          'memAuto2 is open and queued behind busy memory agent',
        );

        // Mount AutomationsPage, click "Pause all", and click "Stop them" in the StillWorks banner!
        page = await mountAutomationsPage('/automation/triggers');
        const pauseAllBtn = await untilFound(
          () => screen.queryByRole('button', { name: 'Pause all' }),
          'Pause all button',
        );
        await clickEl(pauseAllBtn);

        const stopThemBtn = await untilFound(
          () => screen.queryByRole('button', { name: /Stop (them|it)/i }),
          'StillWorks Stop them button',
        );
        await clickEl(stopThemBtn);

        // All three runs — including the queued memory-agent run that never even created a conversation file yet — must stop and mark reason: stopped!
        const [savedStopped, mem1Stopped, mem2Stopped] = await Promise.all([
          waitForRuns(savedAuto.id, r => r.length >= 1, 'savedAuto stopped record'),
          waitForRuns(memAuto1.id, r => r.length >= 1, 'memAuto1 stopped record'),
          waitForRuns(memAuto2.id, r => r.length >= 1, 'memAuto2 queued stopped record'),
        ]);
        flujo.ai.thinks = false;
        await allAtRest();

        expect(savedStopped.at(-1)?.reason?.kind).toBe('stopped');
        expect(mem1Stopped.at(-1)?.reason?.kind).toBe('stopped');
        expect(mem2Stopped.at(-1)?.reason?.kind).toBe('stopped');
        // The queued memory-agent run was stopped before running, so the AI never heard pi-mem-queued!
        expect(flujo.ai.told.some(t => t.includes('pi-mem-queued'))).toBe(false);

        // Click "Go on" to resume automations
        const goOnBtn = await untilFound(() => screen.queryByRole('button', { name: 'Go on' }), 'Go on button');
        await clickEl(goOnBtn);
        await until(() => screen.queryByRole('button', { name: 'Go on' }) === null, 'Paused banner cleared');

        // 2. Fail once on Slow Saved Ops -> AutomationDetails shows Failed + "Try again" -> click "Try again" -> succeeds!
        const savedRow = await untilFound(() => rowOf('Slow Saved Ops'), 'Slow Saved Ops row');
        await clickEl(within(savedRow).getByRole('link'));
        flujo.ai.refusesWith = 'Transient 502 upstream gateway error';
        await clickEl(await untilFound(() => screen.queryByRole('button', { name: 'Run now' }), 'Run now button'));
        await waitForRuns(
          savedAuto.id,
          r => r.some(x => x.status === 'error' && x.reason?.kind !== 'stopped'),
          'failed run recorded',
        );

        const tryAgainBtn = await untilFound(
          () => screen.queryByRole('button', { name: 'Try again' }),
          'Try again button on AutomationDetails after failure',
        );
        await clickEl(tryAgainBtn);
        await waitForRuns(savedAuto.id, r => r.some(x => x.status === 'completed'), 'retry completed');

        // 3. "Choose several": bulk Star & Undo preserves mixed prior favorite states, bulk Switch off & Undo preserves prior enabled states!
        await clickEl(screen.getByRole('button', { name: 'More for this list' }));
        await clickEl(await untilFound(() => screen.queryByRole('menuitem', { name: 'Choose several' }), 'Choose several menuitem'));
        await clickEl(await untilFound(() => screen.queryByRole('button', { name: 'Choose all' }), 'Choose all button'));

        await clickEl(screen.getByRole('button', { name: 'Star' }));
        await until(
          async () =>
            (await entryOf(savedAuto.id)).execution.favorite === true &&
            (await entryOf(memAuto1.id)).execution.favorite === true &&
            (await entryOf(memAuto2.id)).execution.favorite === true,
          'all chosen automations starred',
        );
        await clickEl(await untilFound(() => screen.queryByRole('button', { name: 'Undo' }), 'Undo bulk Star'));
        await until(
          async () =>
            (await entryOf(savedAuto.id)).execution.favorite === true &&
            (await entryOf(memAuto1.id)).execution.favorite === false &&
            (await entryOf(memAuto2.id)).execution.favorite === false,
          'Undo restores each automation to its own prior favorite state',
        );

        await clickEl(screen.getByRole('button', { name: 'Switch off' }));
        await until(
          async () =>
            !(await entryOf(savedAuto.id)).execution.enabled &&
            !(await entryOf(memAuto1.id)).execution.enabled,
          'chosen automations switched off',
        );
        await clickEl(await untilFound(() => screen.queryByRole('button', { name: 'Undo' }), 'Undo bulk Switch off'));
        await until(
          async () =>
            (await entryOf(savedAuto.id)).execution.enabled &&
            (await entryOf(memAuto1.id)).execution.enabled &&
            (await entryOf(memAuto2.id)).execution.enabled,
          'Undo switches automations back on',
        );
        await clickEl(screen.getByRole('button', { name: 'Done' }));

        // Delete Queued Memory Secondary from its More menu, then restore it from "Recently deleted" dialog on AutomationsPage!
        const mem2Row = await untilFound(() => rowOf('Queued Memory Secondary'), 'Queued Memory Secondary row');
        await clickEl(within(mem2Row).getByRole('link'));
        await clickEl(
          await untilFound(
            () => screen.queryByRole('button', { name: /More.*Queued Memory Secondary/i }),
            'More menu for Queued Memory Secondary',
          ),
        );
        await clickEl(await untilFound(() => screen.queryByRole('menuitem', { name: 'Delete' }), 'Delete menuitem'));
        await until(() => !rowOf('Queued Memory Secondary'), 'Queued Memory Secondary removed from list');

        await clickEl(screen.getByRole('button', { name: 'More for this list' }));
        await clickEl(await untilFound(() => screen.queryByRole('menuitem', { name: 'Recently deleted' }), 'Recently deleted menuitem'));
        const trashDialog = await untilFound(() => screen.queryByRole('dialog'), 'RecentlyDeletedDialog');
        const restoreBtn = await untilFound(
          () => within(trashDialog).queryAllByRole('button', { name: 'Restore' })[0],
          'Restore button in RecentlyDeletedDialog',
        );
        await clickEl(restoreBtn);
        await until(() => Boolean(rowOf('Queued Memory Secondary')), 'Queued Memory Secondary restored from Recently deleted');
        page.unmount();
        page = undefined;

        // 4. Mount EarlierRuns on Slow Saved Ops (with a second completed run + follow-up chat message), then delete the automation live -> ChatsOfDeleted!
        await pagePlannedExecutions().runNow(savedAuto.id);
        const completedRuns = await waitForRuns(
          savedAuto.id,
          r => r.filter(x => x.status === 'completed').length >= 2,
          'two completed runs on savedAuto',
        );
        const latestChatId = completedRuns.filter(x => x.status === 'completed').at(-1)!.conversationId!;
        await flujo.api().sendMessage(latestChatId, {
          clientId: randomUUID(),
          when: 'now',
          text: 'Follow-up question inside automation run chat rho-followup',
        });
        await allAtRest();
        expect(flujo.ai.told.some(t => t.includes('rho-followup'))).toBe(true);

        const EarlierRuns = (require('@/frontend/chat/EarlierRuns') as typeof import('@/frontend/chat/EarlierRuns')).default;
        const { createChatStore } = require('@/frontend/chat/store') as typeof import('@/frontend/chat/store');
        const { ChatStoreProvider } = require('@/frontend/chat/store/react') as typeof import('@/frontend/chat/store/react');
        const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
        const { ThemeProvider } = require('@mui/material/styles') as typeof import('@mui/material/styles');
        const { createAppTheme } = require('@/frontend/utils/muiTheme') as typeof import('@/frontend/utils/muiTheme');

        const openedChats: string[] = [];
        const store = createChatStore();
        let earlierView!: ReturnType<typeof render>;
        await act(async () => {
          earlierView = render(
            h(
              I18nProvider,
              null,
              h(
                ThemeProvider,
                { theme: createAppTheme('light') },
                h(ChatStoreProvider, {
                  create: () => store,
                  children: h(EarlierRuns, {
                    automation: savedAuto.id,
                    onAsked: () => undefined,
                    onOpen: id => openedChats.push(id),
                  }),
                }),
              ),
            ),
          );
        });

        await until(
          () => (document.body.textContent ?? '').includes('Try again') || document.querySelectorAll('li').length >= 2,
          'EarlierRuns lists live run history before deletion',
        );

        // Delete savedAuto while EarlierRuns is open -> live transition to ChatsOfDeleted!
        await deleteWithUndo(randomUUID(), [{ kind: 'automation', id: savedAuto.id, name: savedAuto.name }]);
        await until(
          () => (document.body.textContent ?? '').includes('This automation was deleted. The chats it made are still here.'),
          'EarlierRuns transitions live to ChatsOfDeleted',
        );
        const preservedChatBtn = await untilFound(
          () => within(earlierView.container).queryAllByRole('button')[0],
          'preserved run chat row in ChatsOfDeleted',
        );
        await clickEl(preservedChatBtn);
        expect(openedChats).toContain(latestChatId);
        earlierView.unmount();
      } finally {
        cleanup();
        flujo.ai.thinks = false;
        flujo.ai.refusesWith = undefined;
        page?.unmount();
        await cleanupAutomations(createdIds);
      }
    },
  },
  {
    what: 'migrates and runs year-old automations with legacy fields across restart and handles 1,000+ automations across list search, views, editing, day plan, and virtualized map',
    state: 'year-old automations (legacy mcp-poll trigger.evaluate, saveConversations:false, singleton+parallel, missing workFolder inferred from year-old run chat, year-old bi-weekly lastScheduledFireAt, legacy flowName source, mutual cycle) alongside 1,050 automations and 30 agents',
    run: async () => {
      let page: MountedAutomationsPage | undefined;
      const legacyId = randomUUID();
      const legacyUpstreamId = randomUUID();
      const legacyFollowerId = randomUUID();

      try {
        const legacyFolder = await newWorkFolder(nextId('legacy-year-folder'));
        const legacyChatId = randomUUID();

        // Register a year-old run chat in legacyFolder so bringUpToDate() migrates workFolder from it on startup
        const { placeInFolder, setFolderOfChat } = flujo.part<typeof import('@/backend/services/projects/chatFolder')>(
          'backend/services/projects/chatFolder',
        );
        await setFolderOfChat(legacyChatId, await placeInFolder(legacyFolder));

        const { appendRunRecords } = flujo.part<typeof import('@/backend/services/scheduler/runHistory')>(
          'backend/services/scheduler/runHistory',
        );
        const { updateExecutionState } = flujo.part<typeof import('@/backend/services/scheduler/state')>(
          'backend/services/scheduler/state',
        );
        await appendRunRecords(legacyId, [
          {
            runId: randomUUID(),
            conversationId: legacyChatId,
            firedAt: '2025-12-29T08:00:00.000Z',
            finishedAt: '2025-12-29T08:01:00.000Z',
            status: 'completed',
            cause: { kind: 'schedule' },
            triggerSummary: 'Schedule',
            outputText: 'Year-old run output.',
          },
        ]);
        await updateExecutionState(legacyId, state => ({
          ...state,
          lastScheduledFireAt: '2025-12-29T08:00:00.000Z',
        }));

        // Seed 30 agents (> DRAWN_AT_ONCE = 24 for large-map virtualization) via flowService.saveFlow + 5 special automations + 1,200 scale automations
        const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
        const upstreamAgent = newAgent('Year Old Upstream', {
          name: 'UpstreamStep',
          model: PLAYED_MODEL,
          instructions: 'Run upstream year-old work.',
        });
        const scaleAgents = Array.from({ length: 30 }, (_, idx) =>
          newAgent(`Scale Agent ${String(idx).padStart(2, '0')}`, {
            name: `Step ${idx}`,
            model: PLAYED_MODEL,
            instructions: `Handle scale workload ${idx}.`,
          }),
        );
        await Promise.all([upstreamAgent, ...scaleAgents].map(agent => flowService.saveFlow(agent)));

        const pingCycleId = randomUUID();
        const pongCycleId = randomUUID();
        const yearAgo = '2025-12-29T08:00:00.000Z';
        const legacyExecutions = [
          {
            id: legacyId,
            name: 'Year Old Legacy Digest',
            enabled: true,
            flowId: scaleAgents[0].id,
            prompt: 'Catch up year-old biweekly digest sigma-yearold',
            saveConversations: false,
            startRestriction: 'singleton',
            overlapStrategy: 'parallel',
            createdAt: yearAgo,
            updatedAt: yearAgo,
            trigger: {
              type: 'schedule',
              cron: '0 8 * * 1',
              timezone: 'UTC',
              everyWeeks: { count: 2, from: '2025-01-06' },
              catchUp: true,
            },
          },
          {
            id: randomUUID(),
            name: 'Year Old Legacy Poll Gate',
            enabled: false,
            workFolder: null,
            flowId: scaleAgents[0].id,
            prompt: 'Check legacy poll gate',
            createdAt: yearAgo,
            updatedAt: yearAgo,
            trigger: {
              type: 'mcp-poll',
              serverName: 'legacy-poll-app',
              toolName: 'check_items',
              args: {},
              intervalMs: 300_000,
              evaluate: {
                mode: 'llm-gate',
                modelId: PLAYED_MODEL.id,
                condition: 'Always run when legacy poll changes',
              },
            },
          },
          {
            id: legacyUpstreamId,
            name: 'Year Old Upstream Runner',
            enabled: true,
            workFolder: null,
            flowId: upstreamAgent.id,
            prompt: 'Run upstream tau-upstream',
            createdAt: yearAgo,
            updatedAt: yearAgo,
            trigger: { type: 'webhook', token: randomUUID() },
          },
          {
            id: legacyFollowerId,
            name: 'Year Old FlowName Follower',
            enabled: true,
            workFolder: null,
            flowId: scaleAgents[1].id,
            prompt: 'Follow legacy flowName upsilon-follower',
            createdAt: yearAgo,
            updatedAt: yearAgo,
            trigger: {
              type: 'flow-event',
              source: { flowName: 'Year Old Upstream' },
              on: ['completed'],
            },
          },
          {
            id: pingCycleId,
            name: 'Mutual Cycle Ping',
            enabled: true,
            workFolder: null,
            flowId: scaleAgents[2].id,
            prompt: 'Mutual ping phi-ping',
            createdAt: yearAgo,
            updatedAt: yearAgo,
            trigger: {
              type: 'flow-event',
              source: { executionId: pongCycleId },
              on: ['completed'],
              maxChainDepth: 2,
            },
          },
          {
            id: pongCycleId,
            name: 'Mutual Cycle Pong',
            enabled: true,
            workFolder: null,
            flowId: scaleAgents[3].id,
            prompt: 'Mutual pong chi-pong',
            createdAt: yearAgo,
            updatedAt: yearAgo,
            trigger: {
              type: 'flow-event',
              source: { executionId: pingCycleId },
              on: ['completed'],
              maxChainDepth: 2,
            },
          },
        ];

        const bulkExecutions = Array.from({ length: 1_050 }, (_, i) => {
          const agent = i < 40 ? { id: 'deleted-shared-agent-id' } : scaleAgents[i % scaleAgents.length];
          const enabled = i >= 40 && i % 4 === 0;
          const folder = `Scale Folder ${i % 6}`;
          const trigger =
            i % 3 === 0
              ? { type: 'schedule' as const, cron: `${i % 60} ${quietHour} * * *`, timezone: 'UTC' }
              : i % 3 === 1
                ? { type: 'webhook' as const, token: `tok-scale-${i}-${randomUUID()}` }
                : {
                    type: 'flow-event' as const,
                    source: { executionId: `scale-auto-${String(i - 1).padStart(4, '0')}` },
                    on: ['completed' as const],
                  };
          return {
            id: `scale-auto-${String(i).padStart(4, '0')}`,
            name: `Scale Automation ${String(i).padStart(4, '0')}`,
            enabled,
            favorite: i % 25 === 0,
            folder,
            workFolder: null,
            flowId: agent.id,
            prompt: `Run scale item ${i}`,
            tell: 'always' as const,
            createdAt: yearAgo,
            updatedAt: yearAgo,
            trigger,
          };
        });

        const { saveItem: saveBeforeBoot } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
        const { StorageKey: BootKey } = flujo.part<typeof import('@/shared/types/storage')>('shared/types/storage');
        await saveBeforeBoot(BootKey.PLANNED_EXECUTIONS, {
          version: 1,
          paused: false,
          executions: [...legacyExecutions, ...bulkExecutions],
        });
        await restartFlujo();

        // Wait for year-old catchUp + missed biweekly starts record, and verify bringUpToDate migrated workFolder!
        const migratedLegacy = await entryOf(legacyId);
        expect(migratedLegacy.execution.workFolder).toBe(legacyFolder);

        const legacyRuns = await waitForRuns(
          legacyId,
          r => r.length >= 2 && r.some(x => (x.missed?.count ?? 0) >= 20),
          'year-old biweekly schedule caught up and counted missed year of runs',
        );
        expect(legacyRuns.some(x => (x.missed?.count ?? 0) >= 20)).toBe(true);

        // Two automations that start each other terminate at maxChainDepth instead of looping forever!
        await pagePlannedExecutions().runNow(pingCycleId);
        const pongRuns = await waitForRuns(
          pongCycleId,
          r => r.some(x => x.status === 'skipped' && x.reason?.kind === 'chain-limit'),
          'mutual cycle capped by chain-limit',
        );
        expect(pongRuns.some(x => x.status === 'completed')).toBe(true);
        expect(pongRuns.some(x => x.reason?.kind === 'chain-limit')).toBe(true);

        // Fire legacyUpstream -> verify legacy flow-event with source: { flowName } triggers legacyFollower!
        await pagePlannedExecutions().runNow(legacyUpstreamId);
        await waitForRuns(
          legacyFollowerId,
          r => r.some(x => x.status === 'completed'),
          'legacy flowName follower triggered and completed',
        );
        expect(flujo.ai.told.some(t => t.includes('upsilon-follower'))).toBe(true);

        // Mount AutomationsPage against all 1,205 automations!
        page = await mountAutomationsPage('/automation/triggers');
        await until(
          () => document.querySelectorAll('[data-automation-id]').length > 0,
          'AutomationsPage renders virtualized list of 1,205 automations',
        );

        // Filter 1,206 automations via Search box down to "Year Old Legacy"
        const searchBox = screen.getByRole('searchbox', { name: /Search/i });
        await typeValue(searchBox, 'Year Old Legacy');
        const legacyPollRow = await untilFound(() => rowOf('Year Old Legacy Poll Gate'), 'Year Old Legacy Poll Gate filtered row');
        await clickEl(within(legacyPollRow).getByRole('link'));
        await until(
          () => (document.body.textContent ?? '').includes('Always run when legacy poll changes'),
          'AutomationDetails displays legacy mcp-poll trigger.evaluate condition',
        );

        const legacyRow = await untilFound(() => rowOf('Year Old Legacy Digest'), 'Year Old Legacy Digest filtered row');
        await clickEl(within(legacyRow).getByRole('link'));

        await until(
          () => (document.body.textContent ?? '').includes(path.basename(legacyFolder)),
          'AutomationDetails displays migrated workFolder from year-old run chat',
        );

        // Open Edit on the year-old automation: singleton+parallel migrated cleanly, legacy condition & folder preserved; update prompt and save!
        await clickEl(await untilFound(() => screen.queryByRole('button', { name: 'Edit' }), 'Edit button on year-old automation'));
        const editDialog = await untilFound(() => screen.queryByRole('dialog'), 'Edit dialog for year-old automation');
        await typeValue(
          within(editDialog).getByRole('textbox', { name: /Message/i }),
          'Updated year-old biweekly digest omega-yearold',
        );
        await clickEl(within(editDialog).getByRole('button', { name: 'Save' }));
        await until(() => screen.queryByRole('dialog') === null, 'Year-old automation edit saved');
        expect((await entryOf(legacyId)).execution.prompt).toBe('Updated year-old biweekly digest omega-yearold');

        // Clear search and switch list grouping views across all 1,203 automations
        await typeValue(searchBox, '');
        const viewSelect = screen.getByRole('combobox', { name: /Show/i });
        await act(async () => { fireEvent.mouseDown(viewSelect); });
        await clickEl(await untilFound(() => screen.queryByRole('option', { name: 'By what starts them' }), 'By what starts them option'));
        await until(
          () => document.querySelectorAll('[data-automation-id]').length > 0,
          '1,203 automations grouped by trigger type',
        );

        // Switch to Day tab with 1,203 automations
        await clickEl(screen.getByRole('tab', { name: 'Day' }));
        await until(
          () =>
            window.location.search.includes('view=day') &&
            (document.body.textContent ?? '').includes('Year Old FlowName Follower'),
          'DayPlan renders today runs and plans across 1,203 automations',
        );

        // Switch to Map tab with 31+ agents (> DRAWN_AT_ONCE = 24) and 1,203 automations
        await clickEl(screen.getByRole('tab', { name: 'Map' }));
        await untilFound(
          () => screen.queryByTestId('automation-map'),
          'AutomationMap mounts in large-map virtualized mode (>24 agents, 1,203 automations)',
        );
      } finally {
        cleanup();
        page?.unmount();
        const { saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
        const { StorageKey } = flujo.part<typeof import('@/shared/types/storage')>('shared/types/storage');
        await saveItem(StorageKey.PLANNED_EXECUTIONS, { version: 1, paused: false, executions: [] });
        await scheduler().reconcile();
      }
    },
  },
  {
    what: 'makes an automation from a sentence after the AI fails once, from an edited template with an app, and out of an agent-with-memory chat',
    state: 'one-off AI failure during visual agent building, v2 template with tools and cleared folder, and memory-agent chat in a work folder across restart',
    run: async () => {
      const createdIds: string[] = [];
      let page: MountedAutomationsPage | undefined;
      const appName = nextId('tmpl_app');

      try {
        await connectStdioApp(appName, 'template-tool-ok');
        const defaultFolder = await newWorkFolder(nextId('default-proj'));
        const memFolder = await newWorkFolder(nextId('mem-proj'));

        const DescribeAgent = (
          require('@/frontend/components/Agents/create/DescribeAgent') as typeof import('@/frontend/components/Agents/create/DescribeAgent')
        ).default;
        const { useBuildAgent } = require('@/frontend/components/Agents/create/useBuildAgent') as typeof import('@/frontend/components/Agents/create/useBuildAgent');
        const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
        const { ThemeProvider } = require('@mui/material/styles') as typeof import('@mui/material/styles');
        const { createAppTheme } = require('@/frontend/utils/muiTheme') as typeof import('@/frontend/utils/muiTheme');

        let builtResult: import('@/frontend/components/Agents/create/useBuildAgent').Built | undefined;
        function SentenceBuilderHarness() {
          const [wish, setWish] = React.useState<Partial<import('@/frontend/components/Agents/create/useBuildAgent').AgentWish>>({});
          const building = useBuildAgent(built => {
            builtResult = built;
          });
          return h(DescribeAgent, {
            wish,
            onWish: setWish,
            building,
            models: [PLAYED_MODEL],
            onConnectAi: () => undefined,
            onEmpty: async () => undefined,
            onFile: () => undefined,
            onOther: () => undefined,
          });
        }

        window.localStorage.setItem('flujo.locale', 'en');
        let builderView!: ReturnType<typeof render>;
        await act(async () => {
          builderView = render(
            h(I18nProvider, null, h(ThemeProvider, { theme: createAppTheme('light') }, h(SentenceBuilderHarness))),
          );
        });

        const sentenceText = 'Every weekday morning write our standup digest from recent notes.';
        const whatField = screen.getByRole('textbox', { name: 'What should it do?' }) as HTMLInputElement;
        await typeValue(whatField, sentenceText);

        flujo.ai.refusesWith = 'Temporary builder upstream failure';
        await clickEl(screen.getByRole('button', { name: 'Create' }));
        await until(
          () => Boolean(screen.queryByRole('alert')),
          'DescribeAgent displays error alert on one-off AI refusal',
        );
        expect((screen.getByRole('textbox', { name: 'What should it do?' }) as HTMLInputElement).value).toBe(sentenceText);

        flujo.ai.thinks = true;
        await clickEl(screen.getByRole('button', { name: 'Create' }));

        await flujo.ai.goOn('Guided Agent Builder', [
          { name: 'create_agent', args: { name: 'Weekday Standup Writer', goal: 'Write the weekday standup digest' } },
          {
            name: 'set_start',
            args: {
              type: 'schedule',
              cron: `30 ${quietHour} * * 1-5`,
              message: 'Write weekday standup theta-sentence',
            },
          },
        ]);

        await until(() => flujo.ai.isThinkingAbout('Weekday Standup Writer'), 'Turn 2 of visual generation');
        const lastArchitectPrompt = [...flujo.ai.told].reverse().find(t => t.includes('Weekday Standup Writer')) ?? '';
        const agentIdMatch = lastArchitectPrompt.match(/\\"agentId\\":\\"([^"\\]+)\\"/) ?? lastArchitectPrompt.match(/"agentId":"([^"]+)"/);
        expect(agentIdMatch).not.toBeNull();
        const builtAgentId = agentIdMatch![1];

        await flujo.ai.goOn('Weekday Standup Writer', [
          {
            name: 'add_step',
            args: {
              agentId: builtAgentId,
              stepId: 'write_standup',
              label: 'Draft standup',
              task: 'Summarize yesterday and today items.',
            },
          },
        ]);

        await until(() => {
          if (flujo.ai.isThinkingAbout('Select only useful tools')) {
            void flujo.ai.goOn(
              'Select only useful tools',
              '{"suggestions":[],"proposedPrompt":"Summarize yesterday and today items.","assistantMessage":"none needed"}',
            );
          }
          if (flujo.ai.isThinkingAbout('Select only saved agents')) {
            void flujo.ai.goOn('Select only saved agents', '{"suggestions":[]}');
          }
          return flujo.ai.isThinkingAbout('decide_suggestions');
        }, 'Turn 3 after step suggestions');

        await until(
          () => (document.body.textContent ?? '').includes('Draft standup'),
          'DescribeAgent live status shows step Draft standup',
        );

        await flujo.ai.goOn('decide_suggestions', [
          {
            name: 'decide_suggestions',
            args: { agentId: builtAgentId, stepId: 'write_standup', toolDecisions: [], agentDecisions: [] },
          },
          { name: 'finish_agent', args: { agentId: builtAgentId } },
          { name: 'finish_session', args: {} },
        ]);
        flujo.ai.thinks = false;

        await until(() => builtResult !== undefined, 'useBuildAgent completes and creates automation');
        expect(builtResult!.isStartMissing).toBe(false);
        expect(builtResult!.automation).toBeDefined();
        createdIds.push(builtResult!.automation!.id);
        builderView.unmount();

        const TemplateForm = (
          require('@/frontend/components/Agents/create/TemplateForm') as typeof import('@/frontend/components/Agents/create/TemplateForm')
        ).default;
        const TemplateDetails = (
          require('@/frontend/components/Agents/create/TemplateDetails') as typeof import('@/frontend/components/Agents/create/TemplateDetails')
        ).default;
        const { toolsOfApp } = require('@/frontend/components/Agents/steps/forms/StepApps') as typeof import('@/frontend/components/Agents/steps/forms/StepApps');

        const serverConfigs = await flujo.withApps(apps => apps.loadServerConfigs());
        const appConfigs = Array.isArray(serverConfigs) ? serverConfigs : [];

        let savedTemplate: import('@/shared/types/enduringAgent').PublicRole | undefined;
        let tmplView!: ReturnType<typeof render>;
        await act(async () => {
          tmplView = render(
            h(
              I18nProvider,
              null,
              h(
                ThemeProvider,
                { theme: createAppTheme('light') },
                h(TemplateForm, {
                  apps: appConfigs,
                  onSaved: saved => {
                    savedTemplate = saved;
                  },
                }),
              ),
            ),
          );
        });

        await typeValue(screen.getByRole('textbox', { name: 'Name' }), 'Template Issue Triage');
        await typeValue(
          screen.getByRole('textbox', { name: 'What it does and how it works' }),
          'Triage incoming reports v1.',
        );
        const tmplAppsSelect = screen.getByRole('combobox', { name: 'Apps it should have' });
        await act(async () => { fireEvent.mouseDown(tmplAppsSelect); });
        await clickEl(await untilFound(() => screen.queryByRole('option', { name: appName }), 'app option in TemplateForm'));
        await act(async () => { fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' }); });
        await clickEl(screen.getByRole('button', { name: 'Create' }));
        await until(() => savedTemplate !== undefined, 'TemplateForm creates v1 template');
        const v1Template = savedTemplate!;
        tmplView.unmount();

        savedTemplate = undefined;
        await act(async () => {
          tmplView = render(
            h(
              I18nProvider,
              null,
              h(
                ThemeProvider,
                { theme: createAppTheme('light') },
                h(TemplateForm, {
                  template: v1Template,
                  apps: appConfigs,
                  onSaved: saved => {
                    savedTemplate = saved;
                  },
                }),
              ),
            ),
          );
        });
        await typeValue(
          screen.getByRole('textbox', { name: 'What it does and how it works' }),
          'Triage incoming reports v2 kappa-template.',
        );
        await clickEl(screen.getByRole('button', { name: 'Save' }));
        await until(() => savedTemplate !== undefined, 'TemplateForm saves v2 template');
        const v2Template = savedTemplate!;
        tmplView.unmount();

        let agentFromTemplate: import('@/shared/types/flow').Flow | undefined;
        await act(async () => {
          tmplView = render(
            h(
              I18nProvider,
              null,
              h(
                ThemeProvider,
                { theme: createAppTheme('light') },
                h(TemplateDetails, {
                  template: v2Template,
                  appName: s => s,
                  onUse: async () => {
                    const tools = await toolsOfApp(appName);
                    const created = newAgent(v2Template.name, {
                      name: 'Process',
                      model: PLAYED_MODEL,
                      instructions: v2Template.prompt,
                      apps: [{ server: appName, name: appName, tools }],
                    });
                    expect((await pageFlowService().addFlow(created)).success).toBe(true);
                    agentFromTemplate = created;
                  },
                  onUseWithMemory: () => undefined,
                  onEdit: () => undefined,
                  onCopied: () => undefined,
                  onDelete: async () => undefined,
                  onChanged: () => undefined,
                }),
              ),
            ),
          );
        });
        await clickEl(screen.getByRole('button', { name: /Versions/i }));
        await until(
          () =>
            (document.body.textContent ?? '').includes('Version 2') &&
            (document.body.textContent ?? '').includes('In use now') &&
            (document.body.textContent ?? '').includes('Version 1'),
          'TemplateDetails displays Version 2 (In use now) and Version 1',
        );
        await clickEl(screen.getByRole('button', { name: 'Create an agent' }));
        await until(() => agentFromTemplate !== undefined, 'TemplateDetails creates agent from v2 template');
        tmplView.unmount();

        const { personasService } = require('@/frontend/services/personas') as typeof import('@/frontend/services/personas');
        const { persona } = await personasService.create({
          name: 'Memory Standup Partner',
          roleVersionId: v2Template.currentVersionId,
          appRefs: [appName],
          behaviorFlowRefs: [],
          idempotencyKey: randomUUID(),
          mission: 'Track daily project progress with memory.',
        });

        const memChatId = randomUUID();
        await flujo.api().sendMessage(memChatId, {
          clientId: randomUUID(),
          when: 'now',
          text: 'Hello memory partner, keep an eye on this folder.',
          setup: {
            answerer: { kind: 'memory', id: persona.id, name: persona.name },
            folder: { path: memFolder, name: path.basename(memFolder) },
            apps: [],
            level: 'matters',
          },
        });
        await allAtRest();

        await flujo.api().sendMessage(randomUUID(), {
          clientId: randomUUID(),
          when: 'now',
          text: 'Set default folder.',
          setup: {
            answerer: { kind: 'ai', id: PLAYED_MODEL.id, name: PLAYED_MODEL.name },
            folder: { path: defaultFolder, name: path.basename(defaultFolder) },
            apps: [],
            level: 'never',
          },
        });
        await allAtRest();

        const { internalCallTool } = flujo.part<typeof import('@/backend/services/mcp/internalTools')>(
          'backend/services/mcp/internalTools',
        );
        const { mcpService: backendMcpService } = flujo.part<typeof import('@/backend/services/mcp')>(
          'backend/services/mcp',
        );
        const toolCreated = await internalCallTool(
          backendMcpService,
          'create_planned_execution',
          {
            name: 'Memory Chat Followup',
            cron: `45 ${quietHour} * * *`,
            prompt: 'Review memory project mu-memory',
          },
          'host',
          `conversation:${memChatId}`,
          undefined,
          true,
        );
        const toolPayload = JSON.parse((toolCreated.content[0] as { text: string }).text) as {
          created?: boolean;
          id?: string;
        };
        expect(toolPayload.created).toBe(true);
        const memAutoId = toolPayload.id!;
        createdIds.push(memAutoId);

        const memAutoEntry = await entryOf(memAutoId);
        expect(memAutoEntry.execution.personaId).toBe(persona.id);
        expect(memAutoEntry.execution.workFolder).toBe(memFolder);
        expect(memAutoEntry.execution.approvalPolicy).toBe('matters');

        page = await mountAutomationsPage('/automation/triggers');
        await until(
          () =>
            Boolean(rowOf('Weekday Standup Writer')) &&
            Boolean(rowOf('Memory Chat Followup')),
          'AutomationsPage lists sentence-built and memory-chat automations',
        );

        const addBtn = await untilFound(
          () => screen.queryAllByRole('button', { name: 'New automation' })[0],
          'New automation button',
        );
        await clickEl(addBtn);
        const dialog = await untilFound(() => screen.queryByRole('dialog'), 'New automation dialog');
        const whoInput = await untilFound(() => within(dialog).queryByRole('combobox', { name: /Who/i }), 'Who combobox');
        await act(async () => { fireEvent.mouseDown(whoInput); });
        await clickEl(await untilFound(() => screen.queryByRole('option', { name: /Template Issue Triage/i }), 'Template Issue Triage option'));

        const folderFoldBtn = await untilFound(
          () => within(dialog).queryByRole('button', { name: /Folder:/i }),
          'Folder fold button',
        );
        await clickEl(folderFoldBtn);
        const noFolderItem = await untilFound(
          () => within(dialog).queryByText('No folder'),
          'No folder option in FolderChooser',
        );
        await clickEl(noFolderItem);
        await until(
          () => Boolean(within(dialog).queryByRole('button', { name: /Folder: No folder/i })),
          'WherePart fold header updates to Folder: No folder',
        );

        await typeValue(within(dialog).getByRole('textbox', { name: /Message/i }), 'Run template triage lambda-template');
        await typeValue(within(dialog).getByRole('textbox', { name: /Name/i }), 'Template Triage Run');
        await clickEl(within(dialog).getByRole('button', { name: 'Create' }));

        await until(() => Boolean(rowOf('Template Triage Run')), 'Template Triage Run saved on AutomationsPage');
        const tmplAutoEntry = (await pagePlannedExecutions().list({ throwOnError: true })).executions.find(
          e => e.execution.name === 'Template Triage Run',
        )!;
        createdIds.push(tmplAutoEntry.execution.id);
        expect(tmplAutoEntry.execution.workFolder).toBeNull();

        for (const [autoId, autoName, expectedWord] of [
          [builtResult!.automation!.id, 'Weekday Standup Writer', 'theta-sentence'],
          [tmplAutoEntry.execution.id, 'Template Triage Run', 'kappa-template'],
          [memAutoId, 'Memory Chat Followup', 'mu-memory'],
        ] as const) {
          const r = await untilFound(() => rowOf(autoName), `${autoName} row`);
          await clickEl(within(r).getByRole('link'));
          const runBtn = await untilFound(() => screen.queryByRole('button', { name: 'Run now' }), `Run now for ${autoName}`);
          await clickEl(runBtn);
          await waitForRuns(autoId, runs => runs.some(x => x.status === 'completed'), `${autoName} completed`);
          await allAtRest();
          expect(flujo.ai.told.some(t => t.includes(expectedWord))).toBe(true);
        }
        expect(flujo.ai.told.some(t => t.includes('lambda-template'))).toBe(true);

        page = await page.restartAndReload('/automation/triggers');
        await until(
          () =>
            Boolean(rowOf('Weekday Standup Writer')) &&
            Boolean(rowOf('Template Triage Run')) &&
            Boolean(rowOf('Memory Chat Followup')),
          'All three automations persist across FLUJO restart and page reload',
        );
      } finally {
        cleanup();
        flujo.ai.thinks = false;
        flujo.ai.refusesWith = undefined;
        page?.unmount();
        await cleanupAutomations(createdIds);
        await flujo.withApps(apps => apps.deleteServerConfig(appName)).catch(() => undefined);
      }
    },
  },
];

describe('everyday automations further', () => {
  it.each(rows)('$what ($state)', async ({ run }) => {
    await run();
  });
});
