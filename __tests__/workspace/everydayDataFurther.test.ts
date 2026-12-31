/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
/**
 * Second-round everyday work with workspaces, backups, the trash, moving the data folder,
 * and bringing chats in: the page's own React components in jsdom against the real FLUJO
 * server, real routes, real files, two open windows, reloads, and restarts in between.
 */
import '../../jest.setup.jsdom';
import React from 'react';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { act, cleanup, configure, fireEvent, render, within } from '@testing-library/react';
import { newAgent } from '@/frontend/components/Agents/create/newAgent';
import { BACKUP_PARTS } from '@/frontend/components/Settings/BackupParts';
import {
  draftOf as automationDraftOf,
  inputOf as automationInputOf,
  newStart,
} from '@/frontend/components/automations/form/automationDraft';
import { pageWords } from '@/frontend/i18n/pageWords';
import { flowService } from '@/frontend/services/flow';
import { plannedExecutionsService } from '@/frontend/services/plannedExecutions';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { BackupJob } from '@/shared/types/backup';
import type { Deletion, ThingToDelete } from '@/shared/types/deletion';
import type { Model } from '@/shared/types/model';
import { StorageKey } from '@/shared/types/storage';
import type { TrashEntry } from '@/shared/types/trash';
import { removeWithRetry } from '@/utils/transientFileRetry';
import { letTheBrowserMeasure } from '../helpers/browserParts';
import { RealChatServer, realSetup } from '../helpers/realChatServer';
import { stubMatchMedia } from '../helpers/scrollStub';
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
  const nav = jest.requireActual('../frontend/components/chatList/navigation') as typeof import('../frontend/components/chatList/navigation');
  return {
    ...nav,
    useRouter: () => ({
      ...nav.useRouter(),
      replace: (href: string) => window.history.replaceState(null, '', href),
      push: (href: string) => window.history.pushState(null, '', href),
      back: () => window.history.back(),
      refresh: () => undefined,
    }),
  };
});
jest.mock('next/link', () => {
  const ReactActual = jest.requireActual('react') as typeof import('react');
  return {
    __esModule: true,
    default: ReactActual.forwardRef<HTMLAnchorElement, React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }>(
      function MockNextLink({ href, onClick, target, ...props }, ref) {
        return ReactActual.createElement('a', {
          ...props,
          ref,
          href,
          target,
          onClick: (event: React.MouseEvent<HTMLAnchorElement>) => {
            onClick?.(event);
            if (!event.defaultPrevented && !target && typeof href === 'string' && href.startsWith('/')) {
              event.preventDefault();
              window.history.pushState(null, '', href);
            }
          },
        });
      },
    ),
  };
});
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));
jest.mock('@/frontend/components/UsageSignalNotice', () => ({ __esModule: true, default: () => null }));

jest.setTimeout(180_000);

const h = React.createElement;

class FetchXmlHttpRequest {
  method = 'GET';
  url = '';
  headers: Record<string, string> = {};
  status = 0;
  responseText = '';
  upload: { onprogress?: (event: { loaded: number }) => void } = {};
  onload?: () => void;
  onerror?: () => void;
  onabort?: () => void;
  onloadend?: () => void;
  private controller = new AbortController();

  open(method: string, url: string): void {
    this.method = method;
    this.url = url;
  }

  setRequestHeader(name: string, value: string): void {
    this.headers[name] = value;
  }

  abort(): void {
    this.controller.abort();
  }

  send(body?: Blob | null): void {
    void (async () => {
      try {
        const bytes = body ? Buffer.from(await body.arrayBuffer()) : undefined;
        const response = await globalThis.fetch(this.url, {
          method: this.method,
          headers: this.headers,
          body: bytes,
          signal: this.controller.signal,
        });
        this.upload.onprogress?.({ loaded: bytes?.length ?? 0 });
        this.status = response.status;
        this.responseText = await response.text();
        this.onload?.();
      } catch {
        if (this.controller.signal.aborted) this.onabort?.();
        else this.onerror?.();
      } finally {
        this.onloadend?.();
      }
    })();
  }
}

let flujo: RealChatServer;
let realFetch: typeof fetch;
let restoreMedia: (() => void) | undefined;
let seq = 0;
const nextId = (prefix: string) => `${prefix}-${(seq += 1)}`;
const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `flujo-data2-${prefix}-`));
  tempDirs.push(dir);
  return dir;
}

async function withWorkspaceFetch<T>(workspace: string, work: () => Promise<T>): Promise<T> {
  const prevGlobal = globalThis.fetch;
  const prevWindow = window.fetch;
  const scoped = ((input: RequestInfo | URL, init?: RequestInit) => {
    if (typeof input === 'string' && input.startsWith('http://localhost/')) {
      const parsed = new URL(input);
      return realFetch(withWorkspaceUrl(`${parsed.pathname}${parsed.search}`, workspace), init);
    }
    if (typeof input === 'string' && (input.startsWith('/api/') || input.startsWith('/v1/'))) {
      return realFetch(withWorkspaceUrl(input, workspace), init);
    }
    return realFetch(input, init);
  }) as typeof fetch;
  globalThis.fetch = scoped;
  window.fetch = scoped;
  (require('@/frontend/services/flow') as typeof import('@/frontend/services/flow')).flowService.forgetFlows();
  flowService.forgetFlows();
  try {
    return await work();
  } finally {
    globalThis.fetch = prevGlobal;
    window.fetch = prevWindow;
    (require('@/frontend/services/flow') as typeof import('@/frontend/services/flow')).flowService.forgetFlows();
    flowService.forgetFlows();
  }
}

async function apiJson<T>(workspace: string, route: string, method = 'GET', body?: unknown): Promise<{ status: number; body: T }> {
  const res = await realFetch(withWorkspaceUrl(route, workspace), {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const parsed = res.status === 204 ? (undefined as T) : ((await res.json()) as T);
  return { status: res.status, body: parsed };
}

export async function waitForBackupJob(
  workspace: string,
  id: string,
  predicate: (job: BackupJob) => boolean,
): Promise<BackupJob> {
  let found: BackupJob | undefined;
  await waitUntil(async () => {
    const { body } = await apiJson<{ backups: BackupJob[] }>(workspace, '/api/backups');
    found = body.backups.find(b => b.id === id);
    return found !== undefined && predicate(found);
  }, { waitingFor: `backup job ${id} in ${workspace}` });
  return found!;
}

async function makeWorkspace(title: string): Promise<string> {
  const res = await realFetch('/api/workspaces', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: title }),
  });
  expect(res.status).toBe(201);
  const data = (await res.json()) as { workspace: { name: string } };
  return data.workspace.name;
}

