/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
/**
 * Second-round everyday combinations for packages and the directory:
 * the real pages and sheets in jsdom against the real FLUJO server, a stand-in
 * package directory, real MCP apps, two windows, reloads, restarts, slow or
 * failing directory and AI, year-old records, and over a thousand items.
 */
import '../../jest.setup.jsdom';
import React from 'react';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { act, cleanup, configure, fireEvent, render, screen, within } from '@testing-library/react';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { Flow } from '@/shared/types/flow';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { Model } from '@/shared/types/model';
import type { FlujoPackage } from '@/shared/types/package/package';
import type { RegistryPackageDetail, RegistryPackageSummary } from '@/shared/types/package/registry';
import type { PlannedExecution } from '@/shared/types/plannedExecution';
import { RealChatServer } from '../helpers/realChatServer';
import { stubMatchMedia } from '../helpers/scrollStub';
import { waitUntil } from '../helpers/waitFor';

jest.mock('react', () => {
  jest.requireActual<typeof import('../helpers/nodeParts')>('../helpers/nodeParts').takeNodeParts('Blob', 'File');
  return (((globalThis as Record<string, unknown>).__testPinnedModules ??= {}) as Record<string, unknown>).react ??=
    jest.requireActual('react');
});
jest.mock('react-dom', () => (
  (((globalThis as Record<string, unknown>).__testPinnedModules ??= {}) as Record<string, unknown>).reactDom ??=
    jest.requireActual('react-dom')
));
jest.mock('react-dom/client', () => (
  (((globalThis as Record<string, unknown>).__testPinnedModules ??= {}) as Record<string, unknown>).reactDomClient ??=
    jest.requireActual('react-dom/client')
));
jest.mock('react/jsx-runtime', () => (
  (((globalThis as Record<string, unknown>).__testPinnedModules ??= {}) as Record<string, unknown>).jsxRuntime ??=
    jest.requireActual('react/jsx-runtime')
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
  const pinnedReact =
    ((((globalThis as Record<string, unknown>).__testPinnedModules ??= {}) as Record<string, unknown>)
      .react as typeof React) ?? jest.requireActual('react');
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
      return pinnedReact.useSyncExternalStore(
        listener => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        () => window.location.pathname,
      );
    },
    useSearchParams: () => {
      ensureInstalled();
      const search = pinnedReact.useSyncExternalStore(
        listener => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        () => window.location.search,
      );
      return pinnedReact.useMemo(() => new URLSearchParams(search), [search]);
    },
  };
});
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));

configure({ defaultHidden: true, asyncUtilTimeout: 60_000 });
jest.setTimeout(180_000);

const h = React.createElement;

let flujo: RealChatServer;
let realFetch: typeof fetch;
let restoreMedia: (() => void) | undefined;
let remoteAppServer: Server;
let remoteAppUrl = '';
const remoteAppCalls: Array<{ auth?: string; region?: string; args?: unknown }> = [];
let lastDownloadedBlob: Blob | undefined;
let seq = 0;
const nextId = (prefix: string) => `${prefix}-${(seq += 1)}`;

interface DirectoryStoredPackage {
  summary: RegistryPackageSummary;
  versions: Map<string, FlujoPackage>;
}

interface DirectoryAccount {
  email: string;
  password: string;
  handle: string;
  confirmed: boolean;
}

class StandInDirectory {
  server!: Server;
  url = '';
  offline = false;
  failNextSearchStatus: number | null = null;
  packages = new Map<string, DirectoryStoredPackage>();
  accounts = new Map<string, DirectoryAccount>();
  accessTokens = new Map<string, string>();
  refreshTokens = new Map<string, string>();
  tokenCounter = 0;

  reset(): void {
    this.offline = false;
    this.failNextSearchStatus = null;
    this.packages.clear();
    this.accounts.clear();
    this.accessTokens.clear();
    this.refreshTokens.clear();
  }

  seedPackage(handle: string, manifest: FlujoPackage, downloads = 12): string {
    const cleanHandle = handle.replace(/^@/, '');
    const slug = manifest.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'pkg';
    const id = `${cleanHandle}/${slug}`;
    const now = '2026-12-01T12:00:00.000Z';
    const existing = this.packages.get(id);
    const versions = existing?.versions ?? new Map<string, FlujoPackage>();
    versions.set(manifest.version, manifest);
    this.packages.set(id, {
      summary: {
        id,
        handle: `@${cleanHandle}`,
        name: manifest.name,
        description: manifest.description ?? '',
        tags: manifest.tags ?? [],
        downloads,
        latestVersion: manifest.version,
        createdAt: existing?.summary.createdAt ?? now,
        updatedAt: now,
      },
      versions,
    });
    return id;
  }

  issueTokens(email: string): { accessToken: string; refreshToken: string } {
    const accessToken = `dir-access-${(this.tokenCounter += 1)}`;
    const refreshToken = `dir-refresh-${this.tokenCounter}`;
    this.accessTokens.set(accessToken, email);
    this.refreshTokens.set(refreshToken, email);
    return { accessToken, refreshToken };
  }

  async start(): Promise<void> {
    this.server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
      if (this.offline) {
        req.socket.destroy();
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk as Buffer));
      const raw = Buffer.concat(chunks).toString('utf8');
      const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      const pathname = parsedUrl.pathname;
      const send = (status: number, body: unknown) => {
        res.writeHead(status, { 'Content-Type': 'application/json', Connection: 'close' });
        res.end(JSON.stringify(body));
      };

      if (req.method === 'GET' && pathname === '/v1/packages') {
        if (this.failNextSearchStatus !== null) {
          const code = this.failNextSearchStatus;
          this.failNextSearchStatus = null;
          send(code, { error: 'Directory temporarily overloaded' });
          return;
        }
        const q = (parsedUrl.searchParams.get('q') ?? '').trim().toLowerCase();
        const tag = (parsedUrl.searchParams.get('tag') ?? '').trim().toLowerCase();
        const page = Math.max(1, Number(parsedUrl.searchParams.get('page') ?? '1') || 1);
        const pageSize = Math.max(1, Number(parsedUrl.searchParams.get('pageSize') ?? '20') || 20);
        const all = [...this.packages.values()]
          .map(entry => entry.summary)
          .filter(item => {
            if (tag && !item.tags.some(t => t.toLowerCase() === tag)) return false;
            if (!q) return true;
            return [item.name, item.description, item.id, item.handle, ...item.tags]
              .join(' ')
              .toLowerCase()
              .includes(q);
          });
        const start = (page - 1) * pageSize;
        send(200, {
          items: all.slice(start, start + pageSize),
          page,
          pageSize,
          total: all.length,
        });
        return;
      }

      const manifestMatch = /^\/v1\/packages\/([^/]+)\/versions\/([^/]+)\/manifest$/.exec(pathname);
      if (req.method === 'GET' && manifestMatch) {
        const id = decodeURIComponent(manifestMatch[1]!);
        const ver = decodeURIComponent(manifestMatch[2]!);
        const entry = this.packages.get(id);
        if (!entry) {
          send(404, { error: 'Package not found in directory' });
          return;
        }
        const targetVer = ver === 'latest' ? entry.summary.latestVersion : ver;
        const manifest = entry.versions.get(targetVer);
        if (!manifest) {
          send(404, { error: `Version ${targetVer} not found` });
          return;
        }
        send(200, manifest);
        return;
      }

      const pkgMatch = /^\/v1\/packages\/([^/]+)$/.exec(pathname);
      if (req.method === 'GET' && pkgMatch) {
        const id = decodeURIComponent(pkgMatch[1]!);
        const entry = this.packages.get(id);
        if (!entry) {
          send(404, { error: 'Package not found in directory' });
          return;
        }
        const detail: RegistryPackageDetail = {
          ...entry.summary,
          versions: [...entry.versions.keys()].map(version => ({
            version,
            manifestSize: JSON.stringify(entry.versions.get(version)).length,
            publishedAt: entry.summary.updatedAt,
          })),
        };
        send(200, detail);
        return;
      }

      if (req.method === 'DELETE' && pkgMatch) {
        const token = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
        const email = this.accessTokens.get(token);
        const account = email ? this.accounts.get(email) : undefined;
        if (!account) {
          send(401, { error: 'Session expired' });
          return;
        }
        const id = decodeURIComponent(pkgMatch[1]!);
        const entry = this.packages.get(id);
        if (!entry) {
          send(404, { error: 'Package no longer exists' });
          return;
        }
        if (entry.summary.handle.replace(/^@/, '').toLowerCase() !== account.handle.toLowerCase()) {
          send(403, { error: 'You can only delete packages you own.' });
          return;
        }
        this.packages.delete(id);
        send(200, { deleted: true });
        return;
      }

      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      if (req.method === 'POST' && pathname === '/v1/auth/signup') {
        const email = String(body.email ?? '').trim();
        const password = String(body.password ?? '');
        const handle = String(body.handle ?? '').trim().replace(/^@/, '');
        this.accounts.set(email, { email, password, handle, confirmed: false });
        send(200, {
          email,
          publisher_handle: handle,
          is_confirmed: false,
          needs_confirmation: true,
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/v1/auth/login') {
        const email = String(body.email ?? '').trim();
        const password = String(body.password ?? '');
        const account = this.accounts.get(email);
        if (!account || account.password !== password) {
          send(401, { error: 'Wrong email or password.' });
          return;
        }
        if (!account.confirmed) {
          send(403, { error: 'Please confirm your email first.', is_confirmed: false });
          return;
        }
        const tokens = this.issueTokens(email);
        send(200, {
          email: account.email,
          publisher_handle: account.handle,
          is_confirmed: true,
          access_token: tokens.accessToken,
          refresh_token: tokens.refreshToken,
          expires_in: 3600,
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/v1/auth/refresh') {
        const rt = String(body.refresh_token ?? '');
        const email = this.refreshTokens.get(rt);
        const account = email ? this.accounts.get(email) : undefined;
        if (!account) {
          send(401, { error: 'Invalid refresh token' });
          return;
        }
        this.refreshTokens.delete(rt);
        const tokens = this.issueTokens(account.email);
        send(200, {
          email: account.email,
          publisher_handle: account.handle,
          is_confirmed: account.confirmed,
          access_token: tokens.accessToken,
          refresh_token: tokens.refreshToken,
          expires_in: 3600,
        });
        return;
      }

      if (req.method === 'POST' && (pathname === '/v1/auth/resend-confirmation' || pathname === '/v1/auth/forgot-password')) {
        send(200, { message: 'Email sent.' });
        return;
      }

      if (req.method === 'POST' && pathname === '/v1/packages') {
        const token = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
        const email = this.accessTokens.get(token);
        const account = email ? this.accounts.get(email) : undefined;
        if (!account) {
          send(401, { error: 'Expired token' });
          return;
        }
        if (!account.confirmed) {
          send(403, { error: 'Confirm your email before publishing.' });
          return;
        }
        const manifest = body as unknown as FlujoPackage;
        const id = this.seedPackage(account.handle, { ...manifest, publisher: `@${account.handle}` }, 0);
        send(201, {
          id,
          name: manifest.name,
          version: manifest.version,
          url: `${this.url}/packages/${encodeURIComponent(id)}`,
        });
        return;
      }

      send(404, { error: 'Not found' });
    });
    await new Promise<void>(resolve => this.server.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>(resolve => this.server.close(() => resolve()));
  }
}

const directory = new StandInDirectory();

function mkNode(id: string, type: string, properties: Record<string, unknown> = {}) {
  return { id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } };
}

function flowSvc() {
  return (require('@/frontend/services/flow') as typeof import('@/frontend/services/flow')).flowService;
}

function mcpSvc() {
  return (require('@/frontend/services/mcp') as typeof import('@/frontend/services/mcp')).mcpService;
}

function modelSvc() {
  return (require('@/frontend/services/model') as typeof import('@/frontend/services/model')).modelService;
}

function packageSvc() {
  return (require('@/frontend/services/packages') as typeof import('@/frontend/services/packages')).packageService;
}

function plannedSvc() {
  return (require('@/frontend/services/plannedExecutions') as typeof import('@/frontend/services/plannedExecutions'))
    .plannedExecutionsService;
}

function registrySvc() {
  return (require('@/frontend/services/registry') as typeof import('@/frontend/services/registry')).registryService;
}

async function listAutomations(): Promise<PlannedExecution[]> {
  return (await plannedSvc().list()).executions.map(e => e.execution);
}

let remoteAppDown = false;

async function startRemoteMcpServer(): Promise<void> {
  remoteAppServer = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    if (remoteAppDown && req.url?.includes('breakable=1')) {
      req.resume();
      res.writeHead(503, { 'Content-Type': 'application/json', Connection: 'close' });
      res.end(JSON.stringify({ error: 'Remote app temporarily down' }));
      return;
    }
    if (req.url?.includes('requireAuth=1') && !req.headers.authorization) {
      req.resume();
      res.writeHead(401, { 'Content-Type': 'application/json', Connection: 'close' });
      res.end(JSON.stringify({ error: 'Authorization header required' }));
      return;
    }
    if (req.method !== 'POST') {
      req.resume();
      res.writeHead(405, { Connection: 'close' }).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk as Buffer));
    const raw = Buffer.concat(chunks).toString('utf8');
    if (!raw) {
      res.writeHead(405, { Connection: 'close' }).end();
      return;
    }
    const msg = JSON.parse(raw) as {
      id?: number | string;
      method: string;
      params?: { name?: string; arguments?: unknown; protocolVersion?: string };
    };
    if (msg.id === undefined) {
      res.writeHead(202, { Connection: 'close' }).end();
      return;
    }
    const reply = (result: unknown) => {
      res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
    };
    if (msg.method === 'initialize') {
      reply({
        protocolVersion: msg.params?.protocolVersion ?? '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'weather-desk', version: '1.0.0' },
      });
    } else if (msg.method === 'tools/list') {
      reply({
        tools: [
          {
            name: 'check_weather',
            description: 'Check regional weather desk',
            inputSchema: { type: 'object', properties: { city: { type: 'string' } } },
          },
        ],
      });
    } else if (msg.method === 'tools/call') {
      const auth = typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined;
      const region = typeof req.headers['x-region'] === 'string' ? req.headers['x-region'] : undefined;
      remoteAppCalls.push({ auth, region, args: msg.params?.arguments });
      reply({
        content: [
          {
            type: 'text',
            text: `weather-ok auth=${auth ?? 'none'} region=${region ?? 'none'} args=${JSON.stringify(msg.params?.arguments ?? {})}`,
          },
        ],
      });
    } else if (msg.method === 'ping') {
      reply({});
    } else {
      res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } }));
    }
  });
  await new Promise<void>(resolve => remoteAppServer.listen(0, '127.0.0.1', resolve));
  remoteAppUrl = `http://127.0.0.1:${(remoteAppServer.address() as AddressInfo).port}/mcp`;
}

function resetBrowserStores(): void {
  const { __resetWorkspaceSelectionForTests } =
    require('@/frontend/utils/workspaceSelection') as typeof import('@/frontend/utils/workspaceSelection');
  __resetWorkspaceSelectionForTests();
  flowSvc().forgetFlows();
  mcpSvc().clearToolsCache();
  mcpSvc().clearCapabilitiesCache();
}

