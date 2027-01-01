import './nodeFiles';
import './pageBesideRealServer';
import { createElement as h, type ReactNode } from 'react';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { act, cleanup, configure, render } from '@testing-library/react';
import { StandInDevice } from '../frontend/chat/standInServer';
import { RealChatServer } from './realChatServer';
import { stubMatchMedia } from './scrollStub';

jest.mock('undici', () => {
  const actual = jest.requireActual<typeof import('undici')>('undici');
  const node = (Buffer.constructor as FunctionConstructor)('return globalThis')() as { fetch: typeof fetch };
  return {
    ...actual,
    fetch: (address: string, init: RequestInit & { dispatcher?: unknown } = {}) => {
      const { dispatcher: _dispatcher, ...rest } = init;
      return node.fetch(address, rest);
    },
  };
});
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));

/** The FLUJO of this file, and a folder for what its rows write. */
export let flujo: RealChatServer;
export let rootDir = '';

const installations = () =>
  flujo.part<typeof import('@/backend/services/mcp/appInstallations')>('backend/services/mcp/appInstallations');
const startApps = (apps: Parameters<Parameters<RealChatServer['withApps']>[0]>[0]) => {
  Object.assign(globalThis, { __flujo_shutdown_hooks_registered: true });
  return apps.startEnabledServers({ onlyAlwaysOn: true });
};
const shutDown = (why: string) => flujo.withApps(async () => {
  await installations().pauseInstallations();
  await flujo.part<typeof import('@/backend/init')>('backend/init').shutdownBackendServices(why);
});

export const pageMcp = () =>
  (require('@/frontend/services/mcp') as typeof import('@/frontend/services/mcp')).mcpService;

export function resetBrowserStores(): void {
  (require('@/frontend/utils/workspaceSelection') as typeof import('@/frontend/utils/workspaceSelection')).__resetWorkspaceSelectionForTests();
  pageMcp().clearToolsCache();
  pageMcp().clearCapabilitiesCache();
}

export async function restartFlujo(): Promise<void> {
  cleanup();
  await shutDown('test-restart');
  await flujo.restart();
  resetBrowserStores();
  await flujo.withApps(async apps => {
    await startApps(apps);
    await flujo.part<typeof import('@/backend/services/mcp/serverRename')>('backend/services/mcp/serverRename').followServerRenames();
    await installations().resumeInterruptedInstallations();
  });
}

export const encodeTool = (server: string, tool: string) =>
  flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>('backend/execution/flow/handlers/toolNamespace').encodeToolName(server, tool);

export const getAppConfig = (name: string) => flujo.withApps(async apps => {
  const configs = await apps.loadServerConfigs();
  return Array.isArray(configs) ? configs.find(config => config.name === name) : undefined;
});

async function showPage(page: () => ReactNode) {
  const { ThemeProvider } = require('@mui/material/styles') as typeof import('@mui/material/styles');
  const { createAppTheme } = require('@/frontend/utils/muiTheme') as typeof import('@/frontend/utils/muiTheme');
  const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
  const { StorageProvider } = require('@/frontend/contexts/StorageContext') as typeof import('@/frontend/contexts/StorageContext');
  return act(async () => render(h(I18nProvider, null, h(ThemeProvider, { theme: createAppTheme('light') }, h(StorageProvider, null, page())))));
}

export interface MountedView {
  unmount: () => void;
  reload: (address?: string) => Promise<MountedView>;
  restartAndReload: (address?: string) => Promise<MountedView>;
}

export async function mountAppsPage(address = '/mcp'): Promise<MountedView> {
  window.history.replaceState(null, '', address);
  const { AskFlujoProvider } = require('@/frontend/contexts/AskFlujoContext') as typeof import('@/frontend/contexts/AskFlujoContext');
  const { default: LookOnly } = require('@/frontend/access/LookOnly') as typeof import('@/frontend/access/LookOnly');
  const { default: AppsPage } = require('@/frontend/components/mcp/page/AppsPage') as typeof import('@/frontend/components/mcp/page/AppsPage');
  const { unmount } = await showPage(() => h(AskFlujoProvider, null, h(LookOnly, null, h(AppsPage))));
  const here = () => `${window.location.pathname}${window.location.search}${window.location.hash}`;
  return {
    unmount,
    async reload(next = here()) {
      unmount();
      resetBrowserStores();
      return mountAppsPage(next);
    },
    async restartAndReload(next = here()) {
      unmount();
      await restartFlujo();
      return mountAppsPage(next);
    },
  };
}

export async function mountChatPage(chatId: string) {
  window.history.replaceState(null, '', `/chat?conversation=${encodeURIComponent(chatId)}`);
  const { createChatPageApi } = require('@/frontend/chat/api') as typeof import('@/frontend/chat/api');
  const { createChatStore } = require('@/frontend/chat/store') as typeof import('@/frontend/chat/store');
  const { ChatStoreProvider } = require('@/frontend/chat/store/react') as typeof import('@/frontend/chat/store/react');
  const { FrameWithChats } = require('@/frontend/chat/ChatFrame') as typeof import('@/frontend/chat/ChatFrame');
  const { ChatPage } = require('@/frontend/chat/ChatPage') as typeof import('@/frontend/chat/ChatPage');
  const store = createChatStore(createChatPageApi(), new StandInDevice().storage());
  return showPage(() => h(ChatStoreProvider, { create: () => store, children: h(FrameWithChats, null, h(ChatPage)) }));
}

/** The real pages for apps beside a real FLUJO with real programs; only the AI is played. */
export function withRealAppsPage(): void {
  configure({ defaultHidden: true, asyncUtilTimeout: 60_000 });
  jest.setTimeout(240_000);
  const savedHome = process.env.HOME;
  let restoreMedia: (() => void) | undefined;

  beforeAll(async () => {
    const Nothing = class { observe() {} disconnect() {} unobserve() {} };
    Object.assign(globalThis, { IntersectionObserver: Nothing, ResizeObserver: Nothing });
    Element.prototype.scrollIntoView = () => undefined;
    window.scrollTo = () => undefined;
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function clickUnlessDownload() {
      if (!this.hasAttribute('download')) click.call(this);
    };
    restoreMedia = stubMatchMedia(query => query.includes('min-width'));
    flujo = await RealChatServer.start();
    await flujo.withApps(startApps);
    rootDir = await fs.mkdtemp(path.join(flujo.inDb('..', '..'), 'apps-page-'));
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
    await shutDown('test-end');
    await flujo.close();
    process.env.HOME = savedHome;
  });
}