async function cleanupWorkspace(name: string): Promise<void> {
  await realFetch('/api/workspaces', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  }).catch(() => undefined);
  await realFetch(`/api/workspaces/deleted/${encodeURIComponent(name)}`, { method: 'DELETE' }).catch(() => undefined);
  if (process.env.FLUJO_DATA_DIR) {
    await removeWithRetry(path.join(process.env.FLUJO_DATA_DIR, 'workspaces', name)).catch(() => undefined);
  }
}

async function seedWorkspaceDefaults(workspace: string): Promise<Model> {
  const { runWithWorkspace } = flujo.part<typeof import('@/utils/workspace')>('utils/workspace');
  const { loadItem, saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
  const { flowService: backendFlows } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
  const [models, agent] = await Promise.all([
    loadItem<Model[]>('models' as StorageKey, []),
    backendFlows.getFlow('agent'),
  ]);
  await runWithWorkspace(workspace, async () => {
    await saveItem('models' as StorageKey, models);
    if (agent) await backendFlows.saveFlow(agent);
  });
  return models[0];
}

function installLocalhostFetchBridge(): void {
  const baseFetch = realFetch;
  const bridged: typeof fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    if (typeof input === 'string' && input.startsWith('http://localhost/')) {
      const parsed = new URL(input);
      return baseFetch(`${parsed.pathname}${parsed.search}`, init);
    }
    if (typeof Request !== 'undefined' && input instanceof Request && input.url.startsWith('http://localhost/')) {
      const parsed = new URL(input.url);
      return baseFetch(`${parsed.pathname}${parsed.search}`, {
        method: input.method,
        headers: input.headers,
        body: init?.body,
        signal: init?.signal ?? input.signal,
        ...init,
      });
    }
    return baseFetch(input, init);
  };
  globalThis.fetch = bridged;
  window.fetch = bridged;
}

async function restartFlujo(meanwhile?: () => Promise<void>): Promise<void> {
  await flujo.restart(meanwhile);
  realFetch = globalThis.fetch;
  installLocalhostFetchBridge();
  flowService.forgetFlows();
}

interface MountedView {
  container: HTMLElement;
  unmount: () => void;
  reload: (url?: string) => Promise<MountedView>;
}

async function mountInWorkspace(
  workspace: string,
  url: string,
  buildElement: () => React.ReactElement,
  options: { separateContainer?: boolean } = {},
): Promise<MountedView> {
  const wsSelection = require('@/frontend/utils/workspaceSelection') as typeof import('@/frontend/utils/workspaceSelection');
  if (!options.separateContainer) {
    wsSelection.__resetWorkspaceSelectionForTests();
    installLocalhostFetchBridge();
  }
  wsSelection.setSelectedWorkspace(workspace);
  window.history.replaceState(null, '', wsSelection.withWorkspaceUrl(url, workspace));
  wsSelection.initializeWorkspaceSelection();

  const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
  const { ThemeProvider } = require('@/frontend/contexts/ThemeContext') as typeof import('@/frontend/contexts/ThemeContext');
  const { AskFlujoProvider } = require('@/frontend/contexts/AskFlujoContext') as typeof import('@/frontend/contexts/AskFlujoContext');
  const StorageContext = (require('@/frontend/contexts/StorageContext') as typeof import('@/frontend/contexts/StorageContext')).default;
  const { createDefaultSettings } = require('@/shared/config/defaultSettings') as typeof import('@/shared/config/defaultSettings');

  const hostEl = options.separateContainer ? document.body.appendChild(document.createElement('div')) : undefined;
  let rendered!: ReturnType<typeof render>;
  await act(async () => {
    rendered = render(
      h(
        I18nProvider,
        null,
        h(
          ThemeProvider,
          null,
          h(
            StorageContext.Provider,
            {
              value: {
                isLoading: false,
                settingsHydrated: true,
                settings: createDefaultSettings(),
                globalEnvVars: {},
                setGlobalEnvVars: async () => undefined,
                updateSettings: async () => undefined,
                setKey: async () => undefined,
                changeKey: async () => false,
                verifyKey: async () => false,
              } as never,
            },
            h(AskFlujoProvider, null, buildElement()),
          ),
        ),
      ),
      hostEl ? { container: hostEl } : undefined,
    );
  });

  const close = () => {
    rendered.unmount();
    hostEl?.remove();
  };

  return {
    container: rendered.container,
    unmount: close,
    async reload(nextUrl) {
      const target = nextUrl ?? `${window.location.pathname}${window.location.search}`;
      close();
      return mountInWorkspace(workspace, target, buildElement, options);
    },
  };
}

async function clickButton(element: HTMLElement): Promise<void> {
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
    asyncUtilTimeout: 60_000,
    getElementError: message => new Error((message ?? 'Element query failed').split('\n')[0]),
  });
  letTheBrowserMeasure();
  URL.createObjectURL = jest.fn(() => 'blob:flujo-everyday-data-2');
  URL.revokeObjectURL = jest.fn();
  Object.assign(globalThis, { XMLHttpRequest: FetchXmlHttpRequest });
  Object.assign(window, { XMLHttpRequest: FetchXmlHttpRequest });
  flujo = await RealChatServer.start();
  realFetch = globalThis.fetch;
  installLocalhostFetchBridge();
});

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, '', '/settings');
  restoreMedia = stubMatchMedia(query => query.includes('min-width: 1000px'));
});

afterEach(async () => {
  cleanup();
  restoreMedia?.();
  restoreMedia = undefined;
  jest.restoreAllMocks();
  if (!flujo) return;
  flujo.ai.thinks = false;
  flujo.ai.finishAll();
  await flujo.rest();
});

