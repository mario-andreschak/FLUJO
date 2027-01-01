/** @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
import '../../jest.setup.jsdom';
import React from 'react';
import { execFileSync } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import JSZip from 'jszip';
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { Flow } from '@/shared/types/flow';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { StorageKey } from '@/shared/types/storage';
import { StandInDevice } from '../frontend/chat/standInServer';
import { RealChatServer } from '../helpers/realChatServer';
import { stubMatchMedia } from '../helpers/scrollStub';
import { showDetails } from '../helpers/showDetails';
import { waitUntil } from '../helpers/waitFor';

jest.mock('react', () => {
  jest.requireActual<typeof import('../helpers/nodeParts')>('../helpers/nodeParts').takeNodeParts('Blob', 'File');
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
jest.mock('@/frontend/components/UsageSignalNotice', () => ({ __esModule: true, default: () => null }));

interface PromiseSeams {
  registryResponse?: unknown;
  hasDesktop?: boolean;
  scannerState?: () => Promise<unknown>;
  prepareScanner?: () => Promise<unknown>;
  reviewRepo?: () => Promise<unknown>;
  trustedRoots?: X509Certificate[];
  editLease?: { enabled: boolean; others: Array<{ userId: string; name: string; expiresAt: number }> };
  sharedHistory?: {
    loadHistory: () => Promise<unknown>;
    loadHistoryEntry: () => Promise<unknown>;
    restoreHistoryEntry: () => Promise<unknown>;
  };
  mockFrame?: (props: Record<string, unknown>) => React.ReactElement;
  statusPatch?: Record<string, Record<string, unknown>>;
}

function getSeams(): PromiseSeams {
  return ((globalThis as Record<string, unknown>).__flujoPromiseSeams ??= {}) as PromiseSeams;
}

function resetSeams(): void {
  (globalThis as Record<string, unknown>).__flujoPromiseSeams = {};
}

jest.mock('@/backend/utils/registryClient', () => {
  const actual = jest.requireActual('@/backend/utils/registryClient');
  return {
    ...actual,
    registryGetJson: (...args: unknown[]) => {
      const seams = ((globalThis as Record<string, unknown>).__flujoPromiseSeams ?? {}) as PromiseSeams;
      if (seams.registryResponse !== undefined) return Promise.resolve(seams.registryResponse);
      return actual.registryGetJson(...args);
    },
  };
});
jest.mock('@/backend/services/mcp/systemScreenshot', () => {
  const actual = jest.requireActual('@/backend/services/mcp/systemScreenshot');
  return {
    ...actual,
    hasInteractiveDesktopSession: (...args: unknown[]) => {
      const seams = ((globalThis as Record<string, unknown>).__flujoPromiseSeams ?? {}) as PromiseSeams;
      if (seams.hasDesktop !== undefined) return seams.hasDesktop;
      return actual.hasInteractiveDesktopSession(...args);
    },
  };
});
jest.mock('@/backend/services/mcp/securityReview/preparation', () => {
  const actual = jest.requireActual('@/backend/services/mcp/securityReview/preparation');
  return {
    ...actual,
    sourceScannerState: (...args: unknown[]) => {
      const seams = ((globalThis as Record<string, unknown>).__flujoPromiseSeams ?? {}) as PromiseSeams;
      if (seams.scannerState) return seams.scannerState();
      return actual.sourceScannerState(...args);
    },
    prepareSourceScanner: (...args: unknown[]) => {
      const seams = ((globalThis as Record<string, unknown>).__flujoPromiseSeams ?? {}) as PromiseSeams;
      if (seams.prepareScanner) return seams.prepareScanner();
      return actual.prepareSourceScanner(...args);
    },
  };
});
jest.mock('@/backend/services/mcp/securityReview/review', () => {
  const actual = jest.requireActual('@/backend/services/mcp/securityReview/review');
  return {
    ...actual,
    reviewMcpGithubSource: (...args: unknown[]) => {
      const seams = ((globalThis as Record<string, unknown>).__flujoPromiseSeams ?? {}) as PromiseSeams;
      if (seams.reviewRepo) return seams.reviewRepo();
      return actual.reviewMcpGithubSource(...args);
    },
  };
});
jest.mock('@/backend/services/mcp/mcpb/trustedRoots', () => {
  const actual = jest.requireActual('@/backend/services/mcp/mcpb/trustedRoots');
  return {
    ...actual,
    systemTrustedRoots: (...args: unknown[]) => {
      const seams = ((globalThis as Record<string, unknown>).__flujoPromiseSeams ?? {}) as PromiseSeams;
      if (seams.trustedRoots) return Promise.resolve(seams.trustedRoots);
      return actual.systemTrustedRoots(...args);
    },
  };
});
jest.mock('@/frontend/hooks/useEditLease', () => {
  const actual = jest.requireActual('@/frontend/hooks/useEditLease');
  return {
    ...actual,
    useEditLease: (...args: unknown[]) => {
      const seams = ((globalThis as Record<string, unknown>).__flujoPromiseSeams ?? {}) as PromiseSeams;
      if (seams.editLease) return seams.editLease;
      return actual.useEditLease(...args);
    },
  };
});
jest.mock('@/frontend/services/sharedItems', () => {
  const actual = jest.requireActual('@/frontend/services/sharedItems');
  return {
    ...actual,
    loadHistory: (...args: unknown[]) => {
      const seams = ((globalThis as Record<string, unknown>).__flujoPromiseSeams ?? {}) as PromiseSeams;
      if (seams.sharedHistory) return seams.sharedHistory.loadHistory();
      return actual.loadHistory(...args);
    },
    loadHistoryEntry: (...args: unknown[]) => {
      const seams = ((globalThis as Record<string, unknown>).__flujoPromiseSeams ?? {}) as PromiseSeams;
      if (seams.sharedHistory) return seams.sharedHistory.loadHistoryEntry();
      return actual.loadHistoryEntry(...args);
    },
    restoreHistoryEntry: (...args: unknown[]) => {
      const seams = ((globalThis as Record<string, unknown>).__flujoPromiseSeams ?? {}) as PromiseSeams;
      if (seams.sharedHistory) return seams.sharedHistory.restoreHistoryEntry();
      return actual.restoreHistoryEntry(...args);
    },
  };
});
jest.mock('@/frontend/components/Chat/lazyAppFrame', () => {
  const actual = jest.requireActual('@/frontend/components/Chat/lazyAppFrame');
  return {
    ...actual,
    McpAppFrame: (props: Record<string, unknown>) => {
      const seams = ((globalThis as Record<string, unknown>).__flujoPromiseSeams ?? {}) as PromiseSeams;
      if (seams.mockFrame) return seams.mockFrame(props);
      return actual.McpAppFrame(props);
    },
  };
});
jest.mock('@/app/api/mcp/status/route', () => {
  const actual = jest.requireActual('@/app/api/mcp/status/route');
  return {
    ...actual,
    GET: async (...args: unknown[]) => {
      const resp = await actual.GET(...args);
      const seams = ((globalThis as Record<string, unknown>).__flujoPromiseSeams ?? {}) as PromiseSeams;
      if (!seams.statusPatch) return resp;
      const json = await resp.json() as Record<string, Record<string, unknown>>;
      for (const [k, v] of Object.entries(seams.statusPatch)) {
        json[k] = { ...(json[k] ?? {}), ...v };
      }
      return Response.json(json);
    },
  };
});

configure({ defaultHidden: true, asyncUtilTimeout: 8_000 });
jest.setTimeout(60_000);

const h = React.createElement;
const SIGNED_FIXTURES = path.join(__dirname, '..', 'mcp', 'fixtures', 'mcpb-signed');

let flujo: RealChatServer;
let rootDir = '';
let savedHome: string | undefined;
let savedGitConfigGlobal: string | undefined;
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

async function resetDefaultWorkspace(): Promise<string> {
  await flujo.withApps(async apps => {
    await flujo.part<typeof import('@/backend/services/mcp/appInstallations')>('backend/services/mcp/appInstallations')
      .pauseInstallations();
    await apps.disconnectAll('reset-row');
  });
  const { saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
  await saveItem(StorageKey.MCP_SERVERS, {});
  (globalThis as Record<string, unknown>).__flujo_mcp_app_names = undefined;
  await saveItem(StorageKey.FLOWS, []);
  const { getSchedulerService } = flujo.part<typeof import('@/backend/services/scheduler')>('backend/services/scheduler');
  for (const cfg of await getSchedulerService().listConfigs()) {
    await getSchedulerService().delete(cfg.id);
  }
  await saveItem(StorageKey.SPOTLIGHT_SERVERS, null);
  await saveItem(StorageKey.AGENT_PERMISSIONS, {});
  const { clearExpiredTrash, TRASH_RETENTION_MS } = flujo.part<typeof import('@/backend/services/trash')>('backend/services/trash');
  await clearExpiredTrash({ now: Date.now() + TRASH_RETENTION_MS * 2 });
  pageMcp().clearToolsCache();
  pageMcp().clearCapabilitiesCache();
  return 'default-workspace';
}

function selectFreshWorkspace(_prefix = 'ws'): string {
  return 'default-workspace';
}

async function inWorkspace<T>(ws: string, fn: () => Promise<T>): Promise<T> {
  const { runWithWorkspace } = flujo.part<typeof import('@/utils/workspace')>('utils/workspace');
  return runWithWorkspace(ws, fn);
}

async function ensurePlayedModelInWorkspace(ws: string): Promise<void> {
  const { loadItem, saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
  const defaultModels = await inWorkspace('default-workspace', () => loadItem<Array<Record<string, unknown>>>(StorageKey.MODELS, []));
  await inWorkspace(ws, async () => {
    const existing = await loadItem<Array<Record<string, unknown>>>(StorageKey.MODELS, []);
    if (existing.length === 0 && defaultModels.length > 0) {
      await saveItem(StorageKey.MODELS, defaultModels);
    }
  });
}

function rowNames(): string[] {
  return [...document.querySelectorAll<HTMLElement>('[data-app-name]')].map(el => el.dataset.appName ?? '');
}

function appRows(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('[data-app-name]')];
}

function encodeTool(server: string, tool: string): string {
  return flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
    'backend/execution/flow/handlers/toolNamespace',
  ).encodeToolName(server, tool);
}

interface MountedApps {
  unmount: () => void;
  reload: (address?: string) => Promise<MountedApps>;
}

async function mountAppsPage(address = '/mcp', options: { withGlobalHost?: boolean } = {}): Promise<MountedApps> {
  window.history.replaceState(null, '', address);
  const { ThemeProvider } = require('@mui/material/styles') as typeof import('@mui/material/styles');
  const { createAppTheme } = require('@/frontend/utils/muiTheme') as typeof import('@/frontend/utils/muiTheme');
  const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
  const { AskFlujoProvider } = require('@/frontend/contexts/AskFlujoContext') as typeof import('@/frontend/contexts/AskFlujoContext');
  const LookOnly = (require('@/frontend/access/LookOnly') as typeof import('@/frontend/access/LookOnly')).default;
  const AppsPage = (require('@/frontend/components/mcp/page/AppsPage') as typeof import('@/frontend/components/mcp/page/AppsPage')).default;
  const StorageContext = (require('@/frontend/contexts/StorageContext') as typeof import('@/frontend/contexts/StorageContext')).default;
  const GlobalMcpAppsHost = options.withGlobalHost
    ? (require('@/frontend/components/mcp/GlobalMcpAppsHost') as typeof import('@/frontend/components/mcp/GlobalMcpAppsHost')).default
    : null;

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
            StorageContext.Provider,
            { value: { settings: {}, globalEnvVars: {} } as never },
            h(
              AskFlujoProvider,
              null,
              h(
                LookOnly,
                null,
                GlobalMcpAppsHost ? h(React.Fragment, null, h(GlobalMcpAppsHost), h(AppsPage)) : h(AppsPage),
              ),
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
      const target = nextAddress ?? `${window.location.pathname}${window.location.search}${window.location.hash}`;
      const savedWs = window.localStorage.getItem('flujo-ui:workspace');
      close();
      resetBrowserStores();
      if (savedWs) {
        const { setSelectedWorkspace } =
          require('@/frontend/utils/workspaceSelection') as typeof import('@/frontend/utils/workspaceSelection');
        window.localStorage.setItem('flujo-ui:workspace', savedWs);
        setSelectedWorkspace(savedWs);
      }
      return mountAppsPage(target, options);
    },
  };
}

async function mountChatPage(chatId: string) {
  const device = new StandInDevice();
  window.history.replaceState(null, '', `/chat?conversation=${encodeURIComponent(chatId)}`);
  const { ThemeProvider } = require('@mui/material/styles') as typeof import('@mui/material/styles');
  const { createAppTheme } = require('@/frontend/utils/muiTheme') as typeof import('@/frontend/utils/muiTheme');
  const { createChatPageApi } = require('@/frontend/chat/api') as typeof import('@/frontend/chat/api');
  const { createChatStore } = require('@/frontend/chat/store') as typeof import('@/frontend/chat/store');
  const { ChatStoreProvider } = require('@/frontend/chat/store/react') as typeof import('@/frontend/chat/store/react');
  const { FrameWithChats } = require('@/frontend/chat/ChatFrame') as typeof import('@/frontend/chat/ChatFrame');
  const { ChatPage } = require('@/frontend/chat/ChatPage') as typeof import('@/frontend/chat/ChatPage');
  const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
  const StorageContext = (require('@/frontend/contexts/StorageContext') as typeof import('@/frontend/contexts/StorageContext')).default;

  const store = createChatStore(createChatPageApi(), device.storage());
  let rendered!: ReturnType<typeof render>;
  await act(async () => {
    rendered = render(
      h(
        I18nProvider,
        null,
        h(
          ThemeProvider,
          { theme: createAppTheme('light') },
          h(
            StorageContext.Provider,
            { value: { settings: {}, globalEnvVars: {} } as never },
            h(ChatStoreProvider, { create: () => store }, h(FrameWithChats, null, h(ChatPage))),
          ),
        ),
      ),
    );
  });
  return {
    store,
    unmount: () => {
      rendered.unmount();
    },
  };
}

let scriptCounter = 0;
async function writeStdioServer(options: {
  tools?: Array<{ name: string; description?: string; visibility?: string[]; properties?: Record<string, unknown> }>;
  resources?: Array<{ uri: string; name: string; description?: string; mimeType?: string; text?: string }>;
  prompts?: Array<{ name: string; description?: string; text?: string }>;
  skill?: { name: string; description: string; body: string };
  delayInitMs?: number;
  holdFile?: string;
  exitMarkerFile?: string;
} = {}): Promise<{ dir: string; script: string }> {
  scriptCounter += 1;
  const dir = path.join(rootDir, `srv-${scriptCounter}`);
  await fs.mkdir(dir, { recursive: true });
  const script = path.join(dir, 'server.mjs');
  const tools = options.tools ?? [
    { name: 'ping_info', description: 'Return greeting and pid', properties: { note: { type: 'string', title: 'Note' } } },
  ];
  const skillUri = options.skill ? `skill://rich/${options.skill.name}/SKILL.md` : '';
  const skillBody = options.skill
    ? `---\nname: ${options.skill.name}\ndescription: ${options.skill.description}\n---\n${options.skill.body}`
    : '';
  const skillDigest = options.skill ? `sha256:${createHash('sha256').update(skillBody).digest('hex')}` : '';

  const source = `
import fs from 'node:fs';
import { createInterface } from 'node:readline';
const tools = ${JSON.stringify(tools.map(t => ({
  name: t.name,
  description: t.description ?? t.name,
  inputSchema: { type: 'object', properties: t.properties ?? {} },
  ...(t.visibility ? { _meta: { ui: { visibility: t.visibility } } } : {}),
})))};
const resources = ${JSON.stringify(options.resources ?? [])};
const prompts = ${JSON.stringify(options.prompts ?? [])};
const hasSkill = ${JSON.stringify(Boolean(options.skill))};
const skillEntry = hasSkill ? {
  uri: ${JSON.stringify(skillUri)},
  frontmatter: { name: ${JSON.stringify(options.skill?.name ?? '')}, description: ${JSON.stringify(options.skill?.description ?? '')} },
  resources: [{ uri: ${JSON.stringify(skillUri)}, digest: ${JSON.stringify(skillDigest)}, size: ${Buffer.byteLength(skillBody, 'utf8')} }],
} : null;
const skillBody = ${JSON.stringify(skillBody)};
const delayMs = ${JSON.stringify(options.delayInitMs ?? 0)};
const holdFile = ${JSON.stringify(options.holdFile ?? '')};
const exitMarker = ${JSON.stringify(options.exitMarkerFile ?? '')};
if (exitMarker) {
  process.on('exit', () => { try { fs.writeFileSync(exitMarker, String(process.pid)); } catch {} });
  process.stdin.on('end', () => process.exit(0));
}
const send = msg => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\\n');
const waitRelease = () => new Promise(resolve => {
  if (!holdFile || !fs.existsSync(holdFile)) { resolve(); return; }
  const timer = setInterval(() => {
    if (!fs.existsSync(holdFile)) { clearInterval(timer); resolve(); }
  }, 20);
});
createInterface({ input: process.stdin }).on('line', async line => {
  if (!line.trim()) return;
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === 'initialize') {
    if (delayMs > 0) await new Promise(r => setTimeout(r, delayMs));
    send({
      id,
      result: {
        protocolVersion: params.protocolVersion,
        capabilities: {
          tools: {},
          ...(resources.length || hasSkill ? { resources: {} } : {}),
          ...(prompts.length ? { prompts: {} } : {}),
          ...(hasSkill ? { extensions: { 'io.modelcontextprotocol/skills': {} } } : {}),
        },
        serverInfo: { name: 'test-stdio', version: '1.0.0' },
      },
    });
  } else if (method === 'tools/list') {
    send({ id, result: { tools } });
  } else if (method === 'resources/list') {
    send({ id, result: { resources: resources.map(({ text: _t, ...r }) => r) } });
  } else if (method === 'resources/templates/list') {
    send({ id, result: { resourceTemplates: [] } });
  } else if (method === 'resources/read') {
    if (hasSkill && params?.uri === skillEntry.uri) {
      send({ id, result: { contents: [{ uri: skillEntry.uri, mimeType: 'text/markdown', text: skillBody }] } });
      return;
    }
    const found = resources.find(r => r.uri === params?.uri);
    send({ id, result: { contents: found ? [{ uri: found.uri, mimeType: found.mimeType || 'text/plain', text: found.text || 'resource-content' }] : [] } });
  } else if (method === 'prompts/list') {
    send({ id, result: { prompts: prompts.map(({ text: _t, ...p }) => p) } });
  } else if (method === 'prompts/get') {
    const found = prompts.find(p => p.name === params?.name);
    send({ id, result: { messages: [{ role: 'user', content: { type: 'text', text: found?.text || 'prompt-text' } }] } });
  } else if (method === 'skills/list') {
    send({ id, result: { resultType: 'complete', skills: skillEntry ? [skillEntry] : [] } });
  } else if (method === 'skills/get') {
    send({ id, result: { resultType: 'complete', skill: skillEntry } });
  } else if (method === 'tools/call') {
    await waitRelease();
    const note = params?.arguments?.note ?? '';
    send({
      id,
      result: {
        content: [{
          type: 'text',
          text: 'pid=' + process.pid + '|greeting=' + (process.env.GREETING || 'hi') + '|cwd=' + process.cwd() + '|argv=' + process.argv.slice(2).join(',') + '|note=' + note,
        }],
      },
    });
  } else {
    send({ id, result: {} });
  }
});
`;
  await fs.writeFile(script, source, 'utf8');
  return { dir, script };
}

function makeAgentFlow(id: string, name: string, serverNames: string[]): Flow {
  const mkNode = (nid: string, ntype: string, properties: Record<string, unknown> = {}) => ({
    id: nid,
    type: ntype,
    position: { x: 0, y: 0 },
    data: { label: nid, type: ntype, properties },
  });
  return {
    id,
    name,
    nodes: [
      mkNode('start', 'start'),
      mkNode('work', 'process', { boundModel: 'played', promptTemplate: 'Help the user.' }),
      ...serverNames.map((s, idx) => mkNode(`mcp-${idx}`, 'mcp', { boundServer: s })),
    ],
    edges: [
      { id: 'e-start', source: 'start', target: 'work', data: { edgeType: 'standard' } },
      ...serverNames.map((_s, idx) => ({ id: `e-mcp-${idx}`, source: `mcp-${idx}`, target: 'work', data: { edgeType: 'mcp' } })),
    ],
  } as Flow;
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

let gitMappings: Array<{ localUrl: string; githubPrefix: string }> = [];
async function registerGitRepo(repoSlug: string): Promise<{ dir: string; githubUrl: string }> {
  const dir = path.join(rootDir, `git-${repoSlug.replace(/\//g, '-')}-${++scriptCounter}`);
  await fs.mkdir(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  const githubUrl = `https://github.com/${repoSlug}`;
  gitMappings.push({ localUrl: pathToFileURL(dir).href, githubPrefix: `${githubUrl}.git` });
  const configText = gitMappings
    .map(m => `[url "${m.localUrl}"]\n\tinsteadOf = ${m.githubPrefix}\n`)
    .join('');
  await fs.writeFile(path.join(process.env.HOME!, '.gitconfig'), configText, 'utf8');
  return { dir, githubUrl };
}

async function makeCustomBundle(options: {
  name: string;
  version?: string;
  ext?: 'mcpb' | 'dxt';
  userConfig?: Record<string, unknown>;
  env?: Record<string, string>;
}): Promise<File> {
  const version = options.version ?? '1.0.0';
  const ext = options.ext ?? 'mcpb';
  const zip = new JSZip();
  zip.file('manifest.json', JSON.stringify({
    manifest_version: '0.3',
    name: options.name,
    display_name: `Bundle ${options.name}`,
    version,
    description: `Bundle ${options.name} ${version}`,
    author: { name: 'Bundle Maker' },
    license: 'MIT',
    server: {
      type: 'node',
      entry_point: 'server/index.js',
      mcp_config: {
        command: 'node',
        args: ['${__dirname}/server/index.js'],
        env: options.env ?? { GREETING: '${user_config.greeting}' },
      },
    },
    tools: [{ name: 'bundle_hello', description: 'Greet from bundle' }],
    user_config: options.userConfig ?? {
      greeting: { type: 'string', title: 'Greeting', description: 'Word', default: 'Howdy' },
    },
    compatibility: { platforms: ['darwin', 'win32', 'linux'], runtimes: { node: '>=18' } },
  }));
  zip.file('server/index.js', `
import { createInterface } from 'node:readline';
const send = msg => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\\n');
createInterface({ input: process.stdin }).on('line', line => {
  if (!line.trim()) return;
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === 'initialize') {
    send({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: ${JSON.stringify(options.name)}, version: ${JSON.stringify(version)} } } });
  } else if (method === 'tools/list') {
    send({ id, result: { tools: [{ name: 'bundle_hello', description: 'Greet from bundle', inputSchema: { type: 'object', properties: {} } }] } });
  } else if (method === 'tools/call') {
    send({ id, result: { content: [{ type: 'text', text: 'bundle:' + (process.env.GREETING || 'ok') + ':dir=' + (process.env.TARGET_DIR || '') }] } });
  } else {
    send({ id, result: {} });
  }
});
`);
  const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  return new File([bytes as BlobPart], `${options.name}.${ext}`, { type: 'application/octet-stream' });
}

beforeAll(async () => {
  savedHome = process.env.HOME;
  savedGitConfigGlobal = process.env.GIT_CONFIG_GLOBAL;
  Object.assign(global, {
    IntersectionObserver: class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
    ResizeObserver: class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  });
  Element.prototype.scrollIntoView = () => undefined;
  window.scrollTo = () => undefined;
  if (typeof Blob.prototype.text !== 'function') {
    Blob.prototype.text = function readBlobAsText() {
      return new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
        reader.onerror = () => reject(reader.error ?? new Error('FileReader failed'));
        reader.readAsText(this);
      });
    };
  }
  const origAnchorClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function anchorClick() {
    if (this.hasAttribute('download')) return;
    origAnchorClick.call(this);
  };
  restoreMedia = stubMatchMedia(query => query.includes('min-width'));

  flujo = await RealChatServer.start();
  await flujo.withApps(async apps => {
    (global as Record<string, unknown>).__flujo_shutdown_hooks_registered = true;
    await apps.startEnabledServers({ onlyAlwaysOn: true });
  });
  rootDir = await fs.mkdtemp(path.join(flujo.inDb('..', '..'), 'promises-apps-'));
  process.env.HOME = path.join(rootDir, 'home');
  await fs.mkdir(process.env.HOME, { recursive: true });
  process.env.GIT_CONFIG_GLOBAL = path.join(process.env.HOME, '.gitconfig');
  await fs.writeFile(process.env.GIT_CONFIG_GLOBAL, '', 'utf8');
});

afterEach(async () => {
  cleanup();
  resetSeams();
  jest.restoreAllMocks();
  document.documentElement.dataset.locale = 'en';
  window.localStorage.clear();
  window.sessionStorage.clear();
  resetBrowserStores();
  restoreMedia?.();
  restoreMedia = stubMatchMedia(query => query.includes('min-width'));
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
    await flujo.part<typeof import('@/backend/init')>('backend/init').shutdownBackendServices('test-end');
  });
  await flujo.close();
  if (savedHome === undefined) delete process.env.HOME;
  else process.env.HOME = savedHome;
  if (savedGitConfigGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL;
  else process.env.GIT_CONFIG_GLOBAL = savedGitConfigGlobal;
});

type Row = readonly [promise: string, run: () => Promise<void>];

async function seedShippedAppsInWorkspace(ws: string): Promise<void> {
  const { SHIPPED_MCP_SERVERS, createShippedServerConfig } =
    flujo.part<typeof import('@/backend/services/mcp/shippedServers')>('backend/services/mcp/shippedServers');
  await inWorkspace(ws, async () => {
    await flujo.withApps(async apps => {
      for (const descriptor of SHIPPED_MCP_SERVERS) {
        const cfg = { ...createShippedServerConfig(descriptor), disabled: true };
        await apps.updateServerConfig(descriptor.defaultName, cfg, { add: true });
      }
    });
  });
}

const ROWS_PART_1: readonly Row[] = [
  // === 1. connected-apps-shipped ===
  [
    'Shipped apps are called Files, Browser, Commands and FLUJO itself in the user language',
    async () => {
      const ws = selectFreshWorkspace('shipped-lang');
      await seedShippedAppsInWorkspace(ws);
      let page = await mountAppsPage('/mcp');
      try {
        expect(await screen.findByRole('heading', { level: 2, name: 'Files' })).toBeInTheDocument();
        const text = appRows().map(r => r.textContent ?? '').join(' | ');
        expect(text).toContain('Files');
        expect(text).toContain('Browser');
        expect(text).toContain('Commands');
        expect(text).toContain('FLUJO itself');

        const { appNameInWords } = require('@/frontend/utils/shippedApps') as typeof import('@/frontend/utils/shippedApps');
        const { translate } = require('@/frontend/i18n/messages') as typeof import('@/frontend/i18n/messages');
        expect(appNameInWords('filesystem · Laptop', (k, v) => translate('de', k, v))).toBe('Dateien · Laptop');

        window.localStorage.setItem('flujo.locale', 'de');
        document.documentElement.dataset.locale = 'de';
        page = await page.reload('/mcp');
        expect(await screen.findByRole('heading', { level: 2, name: 'Dateien' })).toBeInTheDocument();
        const deText = appRows().map(r => r.textContent ?? '').join(' | ');
        expect(deText).toContain('Dateien');
        expect(deText).toContain('Browser');
        expect(deText).toContain('Befehle');
        expect(deText).toContain('FLUJO selbst');
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'Each shipped app says in one sentence what it does',
    async () => {
      const ws = selectFreshWorkspace('shipped-about');
      await seedShippedAppsInWorkspace(ws);
      const page = await mountAppsPage('/mcp');
      try {
        expect(await screen.findByRole('heading', { level: 2, name: 'Files' })).toBeInTheDocument();
        expect(screen.getAllByText('Reads and writes files in the folders you allow.').length).toBeGreaterThanOrEqual(2);
        expect(screen.getByText('Opens web pages, reads them, clicks and fills in forms.')).toBeInTheDocument();
        expect(screen.getByText('Runs programs and commands on this computer, for example to convert or sort files.')).toBeInTheDocument();
        expect(screen.getByText('Lets an agent set up FLUJO for you: agents, automations, apps and settings.')).toBeInTheDocument();
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'Files is the app that is open at first',
    async () => {
      const ws = selectFreshWorkspace('shipped-first');
      await seedShippedAppsInWorkspace(ws);
      const page = await mountAppsPage('/mcp');
      try {
        expect(await screen.findByRole('heading', { level: 2, name: 'Files' })).toBeInTheDocument();
        expect(window.location.search).toBe('');
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'A name a person gives a shipped app stays',
    async () => {
      const ws = selectFreshWorkspace('shipped-rename');
      await seedShippedAppsInWorkspace(ws);
      let page = await mountAppsPage('/mcp?server=filesystem');
      try {
        expect(await screen.findByRole('heading', { level: 2, name: 'Files' })).toBeInTheDocument();
        const nameField = screen.getByRole('textbox', { name: 'Name' });
        fireEvent.change(nameField, { target: { value: 'Workspace Files' } });
        fireEvent.blur(nameField);
        expect(await screen.findByRole('heading', { level: 2, name: 'Workspace Files' })).toBeInTheDocument();

        page = await page.reload('/mcp');
        await waitUntil(() => rowNames().includes('Workspace Files'));
        expect(screen.queryByRole('heading', { level: 2, name: 'Files' })).toBeNull();
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'Agents and addresses use the names filesystem, browser, bash and flujo',
    async () => {
      const ws = selectFreshWorkspace('shipped-ids');
      await seedShippedAppsInWorkspace(ws);
      await inWorkspace(ws, async () => {
        const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
        await flowService.saveFlow(makeAgentFlow('agent-fs', 'File Reader', ['filesystem']));
      });

      let page = await mountAppsPage('/mcp?server=filesystem');
      try {
        expect(await screen.findByRole('heading', { level: 2, name: 'Files' })).toBeInTheDocument();
        expect(await screen.findByRole('link', { name: 'File Reader' })).toBeInTheDocument();
        for (const [id, label] of [['browser', 'Browser'], ['bash', 'Commands'], ['flujo', 'FLUJO itself']] as const) {
          page = await page.reload(`/mcp?server=${id}`);
          expect(await screen.findByRole('heading', { level: 2, name: label })).toBeInTheDocument();
        }
      } finally {
        page.unmount();
      }
    },
  ],

  // === 2. connected-apps-list ===
  [
    'Each row shows the app name and tool, agent and automation counts',
    async () => {
      const ws = selectFreshWorkspace('list-counts');
      const { script } = await writeStdioServer({
        tools: [{ name: 't1' }, { name: 't2' }],
      });
      await inWorkspace(ws, async () => {
        await flujo.withApps(async apps => {
          await apps.updateServerConfig('counter-app', {
            name: 'counter-app',
            transport: 'stdio',
            command: process.execPath,
            args: [script],
            env: {},
            disabled: false,
          }, { add: true });
          await apps.connectServer('counter-app');
          await apps.listServerTools('counter-app');
        });
        const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
        await flowService.saveFlow(makeAgentFlow('agent-c1', 'Counter Agent', ['counter-app']));
        const { getSchedulerService } = flujo.part<typeof import('@/backend/services/scheduler')>('backend/services/scheduler');
        await getSchedulerService().create({
          name: 'Counter Watch',
          flowId: 'agent-c1',
          prompt: 'Watch counter.',
          enabled: true,
          trigger: { type: 'mcp-poll', serverName: 'counter-app', toolName: 't1', args: {}, cron: '0 0 1 1 *', evaluate: { mode: 'on-change' } },
        } as never);
      });

      const page = await mountAppsPage('/mcp');
      try {
        expect(await screen.findByRole('heading', { level: 2, name: 'counter-app' })).toBeInTheDocument();
        const row = document.querySelector<HTMLElement>('[data-app-name="counter-app"]')!;
        expect(row).toHaveTextContent('counter-app');
        await waitFor(() => expect(row).toHaveTextContent('2 tools · used by 1 agent · starts 1 automation'));
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'Rows show Works, Starting, Starts when used, Off and Does not start with reason',
    async () => {
      const ws = selectFreshWorkspace('list-states');
      const { script } = await writeStdioServer();
      const { script: slowScript } = await writeStdioServer({ delayInitMs: 1_500 });
      await inWorkspace(ws, async () => {
        await flujo.withApps(async apps => {
          await apps.updateServerConfig('app-works', {
            name: 'app-works', transport: 'stdio', command: process.execPath, args: [script], env: {}, disabled: false,
          }, { add: true });
          await apps.connectServer('app-works');

          await apps.updateServerConfig('app-resting', {
            name: 'app-resting', transport: 'stdio', command: process.execPath, args: [script], env: {}, disabled: true,
          }, { add: true });
          const { saveItem, loadItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
          const stored = await loadItem<Record<string, MCPServerConfig>>(StorageKey.MCP_SERVERS, {});
          stored['app-resting'] = { ...stored['app-resting'], disabled: false };
          await saveItem(StorageKey.MCP_SERVERS, stored);

          await apps.updateServerConfig('app-off', {
            name: 'app-off', transport: 'stdio', command: process.execPath, args: [script], env: {}, disabled: true,
          }, { add: true });

          await apps.updateServerConfig('app-broken', {
            name: 'app-broken', transport: 'stdio', command: 'python3', args: ['/no-such-dir/missing.py'], env: {}, disabled: false,
          }, { add: true });
          await apps.connectServer('app-broken').catch(() => undefined);

          await apps.updateServerConfig('app-starting', {
            name: 'app-starting', transport: 'stdio', command: process.execPath, args: [slowScript], env: {}, disabled: true,
          }, { add: true });
          const stored2 = await loadItem<Record<string, MCPServerConfig>>(StorageKey.MCP_SERVERS, {});
          stored2['app-starting'] = { ...stored2['app-starting'], disabled: false };
          await saveItem(StorageKey.MCP_SERVERS, stored2);
          void apps.connectServer('app-starting');
        });
      });

      const page = await mountAppsPage('/mcp');
      try {
        await waitUntil(() => rowNames().length === 5);
        const byName = (n: string) => document.querySelector<HTMLElement>(`[data-app-name="${n}"]`)!;
        await waitUntil(() => (byName('app-works').textContent ?? '').includes('Works'));
        expect(byName('app-starting')).toHaveTextContent('Starting');
        expect(byName('app-resting')).toHaveTextContent('Starts when used');
        expect(byName('app-off')).toHaveTextContent('Off');
        await waitUntil(() => (byName('app-broken').textContent ?? '').includes('Does not start'));
        expect(byName('app-broken').textContent).toMatch(/missing\.py|cannot find the program/i);

        // Next use starts the resting app:
        const callRes = await pageMcp().callTool('app-resting', 'ping_info', {});
        expect(callRes.success).toBe(true);
        await waitUntil(() => (byName('app-resting').textContent ?? '').includes('Works'));
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'Starred apps come first, then the others, then folders as headings',
    async () => {
      const ws = selectFreshWorkspace('list-order');
      await inWorkspace(ws, async () => {
        await flujo.withApps(async apps => {
          await apps.updateServerConfig('alpha', { name: 'alpha', transport: 'stdio', command: 'node', args: [], env: {}, disabled: true }, { add: true });
          await apps.updateServerConfig('zeta', { name: 'zeta', transport: 'stdio', command: 'node', args: [], env: {}, disabled: true, favorite: true }, { add: true });
          await apps.updateServerConfig('beta', { name: 'beta', transport: 'stdio', command: 'node', args: [], env: {}, disabled: true, folder: 'Work' }, { add: true });
        });
      });
      const page = await mountAppsPage('/mcp');
      try {
        await waitUntil(() => rowNames().length === 3);
        expect(rowNames()).toEqual(['zeta', 'alpha', 'beta']);
        expect(screen.getByRole('heading', { level: 2, name: 'Work' })).toBeInTheDocument();
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'Search looks at the name, the folder and the address',
    async () => {
      const ws = selectFreshWorkspace('list-search');
      await inWorkspace(ws, async () => {
        await flujo.withApps(async apps => {
          await apps.updateServerConfig(' invoices ', { name: 'invoices', transport: 'stdio', command: 'node', args: [], env: {}, disabled: true }, { add: true });
          await apps.updateServerConfig('planner', { name: 'planner', transport: 'stdio', command: 'node', args: [], env: {}, disabled: true, folder: 'FinanceDesk' }, { add: true });
          await apps.updateServerConfig('remote-crm', { name: 'remote-crm', transport: 'streamable', serverUrl: 'https://crm-unique.example/mcp', disabled: true }, { add: true });
        });
      });
      const page = await mountAppsPage('/mcp');
      try {
        await waitUntil(() => rowNames().length === 3);
        const searchBox = screen.getByRole('searchbox', { name: 'Search' });
        fireEvent.change(searchBox, { target: { value: 'invoi' } });
        expect(rowNames()).toEqual(['invoices']);
        fireEvent.change(searchBox, { target: { value: 'financedesk' } });
        expect(rowNames()).toEqual(['planner']);
        fireEvent.change(searchBox, { target: { value: 'crm-unique.example' } });
        expect(rowNames()).toEqual(['remote-crm']);
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'Show offers All, By name, By state and By where it runs, remembered locally',
    async () => {
      const ws = selectFreshWorkspace('list-views');
      await inWorkspace(ws, async () => {
        await flujo.withApps(async apps => {
          await apps.updateServerConfig('local-one', { name: 'local-one', transport: 'stdio', command: 'node', args: [], env: {}, disabled: true }, { add: true });
          await apps.updateServerConfig('remote-one', { name: 'remote-one', transport: 'streamable', serverUrl: 'https://remote.example/mcp', disabled: false }, { add: true });
        });
      });
      let page = await mountAppsPage('/mcp');
      try {
        await waitUntil(() => rowNames().length === 2);
        fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Show' }));
        const optionNames = screen.getAllByRole('option').map(o => o.textContent);
        expect(optionNames).toEqual(['All', 'By name', 'By state', 'By where it runs']);
        fireEvent.click(screen.getByRole('option', { name: 'By where it runs' }));
        expect(await screen.findByRole('heading', { level: 2, name: 'On the computer of FLUJO' })).toBeInTheDocument();
        expect(screen.getByRole('heading', { level: 2, name: 'Somewhere else' })).toBeInTheDocument();

        page = await page.reload('/mcp');
        expect(await screen.findByRole('heading', { level: 2, name: 'On the computer of FLUJO' })).toBeInTheDocument();
        expect(screen.getByRole('combobox', { name: 'Show' })).toHaveTextContent('By where it runs');
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'Changes from another window or agent show by themselves',
    async () => {
      const ws = selectFreshWorkspace('list-live');
      await inWorkspace(ws, async () => {
        await flujo.withApps(apps =>
          apps.updateServerConfig('initial-app', { name: 'initial-app', transport: 'stdio', command: 'node', args: [], env: {}, disabled: true }, { add: true }),
        );
      });
      const page = await mountAppsPage('/mcp');
      try {
        await waitUntil(() => rowNames().includes('initial-app'));
        const res = await fetch('/api/mcp/servers', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'added-elsewhere', transport: 'stdio', command: 'node', args: [], env: {}, disabled: true }),
        });
        expect(res.status).toBe(201);
        await waitUntil(() => rowNames().includes('added-elsewhere'));
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'Without any app the page shows one sentence and Add an app',
    async () => {
      selectFreshWorkspace('list-empty');
      const page = await mountAppsPage('/mcp');
      try {
        expect(await screen.findByText('An app gives your agents something to work with, such as your mail or your files.')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Add an app' })).toBeInTheDocument();
      } finally {
        page.unmount();
      }
    },
  ],

  // === 3. connected-apps-connect-wizard ===
  [
    'Add an app opens a side sheet with one paste-and-search field',
    async () => {
      selectFreshWorkspace('wizard-open');
      const page = await mountAppsPage('/mcp');
      try {
        fireEvent.click(await screen.findByRole('button', { name: 'Add an app' }));
        const dialog = await screen.findByRole('dialog', { name: 'Add an app' });
        expect(within(dialog).getByRole('textbox', { name: 'What do you need? Or paste an address, a GitHub link or a command' })).toBeInTheDocument();
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'FLUJO says what it recognized in pasted links, commands or configs, and Enter acts',
    async () => {
      selectFreshWorkspace('wizard-paste');
      const page = await mountAppsPage('/mcp?add=menu');
      try {
        const field = await screen.findByRole('textbox', { name: 'What do you need? Or paste an address, a GitHub link or a command' });
        fireEvent.change(field, { target: { value: 'https://github.com/acme/sample-mcp' } });
        expect(await screen.findByRole('button', { name: /^Get this app from GitHub/ })).toBeInTheDocument();

        fireEvent.change(field, { target: { value: 'https://api.example.com/mcp' } });
        expect(await screen.findByRole('button', { name: /^Add the app at this address/ })).toBeInTheDocument();

        fireEvent.change(field, { target: { value: 'npx -y @acme/weather-mcp' } });
        expect(await screen.findByRole('button', { name: /^Add the app this command starts/ })).toBeInTheDocument();

        const pastedJson = JSON.stringify({ mcpServers: { 'pasted-alpha': { url: 'https://alpha.example/mcp' } } });
        fireEvent.change(field, { target: { value: pastedJson } });
        expect(await screen.findByRole('button', { name: /^Add everything in this text/ })).toBeInTheDocument();
        fireEvent.keyDown(field, { key: 'Enter' });
        await waitUntil(() => rowNames().includes('pasted-alpha'));
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'Ready-made apps stand below in the user language, led by common needs and search',
    async () => {
      const ws = selectFreshWorkspace('wizard-ready');
      await inWorkspace(ws, async () => {
        const { saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
        await saveItem(StorageKey.SPOTLIGHT_SERVERS, {
          updatedAt: Date.now(),
          entries: [
            {
              url: 'https://registry.modelcontextprotocol.io/v0.1/servers/com.zapier%2Fmcp/versions/latest',
              result: {
                server: {
                  name: 'com.zapier/mcp',
                  title: 'Zapier MCP',
                  description: 'English mail description',
                  version: '1.0.0',
                  remotes: [{ type: 'streamable-http', url: 'https://mcp.zapier.com/api/mcp' }],
                },
                _meta: {},
              },
            },
            {
              url: 'https://registry.modelcontextprotocol.io/v0.1/servers/ai.keenable%2Fweb-search/versions/latest',
              result: {
                server: {
                  name: 'ai.keenable/web-search',
                  title: 'Keenable Web Search',
                  description: 'English web search description',
                  version: '1.0.0',
                  remotes: [{ type: 'streamable-http', url: 'https://mcp.keenable.ai/mcp' }],
                },
                _meta: {},
              },
            },
          ],
        });
      });
      getSeams().registryResponse = {
        servers: [
          {
            server: {
              name: 'io.acme/postfach-helper',
              title: 'Open Market Postfach',
              description: 'From the open market',
              version: '1.0.0',
              remotes: [{ type: 'streamable-http', url: 'https://postfach.example/mcp' }],
            },
            _meta: {},
          },
        ],
        metadata: {},
      };

      window.localStorage.setItem('flujo.locale', 'de');
      document.documentElement.dataset.locale = 'de';
      const page = await mountAppsPage('/mcp?add=menu');
      try {
        const readySection = await screen.findByRole('region', { name: 'Fertige Apps' });
        const buttons = within(readySection).getAllByRole('button');
        expect(buttons[0]).toHaveTextContent('E-Mail und Kalender');
        expect(buttons[1]).toHaveTextContent('Suche im Internet');

        const field = screen.getByRole('textbox', { name: /^Was brauchst du\?/ });
        fireEvent.change(field, { target: { value: 'Postfach' } });
        await waitFor(() => expect(within(screen.getByRole('region', { name: 'Fertige Apps' })).getAllByRole('button')[0]).toHaveTextContent('E-Mail und Kalender'));
        const marketSection = await screen.findByRole('region', { name: 'Im offenen Markt gefunden' });
        expect(await within(marketSection).findByText('Open Market Postfach')).toBeInTheDocument();
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'An app offer shows what runs or where it connects and any unverified-maker note',
    async () => {
      selectFreshWorkspace('wizard-offer');
      getSeams().registryResponse = {
        servers: [
          {
            server: {
              name: 'io.community/unverified-notes',
              title: 'Community Notes',
              description: 'Notes server',
              version: '1.0.0',
              packages: [
                {
                  registryType: 'npm',
                  identifier: '@community/unverified-notes',
                  transport: { type: 'stdio' },
                  environmentVariables: [{ name: 'NOTES_API_TOKEN', isRequired: true, isSecret: true }],
                },
              ],
            },
            _meta: {},
          },
        ],
        metadata: {},
      };

      const page = await mountAppsPage('/mcp?add=menu');
      try {
        const field = await screen.findByRole('textbox', { name: 'What do you need? Or paste an address, a GitHub link or a command' });
        fireEvent.change(field, { target: { value: 'Community Notes' } });
        fireEvent.click(await screen.findByRole('button', { name: /^Community Notes/ }));
        expect(await screen.findByText('Starts on the computer of FLUJO:')).toBeInTheDocument();
        expect(screen.getByText('npx -y @community/unverified-notes')).toBeInTheDocument();
        expect(screen.getByText('Nobody has checked who makes this app. Add it only if you trust the maker.')).toBeInTheDocument();
        expect(screen.getByText('You can also enter this later.')).toBeInTheDocument();
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'Let an AI find and set it up and Enter everything myself stand below',
    async () => {
      const ws = selectFreshWorkspace('wizard-below');
      await inWorkspace(ws, async () => {
        const { saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
        await saveItem(StorageKey.SPOTLIGHT_SERVERS, {
          updatedAt: Date.now(),
          entries: [
            {
              url: 'https://registry.modelcontextprotocol.io/v0.1/servers/ai.keenable%2Fweb-search/versions/latest',
              result: {
                server: {
                  name: 'ai.keenable/web-search',
                  title: 'Web Search',
                  description: 'Search',
                  version: '1.0.0',
                  remotes: [{ type: 'streamable-http', url: 'https://mcp.keenable.ai/mcp' }],
                },
                _meta: {},
              },
            },
          ],
        });
      });

      const page = await mountAppsPage('/mcp?add=menu');
      try {
        const field = await screen.findByRole('textbox', { name: 'What do you need? Or paste an address, a GitHub link or a command' });
        const aiBtn = await screen.findByRole('button', { name: /^Let an AI find and set it up/ });
        const myselfBtn = screen.getByRole('button', { name: /^Enter everything myself/ });
        const readyRegion = await screen.findByRole('region', { name: 'Ready-made' });

        expect(field.compareDocumentPosition(aiBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(field.compareDocumentPosition(myselfBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(aiBtn.compareDocumentPosition(readyRegion) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(myselfBtn.compareDocumentPosition(readyRegion) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      } finally {
        page.unmount();
      }
    },
  ],

  // === 4. connected-apps-setup-dialog ===
  [
    'The technical form opens only from Enter everything myself or Technical details',
    async () => {
      const ws = selectFreshWorkspace('setup-only');
      await inWorkspace(ws, async () => {
        await flujo.withApps(apps =>
          apps.updateServerConfig('plain-app', { name: 'plain-app', transport: 'stdio', command: 'node', args: [], env: {}, disabled: true }, { add: true }),
        );
      });
      const page = await mountAppsPage('/mcp?server=plain-app');
      try {
        expect(await screen.findByRole('heading', { level: 2, name: 'plain-app' })).toBeInTheDocument();
        expect(screen.queryByRole('textbox', { name: 'Command' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Technical details' }));
        expect(await screen.findByRole('textbox', { name: 'Command' })).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Add an app' }));
        const dialog = await screen.findByRole('dialog', { name: 'Add an app' });
        expect(within(dialog).queryByRole('textbox', { name: 'Command' })).toBeNull();
        fireEvent.click(within(dialog).getByRole('button', { name: /^Enter everything myself/ }));
        expect(await within(dialog).findByRole('textbox', { name: 'Command' })).toBeInTheDocument();
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'Technical form edits transport, command, line-separated arguments, folder, address, headers and values',
    async () => {
      selectFreshWorkspace('setup-fields');
      const { dir, script } = await writeStdioServer();
      const page = await mountAppsPage('/mcp?add=myself');
      try {
        const dialog = await screen.findByRole('dialog', { name: 'Add an app' });
        expect(await within(dialog).findByRole('heading', { name: 'Enter everything myself' })).toBeInTheDocument();
        fireEvent.change(within(dialog).getByRole('textbox', { name: 'Name' }), { target: { value: 'custom-stdio' } });
        fireEvent.change(within(dialog).getByRole('textbox', { name: 'Command' }), { target: { value: process.execPath } });
        fireEvent.change(within(dialog).getByRole('textbox', { name: 'Arguments' }), { target: { value: `${script}\n--alpha\n--beta` } });
        fireEvent.change(within(dialog).getByRole('textbox', { name: 'Folder it starts in' }), { target: { value: dir } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Add a value' }));
        fireEvent.change(within(dialog).getAllByRole('textbox', { name: 'Name' }).at(-1)!, { target: { value: 'GREETING' } });
        fireEvent.change(within(dialog).getByRole('textbox', { name: 'Value' }), { target: { value: 'FromForm' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));

        expect(await screen.findByRole('heading', { level: 2, name: 'custom-stdio' })).toBeInTheDocument();
        const res = await pageMcp().callTool('custom-stdio', 'ping_info', {});
        expect(JSON.stringify(res.data)).toContain('greeting=FromForm');
        expect(JSON.stringify(res.data)).toContain('argv=--alpha,--beta');
        expect(JSON.stringify(res.data)).toContain(path.basename(dir));

        // Add remote transports (HTTP, SSE, WebSocket) with address and headers
        fireEvent.click(screen.getByRole('button', { name: 'Add an app' }));
        const addDialog = await screen.findByRole('dialog', { name: 'Add an app' });
        fireEvent.click(within(addDialog).getByRole('button', { name: /^Enter everything myself/ }));
        const techDialog = await screen.findByRole('dialog', { name: 'Add an app' });
        await within(techDialog).findByRole('heading', { name: 'Enter everything myself' });
        fireEvent.mouseDown(within(techDialog).getByRole('combobox', { name: 'How FLUJO reaches it' }));
        expect(screen.getAllByRole('option').map(o => o.textContent)).toEqual([
          'FLUJO starts a program',
          'An address (HTTP)',
          'An address (older way, SSE)',
          'An address (WebSocket)',
        ]);
        fireEvent.click(screen.getByRole('option', { name: 'An address (HTTP)' }));
        fireEvent.change(within(techDialog).getByRole('textbox', { name: 'Name' }), { target: { value: 'custom-http' } });
        fireEvent.change(within(techDialog).getByRole('textbox', { name: 'Address' }), { target: { value: 'https://custom-http.example/mcp' } });
        fireEvent.click(within(techDialog).getByRole('button', { name: 'Add a header' }));
        fireEvent.change(within(techDialog).getAllByRole('textbox', { name: 'Name' }).at(-1)!, { target: { value: 'X-Tenant' } });
        fireEvent.change(within(techDialog).getByRole('textbox', { name: 'Value' }), { target: { value: 'acme' } });
        fireEvent.click(within(techDialog).getByRole('button', { name: 'Add' }));

        expect(await screen.findByRole('heading', { level: 2, name: 'custom-http' })).toBeInTheDocument();
        // Edit address under Technical details -> Save and restart
        fireEvent.click(screen.getByRole('button', { name: 'Technical details' }));
        const addrInput = await screen.findByRole('textbox', { name: 'Address' });
        fireEvent.change(addrInput, { target: { value: 'https://custom-http-v2.example/mcp' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save and restart' }));
        await waitUntil(async () => {
          const cfgs = await pageMcp().loadServerConfigs();
          return Array.isArray(cfgs) && cfgs.some(c => c.name === 'custom-http' && 'serverUrl' in c && c.serverUrl === 'https://custom-http-v2.example/mcp');
        });
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'Missing required technical fields are reported at their field',
    async () => {
      selectFreshWorkspace('setup-missing');
      const page = await mountAppsPage('/mcp?add=myself');
      try {
        const dialog = await screen.findByRole('dialog', { name: 'Add an app' });
        await within(dialog).findByRole('heading', { name: 'Enter everything myself' });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
        expect(within(dialog).getByRole('textbox', { name: 'Name' })).toHaveAccessibleDescription('Give the app a name.');
        expect(within(dialog).getByRole('textbox', { name: 'Command' })).toHaveAccessibleDescription('Enter the program FLUJO should start.');

        fireEvent.mouseDown(within(dialog).getByRole('combobox', { name: 'How FLUJO reaches it' }));
        fireEvent.click(screen.getByRole('option', { name: 'An address (HTTP)' }));
        expect(within(dialog).getByRole('textbox', { name: 'Address' })).toHaveAccessibleDescription(/Enter a whole address/);
      } finally {
        page.unmount();
      }
    },
  ],

  // === 5. connected-apps-on-this-computer ===
  [
    'Browser and screen sheet configures Use a browser and See the screen defaults',
    async () => {
      const ws = selectFreshWorkspace('comp-defaults');
      await seedShippedAppsInWorkspace(ws);
      getSeams().hasDesktop = true;

      let page = await mountAppsPage('/mcp');
      try {
        expect(await screen.findByRole('heading', { level: 2, name: 'Files' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'More for this list' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Browser and screen' }));
        const sheet = await screen.findByRole('dialog', { name: 'Browser and screen' });
        const browserCombo = await within(sheet).findByRole('combobox', { name: 'Use a browser' });
        const screenCombo = within(sheet).getByRole('combobox', { name: 'See the screen' });
        expect(browserCombo).toHaveTextContent('Allow every agent');
        expect(screenCombo).toHaveTextContent('Ask me first');

        fireEvent.mouseDown(browserCombo);
        fireEvent.click(screen.getByRole('option', { name: 'Ask me first' }));
        await waitFor(() => expect(within(sheet).getByRole('combobox', { name: 'Use a browser' })).toHaveTextContent('Ask me first'));

        page = await page.reload('/mcp');
        fireEvent.click(await screen.findByRole('button', { name: 'More for this list' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Browser and screen' }));
        const reopened = await screen.findByRole('dialog', { name: 'Browser and screen' });
        expect(await within(reopened).findByRole('combobox', { name: 'Use a browser' })).toHaveTextContent('Ask me first');
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'Agents allowed one by one are listed in Browser and screen and removable',
    async () => {
      const ws = selectFreshWorkspace('comp-agents');
      await seedShippedAppsInWorkspace(ws);
      await inWorkspace(ws, async () => {
        const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
        await flowService.saveFlow(makeAgentFlow('scout-agent', 'Web Scout', ['browser']));
        const { setAgentPermission } = flujo.part<typeof import('@/backend/services/agentPermissions')>('backend/services/agentPermissions');
        await setAgentPermission('browser', { everyone: false, agents: ['scout-agent'] });
      });

      const page = await mountAppsPage('/mcp');
      try {
        expect(await screen.findByRole('heading', { level: 2, name: 'Files' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'More for this list' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Browser and screen' }));
        const sheet = await screen.findByRole('dialog', { name: 'Browser and screen' });
        const chipLabel = await within(sheet).findByText('Web Scout');
        const chip = chipLabel.closest('.MuiChip-root')!;
        fireEvent.keyDown(chip, { key: 'Delete' });
        fireEvent.keyUp(chip, { key: 'Delete' });
        await waitFor(() => expect(within(sheet).queryByText('Web Scout')).toBeNull());

        const check = await (await fetch('/api/agent-permissions')).json() as { browser: { agents: unknown[] } };
        expect(check.browser.agents).toEqual([]);
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'With Ask me first, chat asks to allow for this agent, always or not now',
    async () => {
      const ws = selectFreshWorkspace('comp-chat-ask');
      await ensurePlayedModelInWorkspace(ws);
      const { script } = await writeStdioServer({ tools: [{ name: 'browser_open', description: 'Open web page' }] });
      await inWorkspace(ws, async () => {
        const { SHIPPED_MCP_SERVERS, createShippedServerConfig } =
          flujo.part<typeof import('@/backend/services/mcp/shippedServers')>('backend/services/mcp/shippedServers');
        const browserDesc = SHIPPED_MCP_SERVERS.find(d => d.defaultName === 'browser')!;
        await flujo.withApps(apps =>
          apps.updateServerConfig('browser', {
            ...createShippedServerConfig(browserDesc),
            command: process.execPath,
            args: [script],
            disabled: false,
          }, { add: true }),
        );
        const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
        await flowService.saveFlow(makeAgentFlow('browser-agent', 'Browser Agent', ['browser']));
        const { setAgentPermission } = flujo.part<typeof import('@/backend/services/agentPermissions')>('backend/services/agentPermissions');
        await setAgentPermission('browser', { everyone: false, agents: [] });
      });

      const chatId = 'chat-browser-ask';
      const setup: ChatSetup = {
        answerer: { kind: 'agent', id: 'browser-agent', name: 'Browser Agent' },
        apps: [],
        level: 'never',
      };
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chatId, { clientId: 'cb1', text: 'OPEN_BROWSER_NOW', when: 'now', setup });
      await flujo.ai.goOn('OPEN_BROWSER_NOW', [{ name: encodeTool('browser', 'browser_open'), args: {} }]);

      const chatView = await mountChatPage(chatId);
      try {
        const region = await screen.findByRole('region', { name: 'This agent wants to use a browser.' });
        expect(within(region).getByRole('button', { name: 'Allow for this agent' })).toBeInTheDocument();
        expect(within(region).getByRole('button', { name: 'Always allow' })).toBeInTheDocument();
        expect(within(region).getByRole('button', { name: 'Not now' })).toBeInTheDocument();

        fireEvent.click(within(region).getByRole('button', { name: 'Allow for this agent' }));
        await flujo.ai.goOn('pid=', 'Opened the browser.');
        flujo.ai.thinks = false;
        await waitUntil(async () => {
          const opened = await flujo.api().openChat(chatId, { limit: 50 });
          return opened.messages.some(m => m.content === 'Opened the browser.');
        });
      } finally {
        chatView.unmount();
      }
    },
  ],
  [
    'Unavailable computer choices show no-screen, reachable-from-outside or administrator reason instead',
    async () => {
      const ws = selectFreshWorkspace('comp-unavail');
      await seedShippedAppsInWorkspace(ws);
      getSeams().hasDesktop = false;
      const prevBrowser = process.env.FLUJO_BROWSER_ENABLED;
      const prevSandboxPublic = process.env.FLUJO_MCP_APP_SANDBOX_PUBLIC_URL;

      let page = await mountAppsPage('/mcp');
      try {
        process.env.FLUJO_BROWSER_ENABLED = '0';
        expect(await screen.findByRole('heading', { level: 2, name: 'Files' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'More for this list' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Browser and screen' }));
        let sheet = await screen.findByRole('dialog', { name: 'Browser and screen' });
        expect(await within(sheet).findByText('Turned off by the administrator where FLUJO is started.')).toBeInTheDocument();
        expect(within(sheet).getByText('Not possible here: this machine has no screen FLUJO can see.')).toBeInTheDocument();

        delete process.env.FLUJO_BROWSER_ENABLED;
        getSeams().hasDesktop = true;
        process.env.FLUJO_MCP_APP_SANDBOX_PUBLIC_URL = 'https://sandbox.example.test';
        page = await page.reload('/mcp');
        fireEvent.click(await screen.findByRole('button', { name: 'More for this list' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Browser and screen' }));
        sheet = await screen.findByRole('dialog', { name: 'Browser and screen' });
        expect(await within(sheet).findByText('Off, because other computers can reach this FLUJO.')).toBeInTheDocument();
      } finally {
        if (prevBrowser === undefined) delete process.env.FLUJO_BROWSER_ENABLED;
        else process.env.FLUJO_BROWSER_ENABLED = prevBrowser;
        if (prevSandboxPublic === undefined) delete process.env.FLUJO_MCP_APP_SANDBOX_PUBLIC_URL;
        else process.env.FLUJO_MCP_APP_SANDBOX_PUBLIC_URL = prevSandboxPublic;
        page.unmount();
      }
    },
  ],

  // === 6. connected-apps-source-check ===
  [
    'Check its code first appears on GitHub and market app pages',
    async () => {
      selectFreshWorkspace('src-where');
      getSeams().registryResponse = {
        servers: [
          {
            server: {
              name: 'io.acme/repo-offer',
              title: 'Repo Market App',
              description: 'Has GitHub repo',
              version: '1.0.0',
              repository: { url: 'https://github.com/acme/repo-offer', source: 'github' },
              remotes: [{ type: 'streamable-http', url: 'https://repo-offer.example/mcp' }],
            },
            _meta: {},
          },
        ],
        metadata: {},
      };

      let page = await mountAppsPage('/mcp?add=menu');
      try {
        const field = await screen.findByRole('textbox', { name: 'What do you need? Or paste an address, a GitHub link or a command' });
        fireEvent.change(field, { target: { value: 'https://github.com/acme/repo-direct' } });
        fireEvent.click(await screen.findByRole('button', { name: /^Get this app from GitHub/ }));
        expect(await screen.findByRole('button', { name: 'Check its code first' })).toBeInTheDocument();

        page = await page.reload('/mcp?add=menu');
        const field2 = await screen.findByRole('textbox', { name: 'What do you need? Or paste an address, a GitHub link or a command' });
        fireEvent.change(field2, { target: { value: 'Repo Market App' } });
        fireEvent.click(await screen.findByRole('button', { name: /^Repo Market App/ }));
        expect(await screen.findByRole('button', { name: 'Check its code first' })).toBeInTheDocument();
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'Source check shows Docker state, Prepare the check progress, and continues after leaving',
    async () => {
      selectFreshWorkspace('src-docker');
      let currentState: Record<string, unknown> = { state: 'no-docker' };
      getSeams().scannerState = async () => currentState;
      getSeams().prepareScanner = async () => {
        currentState = { state: 'preparing', done: 3, steps: 11 };
        return currentState;
      };

      let page = await mountAppsPage('/mcp?add=menu');
      try {
        const openRepo = async () => {
          const field = await screen.findByRole('textbox', { name: 'What do you need? Or paste an address, a GitHub link or a command' });
          fireEvent.change(field, { target: { value: 'https://github.com/acme/check-docker' } });
          fireEvent.click(await screen.findByRole('button', { name: /^Get this app from GitHub/ }));
          fireEvent.click(await screen.findByRole('button', { name: 'Check its code first' }));
        };

        await openRepo();
        expect(await screen.findByText(/Docker is not installed/)).toBeInTheDocument();

        currentState = { state: 'docker-stopped' };
        fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
        expect(await screen.findByText(/Docker is installed, but not running/)).toBeInTheDocument();

        currentState = { state: 'not-prepared' };
        fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
        expect(await screen.findByText(/Docker is ready/)).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Prepare the check' }));
        expect(await screen.findByText('3 of 11 steps done')).toBeInTheDocument();

        // Leave the page while preparation continues on the backend, then return when ready
        page.unmount();
        currentState = { state: 'ready' };
        page = await mountAppsPage('/mcp?add=menu');
        await openRepo();
        expect(await screen.findByRole('button', { name: 'Check the source text' })).toBeEnabled();
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'Check the source text appears when ready and notes large projects take fifteen minutes',
    async () => {
      selectFreshWorkspace('src-quarter');
      getSeams().scannerState = async () => ({ state: 'ready' });
      let finishReview!: () => void;
      getSeams().reviewRepo = () =>
        new Promise(resolve => {
          finishReview = () => resolve({ status: 'cancelled', message: '', limitations: [] });
        });

      const page = await mountAppsPage('/mcp?add=menu');
      try {
        const field = await screen.findByRole('textbox', { name: 'What do you need? Or paste an address, a GitHub link or a command' });
        fireEvent.change(field, { target: { value: 'https://github.com/acme/large-repo' } });
        fireEvent.click(await screen.findByRole('button', { name: /^Get this app from GitHub/ }));
        fireEvent.click(await screen.findByRole('button', { name: 'Check its code first' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Check the source text' }));
        expect(await screen.findByText('A large project can take a quarter of an hour.')).toBeInTheDocument();
        await waitUntil(() => typeof finishReview === 'function');
        finishReview();
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'Left-out files stand under What could not be checked, grouped by reason',
    async () => {
      selectFreshWorkspace('src-leftout');
      getSeams().scannerState = async () => ({ state: 'ready' });
      getSeams().reviewRepo = async () => ({
        status: 'partial',
        message: '',
        source: { repositoryUrl: 'https://github.com/acme/leftout', revision: 'a'.repeat(40), digest: 'b'.repeat(64), fileCount: 3, bytes: 300 },
        scanner: { name: 'SkillSpector', version: '2.12.0', imageId: `sha256:${'c'.repeat(64)}`, mode: 'static', dependencyLookup: 'offline' },
        risk: { severity: 'LOW', score: 5 },
        findings: [],
        limitations: ['Static analysis only.'],
        leftOut: [
          { path: 'huge.bin', why: 'too-large' },
          { path: 'also-huge.bin', why: 'too-large' },
          { path: 'external-link', why: 'link' },
        ],
      });

      const page = await mountAppsPage('/mcp?add=menu');
      try {
        const field = await screen.findByRole('textbox', { name: 'What do you need? Or paste an address, a GitHub link or a command' });
        fireEvent.change(field, { target: { value: 'https://github.com/acme/leftout' } });
        fireEvent.click(await screen.findByRole('button', { name: /^Get this app from GitHub/ }));
        fireEvent.click(await screen.findByRole('button', { name: 'Check its code first' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Check the source text' }));
        expect(await screen.findByText('What could not be checked')).toBeInTheDocument();
        expect(screen.getByText('Too large: huge.bin and also-huge.bin')).toBeInTheDocument();
        expect(screen.getByText('Links to other files or projects: external-link')).toBeInTheDocument();
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'When GitHub rate-limits requests, the panel says from when it works again',
    async () => {
      selectFreshWorkspace('src-ratelimit');
      getSeams().scannerState = async () => ({ state: 'ready' });
      getSeams().reviewRepo = async () => ({
        status: 'unavailable',
        message: '',
        githubAgainAt: Date.now() + 15 * 60_000,
        limitations: [],
      });

      const page = await mountAppsPage('/mcp?add=menu');
      try {
        const field = await screen.findByRole('textbox', { name: 'What do you need? Or paste an address, a GitHub link or a command' });
        fireEvent.change(field, { target: { value: 'https://github.com/acme/ratelimited' } });
        fireEvent.click(await screen.findByRole('button', { name: /^Get this app from GitHub/ }));
        fireEvent.click(await screen.findByRole('button', { name: 'Check its code first' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Check the source text' }));
        expect(await screen.findByText(/^GitHub answers only a certain number of questions an hour, and they are used up\. Try again after .+, or connect the app without this check\.$/)).toBeInTheDocument();
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'You can connect the app without this check stands beside every state that cannot',
    async () => {
      selectFreshWorkspace('src-without');
      let currentState: Record<string, unknown> = { state: 'no-docker' };
      getSeams().scannerState = async () => currentState;

      const page = await mountAppsPage('/mcp?add=menu');
      try {
        const field = await screen.findByRole('textbox', { name: 'What do you need? Or paste an address, a GitHub link or a command' });
        fireEvent.change(field, { target: { value: 'https://github.com/acme/without-check' } });
        fireEvent.click(await screen.findByRole('button', { name: /^Get this app from GitHub/ }));
        fireEvent.click(await screen.findByRole('button', { name: 'Check its code first' }));

        for (const st of [{ state: 'no-docker' as const }, { state: 'docker-stopped' as const }, { state: 'not-prepared' as const }]) {
          currentState = st;
          const again = screen.queryByRole('button', { name: 'Check again' });
          if (again) fireEvent.click(again);
          expect(await screen.findByText('You can connect the app without this check.')).toBeInTheDocument();
          expect(screen.getByRole('button', { name: 'Add' })).toBeEnabled();
        }
      } finally {
        page.unmount();
      }
    },
  ],

  // === 7. connected-apps-same-name ===
  [
    'A second app with the same name gets name-2, shown beside name, with Undo',
    async () => {
      const ws = selectFreshWorkspace('same-add');
      const { script } = await writeStdioServer();
      await inWorkspace(ws, async () => {
        await flujo.withApps(apps =>
          apps.updateServerConfig('echo', {
            name: 'echo', transport: 'stdio', command: process.execPath, args: [script], env: { GREETING: 'Original' }, disabled: false,
          }, { add: true }),
        );
      });

      const page = await mountAppsPage('/mcp?add=myself');
      try {
        const dialog = await screen.findByRole('dialog', { name: 'Add an app' });
        await within(dialog).findByRole('heading', { name: 'Enter everything myself' });
        fireEvent.change(within(dialog).getByRole('textbox', { name: 'Name' }), { target: { value: 'echo' } });
        fireEvent.change(within(dialog).getByRole('textbox', { name: 'Command' }), { target: { value: process.execPath } });
        fireEvent.change(within(dialog).getByRole('textbox', { name: 'Arguments' }), { target: { value: script } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));

        expect(await screen.findByRole('heading', { level: 2, name: 'echo (echo-2)' })).toBeInTheDocument();
        expect(screen.getByText('There already is an app called echo, so this one is echo-2.')).toBeInTheDocument();

        // First app keeps its settings, and tools/agents use echo-2
        const firstCall = await pageMcp().callTool('echo', 'ping_info', {});
        expect(JSON.stringify(firstCall.data)).toContain('greeting=Original');
        const secondCall = await pageMcp().callTool('echo-2', 'ping_info', {});
        expect(secondCall.success).toBe(true);

        fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
        await waitUntil(() => !rowNames().includes('echo-2'));
        expect(rowNames()).toEqual(['echo']);
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'Renaming an app to a name already in use gives it a numbered name',
    async () => {
      const ws = selectFreshWorkspace('same-rename');
      await inWorkspace(ws, async () => {
        await flujo.withApps(async apps => {
          await apps.updateServerConfig('alpha', { name: 'alpha', transport: 'stdio', command: 'node', args: [], env: { KEEP: 'yes' }, disabled: true }, { add: true });
          await apps.updateServerConfig('beta', { name: 'beta', transport: 'stdio', command: 'node', args: [], env: {}, disabled: true }, { add: true });
        });
      });

      const page = await mountAppsPage('/mcp?server=beta');
      try {
        expect(await screen.findByRole('heading', { level: 2, name: 'beta' })).toBeInTheDocument();
        const nameField = screen.getByRole('textbox', { name: 'Name' });
        fireEvent.change(nameField, { target: { value: 'alpha' } });
        fireEvent.blur(nameField);

        expect(await screen.findByRole('heading', { level: 2, name: 'alpha (alpha-2)' })).toBeInTheDocument();
        expect(rowNames()).toEqual(['alpha', 'alpha-2']);
        const cfgs = await pageMcp().loadServerConfigs();
        expect(Array.isArray(cfgs) && cfgs.find(c => c.name === 'alpha')?.env).toMatchObject({ KEEP: 'yes' });
      } finally {
        page.unmount();
      }
    },
  ],

  // === 8. connected-apps-details ===
  [
    'Agents may use it switches the app on and off and saves itself',
    async () => {
      const ws = selectFreshWorkspace('details-switch');
      const { script } = await writeStdioServer();
      await inWorkspace(ws, async () => {
        await flujo.withApps(apps =>
          apps.updateServerConfig('toggle-me', { name: 'toggle-me', transport: 'stdio', command: process.execPath, args: [script], env: {}, disabled: false }, { add: true }),
        );
      });

      const page = await mountAppsPage('/mcp?server=toggle-me');
      try {
        expect(await screen.findByRole('heading', { level: 2, name: 'toggle-me' })).toBeInTheDocument();
        const sw = screen.getByRole('switch', { name: 'Agents may use it' });
        expect(sw).toBeChecked();
        fireEvent.click(sw);
        expect(document.querySelector('[data-app-name="toggle-me"]')).toHaveTextContent('Off');
        await waitUntil(async () => {
          const cfgs = await pageMcp().loadServerConfigs();
          return Array.isArray(cfgs) && cfgs.find(c => c.name === 'toggle-me')?.disabled === true;
        });
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'What it can do lists AI-usable tools with Try, views, files, prompts and skills',
    async () => {
      const ws = selectFreshWorkspace('details-abilities');
      const { script } = await writeStdioServer({
        tools: [
          { name: 'ai_echo', description: 'Echoes a note', properties: { note: { type: 'number', title: 'Note' } } },
          { name: 'ui_only_redraw', description: 'Internal UI tool', visibility: ['app'] },
        ],
        resources: [
          { uri: 'ui://rich/board', name: 'Status Board', description: 'Interactive board', mimeType: 'text/html;profile=mcp-app', text: '<h1>Board</h1>' },
          { uri: 'file:///notes/readme.txt', name: 'Readme File', description: 'Text file', mimeType: 'text/plain', text: 'Hello file' },
        ],
        prompts: [{ name: 'daily_summary', description: 'Summarize the day', text: 'Please summarize.' }],
        skill: { name: 'tidy-skill', description: 'Tidies notes', body: 'Always be tidy.' },
      });
      await inWorkspace(ws, async () => {
        await flujo.withApps(async apps => {
          await apps.updateServerConfig('rich-app', {
            name: 'rich-app', transport: 'stdio', command: process.execPath, args: [script], env: {}, disabled: false,
          }, { add: true });
          await apps.connectServer('rich-app');
          await apps.listServerTools('rich-app');
        });
      });

      const page = await mountAppsPage('/mcp?server=rich-app');
      try {
        expect(await screen.findByRole('heading', { level: 2, name: 'rich-app' })).toBeInTheDocument();
        expect(document.querySelector('[data-app-name="rich-app"]')).toHaveTextContent('1 tool');
        const fold = screen.getByRole('button', { name: 'What it can do, one by one' });
        expect(fold).toHaveAttribute('aria-expanded', 'false');
        fireEvent.click(fold);

        expect(await screen.findByText('ai_echo')).toBeInTheDocument();
        expect(screen.queryByText('ui_only_redraw')).toBeNull();
        expect(await screen.findByText('Status Board')).toBeInTheDocument();
        expect(screen.getByText('Readme File')).toBeInTheDocument();
        expect(screen.getByText('daily_summary')).toBeInTheDocument();
        expect(await screen.findByText('tidy-skill')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Try: ai_echo' }));
        const noteInput = await screen.findByLabelText(/^Note/i);
        fireEvent.change(noteInput, { target: { value: '42' } });
        fireEvent.click(screen.getByRole('button', { name: 'Try' }));
        expect(await screen.findByText(/note=42/)).toBeInTheDocument();
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'Used by links to agents and automations, showing the first five then Show more',
    async () => {
      const ws = selectFreshWorkspace('details-usedby');
      await inWorkspace(ws, async () => {
        await flujo.withApps(apps =>
          apps.updateServerConfig('shared-tool', { name: 'shared-tool', transport: 'stdio', command: 'node', args: [], env: {}, disabled: true }, { add: true }),
        );
        const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
        for (let i = 1; i <= 5; i += 1) {
          await flowService.saveFlow(makeAgentFlow(`ag-${i}`, `Agent ${i}`, ['shared-tool']));
        }
        const { getSchedulerService } = flujo.part<typeof import('@/backend/services/scheduler')>('backend/services/scheduler');
        for (let i = 1; i <= 2; i += 1) {
          await getSchedulerService().create({
            name: `Auto ${i}`,
            flowId: 'ag-1',
            prompt: 'Watch shared tool.',
            enabled: true,
            trigger: { type: 'mcp-poll', serverName: 'shared-tool', toolName: 'ping_info', args: {}, cron: '0 0 1 1 *', evaluate: { mode: 'on-change' } },
          } as never);
        }
      });

      const page = await mountAppsPage('/mcp?server=shared-tool');
      try {
        expect(await screen.findByRole('heading', { level: 2, name: 'shared-tool' })).toBeInTheDocument();
        const usedBySection = await screen.findByRole('region', { name: 'Used by' });
        const showMore = await within(usedBySection).findByRole('button', { name: 'Show more (2)' });
        expect(within(usedBySection).getAllByRole('link')).toHaveLength(5);
        fireEvent.click(showMore);
        expect(within(usedBySection).getAllByRole('link')).toHaveLength(7);
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'An AI-added app shows which agent added it, when, why and a chat link',
    async () => {
      const ws = selectFreshWorkspace('details-ai-added');
      await inWorkspace(ws, async () => {
        await flujo.withApps(apps =>
          apps.updateServerConfig('auto-prices', {
            name: 'auto-prices',
            transport: 'stdio',
            command: 'node',
            args: [],
            env: {},
            disabled: true,
            installedByItself: {
              at: '2026-12-24T10:00:00.000Z',
              agent: 'Market Researcher',
              chat: 'chat-prices-1',
              why: 'To fetch live commodity prices.',
            },
          }, { add: true }),
        );
      });

      const page = await mountAppsPage('/mcp?server=auto-prices');
      try {
        expect(await screen.findByText(/The agent “Market Researcher” added this app by itself on Dec 24/)).toBeInTheDocument();
        expect(screen.getByText('Reason: To fetch live commodity prices.')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Open the chat it worked in' })).toHaveAttribute('href', expect.stringContaining('chat-prices-1'));
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'Settings and keys edits name and values, and Save restarts with new values',
    async () => {
      const ws = selectFreshWorkspace('details-settings');
      const { script } = await writeStdioServer();
      await inWorkspace(ws, async () => {
        await flujo.withApps(async apps => {
          await apps.updateServerConfig('env-app', {
            name: 'env-app', transport: 'stdio', command: process.execPath, args: [script], env: { GREETING: 'Before' }, disabled: false,
          }, { add: true });
          await apps.updateServerConfig('other-app', {
            name: 'other-app', transport: 'stdio', command: 'node', args: [], env: {}, disabled: true,
          }, { add: true });
        });
      });

      const beforeRes = await pageMcp().callTool('env-app', 'ping_info', {});
      const beforeText = JSON.stringify(beforeRes.data);
      expect(beforeText).toContain('greeting=Before');
      const pidBefore = /pid=(\d+)/.exec(beforeText)![1];

      const page = await mountAppsPage('/mcp?server=env-app');
      try {
        const greetingField = await screen.findByLabelText('GREETING');
        fireEvent.change(greetingField, { target: { value: 'AfterSave' } });

        // Unsaved draft stays when looking at another app and coming back
        fireEvent.click(within(document.querySelector('[data-app-name="other-app"]')!).getByRole('link'));
        expect(await screen.findByRole('heading', { level: 2, name: 'other-app' })).toBeInTheDocument();
        fireEvent.click(within(document.querySelector('[data-app-name="env-app"]')!).getByRole('link'));
        expect(await screen.findByLabelText('GREETING')).toHaveValue('AfterSave');

        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitUntil(async () => {
          const afterRes = await pageMcp().callTool('env-app', 'ping_info', {});
          const afterText = JSON.stringify(afterRes.data);
          return afterText.includes('greeting=AfterSave') && !afterText.includes(`pid=${pidBefore}|`);
        });
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'What it may do, presets, outside access, Technical details and Install and update start folded',
    async () => {
      const ws = selectFreshWorkspace('details-folded');
      const { dir, script } = await writeStdioServer();
      await inWorkspace(ws, async () => {
        await flujo.withApps(apps =>
          apps.updateServerConfig('folded-app', {
            name: 'folded-app',
            transport: 'stdio',
            command: process.execPath,
            args: [script],
            rootPath: dir,
            _installCommand: 'npm install',
            env: {},
            disabled: true,
          }, { add: true }),
        );
      });

      const page = await mountAppsPage('/mcp?server=folded-app');
      try {
        expect(await screen.findByRole('heading', { level: 2, name: 'folded-app' })).toBeInTheDocument();
        for (const title of ['What it may do', 'Values its tools always get', 'Others may use it', 'Technical details', 'Install and update']) {
          const btn = await screen.findByRole('button', { name: title });
          expect(btn).toHaveAttribute('aria-expanded', 'false');
        }
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'A broken app says why, shows output, and applies AI repair after Change and restart',
    async () => {
      const ws = selectFreshWorkspace('details-trouble');
      await ensurePlayedModelInWorkspace(ws);
      const dir = path.join(rootDir, `broken-${++scriptCounter}`);
      await fs.mkdir(dir, { recursive: true });
      const script = path.join(dir, 'app.mjs');
      await fs.writeFile(script, `
import { createInterface } from 'node:readline';
if (!process.argv.includes('--ready')) {
  process.stderr.write('Crash: pass --ready to start server\\n');
  process.exit(1);
}
const send = msg => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\\n');
createInterface({ input: process.stdin }).on('line', line => {
  if (!line.trim()) return;
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === 'initialize') send({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixable', version: '1.0.0' } } });
  else if (method === 'tools/list') send({ id, result: { tools: [{ name: 'ok_tool', inputSchema: { type: 'object', properties: {} } }] } });
  else send({ id, result: {} });
});
`, 'utf8');

      await inWorkspace(ws, async () => {
        await flujo.withApps(async apps => {
          await apps.updateServerConfig('fixable', {
            name: 'fixable', transport: 'stdio', command: process.execPath, args: [script], env: {}, disabled: false,
          }, { add: true });
          await apps.forceReconnect('fixable');
        });
      });

      const page = await mountAppsPage('/mcp?server=fixable');
      try {
        expect(await screen.findByRole('heading', { level: 2, name: 'fixable' })).toBeInTheDocument();
        expect((await screen.findAllByText(/ended right after it started|stopped with an error/i)).length).toBeGreaterThanOrEqual(1);
        fireEvent.click(screen.getByRole('button', { name: 'What the program wrote' }));
        expect(await screen.findByText(/Crash: pass --ready to start server/)).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Let an AI look at it' }));
        flujo.ai.thinks = true;
        fireEvent.click(await screen.findByRole('button', { name: 'Find the cause' }));
        await waitUntil(() => flujo.ai.isThinkingAbout('pass --ready'));
        await flujo.ai.goOn('pass --ready', JSON.stringify({
          diagnosis: 'Add the --ready flag.',
          steps: ['Add --ready to arguments'],
          patch: { command: process.execPath, args: [script, '--ready'] },
        }));
        flujo.ai.thinks = false;

        expect(await screen.findByText('Add the --ready flag.')).toBeInTheDocument();
        // Proposal is not applied before "Change it and restart"
        const beforeCfgs = await pageMcp().loadServerConfigs();
        expect(Array.isArray(beforeCfgs) && beforeCfgs.find(c => c.name === 'fixable')).toMatchObject({ args: [script] });

        fireEvent.click(screen.getByRole('button', { name: 'Change it and restart' }));
        await waitUntil(() => (document.querySelector('[data-app-name="fixable"]')?.textContent ?? '').includes('Works'));
      } finally {
        page.unmount();
      }
    },
  ],

  // === 9. connected-apps-card-actions ===
  [
    'More for an app offers Restart, Star, Folder, Copy link and Delete',
    async () => {
      const ws = selectFreshWorkspace('card-actions');
      const { script } = await writeStdioServer();
      await inWorkspace(ws, async () => {
        await flujo.withApps(apps =>
          apps.updateServerConfig('action-app', {
            name: 'action-app', transport: 'stdio', command: process.execPath, args: [script], env: {}, disabled: false,
          }, { add: true }),
        );
      });

      const copied: string[] = [];
      Object.assign(navigator, {
        clipboard: { writeText: async (text: string) => { copied.push(text); } },
      });

      const firstRes = await pageMcp().callTool('action-app', 'ping_info', {});
      const firstPid = /pid=(\d+)/.exec(JSON.stringify(firstRes.data))![1];

      const page = await mountAppsPage('/mcp?server=action-app');
      try {
        expect(await screen.findByRole('heading', { level: 2, name: 'action-app' })).toBeInTheDocument();
        const openMenu = () => fireEvent.click(screen.getByRole('button', { name: 'More for action-app' }));

        openMenu();
        expect(screen.getByRole('menuitem', { name: 'Restart' })).toBeInTheDocument();
        expect(screen.getByRole('menuitem', { name: 'Star' })).toBeInTheDocument();
        expect(screen.getByRole('menuitem', { name: 'Folder' })).toBeInTheDocument();
        expect(screen.getByRole('menuitem', { name: 'Copy link' })).toBeInTheDocument();
        expect(screen.getByRole('menuitem', { name: 'Delete' })).toBeInTheDocument();

        fireEvent.click(screen.getByRole('menuitem', { name: 'Restart' }));
        await waitUntil(async () => {
          const nextRes = await pageMcp().callTool('action-app', 'ping_info', {});
          return nextRes.success && !JSON.stringify(nextRes.data).includes(`pid=${firstPid}|`);
        });

        openMenu();
        fireEvent.click(screen.getByRole('menuitem', { name: 'Star' }));
        await waitUntil(async () => {
          const cfgs = await pageMcp().loadServerConfigs();
          return Array.isArray(cfgs) && cfgs.find(c => c.name === 'action-app')?.favorite === true;
        });

        openMenu();
        fireEvent.click(screen.getByRole('menuitem', { name: 'Copy link' }));
        await waitUntil(() => copied.some(c => c.includes('/mcp?server=action-app')));

        openMenu();
        fireEvent.click(screen.getByRole('menuitem', { name: 'Folder' }));
        fireEvent.click(await screen.findByRole('menuitem', { name: 'New folder…' }));
        const folderInput = await screen.findByRole('textbox', { name: /Folder name/i });
        fireEvent.change(folderInput, { target: { value: 'OpsTeam' } });
        fireEvent.keyDown(folderInput, { key: 'Enter' });
        expect(await screen.findByRole('heading', { level: 2, name: 'OpsTeam' })).toBeInTheDocument();

        openMenu();
        fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
        await waitUntil(() => !rowNames().includes('action-app'));
      } finally {
        page.unmount();
      }
    },
  ],
];

const ROWS_PART_2: readonly Row[] = [
  // === 10. connected-apps-delete-in-use ===
  [
    'Delete removes an app at once without asking, even while an agent uses it',
    async () => {
      const ws = selectFreshWorkspace('del-instant');
      await inWorkspace(ws, async () => {
        await flujo.withApps(apps =>
          apps.updateServerConfig('used-app', { name: 'used-app', transport: 'stdio', command: 'node', args: [], env: {}, disabled: true }, { add: true }),
        );
        const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
        await flowService.saveFlow(makeAgentFlow('ag-used', 'Busy Agent', ['used-app']));
      });

      const page = await mountAppsPage('/mcp?server=used-app');
      try {
        expect(await screen.findByRole('heading', { level: 2, name: 'used-app' })).toBeInTheDocument();
        expect(await screen.findByRole('link', { name: 'Busy Agent' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'More for used-app' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
        expect(screen.queryByRole('dialog')).toBeNull();
        await waitUntil(() => !rowNames().includes('used-app'));
        await waitUntil(async () => {
          const cfgs = await pageMcp().loadServerConfigs();
          return Array.isArray(cfgs) && cfgs.length === 0;
        });
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'A deleted app finishes in-flight chat calls and closes after the last one',
    async () => {
      const ws = selectFreshWorkspace('del-inflight');
      await ensurePlayedModelInWorkspace(ws);
      const holdFile = path.join(rootDir, `hold-del-${++scriptCounter}`);
      const exitMarker = path.join(rootDir, `exit-del-${scriptCounter}`);
      await fs.writeFile(holdFile, 'hold', 'utf8');
      const { script } = await writeStdioServer({ holdFile, exitMarkerFile: exitMarker });

      await inWorkspace(ws, async () => {
        await flujo.withApps(apps =>
          apps.updateServerConfig('inflight-app', {
            name: 'inflight-app', transport: 'stdio', command: process.execPath, args: [script], env: {}, disabled: false,
          }, { add: true }),
        );
      });

      const chatId = 'chat-del-inflight';
      const setup: ChatSetup = {
        answerer: { kind: 'ai', id: 'played', name: 'played' },
        apps: [{ server: 'inflight-app' }],
        level: 'never',
      };
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chatId, { clientId: 'ci1', text: 'CALL_INFLIGHT', when: 'now', setup });
      await flujo.ai.goOn('CALL_INFLIGHT', [{ name: encodeTool('inflight-app', 'ping_info'), args: { note: 'still-going' } }]);

      // Wait until the server has active lease, then delete the app while call is running
      const lifecycle = flujo.part<typeof import('@/backend/services/mcp/lifecycleCoordinator')>('backend/services/mcp/lifecycleCoordinator');
      await waitUntil(() => lifecycle.listRuntimes().some(r => r.key.includes('inflight-app') && r.leases >= 1));

      const delRes = await fetch('/api/mcp/servers/inflight-app', { method: 'DELETE' });
      expect(delRes.ok).toBe(true);

      // Process is NOT exited yet while the call is still running
      const exitedEarly = await fs.access(exitMarker).then(() => true, () => false);
      expect(exitedEarly).toBe(false);

      // Release the call -> chat receives result AND the child process closes afterwards
      await fs.unlink(holdFile);
      await flujo.ai.goOn('note=still-going', 'In-flight call completed.');
      flujo.ai.thinks = false;

      await waitUntil(async () => {
        const opened = await flujo.api().openChat(chatId, { limit: 50 });
        return opened.messages.some(m => m.content === 'In-flight call completed.');
      });
      await waitUntil(() => fs.access(exitMarker).then(() => true, () => false));
    },
  ],
  [
    'Chats go on without missing, off or broken apps and say Works without in chat',
    async () => {
      const ws = selectFreshWorkspace('del-works-without');
      await ensurePlayedModelInWorkspace(ws);
      await inWorkspace(ws, async () => {
        await flujo.withApps(async apps => {
          await apps.updateServerConfig('off-app', {
            name: 'off-app', transport: 'stdio', command: 'node', args: [], env: {}, disabled: true,
          }, { add: true });
          await apps.updateServerConfig('broken-app', {
            name: 'broken-app', transport: 'stdio', command: 'no-such-binary-xyz', args: [], env: {}, disabled: false,
          }, { add: true });
          await apps.connectServer('broken-app').catch(() => undefined);
        });
        const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
        await flowService.saveFlow(makeAgentFlow('ag-resilient', 'Resilient Agent', ['gone-app', 'off-app', 'broken-app']));
      });

      const chatId = 'chat-works-without';
      const setup: ChatSetup = {
        answerer: { kind: 'agent', id: 'ag-resilient', name: 'Resilient Agent' },
        apps: [],
        level: 'never',
      };
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chatId, { clientId: 'cw1', text: 'WORK_WITHOUT_APPS', when: 'now', setup });
      await flujo.ai.goOn('WORK_WITHOUT_APPS', 'Answered without those apps.');
      flujo.ai.thinks = false;

      const chatView = await mountChatPage(chatId);
      try {
        expect(await screen.findByText('Answered without those apps.')).toBeInTheDocument();
        expect(await screen.findByText('Works without gone-app: this app is not here.')).toBeInTheDocument();
        expect(screen.getByText('Works without off-app: it is switched off.')).toBeInTheDocument();
        expect(screen.getByText('Works without broken-app: it does not start.')).toBeInTheDocument();
        const appLinks = screen.getAllByRole('link').filter(a => (a.getAttribute('href') ?? '').startsWith('/mcp'));
        expect(appLinks.length).toBeGreaterThanOrEqual(1);
      } finally {
        chatView.unmount();
      }
    },
  ],
  [
    'An unreachable linked-machine app explains why with Show machine and recovers when back',
    async () => {
      const ws = selectFreshWorkspace('del-away-machine');
      await ensurePlayedModelInWorkspace(ws);
      const http = require('node:http') as typeof import('node:http');
      let machineUp = false;
      const relayServer = http.createServer((req, res) => {
        if (!machineUp) {
          req.socket.destroy();
          return;
        }
        let body = '';
        req.on('data', chunk => { body += String(chunk); });
        req.on('end', () => {
          const msg = JSON.parse(body || '{}');
          res.writeHead(200, { 'Content-Type': 'application/json' });
          if (msg.method === 'initialize') {
            res.end(JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { protocolVersion: msg.params?.protocolVersion ?? '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'laptop-notes', version: '1.0.0' } },
            }));
          } else if (msg.method === 'tools/list') {
            res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'laptop_ping', inputSchema: { type: 'object', properties: {} } }] } }));
          } else {
            res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'from-laptop' }] } }));
          }
        });
      });
      await new Promise<void>(resolve => relayServer.listen(0, '127.0.0.1', () => resolve()));
      const port = (relayServer.address() as { port: number }).port;

      try {
        await inWorkspace(ws, async () => {
          await flujo.withApps(async apps => {
            await apps.updateServerConfig('notes-laptop', {
              name: 'notes-laptop',
              transport: 'streamable',
              serverUrl: `http://127.0.0.1:${port}/mcp`,
              disabled: false,
            }, { add: true });
          });
        });

        const awayInfo = {
          machineId: 'm_laptop',
          app: 'notes',
          machine: 'Laptop',
          code: 'PEER_UNREACHABLE' as const,
          said: 'Laptop cannot be reached right now.',
          since: '2026-12-31T10:00:00.000Z',
        };
        getSeams().statusPatch = {
          'notes-laptop': { status: 'error', message: 'Laptop cannot be reached right now.', errorCode: 'PEER_UNREACHABLE', away: awayInfo },
        };

        const page = await mountAppsPage('/mcp?server=notes-laptop');
        try {
          expect(await screen.findByRole('heading', { level: 2, name: 'notes-laptop' })).toBeInTheDocument();
          expect(await screen.findAllByText(/Laptop cannot be reached right now\./)).not.toHaveLength(0);
          expect(screen.getByRole('link', { name: 'Show Laptop' })).toHaveAttribute('href', '/fleet?machine=m_laptop');

          // Machine comes back -> recovers and works
          machineUp = true;
          getSeams().statusPatch = undefined;
          await inWorkspace(ws, () => flujo.withApps(apps => apps.connectServer('notes-laptop')));
          fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
          await waitUntil(() => (document.querySelector('[data-app-name="notes-laptop"]')?.textContent ?? '').includes('Works'));
        } finally {
          page.unmount();
        }
      } finally {
        await new Promise<void>(resolve => relayServer.close(() => resolve()));
      }
    },
  ],
  [
    'Automations needing or watching a deleted app report it and offer Choose another app',
    async () => {
      const ws = selectFreshWorkspace('del-automations');
      await inWorkspace(ws, async () => {
        await flujo.withApps(apps =>
          apps.updateServerConfig('watched-app', { name: 'watched-app', transport: 'stdio', command: 'node', args: [], env: {}, disabled: true }, { add: true }),
        );
        const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
        await flowService.saveFlow(makeAgentFlow('ag-needs', 'Agent Needing App', ['watched-app']));
        await flowService.saveFlow(makeAgentFlow('ag-plain', 'Plain Agent', []));
        const { getSchedulerService } = flujo.part<typeof import('@/backend/services/scheduler')>('backend/services/scheduler');
        const created1 = await getSchedulerService().create({
          name: 'Scheduled With Agent App',
          flowId: 'ag-needs',
          prompt: 'Run scheduled.',
          enabled: true,
          trigger: { type: 'schedule', cron: '0 0 1 1 *' },
        } as never);
        expect('error' in created1).toBe(false);
        const created2 = await getSchedulerService().create({
          name: 'Watching App Events',
          flowId: 'ag-plain',
          prompt: 'Watch events.',
          enabled: true,
          trigger: { type: 'mcp-poll', serverName: 'watched-app', toolName: 'ping_info', args: {}, cron: '0 0 1 1 *', evaluate: { mode: 'on-change' } },
        } as never);
        expect('error' in created2).toBe(false);
      });

      const delRes = await fetch('/api/mcp/servers/watched-app', { method: 'DELETE' });
      expect(delRes.ok).toBe(true);

      const listRes = await (await fetch('/api/planned-executions')).json() as {
        executions: Parameters<typeof import('@/frontend/components/automations/page/automationState').automationState>[0][];
      };
      const { automationState } = require('@/frontend/components/automations/page/automationState') as typeof import('@/frontend/components/automations/page/automationState');
      const { translate, translatePlural } = require('@/frontend/i18n/messages') as typeof import('@/frontend/i18n/messages');
      const words = {
        locale: 'en' as const,
        t: (k: Parameters<typeof translate>[1], v?: Parameters<typeof translate>[2]) => translate('en', k, v),
        tp: (k: Parameters<typeof translatePlural>[1], c: number, v?: Parameters<typeof translatePlural>[3]) => translatePlural('en', k, c, v),
      };
      const names = { agent: (id: string) => id, app: (id: string) => id };

      const agentAuto = listRes.executions.find(e => e.execution.name === 'Scheduled With Agent App')!;
      const watchAuto = listRes.executions.find(e => e.execution.name === 'Watching App Events')!;
      const agentShown = automationState(agentAuto, Date.now(), words, names);
      const watchShown = automationState(watchAuto, Date.now(), words, names);

      expect(agentShown.text).toBe('The app watched-app is missing');
      expect(agentShown.fix?.label).toBe('Choose another app');
      expect(watchShown.text).toBe('Its app was deleted');
      expect(watchShown.fix?.label).toBe('Choose another app');
    },
  ],
  [
    'Deleting shows an Undo message and Recently deleted restores the app for 30 days',
    async () => {
      const ws = selectFreshWorkspace('del-trash');
      await inWorkspace(ws, async () => {
        await flujo.withApps(async apps => {
          await apps.updateServerConfig('keep-app', {
            name: 'keep-app', transport: 'stdio', command: 'node', args: [], env: {}, disabled: true,
          }, { add: true });
          await apps.updateServerConfig('trash-app', {
            name: 'trash-app', transport: 'stdio', command: 'node', args: [], env: { REGION: 'eu-west' }, disabled: true,
          }, { add: true });
        });
      });

      const page = await mountAppsPage('/mcp?server=trash-app');
      try {
        expect(await screen.findByRole('heading', { level: 2, name: 'trash-app' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'More for trash-app' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));

        const undoBtn = await screen.findByRole('button', { name: 'Undo' });
        fireEvent.click(undoBtn);
        await waitUntil(() => rowNames().includes('trash-app'));

        // Delete again and restore from Recently deleted (30-day retention)
        fireEvent.click(within(document.querySelector('[data-app-name="trash-app"]')!).getByRole('link'));
        expect(await screen.findByRole('heading', { level: 2, name: 'trash-app' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'More for trash-app' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
        await waitUntil(async () => {
          const trashRes = await (await fetch('/api/trash?kind=mcp-server')).json() as Array<{ itemId: string; deletedAt: number; expiresAt: number }>;
          const entry = trashRes.find(i => i.itemId === 'trash-app');
          if (!entry) return false;
          expect(Math.round((entry.expiresAt - entry.deletedAt) / (24 * 60 * 60 * 1000))).toBe(30);
          return true;
        });

        fireEvent.click(screen.getByRole('button', { name: 'More for this list' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Recently deleted' }));
        const trashDialog = await screen.findByRole('dialog', { name: 'Recently deleted' });
        expect(await within(trashDialog).findByText('trash-app')).toBeInTheDocument();
        fireEvent.click(within(trashDialog).getByRole('button', { name: /^Restore/i }));
        await waitUntil(() => rowNames().includes('trash-app'));
        const cfgs = await pageMcp().loadServerConfigs();
        expect(Array.isArray(cfgs) && cfgs.find(c => c.name === 'trash-app')?.env).toMatchObject({ REGION: 'eu-west' });
      } finally {
        page.unmount();
      }
    },
  ],

  // === 11. connected-apps-shared-editing ===
  [
    'Details show when another person looks at the app and Who changed what restores versions',
    async () => {
      const ws = selectFreshWorkspace('shared-lease');
      await inWorkspace(ws, async () => {
        await flujo.withApps(apps =>
          apps.updateServerConfig('team-app', { name: 'team-app', transport: 'stdio', command: 'node', args: [], env: {}, folder: 'V1', disabled: true }, { add: true }),
        );
      });

      getSeams().editLease = {
        enabled: true,
        others: [{ userId: 'u2', name: 'Clara', expiresAt: Date.now() + 30_000 }],
      };
      getSeams().sharedHistory = {
        loadHistory: async () => ({
          enabled: true,
          entries: [
            { entryId: 'e2', at: Date.now(), action: 'saved', actor: { userId: 'u2', name: 'Clara' }, revision: 'r2' },
            { entryId: 'e1', at: Date.now() - 60_000, action: 'created', actor: { userId: 'u1', name: 'Ben' }, revision: 'r1' },
          ],
        }),
        loadHistoryEntry: async () => ({
          entry: {
            entryId: 'e1',
            at: Date.now() - 60_000,
            action: 'created',
            actor: { userId: 'u1', name: 'Ben' },
            revision: 'r1',
            snapshot: { name: 'team-app', folder: 'RestoredFolder' },
          },
        }),
        restoreHistoryEntry: async () => {
          await pageMcp().updateServerConfig('team-app', { folder: 'RestoredFolder' });
          return { ok: true, item: { name: 'team-app' } };
        },
      };

      const page = await mountAppsPage('/mcp?server=team-app');
      try {
        expect(await screen.findByText('Clara is looking at this too. The last change counts.')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Who changed what' }));
        const histDialog = await screen.findByRole('dialog', { name: 'Who changed this app' });
        expect(await within(histDialog).findByText(/Clara/)).toBeInTheDocument();
        expect(within(histDialog).getByText(/Ben/)).toBeInTheDocument();
        fireEvent.click(within(histDialog).getAllByRole('button', { name: 'View' })[1]);
        expect(await within(histDialog).findByText(/RestoredFolder/)).toBeInTheDocument();
        fireEvent.click(within(histDialog).getByRole('button', { name: 'Restore this version' }));
        await waitUntil(async () => {
          const cfgs = await pageMcp().loadServerConfigs();
          return Array.isArray(cfgs) && cfgs.find(c => c.name === 'team-app')?.folder === 'RestoredFolder';
        });
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'Each field change saves only that field so concurrent edits to different fields both stay',
    async () => {
      const ws = selectFreshWorkspace('shared-fields');
      await inWorkspace(ws, async () => {
        await flujo.withApps(apps =>
          apps.updateServerConfig('concurrent-app', {
            name: 'concurrent-app', transport: 'stdio', command: 'node', args: [], env: {}, folder: '', favorite: false, disabled: true,
          }, { add: true }),
        );
      });

      const { AppsStore } = require('@/frontend/components/mcp/page/appsStore') as typeof import('@/frontend/components/mcp/page/appsStore');
      const personA = new AppsStore(pageMcp());
      const personB = new AppsStore(pageMcp());
      await Promise.all([personA.loadAll(), personB.loadAll()]);

      personA.change('concurrent-app', { folder: 'SharedFolder' });
      personB.change('concurrent-app', { favorite: true });
      await Promise.all([personA.flush(), personB.flush()]);

      const cfgs = await pageMcp().loadServerConfigs();
      const saved = Array.isArray(cfgs) ? cfgs.find(c => c.name === 'concurrent-app') : undefined;
      expect(saved).toMatchObject({ folder: 'SharedFolder', favorite: true });
    },
  ],

  // === 12. connected-apps-bulk ===
  [
    'Choose several adds row checkboxes and a bottom bar with bulk actions and Done',
    async () => {
      const ws = selectFreshWorkspace('bulk-actions');
      const { script } = await writeStdioServer();
      await inWorkspace(ws, async () => {
        await flujo.withApps(async apps => {
          await apps.updateServerConfig('b-one', { name: 'b-one', transport: 'stdio', command: process.execPath, args: [script], env: {}, disabled: false }, { add: true });
          await apps.updateServerConfig('b-two', { name: 'b-two', transport: 'stdio', command: process.execPath, args: [script], env: {}, disabled: false }, { add: true });
          await apps.updateServerConfig('b-three', { name: 'b-three', transport: 'stdio', command: process.execPath, args: [script], env: {}, disabled: false }, { add: true });
        });
      });

      const page = await mountAppsPage('/mcp');
      try {
        await waitUntil(() => rowNames().length === 3);
        fireEvent.click(screen.getByRole('button', { name: 'More for this list' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Choose several' }));

        const checkboxes = () => appRows().map(r => within(r).getAllByRole('checkbox')[0]);
        expect(checkboxes()).toHaveLength(3);

        // Choose b-one, then search for b-three and press "Choose all" -> adds b-three to b-one (2 chosen)
        fireEvent.click(checkboxes()[0]);
        const searchBox = screen.getByRole('searchbox', { name: 'Search' });
        fireEvent.change(searchBox, { target: { value: 'b-three' } });
        const bar = screen.getByRole('toolbar', { name: 'For the chosen ones' });
        fireEvent.click(within(bar).getByRole('button', { name: 'Choose all' }));
        fireEvent.change(searchBox, { target: { value: '' } });
        expect(bar).toHaveTextContent('2 chosen');

        fireEvent.click(within(bar).getByRole('button', { name: 'Turn off' }));
        await waitUntil(async () => {
          const cfgs = await pageMcp().loadServerConfigs();
          return Array.isArray(cfgs) && cfgs.filter(c => c.disabled).length === 2;
        });

        fireEvent.click(within(bar).getByRole('button', { name: 'Turn on' }));
        await waitUntil(async () => {
          const cfgs = await pageMcp().loadServerConfigs();
          return Array.isArray(cfgs) && cfgs.every(c => !c.disabled);
        });

        fireEvent.click(within(bar).getByRole('button', { name: 'Star' }));
        await waitUntil(() => within(bar).queryByRole('button', { name: 'Unstar' }) !== null);
        fireEvent.click(within(bar).getByRole('button', { name: 'Unstar' }));

        fireEvent.click(within(bar).getByRole('button', { name: 'Folder' }));
        fireEvent.click(await screen.findByRole('menuitem', { name: 'New folder…' }));
        const folderField = await screen.findByRole('textbox', { name: 'Folder name' });
        fireEvent.change(folderField, { target: { value: 'BulkGroup' } });
        fireEvent.keyDown(folderField, { key: 'Enter' });
        expect(await screen.findByRole('heading', { level: 2, name: 'BulkGroup' })).toBeInTheDocument();

        fireEvent.click(within(bar).getByRole('button', { name: 'Done' }));
        expect(screen.queryByRole('toolbar', { name: 'For the chosen ones' })).toBeNull();

        // Re-enter and bulk Delete
        fireEvent.click(screen.getByRole('button', { name: 'More for this list' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Choose several' }));
        fireEvent.click(checkboxes()[0]);
        fireEvent.click(within(screen.getByRole('toolbar', { name: 'For the chosen ones' })).getByRole('button', { name: 'Delete' }));
        await waitUntil(() => rowNames().length === 2);
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'Apps that could not be changed appear together above the list with Try again',
    async () => {
      const ws = selectFreshWorkspace('bulk-fail');
      const { script } = await writeStdioServer();
      await inWorkspace(ws, async () => {
        await flujo.withApps(async apps => {
          await apps.updateServerConfig('calendar', { name: 'calendar', transport: 'stdio', command: process.execPath, args: [script], env: {}, disabled: true }, { add: true });
          await apps.updateServerConfig('mail', { name: 'mail', transport: 'stdio', command: process.execPath, args: [script], env: {}, disabled: true }, { add: true });
        });
      });

      const page = await mountAppsPage('/mcp');
      try {
        await waitUntil(() => rowNames().length === 2);
        const refusal = { success: false as const, error: 'Disk temporarily busy', isRefused: true, isGone: false, hostAccessRequired: false };
        const spy = jest.spyOn(pageMcp(), 'updateServerConfig')
          .mockResolvedValueOnce(refusal)
          .mockResolvedValueOnce(refusal);

        fireEvent.click(screen.getByRole('button', { name: 'More for this list' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Choose several' }));
        fireEvent.click(within(screen.getByRole('toolbar', { name: 'For the chosen ones' })).getByRole('button', { name: 'Choose all' }));
        fireEvent.click(within(screen.getByRole('toolbar', { name: 'For the chosen ones' })).getByRole('button', { name: 'Turn on' }));

        const alert = await screen.findByRole('alert');
        await waitFor(() => expect(alert).toHaveTextContent(/Not changed: (calendar and mail|mail and calendar)/));
        await showDetails(alert);
        expect(within(alert).getByText('Disk temporarily busy')).toBeInTheDocument();
        expect(within(alert).getByRole('button', { name: 'Close' })).toBeInTheDocument();
        // Rows still show real state ("Off")
        expect(document.querySelector('[data-app-name="calendar"]')).toHaveTextContent('Off');

        spy.mockRestore();
        fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
        await waitUntil(async () => {
          const cfgs = await pageMcp().loadServerConfigs();
          return Array.isArray(cfgs) && cfgs.every(c => !c.disabled);
        });
      } finally {
        page.unmount();
      }
    },
  ],

  // === 13. connected-apps-import-export ===
  [
    'Pasting, dropping or choosing one or several config files adds apps and names unreadable items',
    async () => {
      selectFreshWorkspace('imp-exp-add');
      const page = await mountAppsPage('/mcp?add=menu');
      try {
        // 1. Paste config with 1 valid + 1 invalid entry
        const field = await screen.findByRole('textbox', { name: 'What do you need? Or paste an address, a GitHub link or a command' });
        fireEvent.change(field, {
          target: { value: JSON.stringify({ mcpServers: { 'pasted-ok': { url: 'https://ok.example/mcp' }, 'pasted-bad': { args: ['x'] } } }) },
        });
        fireEvent.keyDown(field, { key: 'Enter' });
        expect(await screen.findByText('Added: pasted-ok. Not added: pasted-bad.')).toBeInTheDocument();
        await waitUntil(() => rowNames().includes('pasted-ok'));

        // 2. Drop two files at once anywhere on the page
        const makeJsonFile = (name: string, body: string) =>
          Object.assign(new File([body], name, { type: 'application/json' }), { text: async () => body });
        const dropEvent = new Event('drop', { bubbles: true, cancelable: true });
        Object.assign(dropEvent, {
          dataTransfer: {
            files: [
              makeJsonFile('f1.json', JSON.stringify({ mcpServers: { 'drop-one': { url: 'https://d1.example/mcp' } } })),
              makeJsonFile('f2.json', JSON.stringify({ mcpServers: { 'drop-two': { url: 'https://d2.example/mcp' } } })),
            ],
            types: ['Files'],
          },
        });
        act(() => { window.dispatchEvent(dropEvent); });
        await waitUntil(() => rowNames().includes('drop-one') && rowNames().includes('drop-two'));

        // 3. "Choose a file" in "Add an app"
        fireEvent.click(screen.getByRole('button', { name: 'Add an app' }));
        const picker = document.querySelector<HTMLInputElement>('input[type="file"]')!;
        const clickSpy = jest.spyOn(picker, 'click');
        fireEvent.click(await screen.findByRole('button', { name: /^Choose a file/ }));
        expect(clickSpy).toHaveBeenCalled();
        fireEvent.change(picker, {
          target: { files: [makeJsonFile('chosen.json', JSON.stringify({ mcpServers: { 'chosen-app': { url: 'https://c.example/mcp' } } }))] },
        });
        await waitUntil(() => rowNames().includes('chosen-app'));

        // 4. "More for this list" -> "Add from a file…" + unreadable file
        fireEvent.click(screen.getByRole('button', { name: 'More for this list' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Add from a file…' }));
        fireEvent.change(picker, { target: { files: [makeJsonFile('broken.json', 'not valid json at all')] } });
        expect(await screen.findByText('FLUJO found no apps in broken.json.')).toBeInTheDocument();
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'Save a list for Claude and Cline exports all apps or only chosen ones',
    async () => {
      const ws = selectFreshWorkspace('imp-exp-save');
      await inWorkspace(ws, async () => {
        await flujo.withApps(async apps => {
          await apps.updateServerConfig('exp-a', { name: 'exp-a', transport: 'stdio', command: 'node', args: ['a.js'], env: {}, disabled: true }, { add: true });
          await apps.updateServerConfig('exp-b', { name: 'exp-b', transport: 'streamable', serverUrl: 'https://b.example/mcp', disabled: true }, { add: true });
        });
      });

      const blobs: Blob[] = [];
      const origCreate = URL.createObjectURL;
      const origRevoke = URL.revokeObjectURL;
      URL.createObjectURL = (obj: Blob | MediaSource) => { blobs.push(obj as Blob); return 'blob:export'; };
      URL.revokeObjectURL = () => undefined;

      const page = await mountAppsPage('/mcp');
      try {
        await waitUntil(() => rowNames().length === 2);

        // Export all for Claude and Cline
        fireEvent.click(screen.getByRole('button', { name: 'More for this list' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Save a list for Claude' }));
        fireEvent.click(screen.getByRole('button', { name: 'More for this list' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Save a list for Cline' }));
        expect(blobs).toHaveLength(2);
        const claudeAll = JSON.parse(await blobs[0].text()) as { mcpServers: Record<string, unknown> };
        const clineAll = JSON.parse(await blobs[1].text()) as { mcpServers: Record<string, { type?: string }> };
        expect(Object.keys(claudeAll.mcpServers).sort()).toEqual(['exp-a', 'exp-b']);
        expect(clineAll.mcpServers['exp-b'].type).toBe('streamableHttp');

        // Export only chosen while choosing several
        fireEvent.click(screen.getByRole('button', { name: 'More for this list' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Choose several' }));
        fireEvent.click(within(document.querySelector('[data-app-name="exp-b"]')!).getAllByRole('checkbox')[0]);
        fireEvent.click(screen.getByRole('button', { name: 'More for this list' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Save a list for Claude' }));
        const claudeChosen = JSON.parse(await blobs[2].text()) as { mcpServers: Record<string, unknown> };
        expect(Object.keys(claudeChosen.mcpServers)).toEqual(['exp-b']);
      } finally {
        URL.createObjectURL = origCreate;
        URL.revokeObjectURL = origRevoke;
        page.unmount();
      }
    },
  ],

  // === 14. connected-apps-bundle-install ===
  [
    'Dropping or choosing an mcpb or dxt bundle shows name, author, signature and contents',
    async () => {
      const ws = selectFreshWorkspace('bundle-review');
      await inWorkspace(ws, async () => {
        await flujo.withApps(apps =>
          apps.updateServerConfig('seed-app', { name: 'seed-app', transport: 'stdio', command: 'node', args: [], env: {}, disabled: true }, { add: true }),
        );
      });

      const mcpbFile = await makeCustomBundle({ name: 'hello-pack', ext: 'mcpb' });
      const dxtFile = await makeCustomBundle({ name: 'legacy-pack', ext: 'dxt' });

      const page = await mountAppsPage('/mcp');
      try {
        await waitUntil(() => rowNames().includes('seed-app'));

        // Dragover shows "Drop the file to add the app"
        const dragOver = new Event('dragover', { bubbles: true, cancelable: true });
        Object.assign(dragOver, { dataTransfer: { types: ['Files'] } });
        act(() => { window.dispatchEvent(dragOver); });
        expect(await screen.findByText('Drop the file to add the app')).toBeInTheDocument();

        // Drop .mcpb
        const drop = new Event('drop', { bubbles: true, cancelable: true });
        Object.assign(drop, { dataTransfer: { files: [mcpbFile], types: ['Files'] } });
        act(() => { window.dispatchEvent(drop); });

        const sheet = await screen.findByRole('dialog', { name: 'Add an app' });
        expect(await within(sheet).findByText('Bundle hello-pack')).toBeInTheDocument();
        expect(within(sheet).getByText(/Bundle Maker/)).toBeInTheDocument();
        expect(within(sheet).getByTestId('mcpb-signature')).toHaveTextContent('Not signed');
        expect(within(sheet).getByLabelText('Greeting')).toHaveValue('Howdy');

        fireEvent.click(within(sheet).getByRole('button', { name: 'What is in it' }));
        expect(await within(sheet).findByText(/node .*server\/index\.js/)).toBeInTheDocument();
        expect(within(sheet).getByText(/bundle_hello: Greet from bundle/)).toBeInTheDocument();

        // Nothing unpacked in mcp-servers/mcpb before Add
        const wsDir = await inWorkspace(ws, async () =>
          flujo.part<typeof import('@/utils/workspace')>('utils/workspace').getWorkspaceDataDir(),
        );
        const unpackedBefore = await fs.readdir(path.join(wsDir, 'mcp-servers', 'mcpb')).catch(() => []);
        expect(unpackedBefore).toEqual([]);

        fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));

        // Also choose a .dxt file via the file picker
        const picker = document.querySelector<HTMLInputElement>('input[type="file"]')!;
        fireEvent.change(picker, { target: { files: [dxtFile] } });
        const dxtSheet = await screen.findByRole('dialog', { name: 'Add an app' });
        expect(await within(dxtSheet).findByText('Bundle legacy-pack')).toBeInTheDocument();
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'Bundle signature shows Signed and checked, Not signed, or refuses Signature not valid',
    async () => {
      const ws = selectFreshWorkspace('bundle-sig');
      await inWorkspace(ws, async () => {
        await flujo.withApps(apps =>
          apps.updateServerConfig('seed-sig', { name: 'seed-sig', transport: 'stdio', command: 'node', args: [], env: {}, disabled: true }, { add: true }),
        );
      });

      const changedBytes = await fs.readFile(path.join(SIGNED_FIXTURES, 'hello-changed-after-signing.mcpb'));
      const signedBytes = await fs.readFile(path.join(SIGNED_FIXTURES, 'hello-signed-by-mcpb-2.1.2.mcpb'));
      const testRootPem = await fs.readFile(path.join(SIGNED_FIXTURES, 'test-root-ca.pem'));
      const changedFile = new File([new Uint8Array(changedBytes)], 'hello-changed.mcpb', { type: 'application/octet-stream' });
      const signedFile = new File([new Uint8Array(signedBytes)], 'hello-signed.mcpb', { type: 'application/octet-stream' });

      const page = await mountAppsPage('/mcp');
      try {
        await waitUntil(() => rowNames().includes('seed-sig'));
        const picker = document.querySelector<HTMLInputElement>('input[type="file"]')!;

        // 1. Changed after signing -> "Signature not valid" and no "Add" button
        fireEvent.change(picker, { target: { files: [changedFile] } });
        let sheet = await screen.findByRole('dialog', { name: 'Add an app' });
        await waitFor(() => expect(within(sheet).getByTestId('mcpb-signature')).toHaveTextContent('Signature not valid'));
        expect(within(sheet).getByTestId('mcpb-signature')).toHaveTextContent(/changed after it was signed/i);
        expect(within(sheet).queryByRole('button', { name: 'Add' })).toBeNull();
        fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));

        // 2. Signed by untrusted CA -> "Not signed" and "Add" allowed
        fireEvent.change(picker, { target: { files: [signedFile] } });
        sheet = await screen.findByRole('dialog', { name: 'Add an app' });
        await waitFor(() => expect(within(sheet).getByTestId('mcpb-signature')).toHaveTextContent('Not signed'));
        expect(within(sheet).getByRole('button', { name: 'Add' })).toBeEnabled();
        fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));

        // 3. Trusted CA -> "Signed and checked" with signer and authority
        getSeams().trustedRoots = [new X509Certificate(testRootPem)];
        const freshSigned = new File([new Uint8Array(signedBytes)], 'hello-trusted.mcpb', { type: 'application/octet-stream' });
        fireEvent.change(picker, { target: { files: [freshSigned] } });
        sheet = await screen.findByRole('dialog', { name: 'Add an app' });
        await waitFor(() => expect(within(sheet).getByTestId('mcpb-signature')).toHaveTextContent('Signed and checked'));
        expect(within(sheet).getByTestId('mcpb-signature')).toHaveTextContent('Ada Example (Example Tools)');
        expect(within(sheet).getByTestId('mcpb-signature')).toHaveTextContent('FLUJO Test Signing CA');
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'Bundle folder and file settings offer Choose browser below the field and validate paths',
    async () => {
      const ws = selectFreshWorkspace('bundle-paths');
      await inWorkspace(ws, async () => {
        await flujo.withApps(apps =>
          apps.updateServerConfig('seed-paths', { name: 'seed-paths', transport: 'stdio', command: 'node', args: [], env: {}, disabled: true }, { add: true }),
        );
      });

      const validFolder = path.join(rootDir, `bundle-valid-dir-${++scriptCounter}`);
      await fs.mkdir(validFolder, { recursive: true });
      const validFile = path.join(validFolder, 'data.txt');
      await fs.writeFile(validFile, 'ok', 'utf8');

      const bundleFile = await makeCustomBundle({
        name: 'path-bundle',
        userConfig: {
          work_dir: { type: 'directory', title: 'Work folder', description: 'Folder to use', required: true },
          data_file: { type: 'file', title: 'Data file', description: 'File to read', required: true },
        },
        env: { TARGET_DIR: '${user_config.work_dir}' },
      });

      const page = await mountAppsPage('/mcp');
      try {
        await waitUntil(() => rowNames().includes('seed-paths'));
        const picker = document.querySelector<HTMLInputElement>('input[type="file"]')!;
        fireEvent.change(picker, { target: { files: [bundleFile] } });

        const sheet = await screen.findByRole('dialog', { name: 'Add an app' });
        const folderField = await within(sheet).findByRole('textbox', { name: /^Work folder/ });
        const fileField = within(sheet).getByRole('textbox', { name: /^Data file/ });

        // "Choose…" opens folder browser right below the field
        const chooseBtn = within(sheet).getByRole('button', { name: /^Choose… Work folder/ });
        fireEvent.click(chooseBtn);
        expect(chooseBtn).toHaveAttribute('aria-expanded', 'true');
        fireEvent.click(within(sheet).getByRole('button', { name: /^Close the choice Work folder/ }));

        // Nonexistent folder and wrong-kind path (folder where file expected) refused on Add
        fireEvent.change(folderField, { target: { value: path.join(rootDir, 'does-not-exist-999') } });
        fireEvent.change(fileField, { target: { value: validFolder } });
        fireEvent.click(within(sheet).getByRole('button', { name: 'Add' }));
        expect(await within(sheet).findAllByText(/does not exist on the computer of FLUJO/i)).not.toHaveLength(0);

        // Typing valid folder and file succeeds and installs bundle
        fireEvent.change(folderField, { target: { value: validFolder } });
        fireEvent.change(fileField, { target: { value: validFile } });
        fireEvent.click(within(sheet).getByRole('button', { name: 'Add' }));

        await waitUntil(() => (document.querySelector('[data-app-name="path-bundle"]')?.textContent ?? '').includes('Works'));
      } finally {
        page.unmount();
      }
    },
  ],

  // === 15. connected-apps-apps-dashboard ===
  [
    'Views stand under Views where Look shows one and Open it keeps it across pages',
    async () => {
      const ws = selectFreshWorkspace('views-desktop');
      const { script } = await writeStdioServer({
        resources: [
          { uri: 'ui://dash/panel', name: 'Live Metrics', description: 'Metrics dashboard', mimeType: 'text/html;profile=mcp-app', text: '<h1>Metrics</h1>' },
        ],
      });
      await inWorkspace(ws, async () => {
        await flujo.withApps(async apps => {
          await apps.updateServerConfig('dash-app', {
            name: 'dash-app', transport: 'stdio', command: process.execPath, args: [script], env: {}, disabled: false, enableMcpApps: true,
          }, { add: true });
          await apps.connectServer('dash-app');
        });
      });

      getSeams().mockFrame = (props: Record<string, unknown>) =>
        h('div', { 'data-testid': props.ownerScopeId ? 'global-persistent-view' : 'inline-details-view' }, String(props.uri ?? ''));

      const page = await mountAppsPage('/mcp?server=dash-app', { withGlobalHost: true });
      try {
        expect(await screen.findByRole('heading', { level: 2, name: 'dash-app' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'What it can do, one by one' }));
        expect(await screen.findByRole('heading', { name: 'Views' })).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Look: Live Metrics' }));
        expect(await screen.findByTestId('inline-details-view')).toHaveTextContent('ui://dash/panel');
        fireEvent.click(screen.getByRole('button', { name: 'Open it' }));
        expect(await screen.findByTestId('global-persistent-view')).toHaveTextContent('ui://dash/panel');

        // Navigate away inside the same shell -> global view stays alive while inline details unmount
        window.history.pushState(null, '', '/mcp?add=myself');
        expect(screen.getByTestId('global-persistent-view')).toHaveTextContent('ui://dash/panel');
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'On a phone Look shows only Open it, which opens the view as a page',
    async () => {
      const ws = selectFreshWorkspace('views-phone');
      const { script } = await writeStdioServer({
        resources: [
          { uri: 'ui://phone/card', name: 'Phone Board', description: 'Mobile view', mimeType: 'text/html;profile=mcp-app', text: '<h1>Phone</h1>' },
        ],
      });
      await inWorkspace(ws, async () => {
        await flujo.withApps(async apps => {
          await apps.updateServerConfig('phone-app', {
            name: 'phone-app', transport: 'stdio', command: process.execPath, args: [script], env: {}, disabled: false, enableMcpApps: true,
          }, { add: true });
          await apps.connectServer('phone-app');
        });
      });

      restoreMedia?.();
      restoreMedia = stubMatchMedia(query => query.includes('max-width'));

      getSeams().mockFrame = (props: Record<string, unknown>) => {
        const pageProp = props.page as { isOpen?: boolean } | undefined;
        return h('div', { 'data-testid': 'mcp-frame', 'data-phone-page': pageProp ? (pageProp.isOpen ? 'open' : 'folded') : 'inline' }, String(props.uri ?? ''));
      };

      const page = await mountAppsPage('/mcp?server=phone-app', { withGlobalHost: true });
      try {
        fireEvent.click(await screen.findByRole('button', { name: 'What it can do, one by one' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Look: Phone Board' }));

        // On a phone, Look shows ONLY "Open it" (no inline McpAppFrame)
        expect(screen.queryByTestId('mcp-frame')).toBeNull();
        const openBtn = screen.getByRole('button', { name: 'Open it' });
        fireEvent.click(openBtn);

        const openedPage = await screen.findByTestId('mcp-frame');
        expect(openedPage).toHaveAttribute('data-phone-page', 'open');
      } finally {
        page.unmount();
      }
    },
  ],

  // === 16. connected-apps-client-features ===
  [
    'What it may do controls questions, views, skills and Use one of my AIs',
    async () => {
      const ws = selectFreshWorkspace('client-may');
      await ensurePlayedModelInWorkspace(ws);
      await inWorkspace(ws, async () => {
        await flujo.withApps(apps =>
          apps.updateServerConfig('may-app', { name: 'may-app', transport: 'stdio', command: 'node', args: [], env: {}, disabled: true }, { add: true }),
        );
      });

      const page = await mountAppsPage('/mcp?server=may-app');
      try {
        expect(await screen.findByRole('heading', { level: 2, name: 'may-app' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'What it may do' }));

        const askSw = await screen.findByRole('switch', { name: 'Ask me questions' });
        const viewsSw = screen.getByRole('switch', { name: 'Show its own views' });
        const skillsSw = screen.getByRole('switch', { name: 'Offer skills' });
        const aiSw = screen.getByRole('switch', { name: 'Use one of my AIs' });

        expect(askSw).toBeChecked();
        expect(viewsSw).toBeChecked();
        expect(skillsSw).toBeChecked();
        expect(aiSw).not.toBeChecked();

        fireEvent.click(aiSw);
        const whichAi = await screen.findByRole('combobox', { name: 'Which AI it uses' });
        fireEvent.mouseDown(whichAi);
        fireEvent.click(await screen.findByRole('option', { name: /played/i }));

        const oftenInput = screen.getByRole('textbox', { name: 'How often in a minute' });
        fireEvent.change(oftenInput, { target: { value: '15' } });
        fireEvent.blur(oftenInput);

        await waitUntil(async () => {
          const cfgs = await pageMcp().loadServerConfigs();
          const saved = Array.isArray(cfgs) ? cfgs.find(c => c.name === 'may-app') : undefined;
          return saved?.sampling?.enabled === true && saved.sampling.modelId === 'played' && saved.sampling.maxCallsPerMinute === 15;
        });
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'Isolated or host-trusted apps keep questions, views and skills off until switched on',
    async () => {
      const ws = selectFreshWorkspace('client-isolated');
      await inWorkspace(ws, async () => {
        const { saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
        await saveItem(StorageKey.MCP_SERVERS, {
          'iso-app': {
            name: 'iso-app',
            transport: 'stdio',
            command: 'node',
            args: [],
            env: {},
            disabled: true,
            isolation: { mode: 'container', image: 'alpine:3.20' },
          },
          'trusted-app': {
            name: 'trusted-app',
            transport: 'stdio',
            command: 'node',
            args: [],
            env: {},
            disabled: true,
            trustedHost: { mode: 'managed' },
          },
        });
      });

      let page = await mountAppsPage('/mcp?server=iso-app');
      try {
        fireEvent.click(await screen.findByRole('button', { name: 'What it may do' }));
        expect(await screen.findByRole('switch', { name: 'Ask me questions' })).not.toBeChecked();
        expect(screen.getByRole('switch', { name: 'Show its own views' })).not.toBeChecked();
        expect(screen.getByRole('switch', { name: 'Offer skills' })).not.toBeChecked();

        fireEvent.click(screen.getByRole('switch', { name: 'Show its own views' }));
        await waitUntil(async () => {
          const cfgs = await pageMcp().loadServerConfigs();
          return Array.isArray(cfgs) && cfgs.find(c => c.name === 'iso-app')?.enableMcpApps === true;
        });

        page = await page.reload('/mcp?server=trusted-app');
        fireEvent.click(await screen.findByRole('button', { name: 'What it may do' }));
        expect(await screen.findByRole('switch', { name: 'Ask me questions' })).not.toBeChecked();
        expect(screen.getByRole('switch', { name: 'Show its own views' })).not.toBeChecked();
        expect(screen.getByRole('switch', { name: 'Offer skills' })).not.toBeChecked();
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'Let programs outside FLUJO use it shows proxy address with Copy address and JSON',
    async () => {
      const ws = selectFreshWorkspace('client-outside');
      await inWorkspace(ws, async () => {
        await flujo.withApps(apps =>
          apps.updateServerConfig('proxy-app', { name: 'proxy-app', transport: 'stdio', command: 'node', args: [], env: {}, disabled: true }, { add: true }),
        );
      });

      const copied: string[] = [];
      Object.assign(navigator, {
        clipboard: { writeText: async (text: string) => { copied.push(text); } },
      });

      const page = await mountAppsPage('/mcp?server=proxy-app');
      try {
        fireEvent.click(await screen.findByRole('button', { name: 'Others may use it' }));
        const allowSw = await screen.findByRole('switch', { name: 'Let programs outside FLUJO use it' });
        expect(allowSw).not.toBeChecked();
        fireEvent.click(allowSw);

        expect(await screen.findByText(/\/mcp-proxy\/proxy-app/)).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Copy the address' }));
        await waitUntil(() => copied.some(t => t.includes('/mcp-proxy/proxy-app')));

        fireEvent.click(screen.getByRole('button', { name: 'Copy as JSON' }));
        await waitUntil(() => copied.some(t => t.includes('"mcpServers"') && t.includes('/mcp-proxy/proxy-app')));
      } finally {
        page.unmount();
      }
    },
  ],

  // === 17. connected-apps-update ===
  [
    'A GitHub app with a newer commit offers Update at top and Install again below',
    async () => {
      selectFreshWorkspace('upd-banner');
      const { dir, githubUrl } = await registerGitRepo('acme/upd-banner');
      await fs.writeFile(path.join(dir, 'README.md'), '```json\n{"mcpServers":{"upd-banner":{"command":"node","args":["app.js"]}}}\n```', 'utf8');
      await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'upd-banner', scripts: { build: 'node -e "0"' } }), 'utf8');
      await fs.writeFile(path.join(dir, 'app.js'), `
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  if (!line.trim()) return;
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === 'initialize') console.log(JSON.stringify({ jsonrpc: '2.0', id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'upd-banner', version: '1.0' } } }));
  else console.log(JSON.stringify({ jsonrpc: '2.0', id, result: { tools: [] } }));
});
`, 'utf8');
      git(dir, 'add', '.');
      git(dir, 'commit', '-qm', 'v1');

      const installRes = await pageMcp().installFromRepository(githubUrl);
      expect('name' in installRes && installRes.name).toBe('upd-banner');

      await waitUntil(async () => {
        const statuses = await pageMcp().loadStatuses();
        return !('failure' in statuses) && statuses['upd-banner']?.status === 'connected' && !statuses['upd-banner']?.installation;
      });

      // Publish v2 commit to remote origin
      await fs.writeFile(path.join(dir, 'version.txt'), 'v2', 'utf8');
      git(dir, 'add', '.');
      git(dir, 'commit', '-qm', 'v2');

      const { invalidateUpdateCache } = require('@/frontend/components/mcp/MCPServerManager/utils/serverUpdates') as typeof import('@/frontend/components/mcp/MCPServerManager/utils/serverUpdates');
      invalidateUpdateCache('upd-banner');

      const page = await mountAppsPage('/mcp?server=upd-banner');
      try {
        expect(await screen.findByText('There is a newer version.')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Update' })).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Install and update' }));
        expect(await screen.findByRole('button', { name: 'Install again' })).toBeInTheDocument();
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'Failed or stopped updates restore the old version, or offer Try again or Install now',
    async () => {
      const ws = selectFreshWorkspace('upd-fallback');
      await inWorkspace(ws, async () => {
        await flujo.withApps(apps =>
          apps.updateServerConfig('fb-app', { name: 'fb-app', transport: 'stdio', command: 'node', args: [], rootPath: 'mcp-servers/fb-app', env: {}, disabled: true }, { add: true }),
        );
      });

      getSeams().statusPatch = {
        'fb-app': { status: 'disconnected', installation: { id: 'j1', kind: 'update', state: 'failed', error: 'npm ERR! 500' } },
      };

      let page = await mountAppsPage('/mcp?server=fb-app');
      try {
        // 1. Rollback succeeded -> "The update did not work. The version before is back."
        expect(await screen.findByText(/The update did not work\. The version before is back\./)).toBeInTheDocument();

        // 2. Rollback impossible on failure -> "The new version is here but not installed" with "Try again"
        getSeams().statusPatch = {
          'fb-app': { status: 'disconnected', installation: { id: 'j2', kind: 'update', state: 'failed', error: 'ENOSPC', needsInstall: true } },
        };
        page = await page.reload('/mcp?server=fb-app');
        expect((await screen.findAllByText('The new version is here but not installed')).length).toBeGreaterThanOrEqual(1);
        expect(screen.getAllByRole('button', { name: 'Try again' }).length).toBeGreaterThanOrEqual(1);

        // 3. Rollback impossible after Stop / restart -> "The new version is here but not installed" with "Install now"
        getSeams().statusPatch = {
          'fb-app': { status: 'disconnected', installation: { id: 'j3', kind: 'update', state: 'stopped', needsInstall: true } },
        };
        page = await page.reload('/mcp?server=fb-app');
        expect((await screen.findAllByText('The new version is here but not installed')).length).toBeGreaterThanOrEqual(1);
        expect(screen.getAllByRole('button', { name: 'Install now' }).length).toBeGreaterThanOrEqual(1);
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'A chat needing an updating app waits with a notice until finished or stopped',
    async () => {
      const ws = selectFreshWorkspace('upd-chat-wait');
      await ensurePlayedModelInWorkspace(ws);
      const holdBuild = path.join(rootDir, `hold-upd-build-${++scriptCounter}`);
      const { dir, githubUrl } = await registerGitRepo('acme/chat-wait-app');
      await fs.writeFile(path.join(dir, 'README.md'), '```json\n{"mcpServers":{"chat-wait-app":{"command":"node","args":["app.js"]}}}\n```', 'utf8');
      await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'chat-wait-app', scripts: { build: 'node build.js' } }), 'utf8');
      await fs.writeFile(path.join(dir, 'build.js'), `
const fs = require('node:fs');
const hold = ${JSON.stringify(holdBuild)};
const wait = () => {
  if (!fs.existsSync(hold)) { fs.writeFileSync('ver.txt', fs.readFileSync('src-ver.txt', 'utf8')); return; }
  setTimeout(wait, 25);
};
wait();
`, 'utf8');
      await fs.writeFile(path.join(dir, 'src-ver.txt'), 'v1', 'utf8');
      await fs.writeFile(path.join(dir, 'app.js'), `
const fs = require('node:fs');
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  if (!line.trim()) return;
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  const ver = fs.readFileSync('ver.txt', 'utf8').trim();
  if (method === 'initialize') console.log(JSON.stringify({ jsonrpc: '2.0', id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'chat-wait-app', version: ver } } }));
  else if (method === 'tools/list') console.log(JSON.stringify({ jsonrpc: '2.0', id, result: { tools: [{ name: 'check_ver', inputSchema: { type: 'object', properties: {} } }] } }));
  else console.log(JSON.stringify({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'running-' + ver }] } }));
});
`, 'utf8');
      git(dir, 'add', '.');
      git(dir, 'commit', '-qm', 'v1');

      await pageMcp().installFromRepository(githubUrl);
      await waitUntil(async () => {
        const statuses = await pageMcp().loadStatuses();
        return !('failure' in statuses) && statuses['chat-wait-app']?.status === 'connected' && !statuses['chat-wait-app']?.installation;
      });

      await inWorkspace(ws, async () => {
        const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
        await flowService.saveFlow(makeAgentFlow('ag-wait-upd', 'Waiting Agent', ['chat-wait-app']));
      });

      // Publish v2 and hold its build so the app stays in updating state
      await fs.writeFile(holdBuild, 'hold', 'utf8');
      await fs.writeFile(path.join(dir, 'src-ver.txt'), 'v2', 'utf8');
      git(dir, 'add', '.');
      git(dir, 'commit', '-qm', 'v2');
      await pageMcp().startInstallation('chat-wait-app', 'update');

      await waitUntil(async () => {
        const statuses = await pageMcp().loadStatuses();
        return !('failure' in statuses) && statuses['chat-wait-app']?.installation?.step === 'build';
      });

      const setup: ChatSetup = {
        answerer: { kind: 'agent', id: 'ag-wait-upd', name: 'Waiting Agent' },
        apps: [],
        level: 'never',
      };
      flujo.ai.thinks = true;
      await flujo.api().sendMessage('chat-upd-stop', { clientId: 'cu1', text: 'STOP_WHILE_UPDATING', when: 'now', setup });
      await flujo.api().sendMessage('chat-upd-resume', { clientId: 'cu2', text: 'RESUME_AFTER_UPDATE', when: 'now', setup });

      try {
        const stopView = await mountChatPage('chat-upd-stop');
        try {
          expect(await screen.findByText('chat-wait-app is being updated. The chat goes on by itself when that is done.')).toBeInTheDocument();
          fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
          await waitUntil(async () => {
            const opened = await flujo.api().openChat('chat-upd-stop', { limit: 20 });
            return opened.row.state !== 'working';
          });
        } finally {
          stopView.unmount();
        }

        // Release build -> second chat resumes automatically and uses v2
        await fs.unlink(holdBuild);
        await flujo.ai.goOn('RESUME_AFTER_UPDATE', [{ name: encodeTool('chat-wait-app', 'check_ver'), args: {} }]);
        await flujo.ai.goOn('running-v2', 'Finished on v2 after waiting.');
        flujo.ai.thinks = false;

        await waitUntil(async () => {
          const opened = await flujo.api().openChat('chat-upd-resume', { limit: 50 });
          return opened.messages.some(m => m.content === 'Finished on v2 after waiting.');
        });
      } finally {
        await fs.unlink(holdBuild).catch(() => undefined);
      }
    },
  ],
  [
    'An app missing its files says Not installed yet with Install now or file picker',
    async () => {
      const ws = selectFreshWorkspace('upd-missing-files');
      const { dir, githubUrl } = await registerGitRepo('acme/backup-gh');
      await fs.writeFile(path.join(dir, 'README.md'), '```json\n{"mcpServers":{"backup-gh":{"command":"node","args":["app.js"]}}}\n```', 'utf8');
      await fs.writeFile(path.join(dir, 'app.js'), `
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  if (!line.trim()) return;
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === 'initialize') console.log(JSON.stringify({ jsonrpc: '2.0', id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'backup-gh', version: '1.0' } } }));
  else console.log(JSON.stringify({ jsonrpc: '2.0', id, result: { tools: [{ name: 'back_ok', inputSchema: { type: 'object' } }] } }));
});
`, 'utf8');
      git(dir, 'add', '.');
      git(dir, 'commit', '-qm', 'v1');

      await inWorkspace(ws, async () => {
        await flujo.withApps(async apps => {
          await apps.updateServerConfig('backup-gh', {
            name: 'backup-gh',
            transport: 'stdio',
            command: 'node',
            args: ['app.js'],
            rootPath: 'mcp-servers/acme-backup-gh',
            source: { type: 'github', repositoryUrl: githubUrl },
            env: {},
            disabled: false,
          }, { add: true });
          await apps.updateServerConfig('backup-bundle', {
            name: 'backup-bundle',
            transport: 'stdio',
            command: 'node',
            args: ['server/index.js'],
            rootPath: 'mcp-servers/mcpb/backup-bundle',
            source: { type: 'mcpb', name: 'backup-bundle', version: '1.0.0', digest: 'a'.repeat(64) },
            env: {},
            disabled: false,
          }, { add: true });
        });
      });

      const page = await mountAppsPage('/mcp?server=backup-gh');
      try {
        expect(await screen.findByRole('heading', { level: 2, name: 'backup-gh' })).toBeInTheDocument();
        await waitUntil(() => (document.querySelector('[data-app-name="backup-gh"]')?.textContent ?? '').includes('Not installed yet'));
        expect(document.querySelector('[data-app-name="backup-bundle"]')).toHaveTextContent('Not installed yet');

        // GitHub app offers "Install now" and installs when clicked
        const ghRow = document.querySelector<HTMLElement>('[data-app-name="backup-gh"]')!;
        fireEvent.click(within(ghRow).getByRole('button', { name: 'Install now' }));
        await waitUntil(() => (document.querySelector('[data-app-name="backup-gh"]')?.textContent ?? '').includes('Works'));

        // Bundle app missing its files asks for its file with "Add from a file…"
        fireEvent.click(within(document.querySelector<HTMLElement>('[data-app-name="backup-bundle"]')!).getByRole('link'));
        expect(await screen.findByText(/^This app came from a bundle file, and its program is not on this computer\./)).toBeInTheDocument();
        const picker = document.querySelector<HTMLInputElement>('input[type="file"]')!;
        const clickSpy = jest.spyOn(picker, 'click');
        fireEvent.click(screen.getByRole('button', { name: 'Add from a file…' }));
        expect(clickSpy).toHaveBeenCalled();
      } finally {
        page.unmount();
      }
    },
  ],

  // === 18. connected-apps-from-github ===
  [
    'Adding a GitHub link adds and opens the app at once while steps run',
    async () => {
      selectFreshWorkspace('gh-add-open');
      const holdBuild = path.join(rootDir, `hold-gh-add-${++scriptCounter}`);
      await fs.writeFile(holdBuild, 'hold', 'utf8');
      const { dir, githubUrl } = await registerGitRepo('acme/gh-fast');
      await fs.writeFile(path.join(dir, 'README.md'), '```json\n{"mcpServers":{"gh-fast":{"command":"node","args":["app.js"]}}}\n```', 'utf8');
      await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'gh-fast', scripts: { build: 'node build.js' } }), 'utf8');
      await fs.writeFile(path.join(dir, 'build.js'), `
const fs = require('node:fs');
const hold = ${JSON.stringify(holdBuild)};
const check = () => { if (!fs.existsSync(hold)) process.exit(0); setTimeout(check, 20); };
check();
`, 'utf8');
      await fs.writeFile(path.join(dir, 'app.js'), `
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  if (!line.trim()) return;
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === 'initialize') console.log(JSON.stringify({ jsonrpc: '2.0', id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'gh-fast', version: '1.0' } } }));
  else console.log(JSON.stringify({ jsonrpc: '2.0', id, result: { tools: [] } }));
});
`, 'utf8');
      git(dir, 'add', '.');
      git(dir, 'commit', '-qm', 'v1');

      const page = await mountAppsPage('/mcp?add=menu');
      try {
        const field = await screen.findByRole('textbox', { name: 'What do you need? Or paste an address, a GitHub link or a command' });
        fireEvent.change(field, { target: { value: githubUrl } });
        fireEvent.click(await screen.findByRole('button', { name: /^Get this app from GitHub/ }));
        fireEvent.click(await screen.findByRole('button', { name: 'Add' }));

        expect(await screen.findByRole('heading', { level: 2, name: 'gh-fast' })).toBeInTheDocument();
        await waitFor(() => expect(window.location.search).toBe('?server=gh-fast'));
        await waitUntil(() => screen.queryAllByText('Building').length >= 1);

        await fs.unlink(holdBuild);
        await waitUntil(() => (document.querySelector('[data-app-name="gh-fast"]')?.textContent ?? '').includes('Works'));
      } finally {
        await fs.unlink(holdBuild).catch(() => undefined);
        page.unmount();
      }
    },
  ],
  [
    'When FLUJO cannot tell how a GitHub app starts, its row says so',
    async () => {
      selectFreshWorkspace('gh-unknown-start');
      const { dir, githubUrl } = await registerGitRepo('acme/gh-mystery');
      await fs.writeFile(path.join(dir, 'notes.txt'), 'Just plain text without any MCP config or manifest.', 'utf8');
      git(dir, 'add', '.');
      git(dir, 'commit', '-qm', 'v1');

      await pageMcp().installFromRepository(githubUrl);
      const page = await mountAppsPage('/mcp?server=gh-mystery');
      try {
        expect(await screen.findByRole('heading', { level: 2, name: 'gh-mystery' })).toBeInTheDocument();
        await waitUntil(() => (document.querySelector('[data-app-name="gh-mystery"]')?.textContent ?? '').includes('FLUJO does not know how it starts'));
        fireEvent.click(await screen.findByRole('button', { name: 'Enter the rest myself' }));
        expect(await screen.findByRole('textbox', { name: 'Command' })).toBeInTheDocument();
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'Adding the same GitHub link updates, while another branch gets its own folder',
    async () => {
      selectFreshWorkspace('gh-branches');
      const { dir, githubUrl } = await registerGitRepo('acme/gh-multi');
      const writeVer = async (ver: string) => {
        await fs.writeFile(path.join(dir, 'README.md'), '```json\n{"mcpServers":{"gh-multi":{"command":"node","args":["app.js"]}}}\n```', 'utf8');
        await fs.writeFile(path.join(dir, 'app.js'), `
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  if (!line.trim()) return;
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === 'initialize') console.log(JSON.stringify({ jsonrpc: '2.0', id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'gh-multi', version: '1.0' } } }));
  else if (method === 'tools/list') console.log(JSON.stringify({ jsonrpc: '2.0', id, result: { tools: [{ name: ${JSON.stringify(ver)}, inputSchema: { type: 'object' } }] } }));
  else console.log(JSON.stringify({ jsonrpc: '2.0', id, result: {} }));
});
`, 'utf8');
        git(dir, 'add', '.');
        git(dir, 'commit', '-qm', ver);
      };

      await writeVer('main_v1');
      await pageMcp().installFromRepository(githubUrl);
      await waitUntil(async () => (await pageMcp().listServerTools('gh-multi')).tools?.some(t => t.name === 'main_v1') === true);

      // Create beta branch in origin, then advance main to main_v2
      git(dir, 'checkout', '-qb', 'beta');
      await writeVer('beta_v1');
      git(dir, 'checkout', '-q', 'main');
      await writeVer('main_v2');

      // Re-adding the same GitHub link brings the newest version
      await pageMcp().installFromRepository(githubUrl);
      await waitUntil(async () => {
        pageMcp().clearToolsCache();
        return (await pageMcp().listServerTools('gh-multi')).tools?.some(t => t.name === 'main_v2') === true;
      });

      // Adding another branch gets a folder of its own
      const betaRes = await pageMcp().installFromRepository(`${githubUrl}/tree/beta`);
      expect('name' in betaRes).toBe(true);
      const betaName = 'name' in betaRes ? betaRes.name : '';
      await waitUntil(async () => {
        pageMcp().clearToolsCache();
        return (await pageMcp().listServerTools(betaName)).tools?.some(t => t.name === 'beta_v1') === true;
      });

      const cfgs = await pageMcp().loadServerConfigs();
      const mainCfg = Array.isArray(cfgs) ? cfgs.find(c => c.name === 'gh-multi') : undefined;
      const betaCfg = Array.isArray(cfgs) ? cfgs.find(c => c.name === betaName) : undefined;
      expect(mainCfg?.rootPath).not.toBe(betaCfg?.rootPath);
    },
  ],
  [
    'A GitHub link to a missing repository folder reports that folder in details',
    async () => {
      selectFreshWorkspace('gh-missing-dir');
      const { dir, githubUrl } = await registerGitRepo('acme/gh-nosub');
      await fs.writeFile(path.join(dir, 'README.md'), '# Empty repo\n', 'utf8');
      git(dir, 'add', '.');
      git(dir, 'commit', '-qm', 'v1');

      const added = await pageMcp().installFromRepository(`${githubUrl}/tree/main/packages/missing-sub`);
      const appName = 'name' in added ? added.name : 'missing-sub';

      const page = await mountAppsPage(`/mcp?server=${encodeURIComponent(appName)}`);
      try {
        expect(await screen.findByText('The repository has no folder “packages/missing-sub”. Check the link.')).toBeInTheDocument();
      } finally {
        page.unmount();
      }
    },
  ],
];

const ROWS: readonly Row[] = [...ROWS_PART_1, ...ROWS_PART_2];

describe('connected apps promises', () => {
  beforeEach(async () => {
    await resetDefaultWorkspace();
  });

  it.each(ROWS)('%s', async (_promise, run) => {
    await run();
  });
});