async function withWorkspace<T>(workspace: string, work: () => Promise<T>): Promise<T> {
  const { withWorkspaceUrl, WORKSPACE_STORAGE_KEY } =
    require('@/frontend/utils/workspaceSelection') as typeof import('@/frontend/utils/workspaceSelection');
  const prevFetch = globalThis.fetch;
  const prevStored = window.localStorage.getItem(WORKSPACE_STORAGE_KEY);
  resetBrowserStores();
  window.localStorage.setItem(WORKSPACE_STORAGE_KEY, workspace);
  const wrappedFetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    if (typeof input === 'string' && (input.startsWith('/api/') || input.startsWith('/v1/'))) {
      return realFetch(withWorkspaceUrl(input, workspace), init);
    }
    return realFetch(input, init);
  }) as typeof fetch;
  globalThis.fetch = wrappedFetch;
  window.fetch = wrappedFetch;
  try {
    return await work();
  } finally {
    cleanup();
    globalThis.fetch = prevFetch;
    window.fetch = prevFetch;
    if (prevStored === null) window.localStorage.removeItem(WORKSPACE_STORAGE_KEY);
    else window.localStorage.setItem(WORKSPACE_STORAGE_KEY, prevStored);
    resetBrowserStores();
  }
}

async function createWorkspace(title: string): Promise<string> {
  const res = await realFetch('/api/workspaces', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: title }),
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as { workspace: { name: string } };
  return body.workspace.name;
}

async function playedBaseUrl(): Promise<string> {
  const models = await withWorkspace('default-workspace', () => modelSvc().loadModels());
  return models.find(m => m.id === 'played')!.baseUrl!;
}

function lastAiHeard(): string {
  const raw = flujo.ai.told.at(-1) ?? '';
  try {
    const messages = JSON.parse(raw) as Array<{ content?: unknown }>;
    return messages.map(m => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n');
  } catch {
    return raw;
  }
}

async function restartFlujo(): Promise<void> {
  cleanup();
  await flujo.restart();
  resetBrowserStores();
}

interface MountedView {
  unmount: () => void;
  reload: (address?: string) => Promise<MountedView>;
}

async function mountAgentsPage(address = '/flows?new=package'): Promise<MountedView> {
  window.history.replaceState(null, '', address);
  const { ThemeProvider } = require('@mui/material/styles') as typeof import('@mui/material/styles');
  const { createAppTheme } = require('@/frontend/utils/muiTheme') as typeof import('@/frontend/utils/muiTheme');
  const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
  const { AskFlujoProvider } = require('@/frontend/contexts/AskFlujoContext') as typeof import('@/frontend/contexts/AskFlujoContext');
  const LookOnly = (require('@/frontend/access/LookOnly') as typeof import('@/frontend/access/LookOnly')).default;
  const { SetupServicesContext, createSetupServices } =
    require('@/frontend/chat/setup/services') as typeof import('@/frontend/chat/setup/services');
  const AgentsPage = (require('@/frontend/components/Agents/AgentsPage') as typeof import('@/frontend/components/Agents/AgentsPage'))
    .default;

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
  };
}

async function mountPackageWizard(flowIds: readonly string[], onClose: () => void = () => undefined): Promise<() => void> {
  const { ThemeProvider } = require('@mui/material/styles') as typeof import('@mui/material/styles');
  const { createAppTheme } = require('@/frontend/utils/muiTheme') as typeof import('@/frontend/utils/muiTheme');
  const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
  const LookOnly = (require('@/frontend/access/LookOnly') as typeof import('@/frontend/access/LookOnly')).default;
  const PackageWizard = (require('@/frontend/components/Packages/PackageWizard') as typeof import('@/frontend/components/Packages/PackageWizard'))
    .default;

  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(
      h(
        I18nProvider,
        null,
        h(
          ThemeProvider,
          { theme: createAppTheme('light') },
          h(LookOnly, null, h(PackageWizard, { flowIds, onClose })),
        ),
      ),
    );
  });
  return () => view.unmount();
}

beforeAll(async () => {
  URL.createObjectURL = ((blob: Blob) => {
    lastDownloadedBlob = blob;
    return 'blob:flujo-package';
  }) as typeof URL.createObjectURL;
  URL.revokeObjectURL = () => undefined;
  HTMLAnchorElement.prototype.click = () => undefined;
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

  await startRemoteMcpServer();
  await directory.start();
  flujo = await RealChatServer.start();
  realFetch = globalThis.fetch;
  const { passphrase, unlockPrivateFixtureInCurrentWorkspace } =
    require('../utils/privateProfileFixture') as typeof import('../utils/privateProfileFixture');
  await unlockPrivateFixtureInCurrentWorkspace();
  flujo.passphrase = passphrase;
});

afterEach(async () => {
  cleanup();
  window.localStorage.clear();
  remoteAppCalls.length = 0;
  remoteAppDown = false;
  directory.reset();
  flujo.ai.thinks = false;
  flujo.ai.refusesWith = undefined;
  flujo.ai.finishAll();
  await flujo.rest();
});

afterAll(async () => {
  cleanup();
  restoreMedia?.();
  await flujo.close();
  await directory.close();
  remoteAppServer.closeAllConnections();
  await new Promise<void>(resolve => remoteAppServer.close(() => resolve()));
});

interface FurtherSharingRow {
  what: string;
  run: () => Promise<void>;
}

