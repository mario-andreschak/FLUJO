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
import { act, cleanup, configure, fireEvent, render, within } from '@testing-library/react';
import { newAgent } from '@/frontend/components/Agents/create/newAgent';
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
  const prev = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    if (typeof input === 'string' && (input.startsWith('/api/') || input.startsWith('/v1/'))) {
      return realFetch(withWorkspaceUrl(input, workspace), init);
    }
    return realFetch(input, init);
  }) as typeof fetch;
  flowService.forgetFlows();
  try {
    return await work();
  } finally {
    globalThis.fetch = prev;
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
];

describe('second-round everyday work with workspaces, backups, trash, data folder, and chat imports', () => {
  it.each(rows)('$what ($state)', async ({ run }) => {
    await run();
  });
});
