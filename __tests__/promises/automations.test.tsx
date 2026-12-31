/** @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
import '../../jest.setup.jsdom';
import React from 'react';
import { randomUUID } from 'node:crypto';
import { act, cleanup, configure, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { newAgent } from '@/frontend/components/Agents/create/newAgent';
import type { PlannedExecutionListEntry } from '@/frontend/services/plannedExecutions';
import type { Model } from '@/shared/types/model';
import type { RunRecord } from '@/shared/types/plannedExecution';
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

jest.setTimeout(120_000);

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

function scheduler() {
  return flujo
    .part<typeof import('@/backend/services/scheduler')>('backend/services/scheduler')
    .getSchedulerService();
}

function pagePlannedExecutions() {
  return (require('@/frontend/services/plannedExecutions') as typeof import('@/frontend/services/plannedExecutions'))
    .plannedExecutionsService;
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

async function mountPage(address = '/automation/triggers') {
  window.history.replaceState(null, '', address);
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
  return rendered;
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
    promise: 'Shows when a run stands in the debugger until you let it go on',
    verify: async () => {
      const agent = newAgent('Debugger Agent', {
        name: 'First Step',
        model: PLAYED_MODEL,
        instructions: 'Answer carefully.',
      });
      await backendFlows().saveFlow(agent);
      const prompt = `Debug run ${randomUUID()}`;
      const created = await pagePlannedExecutions().create({
        name: 'Debugger Watch',
        enabled: true,
        flowId: agent.id,
        prompt,
        trigger: dailyQuiet,
      });
      const id = created.execution!.id;

      flujo.ai.thinks = true;
      const page = await mountPage(`/automation/triggers?automation=${id}`);
      const runBtn = await screen.findByRole('button', { name: 'Run now' });
      await clickEl(runBtn);

      await waitUntil(() => flujo.ai.isThinkingAbout(prompt), { waitingFor: 'AI to start run' });
      let conversationId = '';
      await waitUntil(async () => {
        const entry = await entryOf(id);
        conversationId = entry.now?.[0]?.conversationId ?? '';
        return conversationId.length > 0;
      }, { waitingFor: 'live conversation id' });

      const attachRes = await fetch(`/v1/chat/conversations/${encodeURIComponent(conversationId)}/debug/attach`, {
        method: 'POST',
      });
      expect(attachRes.status).toBe(200);

      await flujo.ai.goOn(prompt, 'Paused at debugger boundary.');

      const pausedRuns = await waitForRuns(id, runs => runs.some(r => r.status === 'needs_approval' && r.pausedInDebugger === true), 'run record paused in debugger');
      expect(pausedRuns.at(-1)).toMatchObject({ status: 'needs_approval', pausedInDebugger: true });

      page.unmount();
      const reloaded = await mountPage(`/automation/triggers?automation=${id}`);
      await waitUntil(() => Boolean(rowOf('Debugger Watch')), { waitingFor: 'Debugger Watch row' });
      expect(rowOf('Debugger Watch')).toHaveTextContent('Needs you');
      expect(rowOf('Debugger Watch')).toHaveTextContent('It stands in the debugger until you let it go on');

      flujo.ai.thinks = false;
      const continueRes = await fetch(`/v1/chat/conversations/${encodeURIComponent(conversationId)}/debug/continue`, {
        method: 'POST',
      });
      expect(continueRes.status).toBe(200);

      await waitForRuns(id, runs => runs.some(r => r.status === 'completed'), 'completed run after debugger continue');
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
];

describe('automations promises', () => {
  it.each(promises)('$promise', async ({ verify }) => {
    await verify();
  });
});
