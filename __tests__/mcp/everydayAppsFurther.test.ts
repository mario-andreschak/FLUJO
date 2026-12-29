/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
/**
 * Second-round everyday combinations for apps (MCP servers) and packages:
 * the real Apps and Packages pages in jsdom against the real FLUJO server,
 * real routes, real child MCP processes, real SSE updates, two windows,
 * agent control-plane changes, slow or failing AI, year-old records,
 * thousands of apps, reloads, and FLUJO restarts — only the AI is played.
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
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { act, cleanup, configure, fireEvent, render, screen } from '@testing-library/react';
import type { ChatSetup } from '@/shared/types/chatPage';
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
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));

configure({ defaultHidden: true, asyncUtilTimeout: 15_000 });
jest.setTimeout(180_000);

const h = React.createElement;

let flujo: RealChatServer;
let rootDir = '';
let savedHome: string | undefined;
let restoreMedia: (() => void) | undefined;

function pageMcp() {
  return (require('@/frontend/services/mcp') as typeof import('@/frontend/services/mcp')).mcpService;
}

function resetBrowserStores(): void {
  const { __resetWorkspaceSelectionForTests } =
    require('@/frontend/utils/workspaceSelection') as typeof import('@/frontend/utils/workspaceSelection');
  __resetWorkspaceSelectionForTests();
  pageMcp().clearToolsCache();
  pageMcp().clearCapabilitiesCache();
}

async function restartFlujo(): Promise<void> {
  cleanup();
  await flujo.withApps(async () => {
    await flujo.part<typeof import('@/backend/services/mcp/appInstallations')>('backend/services/mcp/appInstallations')
      .pauseInstallations();
  });
  await flujo.restart();
  resetBrowserStores();
  await flujo.withApps(async () => {
    await flujo.part<typeof import('@/backend/services/mcp/serverRename')>('backend/services/mcp/serverRename')
      .followServerRenames();
    await flujo.part<typeof import('@/backend/services/mcp/appInstallations')>('backend/services/mcp/appInstallations')
      .resumeInterruptedInstallations();
  });
}

function encodeTool(server: string, tool: string): string {
  return flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
    'backend/execution/flow/handlers/toolNamespace',
  ).encodeToolName(server, tool);
}

interface MountedView {
  unmount: () => void;
  reload: (address?: string) => Promise<MountedView>;
  restartAndReload: (address?: string) => Promise<MountedView>;
}

async function mountAppsPage(address = '/mcp'): Promise<MountedView> {
  window.history.replaceState(null, '', address);
  const { ThemeProvider } = require('@mui/material/styles') as typeof import('@mui/material/styles');
  const { createAppTheme } = require('@/frontend/utils/muiTheme') as typeof import('@/frontend/utils/muiTheme');
  const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
  const { StorageProvider } = require('@/frontend/contexts/StorageContext') as typeof import('@/frontend/contexts/StorageContext');
  const { AskFlujoProvider } = require('@/frontend/contexts/AskFlujoContext') as typeof import('@/frontend/contexts/AskFlujoContext');
  const LookOnly = (require('@/frontend/access/LookOnly') as typeof import('@/frontend/access/LookOnly')).default;
  const AppsPage = (require('@/frontend/components/mcp/page/AppsPage') as typeof import('@/frontend/components/mcp/page/AppsPage')).default;

  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(
      h(
        I18nProvider,
        null,
        h(
          StorageProvider,
          null,
          h(
            ThemeProvider,
            { theme: createAppTheme('light') },
            h(AskFlujoProvider, null, h(LookOnly, null, h(AppsPage))),
          ),
        ),
      ),
    );
  });

  const close = () => view.unmount();
  return {
    unmount: close,
    async reload(nextAddress) {
      const target = nextAddress ?? `${window.location.pathname}${window.location.search}${window.location.hash}`;
      close();
      resetBrowserStores();
      return mountAppsPage(target);
    },
    async restartAndReload(nextAddress) {
      const target = nextAddress ?? `${window.location.pathname}${window.location.search}${window.location.hash}`;
      close();
      await restartFlujo();
      return mountAppsPage(target);
    },
  };
}

beforeAll(async () => {
  savedHome = process.env.HOME;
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
  rootDir = await fs.mkdtemp(path.join(flujo.inDb('..', '..'), 'everyday-apps-further-'));
  process.env.HOME = path.join(rootDir, 'home');
  await fs.mkdir(process.env.HOME, { recursive: true });
});

afterEach(async () => {
  cleanup();
  window.localStorage.clear();
  resetBrowserStores();
  flujo.ai.thinks = false;
  flujo.ai.refusesWith = undefined;
  flujo.ai.finishAll();
  await flujo.rest();
});

afterAll(async () => {
  cleanup();
  restoreMedia?.();
  await flujo.withApps(async () => {
    await flujo.part<typeof import('@/backend/services/mcp/appInstallations')>('backend/services/mcp/appInstallations')
      .pauseInstallations();
  });
  await flujo.close();
  process.env.HOME = savedHome;
});

type Row = readonly [title: string, run: () => Promise<void>];

const ROWS: readonly Row[] = [
  [
    'two windows and deep-linked ToolTry (#args): add by one-line command on AppsPage, open #args tool link, rename with spaces in a second window while ToolTry stays open and prefilled, reload former-name link after restart, and run in chat',
    async () => {
      const scriptDir = path.join(rootDir, 'notes-r1');
      await fs.mkdir(scriptDir, { recursive: true });
      const scriptPath = path.join(scriptDir, 'notes-r1.mjs');
      await fs.writeFile(scriptPath, `
import { createInterface } from 'node:readline';
const send = msg => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\\n');
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === 'initialize') {
    send({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'notes-r1', version: '1.0.0' } } });
  } else if (method === 'tools/list') {
    send({ id, result: { tools: [
      {
        name: 'find_notes',
        description: 'Find notes by query and limit',
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string', title: 'Query' },
            limit: { type: 'number', title: 'Limit' },
          },
        },
      },
    ] } });
  } else if (method === 'tools/call') {
    const a = params?.arguments ?? {};
    send({ id, result: { content: [{ type: 'text', text: 'found:' + (a.query ?? '') + ':limit=' + (a.limit ?? 0) + ':region=' + (process.env.REGION || 'default') }] } });
  } else {
    send({ id, result: {} });
  }
});
`, 'utf8');

      // 1. Add the app through the real AppsPage AddMenu input in jsdom
      let page = await mountAppsPage('/mcp?add=menu');
      const wantedInput = await screen.findByRole('textbox', { name: /^What do you need/ });
      fireEvent.change(wantedInput, { target: { value: `"${process.execPath}" "${scriptPath}"` } });
      fireEvent.keyDown(wantedInput, { key: 'Enter' });

      await waitUntil(
        () => new URLSearchParams(window.location.search).get('server') !== null,
        { waitingFor: 'AppsPage to navigate to the newly added app' },
      );
      const oldName = new URLSearchParams(window.location.search).get('server')!;
      expect(await screen.findByRole('heading', { level: 2, name: oldName })).toBeInTheDocument();

      // 2. Open the app via a chat deep-link with ?server=<oldName>&tool=find_notes#args=<json>
      const prefilled1 = new URLSearchParams({ args: JSON.stringify({ query: 'harbour', limit: 5 }) }).toString();
      page = await page.reload(`/mcp?server=${encodeURIComponent(oldName)}&tool=find_notes#${prefilled1}`);
      expect(await screen.findByText('harbour')).toBeInTheDocument();
      expect(screen.getByDisplayValue('5')).toBeInTheDocument();
      expect(screen.getByDisplayValue('5')).toBeInTheDocument();

      // 3. Meanwhile, a second window renames the app (with spaces!) and sets REGION=atlantic
      const { AppsStore } = require('@/frontend/components/mcp/page/appsStore') as typeof import('@/frontend/components/mcp/page/appsStore');
      const secondWindow = new AppsStore(pageMcp());
      await secondWindow.loadAll();
      const newName = 'Harbour Notes';
      expect((await secondWindow.saveTogether(oldName, {
        name: newName,
        env: { REGION: 'atlantic' },
      })).problem).toBeUndefined();

      // Window 1 receives the real SSE 'servers' change: it must follow the new name
      // WITHOUT showing "This app does not exist any more." and WITHOUT closing ToolTry or losing #args!
      expect(await screen.findByRole('heading', { level: 2, name: newName })).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'This app does not exist any more.' })).toBeNull();
      expect(screen.getByText('harbour')).toBeInTheDocument();
      expect(screen.getByDisplayValue('5')).toBeInTheDocument();

      // Click Try right in Window 1's open ToolTry form
      fireEvent.click(screen.getAllByRole('button', { name: 'Try' }).at(-1)!);
      expect(await screen.findByText(/found:harbour:limit=5:region=atlantic/)).toBeInTheDocument();

      // 4. Restart FLUJO, then open a historical magic/chat link still pointing to `oldName` + `#args`
      const prefilled2 = new URLSearchParams({ args: JSON.stringify({ query: 'after-restart', limit: 9 }) }).toString();
      page = await page.restartAndReload(`/mcp?server=${encodeURIComponent(oldName)}&tool=find_notes#${prefilled2}`);

      expect(await screen.findByRole('heading', { level: 2, name: newName })).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'This app does not exist any more.' })).toBeNull();
      expect(await screen.findByText('after-restart')).toBeInTheDocument();
      expect(screen.getByDisplayValue('9')).toBeInTheDocument();

      fireEvent.click(screen.getAllByRole('button', { name: 'Try' }).at(-1)!);
      expect(await screen.findByText(/found:after-restart:limit=9:region=atlantic/)).toBeInTheDocument();

      // 5. Use the renamed app in a real chat with the played AI
      const actualId = new URLSearchParams(window.location.search).get('server')!;
      const chatId = 'chat-further-r1';
      const setup: ChatSetup = {
        answerer: { kind: 'ai', id: 'played', name: 'played' },
        apps: [{ server: actualId }],
        level: 'never',
      };
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chatId, { clientId: 'r1-m1', text: 'check harbour notes', when: 'now', setup });
      await flujo.ai.goOn('check harbour notes', [{ name: encodeTool(actualId, 'find_notes'), args: { query: 'pier', limit: 2 } }]);
      await flujo.ai.goOn('found:pier:limit=2:region=atlantic', 'Found pier notes in Atlantic.');
      flujo.ai.thinks = false;
      await flujo.rest();
      expect((await flujo.api().openChat(chatId, {})).messages.at(-1)?.content).toBe('Found pier notes in Atlantic.');
      page.unmount();
    },
  ],
];

describe('everyday apps and packages — second round', () => {
  it.each(ROWS)('%s', async (_title, run) => {
    await run();
  });
});