const ROWS: FurtherSharingRow[] = [
  {
    what: 'recovers when the directory is offline or fails once, paginates 45 packages even as new ones arrive, previews and installs from the directory on the page, runs in chat after a transient AI failure, and survives reload and restart',
    run: async () => {
      const authorWs = await createWorkspace(nextId('Directory Author'));
      const buyerWs = await createWorkspace(nextId('Directory Buyer'));
      const baseUrl = await playedBaseUrl();

      let weatherManifest!: FlujoPackage;

      await withWorkspace(authorWs, async () => {
        await modelSvc().addModel({
          id: 'weather-ai',
          name: 'played',
          displayName: 'Weather AI',
          provider: 'openai',
          adapter: 'openai',
          baseUrl,
          ApiKey: 'sk-weather-author-key-111',
        } as Model);
        await mcpSvc().createServerConfig({
          name: 'weather-desk',
          transport: 'streamable',
          serverUrl: `${remoteAppUrl}?requireAuth=1`,
          source: { type: 'remote' },
          headers: {
            Authorization: { value: 'Bearer author-secret-weather', metadata: { isSecret: true } },
            'X-Region': '${global:WEATHER_REGION}',
          },
          disabled: false,
          autoApprove: [],
        } as unknown as MCPServerConfig);
        await flowSvc().addFlow({
          id: 'weather-helper',
          name: 'Weather Helper',
          nodes: [
            mkNode('start', 'start'),
            mkNode('work', 'process', { boundModel: 'weather-ai', promptTemplate: 'Helper checks forecast details.' }),
          ],
          edges: [{ id: 'e1', source: 'start', target: 'work', data: { edgeType: 'standard' } }],
        } as unknown as Flow);
        await flowSvc().addFlow({
          id: 'weather-main',
          name: 'Weather Concierge',
          nodes: [
            mkNode('start', 'start'),
            mkNode('mcp-w', 'mcp', { boundServer: 'weather-desk', enabledTools: 'all' }),
            mkNode('work', 'process', {
              boundModel: 'weather-ai',
              promptTemplate: 'Forecast for ${global:WEATHER_REGION} using weather-desk.',
            }),
            mkNode('sub', 'subflow', { name: 'Helper', subflowId: 'weather-helper' }),
          ],
          edges: [
            { id: 'e1', source: 'start', target: 'work', data: { edgeType: 'standard' } },
            { id: 'e2', source: 'mcp-w', target: 'work', data: { edgeType: 'mcp' } },
            { id: 'e3', source: 'work', target: 'sub', data: { edgeType: 'standard' } },
          ],
        } as unknown as Flow);
        const morningAuto = await plannedSvc().create({
          name: 'Morning Forecast',
          flowId: 'weather-main',
          prompt: 'Send morning forecast',
          enabled: true,
          trigger: { type: 'schedule', cron: '0 7 * * *' },
        });
        const built = await packageSvc().build(
          {
            flowIds: ['weather-main'],
            modelIds: ['weather-ai'],
            mcpServerNames: ['weather-desk'],
            plannedExecutionIds: [morningAuto.execution!.id],
          },
          {
            id: 'pkg-weather-desk',
            name: 'Weather Desk',
            version: '1.0.0',
            description: 'Regional weather concierge with helper and morning schedule',
            tags: ['weather', 'forecast'],
          },
        );
        expect(built.ok).toBe(true);
        weatherManifest = JSON.parse(built.json!) as FlujoPackage;
      });

      // Seed 44 filler packages + Weather Desk (45 total -> 3 pages of 20)
      for (let i = 1; i <= 44; i += 1) {
        directory.seedPackage('catalog', {
          ...weatherManifest,
          name: `Catalog Pack ${String(i).padStart(2, '0')}`,
          description: `Catalog entry ${i}`,
          tags: ['catalog'],
        });
      }
      directory.seedPackage('meteo', weatherManifest);

      await withWorkspace(buyerWs, async () => {
        expect((await registrySvc().saveSettings(directory.url)).success).toBe(true);
        await modelSvc().addModel({
          id: 'buyer-local-ai',
          name: 'played',
          displayName: 'Buyer Local AI',
          provider: 'openai',
          adapter: 'openai',
          baseUrl,
          ApiKey: 'sk-buyer-local-111',
        } as Model);

        // 1) Start with no internet -> FindPackages shows failure and "Try again"; next attempt gets a 502 once; third succeeds!
        directory.offline = true;
        let page = await mountAgentsPage('/flows?new=package');
        try {
          const retryOffline = await screen.findByRole('button', { name: 'Try again' });
          directory.offline = false;
          directory.failNextSearchStatus = 502;
          fireEvent.click(retryOffline);

          // Wait for the 502 failure to settle and click Try again once more -> loads page 1 of 45!
          await waitUntil(() => directory.failNextSearchStatus === null, {
            waitingFor: 'directory 502 failure to be consumed',
          });
          const retry502 = await screen.findByRole('button', { name: 'Try again' });
          fireEvent.click(retry502);

          expect(await screen.findByText('Catalog Pack 01')).toBeInTheDocument();
          expect(screen.queryByText('Weather Desk')).toBeNull();

          // Paginate with "Show more" while a brand-new package arrives in the directory -> no duplicates or crashes!
          const showMore1 = await screen.findByRole('button', { name: 'Show more' });
          directory.seedPackage('fresh', {
            ...weatherManifest,
            name: 'Fresh Arrival Pack',
            description: 'Published while browsing',
            tags: ['fresh'],
          });
          fireEvent.click(showMore1);
          expect(await screen.findByText('Catalog Pack 25')).toBeInTheDocument();

          // Filter via search box -> finds Weather Desk immediately!
          const searchInput = screen.getByRole('searchbox', { name: /Search/i });
          fireEvent.change(searchInput, { target: { value: 'Weather Desk' } });
          fireEvent.click(await screen.findByText('Weather Desk'));

          // Inspect preview details on PackageInstallWizard (agents, app, automation folds), map AI, enter app secret & shared value!
          expect(await screen.findByText('Install Weather Desk')).toBeInTheDocument();
          fireEvent.click(await screen.findByRole('button', { name: '2 agents' }));
          expect(await screen.findByRole('button', { name: 'Weather Concierge' })).toBeInTheDocument();
          fireEvent.click(screen.getByRole('button', { name: '1 app' }));
          expect((await screen.findAllByText(/weather-desk/)).length).toBeGreaterThanOrEqual(2);
          fireEvent.click(screen.getByRole('button', { name: '1 automation' }));
          expect(await screen.findByText(/Morning Forecast/)).toBeInTheDocument();

          fireEvent.mouseDown(await screen.findByRole('combobox', { name: /Instead of Weather AI/ }));
          fireEvent.click(await screen.findByRole('option', { name: 'Buyer Local AI' }));
          fireEvent.change(screen.getByLabelText(/AUTHORIZATION.*weather-desk/i), {
            target: { value: 'Bearer buyer-live-weather-token' },
          });
          fireEvent.change(screen.getByLabelText('WEATHER_REGION'), { target: { value: 'nordics' } });

          fireEvent.click(screen.getByRole('button', { name: 'Install' }));
          expect(await screen.findByText(/Weather Desk is installed\./)).toBeInTheDocument();
          expect(screen.getByText(/Morning Forecast · switched off/)).toBeInTheDocument();
          fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1)!);

          // Reload the page -> InstalledPackages shows Weather Desk version 1.0.0!
          page = await page.reload('/flows?new=package');
          expect((await screen.findAllByText('Weather Desk')).length).toBeGreaterThanOrEqual(1);
          expect(await screen.findByText(/version 1\.0\.0/i)).toBeInTheDocument();

          // Use Weather Concierge in a real chat at once: first AI call fails once, second succeeds and calls weather-desk + helper!
          const { encodeToolName } = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
            'backend/execution/flow/handlers/toolNamespace',
          );
          const weatherTool = encodeToolName('weather-desk', 'check_weather');
          const concierge = (await flowSvc().readFlows()).find(f => f.name === 'Weather Concierge')!;

          const failedChatId = nextId('weather-transient-fail');
          flujo.ai.refusesWith = '500 Upstream provider hiccup';
          await flujo.api().sendMessage(failedChatId, {
            clientId: 'wf1',
            text: 'Forecast Oslo first try',
            when: 'now',
            setup: { answerer: { kind: 'agent', id: concierge.id, name: concierge.name }, apps: [], level: 'never' },
          });
          await flujo.rest();

          const okChatId = nextId('weather-succeeds');
          flujo.ai.thinks = true;
          await flujo.api().sendMessage(okChatId, {
            clientId: 'wo1',
            text: 'Forecast Oslo second try',
            when: 'now',
            setup: { answerer: { kind: 'agent', id: concierge.id, name: concierge.name }, apps: [], level: 'never' },
          });
          await waitUntil(() => flujo.ai.isThinkingAbout('Forecast Oslo second try'), {
            waitingFor: 'Weather Concierge to reach PlayedAi on second try',
          });
          expect(lastAiHeard()).toContain('Forecast for nordics using weather-desk.');
          await flujo.ai.goOn('Forecast Oslo second try', [{ name: weatherTool, args: { city: 'Oslo' } }]);
          await flujo.ai.goOn('Forecast Oslo second try', [{ name: 'handoff_to_sub', args: {} }]);
          await waitUntil(() => flujo.ai.isThinkingAbout('Helper checks forecast details.'), {
            waitingFor: 'Weather Helper subflow to run',
          });
          flujo.ai.finishAll();
          await flujo.rest();

          expect(remoteAppCalls).toHaveLength(1);
          expect(remoteAppCalls[0]).toEqual({
            auth: 'Bearer buyer-live-weather-token',
            region: 'nordics',
            args: { city: 'Oslo' },
          });
        } finally {
          page.unmount();
        }

        // Restart FLUJO and reload the page -> package, agent, helper, app auth and shared value all persist!
        await restartFlujo();
      });

      await withWorkspace(buyerWs, async () => {
        const afterRestart = await mountAgentsPage('/flows?new=package');
        try {
          expect((await screen.findAllByText('Weather Desk')).length).toBeGreaterThanOrEqual(1);
          expect(screen.getByText(/version 1\.0\.0/i)).toBeInTheDocument();
          expect((await flowSvc().readFlows()).map(f => f.name)).toEqual(
            expect.arrayContaining(['Weather Concierge', 'Weather Helper']),
          );
        } finally {
          afterRestart.unmount();
        }
      });
    },
  },
  {
    what: 'shares across over a thousand items in PackageWizard, preserves private texts, excluded keys and value descriptions when going back or re-opening an earlier file, publishes with account confirmation and silent token refresh, and takes own package out of the directory',
    run: async () => {
      const authorWs = await createWorkspace(nextId('Publisher FLUJO'));
      const baseUrl = await playedBaseUrl();

      await withWorkspace(authorWs, async () => {
        expect((await registrySvc().saveSettings(directory.url)).success).toBe(true);

        // Seed over 1,000 AI models in the workspace so PackageWizard renders search fields and scales cleanly
        const { StorageKey } = require('@/shared/types/storage') as typeof import('@/shared/types/storage');
        const { runWithWorkspace } = flujo.part<typeof import('@/utils/workspace')>('utils/workspace');
        const { saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
        const bulkModels: Model[] = Array.from({ length: 1005 }, (_, i) => ({
          id: `bulk-ai-${i}`,
          name: 'played',
          displayName: `Archive Model ${String(i).padStart(4, '0')}`,
          provider: 'openai',
          adapter: 'openai',
          baseUrl,
          ApiKey: '',
        }));
        bulkModels.unshift({
          id: 'ops-ai',
          name: 'played',
          displayName: 'Ops Lead AI',
          provider: 'litellm',
          adapter: 'openai',
          baseUrl,
          ApiKey: 'sk-ops-lead-private-key',
        } as Model);
        await runWithWorkspace(authorWs, () => saveItem(StorageKey.MODELS, bulkModels));

        await mcpSvc().createServerConfig({
          name: 'ops-desk',
          transport: 'streamable',
          serverUrl: remoteAppUrl,
          source: { type: 'remote' },
          headers: {
            Authorization: 'Bearer ops-desk-secret-token',
            'X-Region': '${global:OPS_REGION}',
          },
          disabled: false,
          autoApprove: [],
        } as unknown as MCPServerConfig);

        await flowSvc().addFlow({
          id: 'ops-old-helper',
          name: 'Ops Old Helper',
          nodes: [mkNode('start', 'start'), mkNode('work', 'process', { boundModel: 'ops-ai', promptTemplate: 'Old helper.' })],
          edges: [{ id: 'e1', source: 'start', target: 'work', data: { edgeType: 'standard' } }],
        } as unknown as Flow);

        const privateTag = 'cust-secret-8844';
        await flowSvc().addFlow({
          id: 'ops-lead',
          name: 'Ops Lead',
          nodes: [
            mkNode('start', 'start'),
            mkNode('mcp-ops', 'mcp', { boundServer: 'ops-desk', enabledTools: 'all' }),
            mkNode('work', 'process', {
              boundModel: 'ops-ai',
              promptTemplate: `Handle customer ${privateTag} in region \${global:OPS_REGION}.`,
            }),
          ],
          edges: [
            { id: 'e1', source: 'start', target: 'work', data: { edgeType: 'standard' } },
            { id: 'e2', source: 'mcp-ops', target: 'work', data: { edgeType: 'mcp' } },
          ],
        } as unknown as Flow);

        const autoRes = await plannedSvc().create({
          name: 'Daily Ops Sweep',
          flowId: 'ops-lead',
          prompt: `Sweep ${privateTag} queue`,
          enabled: true,
          trigger: { type: 'schedule', cron: '0 6 * * *' },
        });
        expect(autoRes.success).toBe(true);

        // Open Share as a package with Ops Lead + Ops Old Helper
        let unmountWizard = await mountPackageWizard(['ops-lead', 'ops-old-helper']);
        expect(await screen.findByText('What goes in')).toBeInTheDocument();

        // Unfold AI models (1,006 models -> renders search box!) and verify searching over 1,000 items works
        fireEvent.click(await screen.findByRole('button', { name: 'AI models' }));
        const modelSearch = await screen.findByRole('searchbox', { name: 'Search' });
        fireEvent.change(modelSearch, { target: { value: 'Archive Model 1004' } });
        expect(await screen.findByText('Archive Model 1004')).toBeInTheDocument();

        // Advance to Step 2: What stays here
        fireEvent.click(screen.getByRole('button', { name: 'Next' }));
        expect(await screen.findByText('What stays here')).toBeInTheDocument();
        await waitUntil(
          () => screen.queryByText('Loading…') === null && screen.queryByText('Looking for private texts…') === null,
          { waitingFor: 'initial resolve and secret scan to finish' },
        );

        // 1) Uncheck the AI model key so nobody is asked for it
        const aiKeyCheckbox = screen.getByRole('checkbox', { name: /Ask for MODEL_/i });
        expect(aiKeyCheckbox).toBeChecked();
        fireEvent.click(aiKeyCheckbox);
        expect(aiKeyCheckbox).not.toBeChecked();
        expect(screen.getByText('Nobody is asked for this one.')).toBeInTheDocument();

        // 2) Describe the shared value OPS_REGION
        const regionDescField = screen.getByLabelText('OPS_REGION');
        fireEvent.change(regionDescField, { target: { value: 'Operations region code' } });

        // 3) Add a manual private text
        fireEvent.click(screen.getByRole('button', { name: 'Add a private text' }));
        fireEvent.change(screen.getByLabelText('Private text'), { target: { value: privateTag } });
        fireEvent.change(screen.getByLabelText('Name that stands in its place'), { target: { value: 'CUSTOMER_TAG' } });
        fireEvent.click(screen.getByRole('button', { name: 'Add' }));
        expect(await screen.findByText(privateTag)).toBeInTheDocument();

        // 4) Go BACK to Step 1 to also include the Daily Ops Sweep automation, then return NEXT to Step 2!
        fireEvent.click(screen.getByRole('button', { name: 'Back' }));
        expect(await screen.findByText('What goes in')).toBeInTheDocument();
        fireEvent.click(await screen.findByRole('button', { name: 'Automations' }));
        fireEvent.click(await screen.findByLabelText('Daily Ops Sweep'));
        fireEvent.click(screen.getByRole('button', { name: 'Next' }));
        expect(await screen.findByText('What stays here')).toBeInTheDocument();
        await waitUntil(
          () => screen.queryByText('Loading…') === null && screen.queryByText('Looking for private texts…') === null,
          { waitingFor: 'second resolve and secret scan after adding automation to finish' },
        );

        // Everything the person already configured on Step 2 MUST still be there!
        expect(screen.getByRole('checkbox', { name: /Ask for MODEL_/i })).not.toBeChecked();
        expect(screen.getByLabelText('OPS_REGION')).toHaveValue('Operations region code');
        expect(screen.getByText(privateTag)).toBeInTheDocument();

        // Advance to Step 3: Name it and share it
        fireEvent.click(screen.getByRole('button', { name: 'Next' }));
        expect(await screen.findByText('Name it and share it')).toBeInTheDocument();
        fireEvent.change(screen.getByLabelText(/Name/i), { target: { value: 'Ops Lead Suite' } });
        fireEvent.change(screen.getByLabelText(/What it does/i), { target: { value: 'Operations suite with sweep' } });
        fireEvent.change(screen.getByLabelText(/Keywords/i), { target: { value: 'ops, daily' } });

        // Save 1.0.0 as a file
        lastDownloadedBlob = undefined;
        fireEvent.click(screen.getByRole('button', { name: 'Save as a file' }));
        expect(await screen.findByText(/Saved as Ops-Lead-Suite-1\.0\.0\.flujo-package\.json/)).toBeInTheDocument();
        expect(lastDownloadedBlob).toBeDefined();
        const savedV1Json = await lastDownloadedBlob!.text();
        expect(savedV1Json).not.toContain(privateTag);
        expect(savedV1Json).toContain('{{secret.CUSTOMER_TAG}}');
        expect(savedV1Json).not.toContain('MODEL_');
        expect(savedV1Json).toContain('Operations region code');

        // Try publishing while signed out -> prompts to sign in and opens account fold!
        fireEvent.click(screen.getByRole('button', { name: 'Publish in the directory' }));
        expect(await screen.findByText('Sign in below, then publish again.')).toBeInTheDocument();

        // Sign up -> requires email confirmation first
        fireEvent.click(await screen.findByRole('tab', { name: 'Sign up' }));
        fireEvent.change(screen.getByRole('textbox', { name: 'Email' }), { target: { value: 'mina@example.com' } });
        fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'correct-horse-battery' } });
        fireEvent.change(screen.getByRole('textbox', { name: 'Name others see' }), { target: { value: 'mina' } });
        fireEvent.click(screen.getByRole('button', { name: 'Sign up' }));
        expect(await screen.findByText('Check your inbox to confirm your email.')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Resend confirmation email' })).toBeInTheDocument();

        // Confirm account on directory, switch to Use a different account -> Log in
        directory.accounts.get('mina@example.com')!.confirmed = true;
        fireEvent.click(screen.getByRole('button', { name: 'Use a different account' }));
        fireEvent.click(await screen.findByRole('tab', { name: 'Log in' }));
        fireEvent.change(screen.getByRole('textbox', { name: 'Email' }), { target: { value: 'mina@example.com' } });
        fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'correct-horse-battery' } });
        fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
        expect(await screen.findByText('You are signed in to the directory.')).toBeInTheDocument();
        expect(screen.getByText('@mina')).toBeInTheDocument();

        // Expire current access token so publish hits 401 once and silently refreshes via refresh_token!
        directory.accessTokens.clear();
        fireEvent.click(screen.getByRole('button', { name: 'Publish in the directory' }));
        expect(await screen.findByText(/Ops Lead Suite 1\.0\.0 is in the directory now\./)).toBeInTheDocument();
        unmountWizard();

        // Delete Ops Old Helper and rename ops-desk -> ops-desk-live locally, then re-open the 1.0.0 file in PackageWizard!
        const { deletionsService } = require('@/frontend/services/deletions') as typeof import('@/frontend/services/deletions');
        for await (const _ of deletionsService.delete(nextId('del-helper'), [
          { kind: 'agent', id: 'ops-old-helper', name: 'Ops Old Helper' },
        ])) {
          // consume deletion stream
        }
        flowSvc().forgetFlows();
        await mcpSvc().updateServerConfig('ops-desk', { name: 'ops-desk-live' } as Partial<MCPServerConfig>);

        unmountWizard = await mountPackageWizard(['ops-lead']);
        expect(await screen.findByRole('button', { name: 'AI models' })).toBeInTheDocument();
        const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
        const earlierFile = new File([savedV1Json], 'Ops-Lead-Suite-1.0.0.flujo-package.json', {
          type: 'application/json',
        });
        await act(async () => {
          fireEvent.change(fileInput, { target: { files: [earlierFile] } });
        });
        expect(await screen.findByText(/“Ops Lead Suite” 1\.0\.0 is open/)).toBeInTheDocument();
        expect(screen.getByText(/Ops Old Helper/)).toBeInTheDocument();

        // Go to Step 2 -> excluded AI key and custom OPS_REGION description from the 1.0.0 file MUST be preserved!
        fireEvent.click(screen.getByRole('button', { name: 'Next' }));
        expect(await screen.findByText('What stays here')).toBeInTheDocument();
        await waitUntil(
          () => screen.queryByText('Loading…') === null && screen.queryByText('Looking for private texts…') === null,
          { waitingFor: 'resolve and secret scan after opening earlier package file' },
        );
        expect(screen.getByRole('checkbox', { name: /Ask for MODEL_/i })).not.toBeChecked();
        expect(screen.getByLabelText('OPS_REGION')).toHaveValue('Operations region code');

        // Publish 1.1.0
        fireEvent.click(screen.getByRole('button', { name: 'Next' }));
        expect(await screen.findByText('Name it and share it')).toBeInTheDocument();
        expect(screen.getByLabelText(/Name/i)).toHaveValue('Ops Lead Suite');
        fireEvent.change(screen.getByLabelText(/Version/i), { target: { value: '1.1.0' } });
        fireEvent.click(screen.getByRole('button', { name: 'Publish in the directory' }));
        expect(await screen.findByText(/Ops Lead Suite 1\.1\.0 is in the directory now\./)).toBeInTheDocument();
        unmountWizard();

        // Open /flows?new=package&registry_oauth=success -> opens account fold, strips registry_oauth, and lets @mina take own package out of directory!
        const page = await mountAgentsPage('/flows?new=package&registry_oauth=success');
        expect(await screen.findByText('@mina')).toBeInTheDocument();
        expect(window.location.search).not.toContain('registry_oauth');
        expect(await screen.findByText('Ops Lead Suite')).toBeInTheDocument();

        fireEvent.click(await screen.findByRole('button', { name: 'More for Ops Lead Suite' }));
        fireEvent.click(await screen.findByRole('menuitem', { name: 'Take it out of the directory' }));
        expect(await screen.findByText(/Ops Lead Suite disappears from the directory for everyone/)).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        expect(screen.getByText('Ops Lead Suite')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'More for Ops Lead Suite' }));
        fireEvent.click(await screen.findByRole('menuitem', { name: 'Take it out of the directory' }));
        fireEvent.click(screen.getByRole('button', { name: 'Take it out of the directory' }));
        await waitUntil(() => screen.queryByText('Ops Lead Suite') === null, {
          waitingFor: 'Ops Lead Suite to be removed from directory listing',
        });
        page.unmount();
      });
    },
  },
  {
    what: 'drops several package files on AgentsPage one after the other, updates a direct-AI automation file without duplicating it while numbering a different author’s same-name file accurately, and handles newer-FLUJO unknown settings and schema versions',
    run: async () => {
      const authorOneWs = await createWorkspace(nextId('File Author 1'));
      const authorTwoWs = await createWorkspace(nextId('File Author 2'));
      const targetWs = await createWorkspace(nextId('File Drop Target'));
      const baseUrl = await playedBaseUrl();

      let briefingV1Json = '';
      let briefingV2Json = '';
      let appOnlyV1Json = '';
      let appOnlyV2Json = '';
      let teamHelperOneJson = '';
      let teamHelperTwoJson = '';
      let newerFlujoJson = '';

      await withWorkspace(authorOneWs, async () => {
        await modelSvc().addModel({
          id: 'briefing-ai',
          name: 'played',
          displayName: 'Briefing AI',
          provider: 'openai',
          adapter: 'openai',
          baseUrl,
        } as Model);
        await mcpSvc().createServerConfig({
          name: 'briefing-desk',
          transport: 'streamable',
          serverUrl: remoteAppUrl,
          source: { type: 'remote' },
          disabled: false,
          autoApprove: [],
        } as unknown as MCPServerConfig);

        const directAuto = await plannedSvc().create({
          name: 'Evening Briefing',
          flowId: '',
          modelId: 'briefing-ai',
          given: { instructions: 'Briefing instructions v1.', apps: [] },
          prompt: 'Summarize evening v1.',
          enabled: true,
          trigger: { type: 'schedule', cron: '0 19 * * *' },
        });
        expect(directAuto.success).toBe(true);
        const autoId = directAuto.execution!.id;

        const builtBriefing1 = await packageSvc().build(
          { flowIds: [], modelIds: ['briefing-ai'], mcpServerNames: [], plannedExecutionIds: [autoId] },
          { id: 'pkg-evening-briefing', name: 'Evening Briefing Pack', version: '1.0.0' },
        );
        expect(builtBriefing1.ok).toBe(true);
        briefingV1Json = builtBriefing1.json!;

        await plannedSvc().update(autoId, { prompt: 'Summarize evening v2.' });
        const builtBriefing2 = await packageSvc().build(
          { flowIds: [], modelIds: ['briefing-ai'], mcpServerNames: [], plannedExecutionIds: [autoId] },
          { id: 'pkg-evening-briefing', name: 'Evening Briefing Pack', version: '1.1.0' },
        );
        expect(builtBriefing2.ok).toBe(true);
        briefingV2Json = builtBriefing2.json!;

        await flowSvc().addFlow({
          id: 'author-one-helper',
          name: 'Team Helper',
          nodes: [
            mkNode('start', 'start'),
            mkNode('work', 'process', { boundModel: 'briefing-ai', promptTemplate: 'Author one team helper.' }),
          ],
          edges: [{ id: 'e1', source: 'start', target: 'work', data: { edgeType: 'standard' } }],
        } as unknown as Flow);
        const builtHelper1 = await packageSvc().build(
          { flowIds: ['author-one-helper'], modelIds: ['briefing-ai'], mcpServerNames: [], plannedExecutionIds: [] },
          { id: 'pkg-team-1', name: 'Team Helper', version: '1.0.0' },
        );
        expect(builtHelper1.ok).toBe(true);
        teamHelperOneJson = builtHelper1.json!;

        const builtForNewer = await packageSvc().build(
          {
            flowIds: ['author-one-helper'],
            modelIds: ['briefing-ai'],
            mcpServerNames: ['briefing-desk'],
            plannedExecutionIds: [],
          },
          { id: 'pkg-newer-settings', name: 'Future Ready Pack', version: '1.0.0' },
        );
        expect(builtForNewer.ok).toBe(true);
        const parsedNewer = JSON.parse(builtForNewer.json!) as Record<string, unknown>;
        parsedNewer.models = (parsedNewer.models as Array<Record<string, unknown>>).map(m => ({
          ...m,
          telepathy: true,
        }));
        parsedNewer.modelExtras = {
          'briefing-ai': { futureQuantumRouting: 'fast' },
        };
        parsedNewer.mcpServers = (parsedNewer.mcpServers as Array<Record<string, unknown>>).map(s => ({
          ...s,
          futureTransportHint: 'quic',
        }));
        newerFlujoJson = JSON.stringify(parsedNewer);

        const builtAppOnly1 = await packageSvc().build(
          { flowIds: [], modelIds: [], mcpServerNames: ['briefing-desk'], plannedExecutionIds: [] },
          { id: 'pkg-briefing-app', name: 'Briefing App Only', version: '1.0.0' },
        );
        expect(builtAppOnly1.ok).toBe(true);
        appOnlyV1Json = builtAppOnly1.json!;
        const builtAppOnly2 = await packageSvc().build(
          { flowIds: [], modelIds: [], mcpServerNames: ['briefing-desk'], plannedExecutionIds: [] },
          { id: 'pkg-briefing-app', name: 'Briefing App Only', version: '1.1.0' },
        );
        expect(builtAppOnly2.ok).toBe(true);
        appOnlyV2Json = builtAppOnly2.json!;
      });

      await withWorkspace(authorTwoWs, async () => {
        await modelSvc().addModel({
          id: 'other-ai',
          name: 'played',
          displayName: 'Other AI',
          provider: 'openai',
          adapter: 'openai',
          baseUrl,
        } as Model);
        await flowSvc().addFlow({
          id: 'author-two-different-helper',
          name: 'Team Helper',
          nodes: [
            mkNode('start', 'start'),
            mkNode('work', 'process', { boundModel: 'other-ai', promptTemplate: 'Author two completely different helper.' }),
          ],
          edges: [{ id: 'e1', source: 'start', target: 'work', data: { edgeType: 'standard' } }],
        } as unknown as Flow);
        const builtHelper2 = await packageSvc().build(
          { flowIds: ['author-two-different-helper'], modelIds: ['other-ai'], mcpServerNames: [], plannedExecutionIds: [] },
          { id: 'pkg-team-2', name: 'Team Helper', version: '1.0.0' },
        );
        expect(builtHelper2.ok).toBe(true);
        teamHelperTwoJson = builtHelper2.json!;
      });

      const dropFiles = async (files: File[]) => {
        const dropEvent = Object.assign(new Event('drop', { bubbles: true, cancelable: true }), {
          dataTransfer: { types: ['Files'], files },
        });
        await act(async () => {
          window.dispatchEvent(dropEvent);
        });
      };

      await withWorkspace(targetWs, async () => {
        await modelSvc().addModel({
          id: 'receiver-ai',
          name: 'played',
          displayName: 'Receiver Local AI',
          provider: 'openai',
          adapter: 'openai',
          baseUrl,
          ApiKey: 'sk-receiver',
        } as Model);

        const page = await mountAgentsPage('/flows');

        // 1) Drop TWO package files at once onto AgentsPage -> shown one after the other!
        await dropFiles([
          new File([briefingV1Json], 'Evening-Briefing-1.0.0.flujo-package.json', { type: 'application/json' }),
          new File([teamHelperOneJson], 'Team-Helper-1.0.0.flujo-package.json', { type: 'application/json' }),
        ]);

        expect(await screen.findByText('Install Evening Briefing Pack')).toBeInTheDocument();
        fireEvent.click(await screen.findByRole('button', { name: 'Install' }));
        expect(await screen.findByText(/Evening Briefing Pack is installed\./)).toBeInTheDocument();
        fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1)!);

        // Closing the first automatically opens the second dropped file!
        expect(await screen.findByText('Install Team Helper')).toBeInTheDocument();
        fireEvent.click(await screen.findByRole('button', { name: 'Install' }));
        expect(await screen.findByText('Team Helper is installed.')).toBeInTheDocument();
        fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1)!);

        // 2) Drop 1.1.0 of Evening Briefing Pack (direct-AI automation, flows: [], mapped to local AI!)
        //    -> MUST recognize it as an update of Evening Briefing Pack (NOT duplicate as "Evening Briefing Pack 2")!
        await dropFiles([
          new File([briefingV2Json], 'Evening-Briefing-1.1.0.flujo-package.json', { type: 'application/json' }),
        ]);
        expect(await screen.findByText('Update Evening Briefing Pack')).toBeInTheDocument();
        fireEvent.click(await screen.findByRole('button', { name: 'Update' }));
        expect(await screen.findByText(/Evening Briefing Pack is installed\./)).toBeInTheDocument();
        fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1)!);

        const automationsAfterBriefingUpdate = (await listAutomations()).filter(a => a.name === 'Evening Briefing');
        expect(automationsAfterBriefingUpdate).toHaveLength(1);
        expect(automationsAfterBriefingUpdate[0]!.prompt).toBe('Summarize evening v2.');

        // 3) Drop Author 2's different "Team Helper" file -> numbered as "Team Helper 2", and the wizard shows "Team Helper 2"!
        await dropFiles([
          new File([teamHelperTwoJson], 'Team-Helper-other.flujo-package.json', { type: 'application/json' }),
        ]);
        expect(await screen.findByText('Install Team Helper 2')).toBeInTheDocument();
        fireEvent.click(await screen.findByRole('button', { name: 'Install' }));
        expect(await screen.findByText('Team Helper 2 is installed.')).toBeInTheDocument();
        fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1)!);

        // 4) Drop a file from a newer FLUJO with unknown settings on models, modelExtras and mcpServers -> names Briefing AI (2 settings) and briefing-desk (1 setting)!
        await dropFiles([
          new File([newerFlujoJson], 'Future-Ready-1.0.0.flujo-package.json', { type: 'application/json' }),
        ]);
        expect(await screen.findByText('Install Future Ready Pack')).toBeInTheDocument();
        expect(await screen.findByText('Briefing AI: 2 settings')).toBeInTheDocument();
        expect(screen.getByText('briefing-desk: 1 setting')).toBeInTheDocument();
        expect(screen.queryByText(/The package itself:/)).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Install' }));
        expect(await screen.findByText('Future Ready Pack is installed.')).toBeInTheDocument();
        fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1)!);

        // 4b) Install an app-only package file, rename its app locally, then drop 1.1.0 -> updates in place instead of duplicating!
        await mcpSvc().deleteServerConfig('briefing-desk');
        await dropFiles([new File([appOnlyV1Json], 'Briefing-App-1.0.0.flujo-package.json', { type: 'application/json' })]);
        expect(await screen.findByText('Install Briefing App Only')).toBeInTheDocument();
        fireEvent.click(await screen.findByRole('button', { name: 'Install' }));
        expect(await screen.findByText('Briefing App Only is installed.')).toBeInTheDocument();
        fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1)!);
        await mcpSvc().updateServerConfig('briefing-desk', { name: 'briefing-desk-local' } as Partial<MCPServerConfig>);
        await dropFiles([new File([appOnlyV2Json], 'Briefing-App-1.1.0.flujo-package.json', { type: 'application/json' })]);
        expect(await screen.findByText('Update Briefing App Only')).toBeInTheDocument();
        fireEvent.click(await screen.findByRole('button', { name: 'Update' }));
        expect(await screen.findByText('Briefing App Only is installed.')).toBeInTheDocument();
        fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1)!);

        // 5) Drop a file with schemaVersion 2 -> refuses cleanly and tells the person to update FLUJO!
        const schemaV2 = JSON.stringify({ ...(JSON.parse(teamHelperOneJson) as object), schemaVersion: 2 });
        await dropFiles([new File([schemaV2], 'Too-New.flujo-package.json', { type: 'application/json' })]);
        expect(
          await screen.findByText('This package was made with a newer FLUJO. Update FLUJO, then open it again.'),
        ).toBeInTheDocument();

        page.unmount();
      });
    },
  },
  {
    what: 'keeps a shared app and AI working for a second package that brought the same names when the first package is deleted, and removes them once the second package is deleted too',
    run: async () => {
      const alphaAuthorWs = await createWorkspace(nextId('Alpha Author'));
      const betaAuthorWs = await createWorkspace(nextId('Beta Author'));
      const ws = await createWorkspace(nextId('Shared Names FLUJO'));
      const baseUrl = await playedBaseUrl();

      let alphaManifest!: FlujoPackage;
      let betaManifest!: FlujoPackage;

      await withWorkspace(alphaAuthorWs, async () => {
        await modelSvc().addModel({
          id: 'alpha-writer',
          name: 'played',
          displayName: 'Shared Writer',
          provider: 'litellm',
          adapter: 'openai',
          baseUrl,
          ApiKey: 'sk-alpha-author',
        } as Model);
        await mcpSvc().createServerConfig({
          name: 'shared-desk',
          transport: 'streamable',
          serverUrl: remoteAppUrl,
          source: { type: 'remote' },
          headers: { Authorization: 'Bearer alpha-secret-token' },
          disabled: false,
          autoApprove: [],
        } as unknown as MCPServerConfig);
        await flowSvc().addFlow({
          id: 'helper',
          name: 'Desk Helper',
          nodes: [
            mkNode('start', 'start'),
            mkNode('mcp-s', 'mcp', { boundServer: 'shared-desk', enabledTools: 'all' }),
            mkNode('work', 'process', { boundModel: 'alpha-writer', promptTemplate: 'Alpha desk helper answers.' }),
          ],
          edges: [
            { id: 'e1', source: 'start', target: 'work', data: { edgeType: 'standard' } },
            { id: 'e2', source: 'mcp-s', target: 'work', data: { edgeType: 'mcp' } },
          ],
        } as unknown as Flow);
        const autoRes = await plannedSvc().create({
          name: 'Hourly Sweep',
          flowId: 'helper',
          prompt: 'Alpha sweep',
          enabled: true,
          trigger: { type: 'schedule', cron: '0 * * * *' },
        });
        const built = await packageSvc().build(
          {
            flowIds: ['helper'],
            modelIds: ['alpha-writer'],
            mcpServerNames: ['shared-desk'],
            plannedExecutionIds: [autoRes.execution!.id],
          },
          { id: 'pkg-alpha', name: 'Alpha Pack', version: '1.0.0', description: 'First pack bringing shared-desk and Shared Writer' },
        );
        expect(built.ok).toBe(true);
        alphaManifest = JSON.parse(built.json!) as FlujoPackage;
      });

      await withWorkspace(betaAuthorWs, async () => {
        await modelSvc().addModel({
          id: 'beta-writer',
          name: 'played',
          displayName: 'Shared Writer',
          provider: 'litellm',
          adapter: 'openai',
          baseUrl,
          ApiKey: 'sk-beta-author',
        } as Model);
        await mcpSvc().createServerConfig({
          name: 'shared-desk',
          transport: 'streamable',
          serverUrl: remoteAppUrl,
          source: { type: 'remote' },
          headers: { Authorization: 'Bearer beta-secret-token' },
          disabled: false,
          autoApprove: [],
        } as unknown as MCPServerConfig);
        await flowSvc().addFlow({
          id: 'helper',
          name: 'Desk Helper',
          nodes: [
            mkNode('start', 'start'),
            mkNode('mcp-s', 'mcp', { boundServer: 'shared-desk', enabledTools: 'all' }),
            mkNode('work', 'process', { boundModel: 'beta-writer', promptTemplate: 'Beta desk helper answers.' }),
          ],
          edges: [
            { id: 'e1', source: 'start', target: 'work', data: { edgeType: 'standard' } },
            { id: 'e2', source: 'mcp-s', target: 'work', data: { edgeType: 'mcp' } },
          ],
        } as unknown as Flow);
        const autoRes = await plannedSvc().create({
          name: 'Hourly Sweep',
          flowId: 'helper',
          prompt: 'Beta sweep',
          enabled: true,
          trigger: { type: 'schedule', cron: '30 * * * *' },
        });
        const built = await packageSvc().build(
          {
            flowIds: ['helper'],
            modelIds: ['beta-writer'],
            mcpServerNames: ['shared-desk'],
            plannedExecutionIds: [autoRes.execution!.id],
          },
          { id: 'pkg-beta', name: 'Beta Pack', version: '1.0.0', description: 'Second pack bringing shared-desk and Shared Writer' },
        );
        expect(built.ok).toBe(true);
        betaManifest = JSON.parse(built.json!) as FlujoPackage;
      });

      directory.seedPackage('team-a', alphaManifest);
      directory.seedPackage('team-b', betaManifest);

      await withWorkspace(ws, async () => {
        expect((await registrySvc().saveSettings(directory.url)).success).toBe(true);
        const page = await mountAgentsPage('/flows?new=package');

        // 1) Install Alpha Pack from the directory (workspace has no pre-existing AI, so Shared Writer is created!)
        fireEvent.click(await screen.findByText('Alpha Pack'));
        expect(await screen.findByText('Install Alpha Pack')).toBeInTheDocument();
        const installAlphaBtn = await screen.findByRole('button', { name: 'Install' });
        for (const input of Array.from(document.querySelectorAll('input[type="password"]')) as HTMLInputElement[]) {
          fireEvent.change(input, { target: { value: 'Bearer live-shared-secret' } });
        }
        fireEvent.click(installAlphaBtn);
        expect(await screen.findByText(/Alpha Pack is installed\./)).toBeInTheDocument();
        fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1)!);

        // 2) Install Beta Pack from the directory (adopts shared-desk and Shared Writer, creates Beta Pack's Desk Helper and Hourly Sweep!)
        fireEvent.click(await screen.findByText('Beta Pack'));
        expect(await screen.findByText('Install Beta Pack')).toBeInTheDocument();
        fireEvent.click(await screen.findByRole('button', { name: 'Install' }));
        expect(await screen.findByText(/Beta Pack is installed\./)).toBeInTheDocument();
        fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1)!);

        expect((await flowSvc().readFlows()).filter(f => f.name === 'Desk Helper')).toHaveLength(2);
        expect((await listAutomations()).filter(a => a.name === 'Hourly Sweep')).toHaveLength(2);

        // 3) Delete Alpha Pack from InstalledPackages -> Beta Pack's shared-desk and Shared Writer MUST stay so Beta Pack keeps working!
        fireEvent.click(await screen.findByRole('button', { name: 'More for Alpha Pack' }));
        fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
        await waitUntil(() => screen.queryByRole('button', { name: 'More for Alpha Pack' }) === null, {
          waitingFor: 'Alpha Pack to leave Already installed',
        });

        const remainingFlows = await flowSvc().readFlows();
        const betaFlow = remainingFlows.find(f => f.name === 'Desk Helper')!;
        expect(betaFlow).toBeDefined();
        expect((await modelSvc().loadModels()).some(m => m.displayName === 'Shared Writer')).toBe(true);
        const configsAfterAlphaRemoved = await mcpSvc().loadServerConfigs();
        expect((configsAfterAlphaRemoved as MCPServerConfig[]).some(c => c.name === 'shared-desk')).toBe(true);

        // Prove Beta Pack's Desk Helper still runs in a real chat calling shared-desk with Shared Writer!
        const { encodeToolName } = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
          'backend/execution/flow/handlers/toolNamespace',
        );
        const weatherTool = encodeToolName('shared-desk', 'check_weather');
        const betaChatId = nextId('beta-still-works');
        flujo.ai.thinks = true;
        await flujo.api().sendMessage(betaChatId, {
          clientId: 'b1',
          text: 'Beta check Berlin',
          when: 'now',
          setup: { answerer: { kind: 'agent', id: betaFlow.id, name: betaFlow.name }, apps: [], level: 'never' },
        });
        await waitUntil(() => flujo.ai.isThinkingAbout('Beta check Berlin'), {
          waitingFor: 'Beta Desk Helper to run with Shared Writer after Alpha Pack removal',
        });
        expect(lastAiHeard()).toContain('Beta desk helper answers.');
        await flujo.ai.goOn('Beta check Berlin', [{ name: weatherTool, args: { city: 'Berlin' } }]);
        await flujo.ai.goOn('Beta check Berlin', 'Berlin weather ready.');
        await flujo.rest();
        expect(remoteAppCalls).toHaveLength(1);
        expect(remoteAppCalls[0]?.args).toEqual({ city: 'Berlin' });

        // 4) Now delete Beta Pack too -> since no installed package needs shared-desk or Shared Writer anymore, both are removed cleanly!
        fireEvent.click(await screen.findByRole('button', { name: 'More for Beta Pack' }));
        fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
        expect(await screen.findByText('Nothing from the directory is installed yet.')).toBeInTheDocument();

        expect((await flowSvc().readFlows()).some(f => f.name === 'Desk Helper')).toBe(false);
        expect((await modelSvc().loadModels()).some(m => m.displayName === 'Shared Writer')).toBe(false);
        expect(((await mcpSvc().loadServerConfigs()) as MCPServerConfig[]).some(c => c.name === 'shared-desk')).toBe(false);

        page.unmount();
      });
    },
  },
  {
    what: 'deletes a package while its agent is working in a chat without breaking the run, installs a newer version meanwhile, and restores the deleted package from Recently deleted after a restart with its own helper, app and automation wired together',
    run: async () => {
      const authorWs = await createWorkspace(nextId('Live Suite Author'));
      const ws = await createWorkspace(nextId('Live Restore FLUJO'));
      const baseUrl = await playedBaseUrl();

      let suiteV1!: FlujoPackage;
      let suiteV2!: FlujoPackage;

      await withWorkspace(authorWs, async () => {
        await modelSvc().addModel({
          id: 'live-ai',
          name: 'played',
          displayName: 'Live Writer',
          provider: 'litellm',
          adapter: 'openai',
          baseUrl,
          ApiKey: 'sk-live-author',
        } as Model);
        await mcpSvc().createServerConfig({
          name: 'live-desk',
          transport: 'streamable',
          serverUrl: remoteAppUrl,
          source: { type: 'remote' },
          headers: { Authorization: 'Bearer live-author-secret' },
          disabled: false,
          autoApprove: [],
        } as unknown as MCPServerConfig);
        await flowSvc().addFlow({
          id: 'specialist',
          name: 'Live Specialist',
          nodes: [
            mkNode('start', 'start'),
            mkNode('work', 'process', { boundModel: 'live-ai', promptTemplate: 'Specialist V1.' }),
          ],
          edges: [{ id: 'e1', source: 'start', target: 'work', data: { edgeType: 'standard' } }],
        } as unknown as Flow);
        await flowSvc().addFlow({
          id: 'triage',
          name: 'Live Triage',
          nodes: [
            mkNode('start', 'start'),
            mkNode('work', 'process', { boundModel: 'live-ai', promptTemplate: 'Triage V1.' }),
            mkNode('sub-spec', 'subflow', { name: 'Specialist', subflowId: 'specialist' }),
          ],
          edges: [
            { id: 'e1', source: 'start', target: 'work', data: { edgeType: 'standard' } },
            { id: 'e2', source: 'work', target: 'sub-spec', data: { edgeType: 'standard' } },
          ],
        } as unknown as Flow);
        await flowSvc().addFlow({
          id: 'lead',
          name: 'Live Lead',
          nodes: [
            mkNode('start', 'start'),
            mkNode('mcp-l', 'mcp', { boundServer: 'live-desk', enabledTools: 'all' }),
            mkNode('work', 'process', { boundModel: 'live-ai', promptTemplate: 'Lead V1.' }),
            mkNode('sub', 'subflow', { name: 'Triage', subflowId: 'triage' }),
          ],
          edges: [
            { id: 'e1', source: 'start', target: 'work', data: { edgeType: 'standard' } },
            { id: 'e2', source: 'mcp-l', target: 'work', data: { edgeType: 'mcp' } },
            { id: 'e3', source: 'work', target: 'sub', data: { edgeType: 'standard' } },
          ],
        } as unknown as Flow);
        const autoRes = await plannedSvc().create({
          name: 'Live Hourly',
          flowId: 'lead',
          prompt: 'Hourly V1',
          enabled: true,
          trigger: { type: 'schedule', cron: '0 * * * *' },
        });
        const followupRes = await plannedSvc().create({
          name: 'Live Followup',
          flowId: 'triage',
          prompt: 'Followup V1',
          enabled: true,
          trigger: {
            type: 'flow-event',
            source: { executionId: autoRes.execution!.id },
            on: ['completed'],
          },
        });
        const sel = {
          flowIds: ['lead'],
          modelIds: ['live-ai'],
          mcpServerNames: ['live-desk'],
          plannedExecutionIds: [autoRes.execution!.id, followupRes.execution!.id],
        };
        const built1 = await packageSvc().build(sel, { id: 'pkg-live-suite', name: 'Live Suite', version: '1.0.0' });
        expect(built1.ok).toBe(true);
        suiteV1 = JSON.parse(built1.json!) as FlujoPackage;

        const specOld = (await flowSvc().getFlow('specialist'))!;
        await flowSvc().saveChanges(specOld, {
          ...specOld,
          nodes: [
            mkNode('start', 'start'),
            mkNode('work', 'process', { boundModel: 'live-ai', promptTemplate: 'Specialist V2.' }),
          ],
        } as unknown as Flow);
        const triageOld = (await flowSvc().getFlow('triage'))!;
        await flowSvc().saveChanges(triageOld, {
          ...triageOld,
          nodes: [
            mkNode('start', 'start'),
            mkNode('work', 'process', { boundModel: 'live-ai', promptTemplate: 'Triage V2.' }),
            mkNode('sub-spec', 'subflow', { name: 'Specialist', subflowId: 'specialist' }),
          ],
        } as unknown as Flow);
        const leadOld = (await flowSvc().getFlow('lead'))!;
        await flowSvc().saveChanges(leadOld, {
          ...leadOld,
          nodes: [
            mkNode('start', 'start'),
            mkNode('mcp-l', 'mcp', { boundServer: 'live-desk', enabledTools: 'all' }),
            mkNode('work', 'process', { boundModel: 'live-ai', promptTemplate: 'Lead V2.' }),
            mkNode('sub', 'subflow', { name: 'Triage', subflowId: 'triage' }),
          ],
        } as unknown as Flow);
        await plannedSvc().update(autoRes.execution!.id, { prompt: 'Hourly V2' });
        await plannedSvc().update(followupRes.execution!.id, { prompt: 'Followup V2' });
        const built2 = await packageSvc().build(sel, { id: 'pkg-live-suite', name: 'Live Suite', version: '2.0.0' });
        expect(built2.ok).toBe(true);
        suiteV2 = JSON.parse(built2.json!) as FlujoPackage;
      });

      directory.seedPackage('ops', suiteV1);

      await withWorkspace(ws, async () => {
        expect((await registrySvc().saveSettings(directory.url)).success).toBe(true);
        let page = await mountAgentsPage('/flows?new=package');

        // 1) Install Live Suite 1.0.0 with a live key
        fireEvent.click(await screen.findByText('Live Suite'));
        const installV1Btn = await screen.findByRole('button', { name: 'Install' });
        for (const input of Array.from(document.querySelectorAll('input[type="password"]')) as HTMLInputElement[]) {
          fireEvent.change(input, { target: { value: 'Bearer key-from-first-install' } });
        }
        fireEvent.click(installV1Btn);
        expect(await screen.findByText(/Live Suite is installed\./)).toBeInTheDocument();
        fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1)!);

        // Customize both Live Lead and Live Triage locally before deleting
        const flowsV1 = await flowSvc().readFlows();
        const leadV1 = flowsV1.find(f => f.name === 'Live Lead')!;
        const triageV1 = flowsV1.find(f => f.name === 'Live Triage')!;
        await flowSvc().saveChanges(triageV1, {
          ...triageV1,
          nodes: triageV1.nodes.map(n =>
            n.id === 'work' ? { ...n, data: { ...n.data, properties: { ...n.data.properties, promptTemplate: 'My Custom Triage V1.' } } } : n,
          ),
        });
        await flowSvc().saveChanges(leadV1, {
          ...leadV1,
          nodes: leadV1.nodes.map(n =>
            n.id === 'work' ? { ...n, data: { ...n.data, properties: { ...n.data.properties, promptTemplate: 'My Custom Lead V1.' } } } : n,
          ),
        });

        // 2) Start an active chat with Live Lead and keep the AI thinking while deleting the package!
        const runningChatId = nextId('running-while-deleted');
        flujo.ai.thinks = true;
        await flujo.api().sendMessage(runningChatId, {
          clientId: 'run1',
          text: 'Urgent live ticket while deleting',
          when: 'now',
          setup: { answerer: { kind: 'agent', id: leadV1.id, name: leadV1.name }, apps: [], level: 'never' },
        });
        await waitUntil(() => flujo.ai.isThinkingAbout('Urgent live ticket while deleting'), {
          waitingFor: 'Live Lead to start running before package uninstall',
        });

        // Delete Live Suite from InstalledPackages while the chat is actively running!
        fireEvent.click(await screen.findByRole('button', { name: 'More for Live Suite' }));
        fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
        expect(await screen.findByText('Nothing from the directory is installed yet.')).toBeInTheDocument();

        // The running chat finishes cleanly with the copy it started with!
        await flujo.ai.goOn('Urgent live ticket while deleting', 'Finished while package was removed.');
        await flujo.rest();
        const snap = await flujo.api().openChat(runningChatId, { limit: 50 });
        expect(
          snap.messages.some(m => m.role === 'assistant' && JSON.stringify(m.content).includes('Finished while package was removed.')),
        ).toBe(true);

        // 3) Meanwhile, 2.0.0 is published and installed WITHOUT entering a key!
        directory.seedPackage('ops', suiteV2);
        page = await page.reload('/flows?new=package');
        fireEvent.click(await screen.findByText('Live Suite'));
        const installV2Btn = await screen.findByRole('button', { name: 'Install' });
        for (const input of Array.from(document.querySelectorAll('input[type="password"]')) as HTMLInputElement[]) {
          if (input.labels?.[0]?.textContent?.includes('Live Writer')) {
            fireEvent.change(input, { target: { value: 'sk-v2-model-key' } });
          }
        }
        fireEvent.click(installV2Btn);
        expect(await screen.findByText(/Live Suite is installed\./)).toBeInTheDocument();
        fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1)!);
        page.unmount();

        // 4) Restart FLUJO, open Recently deleted on /flows?new=package, and click Restore on the deleted 1.0.0 Live Suite!
        await restartFlujo();
      });

      await withWorkspace(ws, async () => {
        const page = await mountAgentsPage('/flows?new=package');
        fireEvent.click(await screen.findByRole('button', { name: 'Recently deleted' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Restore' }));
        await waitUntil(async () => (await flowSvc().readFlows()).filter(f => f.name === 'Live Lead').length === 2, {
          waitingFor: 'restored Live Lead to appear beside newly installed Live Lead',
        });
        await waitUntil(async () => {
          const prompts = (await listAutomations()).map(a => a.prompt);
          return prompts.includes('Hourly V1') && prompts.includes('Followup V1');
        }, { waitingFor: 'both restored automations to follow their agents' });

        const allFlows = await flowSvc().readFlows();
        const restoredLead = allFlows.find(f => JSON.stringify(f.nodes).includes('My Custom Lead V1.'))!;
        const restoredTriage = allFlows.find(f => JSON.stringify(f.nodes).includes('My Custom Triage V1.'))!;
        expect(restoredLead).toBeDefined();
        expect(restoredTriage).toBeDefined();

        // Restored automations Hourly V1 and Followup V1 point to restoredLead, restoredTriage and each other!
        const allAutos = await listAutomations();
        const restoredAuto = allAutos.find(a => a.prompt === 'Hourly V1')!;
        const restoredFollowup = allAutos.find(a => a.prompt === 'Followup V1')!;
        expect(restoredAuto).toBeDefined();
        expect(restoredAuto.flowId).toBe(restoredLead.id);
        expect(restoredFollowup).toBeDefined();
        expect(restoredFollowup.flowId).toBe(restoredTriage.id);
        expect(restoredFollowup.trigger.type === 'flow-event' && restoredFollowup.trigger.source.executionId).toBe(
          restoredAuto.id,
        );

        // Run a real chat on restoredLead -> must use restored app (with Bearer key-from-first-install) AND restoredTriage!
        const restoredServerName =
          (restoredLead.nodes.find(n => n.type === 'mcp')?.data?.properties?.boundServer as string) ?? 'live-desk';
        const { encodeToolName } = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
          'backend/execution/flow/handlers/toolNamespace',
        );
        const deskTool = encodeToolName(restoredServerName, 'check_weather');

        const restoredChatId = nextId('restored-beside-new');
        flujo.ai.thinks = true;
        await flujo.api().sendMessage(restoredChatId, {
          clientId: 'res1',
          text: 'Check ticket on restored v1',
          when: 'now',
          setup: { answerer: { kind: 'agent', id: restoredLead.id, name: restoredLead.name }, apps: [], level: 'never' },
        });
        await waitUntil(() => flujo.ai.isThinkingAbout('Check ticket on restored v1'), {
          waitingFor: 'restored Live Lead to ask AI',
        });
        expect(lastAiHeard()).toContain('My Custom Lead V1.');
        await flujo.ai.goOn('Check ticket on restored v1', [{ name: deskTool, args: { city: 'Zurich' } }]);
        await flujo.ai.goOn('Check ticket on restored v1', [{ name: 'handoff_to_sub', args: {} }]);
        await waitUntil(() => flujo.ai.isThinkingAbout('My Custom Triage V1.'), {
          waitingFor: 'restored Live Lead to hand off to restored Live Triage (not V2 Triage)',
        });
        await flujo.ai.goOn('My Custom Triage V1.', [{ name: 'handoff_to_sub-spec', args: {} }]);
        await waitUntil(() => flujo.ai.isThinkingAbout('Specialist V1.'), {
          waitingFor: 'restored Live Triage to hand off to restored Live Specialist (not V2 Specialist)',
        });
        flujo.ai.finishAll();
        await flujo.rest();

        expect(remoteAppCalls).toEqual([
          expect.objectContaining({
            auth: 'Bearer key-from-first-install',
            args: { city: 'Zurich' },
          }),
        ]);

        page.unmount();
      });
    },
  },
  {
    what: 'hides model-only secrets and dotted shared values when mapped to a local AI, names users of dotted shared values, refuses a directory package that changed after preview until retried, and recovers once missing app keys and shared values are added later',
    run: async () => {
      const authorWs = await createWorkspace(nextId('Delayed Values Author'));
      const buyerWs = await createWorkspace(nextId('Delayed Values Buyer'));
      const baseUrl = await playedBaseUrl();

      let supportManifest!: FlujoPackage;

      await withWorkspace(authorWs, async () => {
        const { buildManualProposal } =
          require('@/shared/types/package/secretProposal') as typeof import('@/shared/types/package/secretProposal');
        const { changeSharedValues } =
          require('@/frontend/services/sharedValues') as typeof import('@/frontend/services/sharedValues');
        await changeSharedValues({
          action: 'setAll',
          variables: {
            'desk.region': { value: 'us.east', metadata: { isSecret: false } },
            'writer.tone': { value: 'concise', metadata: { isSecret: false } },
          },
        });

        await modelSvc().addModel({
          id: 'company-writer',
          name: 'played',
          displayName: 'Company Writer',
          provider: 'litellm',
          adapter: 'openai',
          baseUrl,
          ApiKey: 'sk-company-writer',
          promptTemplate: 'Write for tenant secret-tenant-4455 in tone ${global:writer.tone}.',
        } as Model);

        await mcpSvc().createServerConfig({
          name: 'ticket-desk',
          transport: 'streamable',
          serverUrl: `${remoteAppUrl}?requireAuth=1`,
          source: { type: 'remote' },
          headers: {
            Authorization: 'Bearer author-ticket-token',
            'X-Region': 'region-${global:desk.region}',
          },
          disabled: false,
          autoApprove: [],
        } as unknown as MCPServerConfig);

        await flowSvc().addFlow({
          id: 'ticket-responder',
          name: 'Ticket Responder',
          nodes: [
            mkNode('start', 'start'),
            mkNode('mcp-t', 'mcp', { boundServer: 'ticket-desk', enabledTools: 'all' }),
            mkNode('mcp-missing', 'mcp', { boundServer: 'crm-not-here', enabledTools: 'all' }),
            mkNode('work', 'process', {
              boundModel: 'company-writer',
              promptTemplate: 'Answer ticket for ${global:desk.region}.',
            }),
          ],
          edges: [
            { id: 'e1', source: 'start', target: 'work', data: { edgeType: 'standard' } },
            { id: 'e2', source: 'mcp-t', target: 'work', data: { edgeType: 'mcp' } },
            { id: 'e3', source: 'mcp-missing', target: 'work', data: { edgeType: 'mcp' } },
          ],
        } as unknown as Flow);

        const tenantSecret = buildManualProposal({
          excerpt: 'secret-tenant-4455',
          secretName: 'WRITER_TENANT_CODE',
          kind: 'other',
        })!;

        const built = await packageSvc().build(
          {
            flowIds: ['ticket-responder'],
            modelIds: ['company-writer'],
            mcpServerNames: ['ticket-desk'],
            plannedExecutionIds: [],
          },
          {
            id: 'pkg-desk-support',
            name: 'Desk Support Pack',
            version: '1.0.0',
            description: 'Ticket responder with dotted shared values',
          },
          [tenantSecret],
        );
        expect(built.ok).toBe(true);
        supportManifest = JSON.parse(built.json!) as FlujoPackage;
      });

      directory.seedPackage('support', supportManifest);

      await withWorkspace(buyerWs, async () => {
        const { changeSharedValues } =
          require('@/frontend/services/sharedValues') as typeof import('@/frontend/services/sharedValues');
        await modelSvc().addModel({
          id: 'buyer-ai',
          name: 'played',
          displayName: 'Buyer Local AI',
          provider: 'openai',
          adapter: 'openai',
          baseUrl,
          ApiKey: 'sk-buyer',
        } as Model);

        expect((await registrySvc().saveSettings(directory.url)).success).toBe(true);
        const page = await mountAgentsPage('/flows?new=package');

        fireEvent.click(await screen.findByText('Desk Support Pack'));
        expect(await screen.findByRole('button', { name: 'Install' })).toBeInTheDocument();

        // 1) Missing external app crm-not-here is named in an info banner!
        expect(screen.getByText(/crm-not-here/)).toBeInTheDocument();

        // 2) Because Company Writer is mapped to Buyer Local AI by default, model-only WRITER_TENANT_CODE & writer.tone MUST be hidden!
        expect(screen.queryByLabelText(/WRITER_TENANT_CODE/)).not.toBeInTheDocument();
        expect(screen.queryByLabelText('writer.tone')).not.toBeInTheDocument();

        // 3) Dotted shared value desk.region IS needed and names BOTH Ticket Responder and ticket-desk!
        expect(screen.getByLabelText('desk.region')).toBeInTheDocument();
        expect(screen.getByText(/For Ticket Responder\./)).toBeInTheDocument();
        expect(screen.getAllByText(/for the app ticket-desk\./)).toHaveLength(2);

        // 4) While preview is open, publisher modifies 1.0.0 in the directory -> Install refuses due to reviewDigest mismatch!
        directory.seedPackage('support', {
          ...supportManifest,
          description: 'Updated description after preview',
        });
        fireEvent.click(screen.getByRole('button', { name: 'Install' }));
        expect(await screen.findByText(/The installation did not work\./)).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Details' }));
        expect(await screen.findByText(/This package changed after you reviewed it/i)).toBeInTheDocument();
        expect(await flowSvc().readFlows()).toEqual([]);

        // Clicking Try again reloads the fresh preview, and installing with empty key + empty desk.region installs fail-soft!
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(await screen.findByText('Updated description after preview')).toBeInTheDocument();
        fireEvent.click(await screen.findByRole('button', { name: 'Install' }));
        expect(await screen.findByText(/Desk Support Pack is installed\. Some of it still needs you:/)).toBeInTheDocument();
        expect(screen.getByText(/ticket-desk · needs a key/)).toBeInTheDocument();
        expect(screen.getByText(/desk\.region/)).toBeInTheDocument();
        expect(screen.queryByText(/writer\.tone/)).not.toBeInTheDocument();

        // Close wizard -> AppsOfPackage under Already installed shows ticket-desk needing its key!
        fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1)!);
        const openAppsList = await screen.findByRole('list', { name: 'Apps that do not work yet' });
        expect(within(openAppsList).getByText('ticket-desk')).toBeInTheDocument();

        // 5) Enter the missing shared value and the app's Authorization key later -> app works in chat and leaves "Apps that do not work yet"!
        await changeSharedValues({
          action: 'setAll',
          variables: { 'desk.region': { value: 'emea.1', metadata: { isSecret: false } } },
        });
        await mcpSvc().updateServerConfig('ticket-desk', {
          requiredValues: [],
          headers: {
            Authorization: { value: 'Bearer added-later-token', metadata: { isSecret: true } },
            'X-Region': 'region-${global:desk.region}',
          },
        } as unknown as Partial<MCPServerConfig>);

        const responder = (await flowSvc().readFlows()).find(f => f.name === 'Ticket Responder')!;
        expect(responder).toBeDefined();
        const { encodeToolName } = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
          'backend/execution/flow/handlers/toolNamespace',
        );
        const deskTool = encodeToolName('ticket-desk', 'check_weather');
        const chatId = nextId('delayed-key-chat');
        flujo.ai.thinks = true;
        await flujo.api().sendMessage(chatId, {
          clientId: 'd1',
          text: 'Check EMEA desk',
          when: 'now',
          setup: { answerer: { kind: 'agent', id: responder.id, name: responder.name }, apps: [], level: 'never' },
        });
        await waitUntil(() => flujo.ai.isThinkingAbout('Check EMEA desk'), {
          waitingFor: 'Ticket Responder to ask AI after key and shared value arrive',
        });
        expect(lastAiHeard()).toContain('emea.1');
        await flujo.ai.goOn('Check EMEA desk', [{ name: deskTool, args: { city: 'Vienna' } }]);
        await flujo.ai.goOn('Check EMEA desk', 'Vienna desk checked.');
        await flujo.rest();

        expect(remoteAppCalls).toEqual([
          {
            auth: 'Bearer added-later-token',
            region: 'region-emea.1',
            args: { city: 'Vienna' },
          },
        ]);

        page.unmount();
        await restartFlujo();
      });

      await withWorkspace(buyerWs, async () => {
        const page = await mountAgentsPage('/flows?new=package');
        expect(await screen.findByText('Desk Support Pack')).toBeInTheDocument();
        expect(screen.queryByRole('list', { name: 'Apps that do not work yet' })).not.toBeInTheDocument();
        page.unmount();
      });
    },
  },
  {
    what: 'updates from the directory on the page while keeping saved keys and local agent edits, switches settings in Yours stays with Take the package’s and Undo, turns off dropped automations, and goes back to 1.0.0 from an earlier file while still seeing Update to 1.1.0',
    run: async () => {
      const authorWs = await createWorkspace(nextId('Guide Author'));
      const ws = await createWorkspace(nextId('Guide Updater'));
      const baseUrl = await playedBaseUrl();

      let guideV1Json = '';
      let guideV1!: FlujoPackage;
      let guideV2!: FlujoPackage;

      await withWorkspace(authorWs, async () => {
        await modelSvc().addModel({
          id: 'guide-ai',
          name: 'played',
          displayName: 'Guide Writer',
          provider: 'litellm',
          adapter: 'openai',
          baseUrl,
          temperature: '0.2',
          ApiKey: 'sk-guide-author',
        } as Model);
        await mcpSvc().createServerConfig({
          name: 'guide-desk',
          transport: 'streamable',
          serverUrl: `${remoteAppUrl}?v=1`,
          source: { type: 'remote' },
          headers: { Authorization: 'Bearer guide-author-secret' },
          disabled: false,
          autoApprove: [],
        } as unknown as MCPServerConfig);
        await flowSvc().addFlow({
          id: 'guide-flow',
          name: 'Field Guide',
          nodes: [
            mkNode('start', 'start'),
            mkNode('read', 'process', { boundModel: 'guide-ai', promptTemplate: 'Read field notes in English.' }),
            mkNode('sort', 'process', { boundModel: 'guide-ai', promptTemplate: 'Sort notes by priority.' }),
          ],
          edges: [
            { id: 'e1', source: 'start', target: 'read', data: { edgeType: 'standard' } },
            { id: 'e2', source: 'read', target: 'sort', data: { edgeType: 'standard' } },
          ],
        } as unknown as Flow);
        const keepAuto = await plannedSvc().create({
          name: 'Morning Field Summary',
          flowId: 'guide-flow',
          prompt: 'Morning summary v1',
          enabled: true,
          trigger: { type: 'schedule', cron: '0 8 * * *' },
        });
        const dropAuto = await plannedSvc().create({
          name: 'Legacy Noon Ping',
          flowId: 'guide-flow',
          prompt: 'Noon ping v1',
          enabled: true,
          trigger: { type: 'schedule', cron: '0 12 * * *' },
        });

        const built1 = await packageSvc().build(
          {
            flowIds: ['guide-flow'],
            modelIds: ['guide-ai'],
            mcpServerNames: ['guide-desk'],
            plannedExecutionIds: [keepAuto.execution!.id, dropAuto.execution!.id],
          },
          { id: 'pkg-field-guide', name: 'Field Guide Pack', version: '1.0.0' },
        );
        expect(built1.ok).toBe(true);
        guideV1Json = built1.json!;
        guideV1 = JSON.parse(guideV1Json) as FlujoPackage;

        // Author prepares 1.1.0: changes both 'read' and 'sort', bumps temperature to 0.5, updates app URL, and drops Legacy Noon Ping!
        await modelSvc().changeModel('guide-ai', { temperature: '0.5' });
        await mcpSvc().updateServerConfig('guide-desk', { serverUrl: `${remoteAppUrl}?v=2` } as Partial<MCPServerConfig>);
        const oldFlow = (await flowSvc().getFlow('guide-flow'))!;
        await flowSvc().saveChanges(oldFlow, {
          ...oldFlow,
          nodes: [
            mkNode('start', 'start'),
            mkNode('read', 'process', { boundModel: 'guide-ai', promptTemplate: 'Read field notes in French.' }),
            mkNode('sort', 'process', { boundModel: 'guide-ai', promptTemplate: 'Sort notes by timestamp v2.' }),
          ],
        } as unknown as Flow);
        const built2 = await packageSvc().build(
          {
            flowIds: ['guide-flow'],
            modelIds: ['guide-ai'],
            mcpServerNames: ['guide-desk'],
            plannedExecutionIds: [keepAuto.execution!.id],
          },
          { id: 'pkg-field-guide', name: 'Field Guide Pack', version: '1.1.0' },
        );
        expect(built2.ok).toBe(true);
        guideV2 = JSON.parse(built2.json!) as FlujoPackage;
      });

      directory.seedPackage('guides', guideV1);

      await withWorkspace(ws, async () => {
        expect((await registrySvc().saveSettings(directory.url)).success).toBe(true);
        let page = await mountAgentsPage('/flows?new=package');

        // 1) Install 1.0.0 from the directory (creating Guide Writer model and guide-desk app)
        fireEvent.click(await screen.findByText('Field Guide Pack'));
        const installBtn = await screen.findByRole('button', { name: 'Install' });
        for (const input of Array.from(document.querySelectorAll('input[type="password"]')) as HTMLInputElement[]) {
          fireEvent.change(input, { target: { value: 'Bearer saved-guide-key' } });
        }
        fireEvent.click(installBtn);
        expect(await screen.findByText(/Field Guide Pack is installed\./)).toBeInTheDocument();
        fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1)!);

        // Person edits 'read' step on Field Guide, changes Guide Writer temperature to 0.9, and switches Legacy Noon Ping ON!
        const guideFlow = (await flowSvc().readFlows()).find(f => f.name === 'Field Guide')!;
        await flowSvc().saveChanges(guideFlow, {
          ...guideFlow,
          nodes: guideFlow.nodes.map(n =>
            n.id === 'read'
              ? { ...n, data: { ...n.data, properties: { ...n.data.properties, promptTemplate: 'Read field notes in Spanish.' } } }
              : n,
          ),
        });
        const guideModel = (await modelSvc().loadModels()).find(m => m.displayName === 'Guide Writer')!;
        await modelSvc().changeModel(guideModel.id, { temperature: '0.9' });
        const noonAuto = (await listAutomations()).find(a => a.name === 'Legacy Noon Ping')!;
        await plannedSvc().update(noonAuto.id, { enabled: true });

        // 2) Directory publishes 1.1.0 -> reload /flows?new=package and click "Update to 1.1.0"!
        directory.seedPackage('guides', guideV2);
        page = await page.reload('/flows?new=package');
        fireEvent.click(await screen.findByRole('button', { name: 'Update to 1.1.0' }));
        expect(await screen.findByText('Update Field Guide Pack')).toBeInTheDocument();
        expect((await screen.findAllByText(/Already saved\. Leave it empty to keep it\./)).length).toBeGreaterThanOrEqual(1);

        fireEvent.click(await screen.findByRole('button', { name: 'Update' }));
        expect(await screen.findByText(/Field Guide Pack is installed\./)).toBeInTheDocument();

        // Dropped automation was switched off!
        expect(screen.getByText(/The new version no longer has this automation, so it was switched off\./)).toBeInTheDocument();
        expect((await listAutomations()).find(a => a.id === noonAuto.id)?.enabled).toBe(false);

        // Agent conflict shown with Versions link; user's 'read' stayed Spanish while 'sort' took 1.1.0's timestamp v2!
        expect(screen.getByRole('link', { name: /Versions: Field Guide/i })).toBeInTheDocument();
        const flowAfterUpdate = (await flowSvc().getFlow(guideFlow.id))!;
        expect(JSON.stringify(flowAfterUpdate.nodes)).toContain('Read field notes in Spanish.');
        expect(JSON.stringify(flowAfterUpdate.nodes)).toContain('Sort notes by timestamp v2.');

        // Yours stays (KeptChanges) lets the person click "Take the package’s" and then "Undo" right on the result sheet!
        expect(screen.getByText('Yours stays')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: /Take the package’s/i }));
        await waitUntil(
          async () => (await modelSvc().loadModels()).find(m => m.id === guideModel.id)?.temperature === '0.5',
          { waitingFor: 'Take the package’s button to apply package temperature 0.5' },
        );
        fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
        await waitUntil(
          async () => (await modelSvc().loadModels()).find(m => m.id === guideModel.id)?.temperature === '0.9',
          { waitingFor: 'Undo button to restore local temperature 0.9' },
        );
        fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1)!);

        // 3) Person goes back to version 1.0.0 by dropping their saved 1.0.0 package file onto Agents page!
        page = await page.reload('/flows');
        const dropEvent = Object.assign(new Event('drop', { bubbles: true, cancelable: true }), {
          dataTransfer: {
            types: ['Files'],
            files: [new File([guideV1Json], 'Field-Guide-1.0.0.flujo-package.json', { type: 'application/json' })],
          },
        });
        await act(async () => {
          window.dispatchEvent(dropEvent);
        });
        expect(await screen.findByText('Update Field Guide Pack')).toBeInTheDocument();
        fireEvent.click(await screen.findByRole('button', { name: 'Update' }));
        expect(await screen.findByText(/Field Guide Pack is installed\./)).toBeInTheDocument();
        fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1)!);

        // Going back to 1.0.0 restored 'sort' to 1.0.0 while STILL keeping the person's own Spanish edit on 'read'!
        const flowAfterRollback = (await flowSvc().getFlow(guideFlow.id))!;
        expect(JSON.stringify(flowAfterRollback.nodes)).toContain('Read field notes in Spanish.');
        expect(JSON.stringify(flowAfterRollback.nodes)).toContain('Sort notes by priority.');

        // And opening /flows?new=package shows version 1.0.0 AND still offers "Update to 1.1.0" from the directory!
        page = await page.reload('/flows?new=package');
        expect(await screen.findByText(/version 1\.0\.0/i)).toBeInTheDocument();
        expect(await screen.findByRole('button', { name: 'Update to 1.1.0' })).toBeInTheDocument();

        page.unmount();
      });
    },
  },
  {
    what: 'updates a year-old legacy install across two open windows even after its helper was deleted, its app was renamed and another package vanished from the directory, turns off a dropped legacy automation, and removes its app and automations cleanly while preserving legacy models',
    run: async () => {
      const authorWs = await createWorkspace(nextId('Legacy Author'));
      const ws = await createWorkspace(nextId('Year Old FLUJO'));
      const baseUrl = await playedBaseUrl();

      let legacyV1!: FlujoPackage;
      let legacyV2!: FlujoPackage;

      await withWorkspace(authorWs, async () => {
        await modelSvc().addModel({
          id: 'legacy-ai',
          name: 'played',
          displayName: 'Legacy AI',
          provider: 'openai',
          adapter: 'openai',
          baseUrl,
          temperature: '0.3',
        } as Model);
        await mcpSvc().createServerConfig({
          name: 'legacy-desk',
          transport: 'streamable',
          serverUrl: remoteAppUrl,
          source: { type: 'remote' },
          disabled: false,
          autoApprove: [],
        } as unknown as MCPServerConfig);
        await flowSvc().addFlow({
          id: 'legacy-helper',
          name: 'Legacy Helper',
          nodes: [
            mkNode('start', 'start'),
            mkNode('work', 'process', { boundModel: 'legacy-ai', promptTemplate: 'Recreated helper v2.' }),
          ],
          edges: [{ id: 'e1', source: 'start', target: 'work', data: { edgeType: 'standard' } }],
        } as unknown as Flow);
        await flowSvc().addFlow({
          id: 'legacy-main',
          name: 'Legacy Main',
          nodes: [
            mkNode('start', 'start'),
            mkNode('mcp-l', 'mcp', { boundServer: 'legacy-desk', enabledTools: 'all' }),
            mkNode('work', 'process', { boundModel: 'legacy-ai', promptTemplate: 'Legacy main v2.' }),
            mkNode('sub', 'subflow', { name: 'Helper', subflowId: 'legacy-helper' }),
          ],
          edges: [
            { id: 'e1', source: 'start', target: 'work', data: { edgeType: 'standard' } },
            { id: 'e2', source: 'mcp-l', target: 'work', data: { edgeType: 'mcp' } },
            { id: 'e3', source: 'work', target: 'sub', data: { edgeType: 'standard' } },
          ],
        } as unknown as Flow);
        const keptAuto = await plannedSvc().create({
          name: 'Legacy Daily',
          flowId: 'legacy-main',
          prompt: 'Daily v2',
          enabled: true,
          trigger: { type: 'schedule', cron: '0 9 * * *' },
        });
        const droppedAuto = await plannedSvc().create({
          name: 'Old Weekly Report',
          flowId: 'legacy-main',
          prompt: 'Weekly v1',
          enabled: true,
          trigger: { type: 'schedule', cron: '0 10 * * 1' },
        });
        const built1 = await packageSvc().build(
          {
            flowIds: ['legacy-main'],
            modelIds: ['legacy-ai'],
            mcpServerNames: ['legacy-desk'],
            plannedExecutionIds: [keptAuto.execution!.id, droppedAuto.execution!.id],
          },
          { id: 'pkg-year-old', name: 'Year Old Suite', version: '1.0.0' },
        );
        expect(built1.ok).toBe(true);
        legacyV1 = JSON.parse(built1.json!) as FlujoPackage;

        const built2 = await packageSvc().build(
          {
            flowIds: ['legacy-main'],
            modelIds: ['legacy-ai'],
            mcpServerNames: ['legacy-desk'],
            plannedExecutionIds: [keptAuto.execution!.id],
          },
          { id: 'pkg-year-old', name: 'Year Old Suite', version: '2.0.0' },
        );
        expect(built2.ok).toBe(true);
        legacyV2 = JSON.parse(built2.json!) as FlujoPackage;
      });

      // Seed 2.0.0 in the directory; note "Vanished Pack" is NOT in the directory at all (gone from directory)!
      directory.seedPackage('archive', legacyV2);

      await withWorkspace(ws, async () => {
        expect((await registrySvc().saveSettings(directory.url)).success).toBe(true);

        const { StorageKey } = require('@/shared/types/storage') as typeof import('@/shared/types/storage');
        const { runWithWorkspace } = flujo.part<typeof import('@/utils/workspace')>('utils/workspace');
        const { loadItem, saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');

        // Install 1.0.0, enable both automations, and rewrite the ledger into a year-old pre-#211 record (no packageId, no created, no packaged)
        const v1Installed = await packageSvc().install({ from: { manifest: legacyV1 }, consentGranted: true });
        expect(v1Installed.ok).toBe(true);
        const initialFlows = await flowSvc().readFlows();
        const helperFlowId = initialFlows.find(f => f.name === 'Legacy Helper')!.id;
        const initialModels = await modelSvc().loadModels();
        const legacyModelId = initialModels.find(m => m.displayName === 'Legacy AI')!.id;
        const initialAutos = await listAutomations();
        const keptAutoId = initialAutos.find(a => a.name === 'Legacy Daily')!.id;
        const droppedAutoId = initialAutos.find(a => a.name === 'Old Weekly Report')!.id;
        await plannedSvc().update(keptAutoId, { enabled: true });
        await plannedSvc().update(droppedAutoId, { enabled: true });

        const yearAgoIso = '2025-12-30T00:00:00.000Z';
        await runWithWorkspace(ws, async () => {
          const current = await loadItem<Record<string, Record<string, unknown>>>(StorageKey.PACKAGE_INSTALLS, {});
          const oldEntry = { ...current['Year Old Suite'] };
          delete oldEntry.file;
          delete oldEntry.packageId;
          delete oldEntry.created;
          delete oldEntry.packaged;
          delete oldEntry.kept;
          delete oldEntry.agentsSavedAt;
          oldEntry.installedAt = yearAgoIso;
          await saveItem(StorageKey.PACKAGE_INSTALLS, {
            'Year Old Suite': oldEntry,
            'Vanished Pack': {
              packageName: 'Vanished Pack',
              packageId: 'gone/vanished-pack',
              version: '1.0.0',
              installedAt: yearAgoIso,
              summary: oldEntry.summary,
              entities: { flows: {}, models: {}, servers: [], plannedExecutions: [] },
            },
          });
        });

        // Meanwhile, somebody deleted Legacy Helper and renamed legacy-desk -> legacy-desk-custom!
        const { deletionsService } = require('@/frontend/services/deletions') as typeof import('@/frontend/services/deletions');
        for await (const _ of deletionsService.delete(nextId('del-legacy-helper'), [
          { kind: 'agent', id: helperFlowId, name: 'Legacy Helper' },
        ])) {
          // consume deletion stream
        }
        await mcpSvc().updateServerConfig('legacy-desk', { name: 'legacy-desk-custom' } as Partial<MCPServerConfig>);

        // Open TWO windows simultaneously showing InstalledPackages!
        const { ThemeProvider } = require('@mui/material/styles') as typeof import('@mui/material/styles');
        const { createAppTheme } = require('@/frontend/utils/muiTheme') as typeof import('@/frontend/utils/muiTheme');
        const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
        const LookOnly = (require('@/frontend/access/LookOnly') as typeof import('@/frontend/access/LookOnly')).default;
        const InstalledPackages = (
          require('@/frontend/components/Agents/create/InstalledPackages') as typeof import('@/frontend/components/Agents/create/InstalledPackages')
        ).default;

        const boxTwo = document.createElement('div');
        document.body.appendChild(boxTwo);
        let winTwoView!: ReturnType<typeof render>;
        await act(async () => {
          winTwoView = render(
            h(
              I18nProvider,
              null,
              h(
                ThemeProvider,
                { theme: createAppTheme('light') },
                h(
                  LookOnly,
                  null,
                  h(InstalledPackages, {
                    onInstall: () => undefined,
                    onRemoved: () => undefined,
                    onRecentlyDeleted: () => undefined,
                  }),
                ),
              ),
            ),
            { container: boxTwo },
          );
        });

        const winOne = await mountAgentsPage('/flows?new=package');

        try {
          // Both windows show Vanished Pack (unaffected by 404 in directory) and discover "Update to 2.0.0" for Year Old Suite by name!
          expect(await within(boxTwo).findByText('Vanished Pack')).toBeInTheDocument();
          let winOneUpdateBtn!: HTMLElement;
          await waitUntil(
            () => {
              const buttons = screen.queryAllByRole('button', { name: 'Update to 2.0.0' });
              const inWinOne = buttons.find(btn => !boxTwo.contains(btn));
              const inWinTwo = buttons.find(btn => boxTwo.contains(btn));
              if (!inWinOne || !inWinTwo) return false;
              winOneUpdateBtn = inWinOne;
              return true;
            },
            { waitingFor: 'both open windows to show Update to 2.0.0' },
          );

          // Window 1 clicks Update to 2.0.0 (choosing "Add Legacy AI" / packaged model update by leaving mapping on packaged model '')
          fireEvent.click(winOneUpdateBtn);
          expect(await screen.findByText('Update Year Old Suite')).toBeInTheDocument();
          fireEvent.click(await screen.findByRole('button', { name: 'Update' }));
          expect(await screen.findByText(/Year Old Suite is installed\./)).toBeInTheDocument();

          // Recreated missing Legacy Helper, kept renamed app, AND switched off dropped legacy automation Old Weekly Report!
          expect((await flowSvc().readFlows()).some(f => f.name === 'Legacy Helper')).toBe(true);
          expect(((await mcpSvc().loadServerConfigs()) as MCPServerConfig[]).some(c => c.name === 'legacy-desk-custom')).toBe(true);
          expect((await listAutomations()).find(a => a.id === droppedAutoId)?.enabled).toBe(false);

          // Window 2 automatically updated live via workspace changes to version 2.0.0!
          await waitUntil(() => within(boxTwo).queryByText(/version 2\.0\.0/i) !== null, {
            waitingFor: 'second window to update live to version 2.0.0',
          });

          fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1)!);

          // Window 2 deletes Year Old Suite -> Window 1 updates live, renamed app & kept automation are removed, while legacy model without provenance is preserved!
          fireEvent.click(within(boxTwo).getByRole('button', { name: 'More for Year Old Suite' }));
          fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
          await waitUntil(() => within(boxTwo).queryByText('Year Old Suite') === null, {
            waitingFor: 'Year Old Suite to be removed in Window 2',
          });

          expect((await flowSvc().readFlows()).some(f => f.name === 'Legacy Main')).toBe(false);
          expect(((await mcpSvc().loadServerConfigs()) as MCPServerConfig[]).some(c => c.name === 'legacy-desk-custom')).toBe(false);
          expect((await listAutomations()).some(a => a.id === keptAutoId)).toBe(false);
          // Pre-#211 legacy model without provenance is conservatively preserved!
          expect((await modelSvc().loadModels()).some(m => m.id === legacyModelId)).toBe(true);
        } finally {
          winOne.unmount();
          winTwoView.unmount();
          boxTwo.remove();
        }
      });
    },
  },
  {
    what: 'combines AI secret scanning (after a transient AI error and slow reply) with extra heuristic toggles and adding an automation in PackageWizard without losing AI-found private texts, then installs the file with prefix renames while its app is down, opens the agent, and recovers the broken app via Try again',
    run: async () => {
      const originWs = await createWorkspace(nextId('AI Scan Origin'));
      const targetWs = await createWorkspace(nextId('Broken App Target'));
      const baseUrl = await playedBaseUrl();
      const aiOnlySecret = 'Codename-Nebula-42';
      const retiredModelSecret = 'Retired-Secret-88';
      const repoSlugSecret = 'acme-internal/billing-core';

      let exportedFile!: File;

      await withWorkspace(originWs, async () => {
        await modelSvc().addModel({
          id: 'scan-ai',
          name: 'played',
          displayName: 'Scanner AI',
          provider: 'openai',
          adapter: 'openai',
          baseUrl,
          ApiKey: 'sk-scanner-key-1234',
        } as Model);
        await modelSvc().addModel({
          id: 'retired-ai',
          name: 'played',
          displayName: 'Retired AI',
          provider: 'openai',
          adapter: 'openai',
          baseUrl,
          promptTemplate: `Legacy instruction with ${retiredModelSecret}.`,
        } as Model);
        await mcpSvc().createServerConfig({
          name: 'billing-app',
          transport: 'streamable',
          serverUrl: `${remoteAppUrl}?breakable=1`,
          source: { type: 'remote' },
          disabled: false,
          autoApprove: [],
        } as unknown as MCPServerConfig);
        await flowSvc().addFlow({
          id: 'billing-helper',
          name: 'Billing Helper',
          nodes: [
            mkNode('start', 'start'),
            mkNode('work', 'process', {
              boundModel: 'scan-ai',
              promptTemplate: `Helper coordinates ${aiOnlySecret} now`,
            }),
          ],
          edges: [{ id: 'e1', source: 'start', target: 'work', data: { edgeType: 'standard' } }],
        } as unknown as Flow);
        await flowSvc().addFlow({
          id: 'billing-agent',
          name: 'Billing Guard',
          nodes: [
            mkNode('start', 'start'),
            mkNode('mcp-b', 'mcp', { boundServer: 'billing-app', enabledTools: 'all' }),
            mkNode('work', 'process', {
              boundModel: 'scan-ai',
              promptTemplate: `Coordinate inside ${repoSlugSecret} now`,
            }),
            mkNode('sub-h', 'subflow', { name: 'Billing Helper', subflowId: 'billing-helper' }),
          ],
          edges: [
            { id: 'e1', source: 'start', target: 'work', data: { edgeType: 'standard' } },
            { id: 'e2', source: 'mcp-b', target: 'work', data: { edgeType: 'mcp' } },
            { id: 'e3', source: 'work', target: 'sub-h', data: { edgeType: 'standard' } },
          ],
        } as unknown as Flow);
        await flowSvc().addFlow({
          id: 'retired-agent',
          name: 'Retired Guard',
          nodes: [
            mkNode('start', 'start'),
            mkNode('work', 'process', { boundModel: 'retired-ai', promptTemplate: 'Retired guard step.' }),
          ],
          edges: [{ id: 'e1', source: 'start', target: 'work', data: { edgeType: 'standard' } }],
        } as unknown as Flow);
        await plannedSvc().create({
          name: 'Nightly Billing Check',
          flowId: 'billing-agent',
          prompt: 'Verify billing queue',
          enabled: true,
          trigger: { type: 'schedule', cron: '0 2 * * *' },
        });

        const unmountWizard = await mountPackageWizard(['billing-agent', 'retired-agent']);
        try {
          await screen.findByRole('button', { name: 'AI models' });
          fireEvent.click(screen.getByRole('button', { name: 'Next' }));
          expect(await screen.findByRole('heading', { level: 2, name: 'What stays here' })).toBeInTheDocument();
          await waitUntil(
            () => screen.queryByText('Loading…') === null && screen.queryByText('Looking for private texts…') === null,
            { waitingFor: 'initial resolve and heuristic scan to finish' },
          );

          // Unfold "Look more closely", choose Scanner AI, fail once with 503, then retry while AI thinks slowly
          fireEvent.click(await screen.findByRole('button', { name: 'Look more closely' }));
          fireEvent.mouseDown(await screen.findByRole('combobox', { name: 'Let an AI look too' }));
          fireEvent.click(await screen.findByRole('option', { name: 'Scanner AI' }));

          flujo.ai.refusesWith = '503 AI temporarily busy';
          fireEvent.click(await screen.findByRole('button', { name: 'Look with this AI' }));
          expect(await screen.findByText(/503 AI temporarily busy/)).toBeInTheDocument();

          flujo.ai.refusesWith = undefined;
          flujo.ai.thinks = true;
          fireEvent.click(screen.getByRole('button', { name: 'Look with this AI' }));
          await waitUntil(() => flujo.ai.isThinkingAbout(aiOnlySecret), {
            waitingFor: 'AI secret scan to receive package slices',
          });
          const scanMsgs = JSON.parse(flujo.ai.told.at(-1)!) as Array<{ role: string; content: string }>;
          const slices = JSON.parse(scanMsgs.find(m => m.role === 'user')!.content) as Array<{ location: string; text: string }>;
          const sliceLoc = slices.find(s => s.text.includes(aiOnlySecret))!.location;
          const retiredLoc = slices.find(s => s.text.includes(retiredModelSecret))!.location;
          await flujo.ai.goOn(
            aiOnlySecret,
            JSON.stringify([
              {
                location: sliceLoc,
                excerpt: aiOnlySecret,
                kind: 'other',
                suggestedSecretName: 'PROJECT_CODENAME',
                suggestedDescription: 'Internal project codename',
                rationale: 'Private project codename',
              },
              {
                location: retiredLoc,
                excerpt: retiredModelSecret,
                kind: 'other',
                suggestedSecretName: 'RETIRED_MODEL_CODE',
                suggestedDescription: 'Retired model secret',
                rationale: 'Private retired model code',
              },
            ]),
          );
          flujo.ai.thinks = false;

          expect(await screen.findByRole('checkbox', { name: aiOnlySecret })).toBeChecked();
          expect(screen.getByRole('checkbox', { name: retiredModelSecret })).toBeChecked();

          // Now ALSO toggle "Also look for project names such as owner/project" in the same "Look more closely" panel!
          fireEvent.click(screen.getByRole('switch', { name: 'Also look for project names such as owner/project' }));
          await waitUntil(() => screen.queryByText('Looking for private texts…') === null, {
            waitingFor: 'repo slug scan to finish',
          });
          // Enable the low-confidence repo slug proposal AND verify the AI-found secret is STILL kept!
          const slugCheckbox = await screen.findByRole('checkbox', { name: repoSlugSecret });
          fireEvent.click(slugCheckbox);
          expect(slugCheckbox).toBeChecked();
          expect(screen.getByRole('checkbox', { name: aiOnlySecret })).toBeChecked();

          // Go Back to Step 1 to uncheck Retired Guard and include Nightly Billing Check automation, then return to Step 2
          // -> auto-added Billing Helper's AI secret STAYS while removed Retired AI's AI secret is DROPPED!
          fireEvent.click(screen.getByRole('button', { name: 'Back' }));
          expect(await screen.findByText('What goes in')).toBeInTheDocument();
          fireEvent.click(await screen.findByLabelText('Retired Guard'));
          fireEvent.click(await screen.findByRole('button', { name: 'Automations' }));
          fireEvent.click(await screen.findByLabelText('Nightly Billing Check'));
          fireEvent.click(screen.getByRole('button', { name: 'Next' }));
          await waitUntil(
            () => screen.queryByText('Loading…') === null && screen.queryByText('Looking for private texts…') === null,
            { waitingFor: 'resolve and scan after changing selection to finish' },
          );
          expect(screen.getByRole('checkbox', { name: aiOnlySecret })).toBeChecked();
          expect(screen.getByRole('checkbox', { name: repoSlugSecret })).toBeChecked();
          expect(screen.queryByRole('checkbox', { name: retiredModelSecret })).not.toBeInTheDocument();

          // Step 3: export as file and verify neither private text nor removed RETIRED_MODEL_CODE appears in the exported JSON!
          fireEvent.click(screen.getByRole('button', { name: 'Next' }));
          expect(await screen.findByText('Name it and share it')).toBeInTheDocument();
          fireEvent.change(screen.getByLabelText(/Name/i), { target: { value: 'Billing Guard Pack' } });
          lastDownloadedBlob = undefined;
          fireEvent.click(screen.getByRole('button', { name: 'Save as a file' }));
          expect(await screen.findByText(/Saved as Billing-Guard-Pack-1\.0\.0\.flujo-package\.json/)).toBeInTheDocument();
          const rawJson = await lastDownloadedBlob!.text();
          expect(rawJson).not.toContain(aiOnlySecret);
          expect(rawJson).not.toContain(repoSlugSecret);
          expect(rawJson).not.toContain('RETIRED_MODEL_CODE');
          exportedFile = new File([rawJson], 'Billing-Guard-Pack-1.0.0.flujo-package.json', { type: 'application/json' });
        } finally {
          unmountWizard();
        }
      });

      // Now install that file in targetWs while the remote app is DOWN, applying prefix renames in "Change names"!
      remoteAppDown = true;
      await withWorkspace(targetWs, async () => {
        await modelSvc().addModel({
          id: 'target-local-ai',
          name: 'played',
          displayName: 'Target Local AI',
          provider: 'openai',
          adapter: 'openai',
          baseUrl,
          ApiKey: 'sk-target-local-1234',
        } as Model);

        const page = await mountAgentsPage('/flows?new=agent');
        try {
          let fileInput!: HTMLInputElement;
          await waitUntil(
            () => {
              const el = document.querySelector('input[type="file"]') as HTMLInputElement | null;
              if (!el) return false;
              fileInput = el;
              return true;
            },
            { waitingFor: 'file input on New agent sheet' },
          );
          await act(async () => {
            fireEvent.change(fileInput, { target: { files: [exportedFile] } });
          });

          expect(await screen.findByText('Install Billing Guard Pack')).toBeInTheDocument();
          fireEvent.mouseDown(await screen.findByRole('combobox', { name: /Instead of Scanner AI/ }));
          fireEvent.click(await screen.findByRole('option', { name: 'Target Local AI' }));

          // Fill the two extracted secrets (AI-found codename + repo slug)
          fireEvent.change(screen.getByLabelText(/Internal project codename/), { target: { value: 'Live-Falcon-99' } });
          fireEvent.change(screen.getByLabelText(/REPO_ACME-INTERNAL_BILLING-CORE/), { target: { value: 'live-org/billing-prod' } });

          // Open "Change names" and put "Team " in front of Agents and Automations
          fireEvent.click(screen.getByRole('button', { name: 'Change names' }));
          fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Agents' }));
          fireEvent.click(await screen.findByRole('option', { name: 'Put something in front' }));
          fireEvent.change(screen.getByLabelText('Put something in front'), { target: { value: 'Team ' } });

          fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Automations' }));
          fireEvent.click(await screen.findByRole('option', { name: 'Put something in front' }));
          fireEvent.change(screen.getAllByLabelText('Put something in front').at(-1)!, { target: { value: 'Team ' } });

          fireEvent.click(screen.getByRole('button', { name: 'Install' }));
          expect(await screen.findByText(/Billing Guard Pack is installed\./)).toBeInTheDocument();

          // Click "Show it" on InstallResult -> navigates to the renamed agent!
          const showBtn = await screen.findByRole('button', { name: 'Show it' });
          fireEvent.click(showBtn);
          const installedFlows = await flowSvc().readFlows();
          const renamedAgent = installedFlows.find(f => f.name === 'Team Billing Guard')!;
          expect(renamedAgent).toBeDefined();
          await waitUntil(() => window.location.search.includes(`flow=${renamedAgent.id}`), {
            waitingFor: 'Show it button to open the installed agent page',
          });
          expect(`${window.location.pathname}${window.location.search}`).toBe(`/flows?flow=${renamedAgent.id}&mode=edit`);
          expect((await listAutomations()).some(a => a.name === 'Team Nightly Billing Check')).toBe(true);
        } finally {
          page.unmount();
        }

        // Re-open InstalledPackages -> billing-app failed to connect while down, so AppsOfPackage shows "Try again: billing-app"!
        const checkPage = await mountAgentsPage('/flows?new=package');
        try {
          const tryAgainBtn = await screen.findByRole('button', { name: 'Try again: billing-app' });
          expect(screen.getByRole('list', { name: 'Apps that do not work yet' })).toBeInTheDocument();

          // Bring the remote app up and click "Try again: billing-app" -> app connects and trouble list disappears!
          remoteAppDown = false;
          fireEvent.click(tryAgainBtn);
          await waitUntil(() => screen.queryByRole('list', { name: 'Apps that do not work yet' }) === null, {
            waitingFor: 'broken app to connect and leave AppsOfPackage after Try again',
          });

          // Run the renamed agent in a real chat and verify both resolved secrets reach the AI and the recovered app runs!
          const { encodeToolName } = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
            'backend/execution/flow/handlers/toolNamespace',
          );
          const billingTool = encodeToolName('billing-app', 'check_weather');
          const renamedAgent = (await flowSvc().readFlows()).find(f => f.name === 'Team Billing Guard')!;
          const chatId = nextId('billing-recovered-chat');
          flujo.ai.thinks = true;
          await flujo.api().sendMessage(chatId, {
            clientId: 'bg1',
            text: 'Use check_weather for Berlin.',
            when: 'now',
            setup: { answerer: { kind: 'agent', id: renamedAgent.id, name: renamedAgent.name }, apps: [], level: 'never' },
          });
          await waitUntil(() => flujo.ai.isThinkingAbout('Use check_weather for Berlin.'), {
            waitingFor: 'Team Billing Guard to run in chat',
          });
          expect(lastAiHeard()).toContain('live-org/billing-prod');
          await flujo.ai.goOn('Use check_weather for Berlin.', [{ name: billingTool, args: { city: 'Berlin' } }]);
          await flujo.ai.goOn('Use check_weather for Berlin.', [{ name: 'handoff_to_sub-h', args: {} }]);
          await waitUntil(() => flujo.ai.isThinkingAbout('Helper coordinates Live-Falcon-99 now'), {
            waitingFor: 'Team Billing Helper to run with resolved codename secret',
          });
          flujo.ai.finishAll();
          await flujo.rest();
          expect(remoteAppCalls).toHaveLength(1);
          expect(remoteAppCalls[0]?.args).toEqual({ city: 'Berlin' });
        } finally {
          checkPage.unmount();
        }
      });
    },
  },
];

describe('everyday sharing and directory packages — second round', () => {
  it.each(ROWS)('$what', async ({ run }) => {
    await run();
  });
});