afterAll(async () => {
  cleanup();
  (globalThis as { __flujo_app_installation_cron?: { stop(): void } }).__flujo_app_installation_cron?.stop();
  for (const fn of process.listeners('SIGTERM')) {
    if (String(fn).includes('stopFlujo')) process.off('SIGTERM', fn);
  }
  await flujo?.close();
  for (const dir of tempDirs) {
    await removeWithRetry(dir).catch(() => undefined);
  }
});

interface DataRow {
  what: string;
  state: string;
  run: () => Promise<void>;
}

const YEAR_MS = 365 * 24 * 60 * 60 * 1_000;

const rows: DataRow[] = [
  {
    what: 'deletes many agents, automations, AIs, apps and chats, resumes an interrupted batch deletion and an interrupted Undo across FLUJO restarts and page reloads, brings some back from Recently deleted, empties the trash, sweeps year-old entries, and tidies orphaned files',
    state: 'batch deletion and Undo interrupted by restarts with reloaded and second-window pages, year-old trash and deleted workspace, selective restore and delete-for-good, emptied chat trash, and Storage Usage tidy-up',
    run: async () => {
      const ws = await makeWorkspace(nextId('Trash Daily'));
      const yearOldWs = await makeWorkspace(nextId('Year Old Studio'));
      try {
        const played = await seedWorkspaceDefaults(ws);

        // 1) Seed a year-old deleted workspace alongside our workspace: deletedWorkspaces should expire & hide it.
        await realFetch('/api/workspaces', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: yearOldWs }),
        });
        const oldMark = path.join(process.env.FLUJO_DATA_DIR!, 'workspaces', yearOldWs, '.deleted');
        const yearAgoSec = (Date.now() - YEAR_MS) / 1_000;
        await fs.utimes(oldMark, yearAgoSec, yearAgoSec);
        const deletedWsList = (await (await realFetch('/api/workspaces/deleted')).json()) as TrashEntry[];
        expect(deletedWsList.some(entry => entry.itemId === yearOldWs)).toBe(false);

        // 2) Seed models, apps, agents, automations, chats, a year-old trash entry, and a year-old orphaned run-resource file.
        for (const id of ['batch-ai-1', 'batch-ai-2', 'keep-ai-3']) {
          const res = await apiJson<Model>(ws, '/api/model', 'POST', {
            id,
            name: 'played',
            displayName: `Model ${id}`,
            provider: 'openai',
            adapter: 'openai',
            baseUrl: played.baseUrl,
            ApiKey: '',
          });
          expect(res.status).toBe(201);
        }

        for (const name of ['batch-app-1', 'batch-app-2']) {
          const res = await apiJson(ws, '/api/mcp/servers', 'POST', {
            name,
            transport: 'stdio',
            command: 'no-such-program',
            args: [],
            env: {},
            disabled: true,
          });
          expect(res.status).toBe(201);
        }

        const agent1 = newAgent('Batch Writer One', { name: 'Write', model: played, instructions: 'Write one.' });
        const agent2 = newAgent('Batch Writer Two', { name: 'Write', model: played, instructions: 'Write two.' });
        const yearOldAgent = newAgent('Year Old Deleted Agent', { name: 'Old', model: played, instructions: 'Old.' });

        let auto1Id = '';
        let auto2Id = '';
        await withWorkspaceFetch(ws, async () => {
          expect((await flowService.addFlow(agent1)).success).toBe(true);
          expect((await flowService.addFlow(agent2)).success).toBe(true);
          expect((await flowService.addFlow(yearOldAgent)).success).toBe(true);

          const makeAuto = async (title: string, flowId: string) => {
            const created = await plannedExecutionsService.create(
              automationInputOf(
                { ...automationDraftOf(), flowId, prompt: `Run ${title}`, trigger: { ...newStart('webhook'), type: 'webhook', token: `tok-${randomUUID()}` } },
                title,
              ),
            );
            expect(created.success).toBe(true);
            return created.execution!.id;
          };
          auto1Id = await makeAuto('Batch Nightly One', agent1.id);
          auto2Id = await makeAuto('Batch Nightly Two', agent2.id);
        });

        // Delete yearOldAgent, then backdate its trash entry to 1 year ago so listing trash sweeps it away.
        const delOldRes = await realFetch(withWorkspaceUrl(`/api/flow/${encodeURIComponent(yearOldAgent.id)}`, ws), { method: 'DELETE' });
        expect(delOldRes.ok).toBe(true);
        const trashDir = path.join(process.env.FLUJO_DATA_DIR!, 'workspaces', ws, 'db', 'trash');
        const oldTrashFiles = await fs.readdir(trashDir);
        expect(oldTrashFiles.length).toBe(1);
        const oldTrashPath = path.join(trashDir, oldTrashFiles[0]);
        const oldTrashJson = JSON.parse(await fs.readFile(oldTrashPath, 'utf8')) as TrashEntry & Record<string, unknown>;
        await fs.writeFile(
          oldTrashPath,
          JSON.stringify({ ...oldTrashJson, deletedAt: Date.now() - YEAR_MS, expiresAt: Date.now() - YEAR_MS + 30 * 24 * 60 * 60 * 1_000 }),
        );

        // Create 3 chats + a settled year-old orphaned run-resource file from a long-gone chat.
        const chatRestore = nextId('trash-chat-restore');
        const chatEmpty1 = nextId('trash-chat-empty1');
        const chatKeep = nextId('trash-chat-keep');
        await withWorkspaceFetch(ws, async () => {
          await flujo.api().sendMessage(chatRestore, { clientId: 'r1', text: 'Bring me back from chat trash', when: 'after', setup: realSetup });
          await flujo.api().sendMessage(chatEmpty1, { clientId: 'e1', text: 'Empty me from chat trash', when: 'after', setup: realSetup });
          await flujo.api().sendMessage(chatKeep, { clientId: 'k1', text: 'Active chat stays untouched', when: 'after', setup: realSetup });
          await flujo.rest();
        });

        const orphanChatId = randomUUID();
        const orphanResDir = path.join(process.env.FLUJO_DATA_DIR!, 'workspaces', ws, 'db', 'run-resources', orphanChatId);
        await fs.mkdir(orphanResDir, { recursive: true });
        const orphanFile = path.join(orphanResDir, 'leftover.dat');
        await fs.writeFile(orphanFile, 'X'.repeat(32_768));
        await fs.utimes(orphanFile, yearAgoSec, yearAgoSec);

        // 3) Start a mixed batch deletion (models, agents, automations, apps), hold the MCP server config turn so
        //    the first items complete and write db/deletions/<id>.json while the apps wait, then restart FLUJO!
        const batchId = `batch-del-${randomUUID()}`;
        const batchThings: ThingToDelete[] = [
          { kind: 'ai', id: 'batch-ai-1', name: 'Model batch-ai-1' },
          { kind: 'agent', id: agent1.id, name: agent1.name },
          { kind: 'automation', id: auto1Id, name: 'Batch Nightly One' },
          { kind: 'app', id: 'batch-app-1', name: 'batch-app-1' },
          { kind: 'ai', id: 'batch-ai-2', name: 'Model batch-ai-2' },
          { kind: 'agent', id: agent2.id, name: agent2.name },
          { kind: 'automation', id: auto2Id, name: 'Batch Nightly Two' },
          { kind: 'app', id: 'batch-app-2', name: 'batch-app-2' },
        ];

        const { runWithWorkspace } = flujo.part<typeof import('@/utils/workspace')>('utils/workspace');
        const { withServerConfigTurn } = flujo.part<typeof import('@/backend/services/mcp/serverConfigTurn')>(
          'backend/services/mcp/serverConfigTurn',
        );
        let releaseAppTurn!: () => void;
        const appTurnHeld = new Promise<void>(resolve => { releaseAppTurn = resolve; });
        let turnEntered!: () => void;
        const enteredPromise = new Promise<void>(resolve => { turnEntered = resolve; });
        const holdingTurn = runWithWorkspace(ws, () =>
          withServerConfigTurn(async () => {
            turnEntered();
            await appTurnHeld;
          }),
        );
        await enteredPromise;

        const deletionFile = path.join(process.env.FLUJO_DATA_DIR!, 'workspaces', ws, 'db', 'deletions', `${batchId}.json`);
        const inFlightPost = apiJson<Deletion>(ws, '/api/deletions', 'POST', { id: batchId, things: batchThings }).catch(() => undefined);

        await waitUntil(async () => {
          const raw = await fs.readFile(deletionFile, 'utf8').catch(() => '');
          if (!raw) return false;
          const saved = JSON.parse(raw) as Deletion;
          return saved.done >= 3 && !saved.isDone;
        }, { waitingFor: 'first 3 items of batch deletion to persist before FLUJO restart' });

        releaseAppTurn();
        await holdingTurn.catch(() => undefined);
        await restartFlujo();
        await inFlightPost;

        // 4) Reload the real AgentsPage (and open a second window querying /api/deletions): the interrupted batch
        //    deletion must resume and finish deleting ALL 8 items without the original browser tab!
        const mountAgentsPage = () =>
          mountInWorkspace(ws, '/flows', () => {
            const AgentsPage = (require('@/frontend/components/Agents/AgentsPage') as typeof import('@/frontend/components/Agents/AgentsPage')).default;
            return h(AgentsPage);
          });

        const win1 = await mountAgentsPage();
        const win2 = await mountInWorkspace(
          ws,
          '/flows',
          () => {
            const AgentsPage = (require('@/frontend/components/Agents/AgentsPage') as typeof import('@/frontend/components/Agents/AgentsPage')).default;
            return h(AgentsPage);
          },
          { separateContainer: true },
        );

        await waitUntil(async () => {
          const modelsNow = (await apiJson<Model[]>(ws, '/api/model')).body;
          const autosNow = (await apiJson<{ executions: unknown[] }>(ws, '/api/planned-executions')).body.executions;
          const appsNow = (await apiJson<Array<{ name: string }>>(ws, '/api/mcp/servers')).body;
          const flowsNow = (await apiJson<Array<{ id: string }>>(ws, '/api/flow')).body;
          return (
            !modelsNow.some(m => m.id === 'batch-ai-1' || m.id === 'batch-ai-2') &&
            autosNow.length === 0 &&
            !appsNow.some(s => s.name === 'batch-app-1' || s.name === 'batch-app-2') &&
            !flowsNow.some(f => f.id === agent1.id || f.id === agent2.id)
          );
        }, { waitingFor: 'interrupted batch deletion to resume and finish all 8 items after restart' });

        // 5) Now start Undo of that batch deletion while holding the model catalog turn so Undo pauses midway,
        //    then restart FLUJO again and reload the page — Undo must resume and bring ALL 8 items back!
        const { runWithWorkspace: runWs2 } = flujo.part<typeof import('@/utils/workspace')>('utils/workspace');
        const { withModelCatalogEdit } = flujo.part<typeof import('@/backend/services/model/catalogAdmission')>(
          'backend/services/model/catalogAdmission',
        );
        let releaseModelTurn!: () => void;
        const modelTurnHeld = new Promise<void>(resolve => { releaseModelTurn = resolve; });
        let modelTurnEntered!: () => void;
        const modelEnteredPromise = new Promise<void>(resolve => { modelTurnEntered = resolve; });
        const holdingModelTurn = runWs2(ws, () =>
          withModelCatalogEdit(async () => {
            modelTurnEntered();
            await modelTurnHeld;
          }),
        );
        await modelEnteredPromise;

        const inFlightUndo = apiJson<Deletion>(ws, `/api/deletions/${encodeURIComponent(batchId)}/undo`, 'POST', {}).catch(() => undefined);
        await waitUntil(async () => {
          const raw = await fs.readFile(deletionFile, 'utf8').catch(() => '');
          if (!raw) return false;
          const saved = JSON.parse(raw) as Deletion;
          return (saved.undo?.done ?? 0) >= 1 && saved.undo?.isDone === false;
        }, { waitingFor: 'batch Undo to restore at least 1 item and persist before second restart' });

        releaseModelTurn();
        await holdingModelTurn.catch(() => undefined);
        win1.unmount();
        win2.unmount();
        await restartFlujo();
        await inFlightUndo;

        const winAfterUndoRestart = await mountAgentsPage();
        await waitUntil(async () => {
          const modelsNow = (await apiJson<Model[]>(ws, '/api/model')).body;
          const autosNow = (await apiJson<{ executions: unknown[] }>(ws, '/api/planned-executions')).body.executions;
          const appsNow = (await apiJson<Array<{ name: string }>>(ws, '/api/mcp/servers')).body;
          const flowsNow = (await apiJson<Array<{ id: string }>>(ws, '/api/flow')).body;
          return (
            modelsNow.some(m => m.id === 'batch-ai-1') &&
            modelsNow.some(m => m.id === 'batch-ai-2') &&
            autosNow.length === 2 &&
            appsNow.some(s => s.name === 'batch-app-1') &&
            appsNow.some(s => s.name === 'batch-app-2') &&
            flowsNow.some(f => f.id === agent1.id) &&
            flowsNow.some(f => f.id === agent2.id)
          );
        }, { waitingFor: 'interrupted batch Undo to resume and restore all 8 items after second restart', timeoutMs: 8_000 });
        winAfterUndoRestart.unmount();

        // 6) Delete both agents again, mount RecentlyDeletedDialog on the page: verify the year-old agent was swept
        //    away, restore agent1 via the "Restore" button, and delete agent2 for good via "Delete for good"!
        expect((await realFetch(withWorkspaceUrl(`/api/flow/${encodeURIComponent(agent1.id)}`, ws), { method: 'DELETE' })).ok).toBe(true);
        expect((await realFetch(withWorkspaceUrl(`/api/flow/${encodeURIComponent(agent2.id)}`, ws), { method: 'DELETE' })).ok).toBe(true);

        let restoredCount = 0;
        const trashDialogView = await mountInWorkspace(ws, '/flows', () => {
          const { RecentlyDeletedDialog } = require('@/frontend/components/trash/TrashActions') as typeof import('@/frontend/components/trash/TrashActions');
          return h(RecentlyDeletedDialog, {
            kind: 'flow',
            open: true,
            onClose: () => undefined,
            onRestored: () => { restoredCount += 1; },
          });
        });

        await waitUntil(
          () => document.body.textContent?.includes('Batch Writer One') === true && document.body.textContent?.includes('Batch Writer Two') === true,
          { waitingFor: 'RecentlyDeletedDialog to list the two freshly deleted agents' },
        );
        expect(document.body.textContent).not.toContain('Year Old Deleted Agent');

        const dialog = within(document.querySelector('[role="dialog"]') as HTMLElement);
        const restoreButtons = dialog.getAllByRole('button', { name: pageWords('trash.restore') });
        // Newest first: agent2 is index 0, agent1 is index 1 -> restore agent1, delete agent2 for good.
        await clickButton(restoreButtons[1]);
        await waitUntil(
          () => restoredCount === 1 && !document.body.textContent?.includes('Batch Writer One'),
          { waitingFor: 'Batch Writer One to be restored from RecentlyDeletedDialog' },
        );

        const deleteForGoodBtn = within(document.querySelector('[role="dialog"]') as HTMLElement).getByRole('button', {
          name: pageWords('trash.deleteForGood'),
        });
        await clickButton(deleteForGoodBtn);
        await waitUntil(
          () => document.body.textContent?.includes(pageWords('trash.none')) === true,
          { waitingFor: 'RecentlyDeletedDialog to show empty state after deleting Batch Writer Two for good' },
        );
        trashDialogView.unmount();

        const flowsFinal = (await apiJson<Array<{ id: string }>>(ws, '/api/flow')).body;
        expect(flowsFinal.some(f => f.id === agent1.id)).toBe(true);
        expect(flowsFinal.some(f => f.id === agent2.id)).toBe(false);
        expect(flowsFinal.some(f => f.id === yearOldAgent.id)).toBe(false);

        // 7) Delete two chats, bring one back from chat trash, and empty the chat trash for good.
        await withWorkspaceFetch(ws, async () => {
          await apiJson(ws, '/v1/chat/conversations/delete', 'POST', { ids: [chatRestore, chatEmpty1] });
          const deletedChatsBefore = await flujo.api().list({ view: 'deleted' });
          expect(deletedChatsBefore.rows.map(r => r.id)).toEqual(expect.arrayContaining([chatRestore, chatEmpty1]));

          await apiJson(ws, '/v1/chat/conversations/restore', 'POST', { ids: [chatRestore] });
          expect((await flujo.api().openChat(chatRestore, {})).messages.some(m => String(m.content).includes('Bring me back from chat trash'))).toBe(true);

          await apiJson(ws, '/v1/chat/conversations/delete', 'POST', { filter: { view: 'deleted' } });
          const deletedChatsAfter = await flujo.api().list({ view: 'deleted' });
          expect(deletedChatsAfter.rows).toEqual([]);
        });

        // 8) Mount StorageUsageSettings on the page, verify byte breakdown renders, click "Tidy up now",
        //    and verify the year-old orphaned run-resource file is freed while active chats stay intact!
        const storageView = await mountInWorkspace(ws, '/settings?section=storageUsage', () => {
          const StorageUsageSettings = (require('@/frontend/components/Settings/StorageUsageSettings') as typeof import('@/frontend/components/Settings/StorageUsageSettings')).default;
          return h(StorageUsageSettings);
        });
        await waitUntil(
          () => !storageView.container.textContent?.includes(pageWords('settings.storageUsage.counting')),
          { waitingFor: 'StorageUsageSettings to finish counting bytes' },
        );
        const tidyBtn = within(storageView.container).getByRole('button', { name: pageWords('settings.storageUsage.tidy') });
        await clickButton(tidyBtn);
        await waitUntil(
          async () =>
            !(await fs.stat(orphanFile).then(() => true, () => false)) &&
            within(storageView.container).queryByRole('button', { name: pageWords('settings.storageUsage.tidy') }) !== null,
          { waitingFor: 'StorageUsageSettings tidy up to remove the orphaned file and finish re-reading' },
        );
        storageView.unmount();

        await withWorkspaceFetch(ws, async () => {
          expect((await flujo.api().openChat(chatKeep, {})).messages.some(m => String(m.content).includes('Active chat stays untouched'))).toBe(true);
        });
      } finally {
        await cleanupWorkspace(ws);
        await cleanupWorkspace(yearOldWs);
      }
    },
  },
  {
    what: 'runs nightly and manual backups on the Settings page while chats stream, cancels a kept-backup preview safely, selectively restores parts over same-name apps, agents and streaming chats across reload, and undoes conflict-renamed items',
    state: 'nightly programmatic backup during live stream, cancelled kept-backup restore preview, selective flows/mcpServers/chatHistory restore over same-name items and active chat across reload, and Undo removing conflict-renamed app',
    run: async () => {
      const sourceWs = await makeWorkspace(nextId('Backup Source'));
      const targetWs = await makeWorkspace(nextId('Backup Target'));
      try {
        const played = await seedWorkspaceDefaults(sourceWs);
        await seedWorkspaceDefaults(targetWs);

        // 1) Populate sourceWs with an agent ("Shared Helper"), a remote MCP app ("mail"), a completed chat with an
        //    attached file ("shared-chat-id"), and an actively streaming chat while running nightly POST /api/backup
        //    and manual CreateBackupSettings on the real Settings page!
        const sourceHelper = newAgent('Shared Helper', {
          name: 'Draft',
          model: played,
          instructions: 'Source workspace helper instructions.',
        });
        await withWorkspaceFetch(sourceWs, async () => {
          expect((await flowService.addFlow(sourceHelper)).success).toBe(true);
        });
        expect(
          (
            await apiJson(sourceWs, '/api/mcp/servers', 'POST', {
              name: 'mail',
              transport: 'streamable',
              serverUrl: 'https://mail-source.example/mcp',
              headers: {},
              disabled: true,
            })
          ).status,
        ).toBe(201);

        const sharedChatId = nextId('shared-live-chat');
        const bgStreamChat = nextId('nightly-stream-chat');
        await withWorkspaceFetch(sourceWs, async () => {
          await flujo.api().sendMessage(sharedChatId, {
            clientId: 'sc-1',
            text: 'Archived source conversation text',
            when: 'after',
            setup: realSetup,
          });
          await flujo.rest();
        });

        // Start a live streaming chat in sourceWs while both nightly and manual backups run.
        flujo.ai.thinks = true;
        await withWorkspaceFetch(sourceWs, async () => {
          await flujo.api().sendMessage(bgStreamChat, {
            clientId: 'bg-1',
            text: `nightly-work-${bgStreamChat}`,
            when: 'after',
            setup: realSetup,
          });
          await flujo.ai.begin(`nightly-work-${bgStreamChat}`, 'Working through the night... ');
        });

        // Programmatic nightly backup via POST /api/backup while bgStreamChat is actively streaming.
        const nightlyRes = await realFetch(withWorkspaceUrl('/api/backup', sourceWs), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ selections: BACKUP_PARTS.map(p => p.key) }),
        });
        expect(nightlyRes.status).toBe(200);
        expect(nightlyRes.headers.get('X-Flujo-Backup-Status')).toBe('complete');
        const nightlyBytes = new Uint8Array(await nightlyRes.arrayBuffer());
        const nightlyZip = await JSZip.loadAsync(nightlyBytes);
        expect(nightlyZip.files['backup-info.json']).toBeDefined();
        expect(nightlyZip.files[`storage/conversations/${sharedChatId}.json`]).toBeDefined();

        // Mount real Settings page at ?section=backup in sourceWs, click "Make a backup", verify auto-download & kept row.
        const downloads: string[] = [];
        jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function recordDownload(this: HTMLAnchorElement) {
          if (this.hasAttribute('download')) downloads.push(this.href);
        });

        const mountSettings = (workspace: string, section: string) =>
          mountInWorkspace(workspace, `/settings?section=${section}`, () => {
            const Settings = (require('@/frontend/components/Settings') as typeof import('@/frontend/components/Settings')).default;
            return h(Settings);
          });

        const sourceSettings = await mountSettings(sourceWs, 'backup');
        const makeBackupBtn = await waitUntil(
          () => Boolean(within(sourceSettings.container).queryByRole('button', { name: pageWords('settings.backup.create') })),
          { waitingFor: 'Settings backup section to render Make a backup button' },
        ).then(() => within(sourceSettings.container).getByRole('button', { name: pageWords('settings.backup.create') }));

        await clickButton(makeBackupBtn);
        await waitUntil(() => downloads.length === 1, { waitingFor: 'manual backup on Settings page to finish and auto-download' });
        expect(downloads[0]).toContain('/api/backups/');

        // Open "Your backups" fold if closed, click "Bring it back" on the kept backup, then Cancel the RestoreQuestion dialog
        // and verify the kept backup file on disk is STILL downloadable!
        const yourBackupsFold = within(sourceSettings.container).queryByRole('button', {
          name: pageWords('settings.backup.list'),
          expanded: false,
        });
        if (yourBackupsFold) await clickButton(yourBackupsFold);

        const keptRestoreBtn = await waitUntil(
          () => Boolean(within(sourceSettings.container).queryByRole('button', { name: pageWords('settings.backup.restoreAction') })),
          { waitingFor: 'kept backup row to show Restore action button' },
        ).then(() => within(sourceSettings.container).getByRole('button', { name: pageWords('settings.backup.restoreAction') }));
        await clickButton(keptRestoreBtn);

        await waitUntil(() => document.querySelector('[role="dialog"]') !== null, {
          waitingFor: 'RestoreQuestion preview dialog to open for kept backup',
        });
        const cancelPreviewBtn = within(document.querySelector('[role="dialog"]') as HTMLElement).getByRole('button', {
          name: pageWords('common.cancel'),
        });
        await clickButton(cancelPreviewBtn);
        await waitUntil(() => document.querySelector('[role="dialog"]') === null, {
          waitingFor: 'RestoreQuestion preview dialog to close on Cancel',
        });

        const sourceBackupsNow = (await apiJson<{ backups: BackupJob[] }>(sourceWs, '/api/backups')).body.backups;
        const keptBackup = sourceBackupsNow.find(b => b.kind === 'backup' && b.state === 'finished')!;
        expect(keptBackup).toBeDefined();
        const dlRes = await realFetch(withWorkspaceUrl(`/api/backups/${keptBackup.id}/file`, sourceWs));
        expect(dlRes.status).toBe(200);
        const archiveBytes = new Uint8Array(await dlRes.arrayBuffer());
        expect(archiveBytes.byteLength).toBeGreaterThan(100);
        sourceSettings.unmount();

        await flujo.ai.goOn(`nightly-work-${bgStreamChat}`, 'Nightly work done.');
        flujo.ai.thinks = false;
        await flujo.rest();

        // 2) Prepare targetWs AFTER the backup timestamp with:
        //    - an existing agent also named "Shared Helper" (different id),
        //    - a newer different MCP app also named "mail" (https://mail-target.example/mcp),
        //    - an actively streaming chat with the SAME conversation id `sharedChatId`!
        const targetHelper = newAgent('Shared Helper', {
          name: 'Review',
          model: played,
          instructions: 'Target workspace helper instructions.',
        });
        await withWorkspaceFetch(targetWs, async () => {
          expect((await flowService.addFlow(targetHelper)).success).toBe(true);
        });
        expect(
          (
            await apiJson(targetWs, '/api/mcp/servers', 'POST', {
              name: 'mail',
              transport: 'streamable',
              serverUrl: 'https://mail-target.example/mcp',
              headers: {},
              disabled: true,
            })
          ).status,
        ).toBe(201);

        flujo.ai.thinks = true;
        await withWorkspaceFetch(targetWs, async () => {
          await flujo.api().sendMessage(sharedChatId, {
            clientId: 'live-t1',
            text: `target-live-${sharedChatId}`,
            when: 'after',
            setup: realSetup,
          });
          await flujo.ai.begin(`target-live-${sharedChatId}`, 'Streaming live in targetWs... ');
          await waitUntil(
            async () => JSON.stringify(await flujo.api().openChat(sharedChatId, {})).includes('Streaming live in targetWs... '),
            { waitingFor: 'first streamed words to appear in targetWs live chat' },
          );
        });

        // 3) On Settings (?section=restore) in targetWs: selectively restore ONLY `flows` first!
        let targetSettings = await mountSettings(targetWs, 'restore');
        const restoreSection = await waitUntil(
          () => document.getElementById('restore'),
          { waitingFor: 'Settings restore section to mount' },
        ).then(() => document.getElementById('restore') as HTMLElement);

        await clickButton(within(restoreSection).getByRole('button', { name: pageWords('settings.backup.deselectAll') }));
        const flowsCheckbox = restoreSection.querySelector('input[type="checkbox"][name="flows"]') as HTMLInputElement;
        await clickButton(flowsCheckbox);

        const fileInput1 = within(restoreSection).getByLabelText(pageWords('settings.backup.selectFile')) as HTMLInputElement;
        await act(async () => {
          fireEvent.change(fileInput1, {
            target: { files: [new File([archiveBytes], 'selective-flows.zip', { type: 'application/zip' })] },
          });
        });
        await clickButton(within(restoreSection).getByRole('button', { name: pageWords('settings.backup.restore') }));

        await waitUntil(() => document.querySelector('[role="dialog"]') !== null, {
          waitingFor: 'RestoreQuestion preview dialog for selective flows restore',
        });
        expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Backup Source');
        await clickButton(
          within(document.querySelector('[role="dialog"]') as HTMLElement).getByRole('button', {
            name: pageWords('settings.backup.restoreAction'),
          }),
        );

        await waitUntil(async () => {
          const flowsNow = (await apiJson<Array<{ id: string; name: string; apiName?: string }>>(targetWs, '/api/flow')).body;
          return flowsNow.some(f => f.id === sourceHelper.id) && flowsNow.some(f => f.id === targetHelper.id);
        }, { waitingFor: 'selective flows restore to bring sourceHelper beside targetHelper', timeoutMs: 15_000 });

        // Verify ONLY flows came in: targetWs still has only 1 "mail" app and only 1 chat (`sharedChatId`).
        const appsAfterFlowsOnly = (await apiJson<Array<{ name: string }>>(targetWs, '/api/mcp/servers')).body;
        expect(appsAfterFlowsOnly.filter(a => a.name.startsWith('mail')).map(a => a.name)).toEqual(['mail']);
        await withWorkspaceFetch(targetWs, async () => {
          const listed = await flujo.api().list({});
          expect([...listed.groups.working, ...listed.rows].map(r => r.id)).toEqual([sharedChatId]);
        });

        // 4) Now selectively restore ONLY `mcpServers` into targetWs, reload the Settings page while in `review` state,
        //    click "Inspect" on the folded-open restore row, confirm Restore, verify `mail-2` lands beside `mail`,
        //    AND verify the "Undo" button appears on the page and removes `mail-2` cleanly!
        const restoreSection2 = document.getElementById('restore') as HTMLElement;
        const openPartsFold = within(restoreSection2).queryByRole('button', {
          name: pageWords('settings.backup.restoreHelp'),
          expanded: false,
        });
        if (openPartsFold) await clickButton(openPartsFold);
        await clickButton(within(restoreSection2).getByRole('button', { name: pageWords('settings.backup.deselectAll') }));
        await clickButton(restoreSection2.querySelector('input[type="checkbox"][name="mcpServers"]') as HTMLInputElement);

        const fileInput2 = within(restoreSection2).getByLabelText(pageWords('settings.backup.selectFile')) as HTMLInputElement;
        await act(async () => {
          fireEvent.change(fileInput2, {
            target: { files: [new File([archiveBytes], 'selective-apps.zip', { type: 'application/zip' })] },
          });
        });
        await clickButton(within(restoreSection2).getByRole('button', { name: pageWords('settings.backup.restore') }));

        await waitUntil(() => document.querySelector('[role="dialog"]') !== null, {
          waitingFor: 'RestoreQuestion dialog to open for selective mcpServers restore',
        });
        // Reload the page BEFORE confirming — the restore stays in `review` state and folds open with "Inspect"!
        targetSettings = await targetSettings.reload('/settings?section=restore');

        const inspectBtn = await waitUntil(
          () => Boolean(within(targetSettings.container).queryByRole('button', { name: pageWords('settings.personaRecovery.inspect') })),
          { waitingFor: 'reloaded Settings page to show Inspect button for waiting review restore' },
        ).then(() => within(targetSettings.container).getByRole('button', { name: pageWords('settings.personaRecovery.inspect') }));
        await clickButton(inspectBtn);

        await waitUntil(() => document.querySelector('[role="dialog"]') !== null, {
          waitingFor: 'RestoreQuestion dialog to reopen on clicking Inspect after reload',
        });
        await clickButton(
          within(document.querySelector('[role="dialog"]') as HTMLElement).getByRole('button', {
            name: pageWords('settings.backup.restoreAction'),
          }),
        );

        await waitUntil(async () => {
          const appsNow = (await apiJson<Array<{ name: string; serverUrl?: string }>>(targetWs, '/api/mcp/servers')).body;
          return appsNow.some(a => a.name === 'mail') && appsNow.some(a => a.name === 'mail-2');
        }, { waitingFor: 'conflicting app to be restored beside existing mail as mail-2' });

        // Now click Undo on the selective-apps.zip restore row on the Settings page!
        const restoresSectionAfter = document.getElementById('restore') as HTMLElement;
        const undoBtns = await waitUntil(
          () => within(restoresSectionAfter).queryAllByRole('button', { name: pageWords('ui.undo') }).length >= 2,
          { waitingFor: 'selective-apps.zip restore row to show its Undo button on the Settings page' },
        ).then(() => within(restoresSectionAfter).getAllByRole('button', { name: pageWords('ui.undo') }));

        // Newest restore is first (index 0 = selective-apps.zip).
        await clickButton(undoBtns[0]);
        await waitUntil(() => document.querySelector('[role="dialog"]') !== null, {
          waitingFor: 'Undo confirmation dialog to open',
        });
        await clickButton(
          within(document.querySelector('[role="dialog"]') as HTMLElement).getByRole('button', {
            name: pageWords('ui.undo'),
          }),
        );

        await waitUntil(async () => {
          const appsNow = (await apiJson<Array<{ name: string; serverUrl?: string }>>(targetWs, '/api/mcp/servers')).body;
          return (
            appsNow.some(a => a.name === 'mail' && a.serverUrl === 'https://mail-target.example/mcp') &&
            !appsNow.some(a => a.name === 'mail-2')
          );
        }, { waitingFor: 'Undo to remove conflict-renamed mail-2 while keeping targetWs mail' });

        // 5) Restore `chatHistory` while `sharedChatId` is STILL streaming in targetWs: archived chat lands beside the live stream!
        const restoreSection3 = document.getElementById('restore') as HTMLElement;
        await clickButton(within(restoreSection3).getByRole('button', { name: pageWords('settings.backup.deselectAll') }));
        await clickButton(restoreSection3.querySelector('input[type="checkbox"][name="chatHistory"]') as HTMLInputElement);
        const fileInput3 = within(restoreSection3).getByLabelText(pageWords('settings.backup.selectFile')) as HTMLInputElement;
        await act(async () => {
          fireEvent.change(fileInput3, {
            target: { files: [new File([archiveBytes], 'selective-chats.zip', { type: 'application/zip' })] },
          });
        });
        await clickButton(within(restoreSection3).getByRole('button', { name: pageWords('settings.backup.restore') }));
        await waitUntil(() => document.querySelector('[role="dialog"]') !== null, {
          waitingFor: 'RestoreQuestion dialog for selective chatHistory restore',
        });
        await clickButton(
          within(document.querySelector('[role="dialog"]') as HTMLElement).getByRole('button', {
            name: pageWords('settings.backup.restoreAction'),
          }),
        );

        await waitUntil(async () => {
          const jobs = (await apiJson<{ backups: BackupJob[] }>(targetWs, '/api/backups')).body.backups;
          return jobs.some(j => j.kind === 'restore' && j.fileName === 'selective-chats.zip' && j.state === 'finished');
        }, { waitingFor: 'selective-chats.zip restore job to finish while live chat streams' });

        let besideChatId = '';
        await waitUntil(async () => {
          let rowsNow: Array<{ id: string }> = [];
          await withWorkspaceFetch(targetWs, async () => {
            const listed = await flujo.api().list({});
            rowsNow = [...listed.groups.working, ...listed.rows];
          });
          const other = rowsNow.find(r => r.id !== sharedChatId && r.id !== bgStreamChat);
          if (other) besideChatId = other.id;
          return (
            rowsNow.some(r => r.id === sharedChatId) &&
            rowsNow.some(r => r.id === bgStreamChat) &&
            Boolean(besideChatId)
          );
        }, { waitingFor: 'archived chat to restore beside actively streaming chat of the same id' });

        expect(flujo.ai.isThinkingAbout(`target-live-${sharedChatId}`)).toBe(true);
        await flujo.ai.goOn(`target-live-${sharedChatId}`, 'and target stream completed!');
        flujo.ai.thinks = false;
        await flujo.rest();
        targetSettings.unmount();

        await restartFlujo();
        await withWorkspaceFetch(targetWs, async () => {
          const liveSnap = await flujo.api().openChat(sharedChatId, {});
          const besideSnap = await flujo.api().openChat(besideChatId, {});
          const bgSnap = await flujo.api().openChat(bgStreamChat, {});
          expect(liveSnap.messages.some(m => String(m.content).includes('and target stream completed!'))).toBe(true);
          expect(besideSnap.messages.some(m => String(m.content).includes('Archived source conversation text'))).toBe(true);
          expect(bgSnap.messages.some(m => String(m.content).includes(`nightly-work-${bgStreamChat}`))).toBe(true);
        });
      } finally {
        flujo.ai.thinks = false;
        await cleanupWorkspace(sourceWs);
        await cleanupWorkspace(targetWs);
      }
    },
  },
];

describe('second-round everyday work with workspaces, backups, trash, data folder, and chat imports', () => {
  it.each(rows)('$what ($state)', async ({ run }) => {
    await run();
  });
});
