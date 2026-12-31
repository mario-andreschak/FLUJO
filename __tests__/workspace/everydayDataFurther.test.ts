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
import { v5 as uuidv5 } from 'uuid';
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

async function changeInput(element: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> {
  await act(async () => {
    element.focus();
    fireEvent.change(element, { target: { value } });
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
        }, { waitingFor: 'interrupted batch Undo to resume and restore all 8 items after second restart' });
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
          () => Boolean(document.getElementById('restore')),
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
        }, { waitingFor: 'selective flows restore to bring sourceHelper beside targetHelper' });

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
  {
    what: 'prepares an agents-with-memory recovery archive on Settings, inspects and restores a kept archive into an existing workspace, and uploads the recovery file to inspect and restore into a brand-new workspace across restart',
    state: 'Settings transfer section with enduring agents, kept-archive restore into workspace with existing persona, and uploaded recovery zip file inspect preview into brand-new destination workspace across restart',
    async run() {
      const sourceWs = await makeWorkspace(nextId('persona-rec-src'));
      const existingDestWs = await makeWorkspace(nextId('persona-rec-existing'));
      const uploaderWs = await makeWorkspace(nextId('persona-rec-uploader'));
      const brandNewDestWs = nextId('persona-rec-brandnew');
      try {
        await seedWorkspaceDefaults(sourceWs);
        await seedWorkspaceDefaults(existingDestWs);
        await seedWorkspaceDefaults(uploaderWs);
        const { runWithWorkspace } = flujo.part<typeof import('@/utils/workspace')>('utils/workspace');
        const { ensureTestRole, TEST_ROLE_VERSION_ID } = require('../enduringAgents/fixtures/personaFactory') as typeof import('../enduringAgents/fixtures/personaFactory');

        await runWithWorkspace(sourceWs, () => ensureTestRole());
        const createdSrc = await apiJson<{ persona: { id: string; name: string } }>(sourceWs, '/v1/personas', 'POST', {
          name: 'Elena Archivist',
          roleVersionId: TEST_ROLE_VERSION_ID,
          idempotencyKey: `key-elena-${randomUUID()}`,
          autonomyLevel: 'locked',
        });
        expect(createdSrc.status).toBe(201);

        await runWithWorkspace(existingDestWs, () => ensureTestRole());
        const createdExisting = await apiJson<{ persona: { id: string; name: string } }>(existingDestWs, '/v1/personas', 'POST', {
          name: 'Marco Planner',
          roleVersionId: TEST_ROLE_VERSION_ID,
          idempotencyKey: `key-marco-${randomUUID()}`,
          autonomyLevel: 'locked',
        });
        expect(createdExisting.status).toBe(201);

        const downloads: string[] = [];
        jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function recordDownload(this: HTMLAnchorElement) {
          if (this.hasAttribute('download')) downloads.push(this.href);
        });

        const mountTransferSettings = (workspace: string) =>
          mountInWorkspace(workspace, '/settings?section=transfer', () => {
            const Settings = (require('@/frontend/components/Settings') as typeof import('@/frontend/components/Settings')).default;
            return h(Settings);
          });

        // 1) Prepare recovery archive on Settings -> Transfer in sourceWs, download its .zip bytes, and restore from kept row into existingDestWs.
        const srcTransfer = await mountTransferSettings(sourceWs);
        const transferSection = await waitUntil(
          () => Boolean(document.getElementById('transfer')),
          { waitingFor: 'Settings transfer section to mount' },
        ).then(() => document.getElementById('transfer') as HTMLElement);

        await clickButton(within(transferSection).getByRole('button', { name: pageWords('settings.personaRecovery.prepare') }));
        await waitUntil(() => downloads.length === 1, { waitingFor: 'agents-with-memory recovery archive to finish and download' });

        const jobsInSource = (await apiJson<{ backups: BackupJob[] }>(sourceWs, '/api/backups')).body.backups;
        const recoveryBackup = jobsInSource.find(b => b.kind === 'backup' && b.state === 'finished' && b.selections.includes('agents'))!;
        expect(recoveryBackup).toBeDefined();
        const zipRes = await realFetch(withWorkspaceUrl(`/api/backups/${recoveryBackup.id}/file`, sourceWs));
        expect(zipRes.status).toBe(200);
        const recoveryBytes = new Uint8Array(await zipRes.arrayBuffer());
        expect(recoveryBytes.byteLength).toBeGreaterThan(100);

        const keptBringBackBtn = await waitUntil(
          () => Boolean(within(transferSection).queryByRole('button', { name: pageWords('settings.backup.restoreAction') })),
          { waitingFor: 'kept recovery archive row to show Bring it back button' },
        ).then(() => within(transferSection).getByRole('button', { name: pageWords('settings.backup.restoreAction') }));
        await clickButton(keptBringBackBtn);

        const destInput1 = within(transferSection).getByLabelText(pageWords('settings.personaRecovery.destination')) as HTMLInputElement;
        await changeInput(destInput1, existingDestWs);
        await clickButton(within(transferSection).getByRole('button', { name: pageWords('settings.personaRecovery.inspect') }));

        await waitUntil(() => document.querySelector('[role="dialog"]') !== null, {
          waitingFor: 'PersonaRecoverySettings preview dialog to open for kept archive',
        });
        const dialog1 = document.querySelector('[role="dialog"]') as HTMLElement;
        expect(dialog1.textContent ?? '').toContain(existingDestWs);
        expect(dialog1.textContent ?? '').toContain(pageWords('settings.personaRecovery.addsMissing'));
        await clickButton(within(dialog1).getByRole('button', { name: pageWords('settings.personaRecovery.restore') }));

        await waitUntil(async () => {
          const personas = (await apiJson<Array<{ id: string; name: string; lifecycleState: string }>>(existingDestWs, '/v1/personas')).body;
          return personas.some(p => p.name === 'Marco Planner') && personas.some(p => p.name === 'Elena Archivist');
        }, { waitingFor: 'Elena Archivist to be recovered alongside Marco Planner in existingDestWs' });
        srcTransfer.unmount();

        // 2) Now mount Settings -> Transfer in uploaderWs, choose the downloaded .zip File, enter a brand-new destination workspace, and click Inspect!
        const uploadTransfer = await mountTransferSettings(uploaderWs);
        const uploadSection = await waitUntil(
          () => Boolean(document.getElementById('transfer')),
          { waitingFor: 'Settings transfer section to mount in uploaderWs' },
        ).then(() => document.getElementById('transfer') as HTMLElement);

        const fileInput = uploadSection.querySelector('input[type="file"][accept=".zip,application/zip"]') as HTMLInputElement;
        expect(fileInput).not.toBeNull();
        await act(async () => {
          fireEvent.change(fileInput, {
            target: { files: [new File([recoveryBytes], 'elena-recovery.zip', { type: 'application/zip' })] },
          });
        });

        const destInput2 = within(uploadSection).getByLabelText(pageWords('settings.personaRecovery.destination')) as HTMLInputElement;
        await changeInput(destInput2, brandNewDestWs);
        await clickButton(within(uploadSection).getByRole('button', { name: pageWords('settings.personaRecovery.inspect') }));

        const rowInspectBtn = await waitUntil(
          () => {
            const btns = within(uploadSection).queryAllByRole('button', { name: pageWords('settings.personaRecovery.inspect') });
            return btns.some(b => !(b as HTMLButtonElement).disabled);
          },
          { waitingFor: 'uploaded recovery archive row to enter review state with enabled Inspect button' },
        ).then(() =>
          within(uploadSection)
            .getAllByRole('button', { name: pageWords('settings.personaRecovery.inspect') })
            .find(b => !(b as HTMLButtonElement).disabled)!,
        );
        await clickButton(rowInspectBtn);

        await waitUntil(() => document.querySelector('[role="dialog"]') !== null, {
          waitingFor: 'PersonaRecoverySettings Inspect preview dialog to open for uploaded recovery .zip file',
        });
        const dialog2 = document.querySelector('[role="dialog"]') as HTMLElement;
        expect(dialog2.textContent ?? '').toContain(brandNewDestWs);
        expect(dialog2.textContent ?? '').toContain(pageWords('settings.personaRecovery.frozen'));
        await clickButton(within(dialog2).getByRole('button', { name: pageWords('settings.personaRecovery.restore') }));

        await waitUntil(async () => {
          const wsList = (await apiJson<{ workspaces: Array<{ name: string }> }>('default-workspace', '/api/workspaces')).body.workspaces;
          if (!wsList.some(w => w.name === brandNewDestWs)) return false;
          const personas = (await apiJson<Array<{ id: string; name: string; lifecycleState: string }>>(brandNewDestWs, '/v1/personas')).body;
          return personas.some(p => p.name === 'Elena Archivist' && p.lifecycleState === 'disabled');
        }, { waitingFor: 'brandNewDestWs to be created with frozen recovered persona Elena Archivist' });
        uploadTransfer.unmount();

        await restartFlujo();
        const existingAfter = (await apiJson<Array<{ name: string; lifecycleState: string }>>(existingDestWs, '/v1/personas')).body;
        expect(existingAfter.map(p => p.name)).toEqual(expect.arrayContaining(['Marco Planner', 'Elena Archivist']));
        const brandNewAfter = (await apiJson<Array<{ name: string; lifecycleState: string }>>(brandNewDestWs, '/v1/personas')).body;
        expect(brandNewAfter.some(p => p.name === 'Elena Archivist' && p.lifecycleState === 'disabled')).toBe(true);
      } finally {
        await cleanupWorkspace(sourceWs);
        await cleanupWorkspace(existingDestWs);
        await cleanupWorkspace(uploaderWs);
        await cleanupWorkspace(brandNewDestWs);
      }
    },
  },
  {
    what: 'brings in chats from a FLUJO backup across a mid-import restart without creating duplicate trashed copies, stops and takes back a partial export import, imports a 2,000-message file chat and multi-hundred-chat export into a 10,000-chat workspace, and continues it past a slow and failing AI',
    state: 'Settings BringInSheet with FLUJO backup interrupted by restart, stopped partial export with Take back, 10,000-chat workspace receiving 250-chat export with 2,000-message file chat, umlauts, CJK, spaces, 200-letter title and unknown entry, and slow/once-failing AI continuation across restart',
    async run() {
      const backupSrcWs = await makeWorkspace(nextId('bringin-bkp-src'));
      const importWs = await makeWorkspace(nextId('bringin-target'));
      try {
        await seedWorkspaceDefaults(backupSrcWs);
        await seedWorkspaceDefaults(importWs);

        const keptChatId = nextId('bringin-kept');
        const deletedThenBroughtId = nextId('bringin-was-deleted');
        const backupChatIds: string[] = [];

        // Populate backupSrcWs with keptChatId, deletedThenBroughtId (with 2 attached files -> 2 run-resource entries), and 25 new chats.
        const onePixelPng = Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
          'base64',
        );
        await withWorkspaceFetch(backupSrcWs, async () => {
          await flujo.api().sendMessage(keptChatId, {
            clientId: 'bk-kept-1',
            text: 'Original kept text in backup',
            when: 'after',
            setup: realSetup,
          });
          const chartRef = await flujo.api().uploadFile(
            { id: randomUUID(), name: 'first-chart.png', type: 'image/png' },
            new Blob([Buffer.from(onePixelPng)], { type: 'image/png' }),
            { signal: new AbortController().signal, onProgress: () => undefined },
          );
          const notesRef = await flujo.api().uploadFile(
            { id: randomUUID(), name: 'notes.txt', type: 'text/plain' },
            new Blob([Buffer.from('quarterly notes utf8')], { type: 'text/plain' }),
            { signal: new AbortController().signal, onProgress: () => undefined },
          );
          await flujo.api().sendMessage(deletedThenBroughtId, {
            clientId: 'bk-del-1',
            text: 'Chat with two attached files from backup',
            when: 'after',
            setup: realSetup,
            files: [chartRef, notesRef],
          });
          for (let i = 1; i <= 25; i += 1) {
            const cid = nextId(`bringin-bchat-${String(i).padStart(2, '0')}`);
            backupChatIds.push(cid);
            await flujo.api().sendMessage(cid, {
              clientId: `bk-c-${i}`,
              text: `Backup batch conversation number ${i}`,
              when: 'after',
              setup: realSetup,
            });
          }
          await flujo.rest();
        });

        const backupRes = await realFetch(withWorkspaceUrl('/api/backup', backupSrcWs), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ selections: ['chatHistory'] }),
        });
        expect(backupRes.status).toBe(200);
        const rawBackupBytes = new Uint8Array(await backupRes.arrayBuffer());
        const expandedBackupZip = await JSZip.loadAsync(rawBackupBytes);
        const templateChatJson = JSON.parse(
          await expandedBackupZip.file(`storage/conversations/${backupChatIds[0]}.json`)!.async('string'),
        ) as Record<string, unknown>;
        for (let extra = 1; extra <= 120; extra += 1) {
          const extraId = nextId(`bringin-bextra-${String(extra).padStart(3, '0')}`);
          backupChatIds.push(extraId);
          expandedBackupZip.file(
            `storage/conversations/${extraId}.json`,
            JSON.stringify({ ...templateChatJson, conversationId: extraId, title: `Extra Backup Chat ${extra}` }),
          );
        }
        const backupZipBytes = await expandedBackupZip.generateAsync({ type: 'uint8array' });

        // In importWs: keptChatId already exists with a newer reply; deletedThenBroughtId existed, was deleted, and trash was emptied (0 deleted chats!).
        await withWorkspaceFetch(importWs, async () => {
          await flujo.api().sendMessage(keptChatId, {
            clientId: 'imp-kept-1',
            text: 'Newer local reply in importWs that must stay',
            when: 'after',
            setup: realSetup,
          });
          await flujo.api().sendMessage(deletedThenBroughtId, {
            clientId: 'imp-del-1',
            text: 'Old local copy before deletion',
            when: 'after',
            setup: realSetup,
          });
          await flujo.rest();
        });
        expect((await apiJson(importWs, '/v1/chat/conversations/delete', 'POST', { ids: [deletedThenBroughtId] })).status).toBe(200);
        expect((await apiJson(importWs, '/v1/chat/conversations/delete', 'POST', { filter: { view: 'deleted' } })).status).toBe(200);

        await withWorkspaceFetch(importWs, async () => {
          expect((await flujo.api().list({ view: 'deleted' })).rows).toHaveLength(0);
        });

        // 1) Mount Settings (?section=bringIn) in importWs, open BringInSheet, upload the FLUJO backup .zip, and restart FLUJO mid-import!
        const mountBringInSettings = () =>
          mountInWorkspace(importWs, '/settings?section=bringIn', () => {
            const Settings = (require('@/frontend/components/Settings') as typeof import('@/frontend/components/Settings')).default;
            return h(Settings);
          });

        let settingsView = await mountBringInSettings();
        const openSheetBtn = await waitUntil(
          () => Boolean(within(settingsView.container).queryByRole('button', { name: pageWords('bringIn.choose') })),
          { waitingFor: 'Settings bringIn section to show Bring in chats button' },
        ).then(() => within(settingsView.container).getByRole('button', { name: pageWords('bringIn.choose') }));
        await clickButton(openSheetBtn);

        await waitUntil(() => document.querySelector('[role="dialog"]') !== null, {
          waitingFor: 'BringInSheet dialog to open',
        });

        const sheetDialog = () => document.querySelector('[role="dialog"]') as HTMLElement;
        const waitForSheetFileInput = async () => {
          await waitUntil(
            () => Boolean(document.querySelector('[role="dialog"]') && within(sheetDialog()).queryByLabelText(pageWords('bringIn.fromFile'))),
            { waitingFor: 'BringInSheet FromFile input to render after scanning local chats' },
          );
          return within(sheetDialog()).getByLabelText(pageWords('bringIn.fromFile')) as HTMLInputElement;
        };

        const firstInput = await waitForSheetFileInput();
        act(() => {
          fireEvent.change(firstInput, {
            target: { files: [new File([Buffer.from(backupZipBytes)], 'flujo-chats-backup.zip', { type: 'application/zip' })] },
          });
        });

        // Wait until several backup chats have landed on disk while the backup import is still running, then stop & restart!
        await waitUntil(async () => {
          const { runWithWorkspace } = flujo.part<typeof import('@/utils/workspace')>('utils/workspace');
          const { listConversationIds } = flujo.part<typeof import('@/backend/execution/flow/conversationFiles')>('backend/execution/flow/conversationFiles');
          const idsNow = await runWithWorkspace(importWs, () => listConversationIds());
          return idsNow.length >= 4;
        }, { waitingFor: 'first chats from FLUJO backup import to be written before restart' });

        let countAtInterrupt = 0;
        {
          const { runWithWorkspace } = flujo.part<typeof import('@/utils/workspace')>('utils/workspace');
          const { stopBringingIn } = flujo.part<typeof import('@/backend/services/otherChats')>('backend/services/otherChats');
          const { listConversationIds } = flujo.part<typeof import('@/backend/execution/flow/conversationFiles')>('backend/execution/flow/conversationFiles');
          await runWithWorkspace(importWs, () => stopBringingIn());
          countAtInterrupt = (await runWithWorkspace(importWs, () => listConversationIds())).length;
        }
        expect(countAtInterrupt).toBeGreaterThanOrEqual(4);
        expect(countAtInterrupt).toBeLessThan(147);
        settingsView.unmount();

        await restartFlujo();
        {
          const { runWithWorkspace } = flujo.part<typeof import('@/utils/workspace')>('utils/workspace');
          const { resumeBringingIn } = flujo.part<typeof import('@/backend/services/otherChats')>('backend/services/otherChats');
          await runWithWorkspace(importWs, () => resumeBringingIn());
        }

        settingsView = await mountBringInSettings();
        await waitUntil(async () => {
          const now = (await apiJson<{ imports: Array<{ state: string; came: Array<{ chat: string }>; alreadyHere: number }> }>(importWs, '/api/chat-imports')).body;
          return now.imports[0]?.state === 'finished';
        }, { waitingFor: 'resumed FLUJO backup chat import to finish after restart' });

        const backupImportJob = (
          await apiJson<{ imports: Array<{ id: string; state: string; came: Array<{ chat: string }>; alreadyHere: number }> }>(
            importWs,
            '/api/chat-imports',
          )
        ).body.imports[0];
        expect(backupImportJob.alreadyHere).toBe(1);
        expect(backupImportJob.came).toHaveLength(146);

        await withWorkspaceFetch(importWs, async () => {
          const keptSnap = await flujo.api().openChat(keptChatId, {});
          expect(keptSnap.messages.some(m => String(m.content).includes('Newer local reply in importWs that must stay'))).toBe(true);
          expect(keptSnap.messages.some(m => String(m.content).includes('Original kept text in backup'))).toBe(false);

          const broughtDeletedSnap = await flujo.api().openChat(deletedThenBroughtId, {});
          expect(broughtDeletedSnap.messages.some(m => String(m.content).includes('Chat with two attached files from backup'))).toBe(true);

          // CRITICAL: Restarting mid-import must NOT push un-emptiable duplicate copies of newly imported chats into db/conversation-trash!
          const deletedRows = (await flujo.api().list({ view: 'deleted' })).rows;
          expect(deletedRows).toHaveLength(0);
          const { runWithWorkspace, getWorkspaceDbDir } = flujo.part<typeof import('@/utils/workspace')>('utils/workspace');
          const trashDirEntries = await runWithWorkspace(importWs, () =>
            fs.readdir(path.join(getWorkspaceDbDir(), 'conversation-trash')).catch(() => []),
          );
          expect(trashDirEntries).toHaveLength(0);
        });

        // 2) Open BringInSheet on Settings, start importing a 400-chat export, click Stop mid-way, then click Take back!
        const openSheetBtn2 = await waitUntil(
          () => Boolean(within(settingsView.container).queryByRole('button', { name: pageWords('bringIn.choose') })),
          { waitingFor: 'Settings bringIn button after reload' },
        ).then(() => within(settingsView.container).getByRole('button', { name: pageWords('bringIn.choose') }));
        await clickButton(openSheetBtn2);
        await waitUntil(() => document.querySelector('[role="dialog"]') !== null, { waitingFor: 'BringInSheet dialog to reopen' });

        // Dismiss the finished backup import summary card on BringInSheet first, just as a person clicks "OK"/"Fine" before starting another import.
        const fineBtn = await waitUntil(
          () => Boolean(within(sheetDialog()).queryByRole('button', { name: pageWords('bringIn.fine') })),
          { waitingFor: 'finished backup import card in BringInSheet to show Fine button' },
        ).then(() => within(sheetDialog()).getByRole('button', { name: pageWords('bringIn.fine') }));
        await clickButton(fineBtn);
        await waitUntil(
          () => !within(sheetDialog()).queryByRole('button', { name: pageWords('bringIn.takeBack') }),
          { waitingFor: 'dismissed backup import card to clear from BringInSheet' },
        );

        const makeChatGptEntry = (id: string, title: string, turnPairs = 1, withAssets = false) => {
          const mapping: Record<string, unknown> = {
            root: { id: 'root', message: null, parent: null, children: ['m0'] },
          };
          let prev = 'root';
          let last = 'm0';
          const totalMessages = turnPairs * 2;
          for (let m = 0; m < totalMessages; m += 1) {
            const nodeId = `m${m}`;
            const nextNode = m + 1 < totalMessages ? [`m${m + 1}`] : [];
            const isUser = m % 2 === 0;
            const parts =
              withAssets && m === 0
                ? [{ content_type: 'image_asset_pointer', asset_pointer: 'file-service://file-abc123' }, `Turn ${m} of ${title}`]
                : [`Turn ${m} of ${title}`];
            const metadata =
              withAssets && m === 0
                ? { attachments: [{ id: 'file-abc123', name: 'diagram.png', mime_type: 'image/png' }, { id: 'file-missing', name: 'missing-spec.pdf' }] }
                : {};
            mapping[nodeId] = {
              id: nodeId,
              parent: prev,
              children: nextNode,
              message: {
                id: nodeId,
                author: { role: isUser ? 'user' : 'assistant' },
                create_time: 1_710_000_000 + m,
                content: { content_type: 'text', parts },
                metadata,
                recipient: 'all',
              },
            };
            prev = nodeId;
            last = nodeId;
          }
          return {
            conversation_id: id,
            title,
            create_time: 1_710_000_000,
            update_time: 1_710_000_000 + totalMessages,
            current_node: last,
            mapping,
          };
        };

        const partialZip = new JSZip();
        partialZip.file(
          'conversations.json',
          JSON.stringify(Array.from({ length: 35 }, (_, idx) => makeChatGptEntry(`partial-gpt-${idx}`, `Partial Export ${idx}`))),
        );
        const partialBytes = await partialZip.generateAsync({ type: 'uint8array' });

        let releasePartialHold!: () => void;
        const partialHold = new Promise<void>(resolve => { releasePartialHold = resolve; });
        const heldPartialLocks: Promise<unknown>[] = [];
        {
          const { runWithWorkspace } = flujo.part<typeof import('@/utils/workspace')>('utils/workspace');
          const { withConversationExecutionLock } = flujo.part<typeof import('@/backend/execution/flow/conversationExecutionLock')>(
            'backend/execution/flow/conversationExecutionLock',
          );
          let readyCount = 0;
          let allEntered!: () => void;
          const allReady = new Promise<void>(resolve => { allEntered = resolve; });
          for (let idx = 20; idx < 35; idx += 1) {
            const heldChatId = uuidv5(`chatgpt partial-gpt-${idx}  1`, 'b1f0f0d4-6c1e-4b6f-9a55-3f6a3d0c7e21');
            heldPartialLocks.push(
              runWithWorkspace(importWs, () =>
                withConversationExecutionLock(heldChatId, async () => {
                  readyCount += 1;
                  if (readyCount === 15) allEntered();
                  await partialHold;
                }),
              ),
            );
          }
          await allReady;
        }

        const secondInput = await waitForSheetFileInput();
        act(() => {
          fireEvent.change(secondInput, {
            target: { files: [new File([Buffer.from(partialBytes)], 'partial-chatgpt.zip', { type: 'application/zip' })] },
          });
        });

        await waitUntil(async () => {
          const now = (
            await apiJson<{ imports: Array<{ fileName?: string; state: string; came: unknown[] }> }>(importWs, '/api/chat-imports')
          ).body;
          return (
            now.imports[0]?.fileName === 'partial-chatgpt.zip' &&
            now.imports[0].state === 'running' &&
            now.imports[0].came.length === 20 &&
            Boolean(within(sheetDialog()).queryByRole('button', { name: pageWords('settings.backup.stop') }))
          );
        }, { waitingFor: 'partial-chatgpt.zip import to import first 20 chats and show Stop button in BringInSheet' });

        await clickButton(within(sheetDialog()).getByRole('button', { name: pageWords('settings.backup.stop') }));

        const takeBackBtn = await waitUntil(
          async () => {
            const now = (
              await apiJson<{ imports: Array<{ fileName?: string; state: string; came: unknown[] }> }>(importWs, '/api/chat-imports')
            ).body;
            if (now.imports[0]?.fileName !== 'partial-chatgpt.zip' || now.imports[0]?.state !== 'finished') return false;
            expect(now.imports[0].came).toHaveLength(20);
            return Boolean(within(sheetDialog()).queryByRole('button', { name: pageWords('bringIn.takeBack') }));
          },
          { waitingFor: 'stopped partial import in BringInSheet to offer Take back button' },
        ).then(() => within(sheetDialog()).getByRole('button', { name: pageWords('bringIn.takeBack') }));
        releasePartialHold();
        await Promise.all(heldPartialLocks);
        await clickButton(takeBackBtn);

        await waitUntil(async () => {
          const now = (await apiJson<{ imports: unknown[] }>(importWs, '/api/chat-imports')).body;
          if (now.imports.length !== 0) return false;
          const { runWithWorkspace } = flujo.part<typeof import('@/utils/workspace')>('utils/workspace');
          const { listConversationIds } = flujo.part<typeof import('@/backend/execution/flow/conversationFiles')>('backend/execution/flow/conversationFiles');
          const activeIds = await runWithWorkspace(importWs, () => listConversationIds());
          return activeIds.length === 147;
        }, { waitingFor: 'Take back to move all partial-chatgpt chats to trash while keeping the 147 earlier chats' });

        // Empty conversation trash, then populate importWs with 10,000 real conversations on disk so BringInSheet,
        // chat listing, continuation, and restart all operate on a true 10,000+ chat workspace!
        expect((await apiJson(importWs, '/v1/chat/conversations/delete', 'POST', { filter: { view: 'deleted' } })).status).toBe(200);
        {
          const { runWithWorkspace, getWorkspaceDbDir } = flujo.part<typeof import('@/utils/workspace')>('utils/workspace');
          const { inParallel } = flujo.part<typeof import('@/utils/inParallel')>('utils/inParallel');
          const convDir = await runWithWorkspace(importWs, async () => {
            const dir = path.join(getWorkspaceDbDir(), 'conversations');
            await fs.mkdir(dir, { recursive: true });
            return dir;
          });
          const sampleRaw = await fs.readFile(path.join(convDir, `${keptChatId}.json`), 'utf8');
          const sampleTemplate = JSON.parse(sampleRaw) as Record<string, unknown>;
          const indices = Array.from({ length: 10_000 }, (_, idx) => idx);
          await inParallel(
            indices,
            async idx => {
              const sid = `scale-chat-${String(idx).padStart(5, '0')}`;
              await fs.writeFile(
                path.join(convDir, `${sid}.json`),
                JSON.stringify({ ...sampleTemplate, conversationId: sid, title: `Scale Chat ${idx}`, updatedAt: 1_700_000_000 + idx }),
              );
            },
            64,
          );
        }

        // 3) Build a 250-chat ChatGPT .zip export into this 10,000-chat workspace including:
        //    - a chat with 2,000 messages (1,000 turn pairs), attached diagram.png + missing-spec.pdf,
        //    - titles with umlauts, Chinese characters, spaces, and 200 letters,
        //    - 1 unknown/unrecognized JSON object in conversations-1.json!
        const long200Title = `L${'o'.repeat(189)}ngTitleEnd`;
        expect(long200Title.length).toBe(200);
        const specialEntries = [
          makeChatGptEntry('tenk-2000msg', 'Two Thousand Messages With Diagram', 1_000, true),
          makeChatGptEntry('tenk-umlaut', 'Ümläut Pläne für München & Zürich'),
          makeChatGptEntry('tenk-cjk', '中文百万对话记录与架构设计'),
          makeChatGptEntry('tenk-spaces', '   Spaces   Around   Every   Word   '),
          makeChatGptEntry('tenk-200chars', long200Title),
        ];
        const bulkLines: string[] = ['['];
        for (let i = 0; i < specialEntries.length; i += 1) {
          bulkLines.push(`${i > 0 ? ',' : ''}${JSON.stringify(specialEntries[i])}`);
        }
        for (let i = specialEntries.length; i < 250; i += 1) {
          bulkLines.push(
            `,{"conversation_id":"tenk-${i}","title":"Bulk Chat ${i}","create_time":1710000000,"update_time":1710000001,"current_node":"u1","mapping":{"root":{"id":"root","message":null,"parent":null,"children":["u1"]},"u1":{"id":"u1","parent":"root","children":[],"message":{"id":"u1","author":{"role":"user"},"create_time":1710000000,"content":{"content_type":"text","parts":["Hello ${i}"]},"metadata":{},"recipient":"all"}}}}`,
          );
        }
        bulkLines.push(']');

        const tenkZip = new JSZip();
        tenkZip.file('conversations-0.json', bulkLines.join(''));
        tenkZip.file('conversations-1.json', JSON.stringify([{ unknown_schema: true, broken: 'not a chat' }]));
        tenkZip.file('file-abc123-diagram.png', onePixelPng);
        const tenkBytes = await tenkZip.generateAsync({ type: 'uint8array' });

        const thirdInput = await waitForSheetFileInput();
        act(() => {
          fireEvent.change(thirdInput, {
            target: { files: [new File([Buffer.from(tenkBytes)], 'ten-thousand-chats.zip', { type: 'application/zip' })] },
          });
        });

        let tenkJobCame: Array<{ chat: string; title: string; isNew: boolean }> = [];
        await waitUntil(
          async () => {
            const now = (
              await apiJson<{
                imports: Array<{
                  id: string;
                  fileName?: string;
                  state: string;
                  came: Array<{ chat: string; title: string; isNew: boolean }>;
                  notRead: Array<{ title: string; reason: string }>;
                }>;
              }>(importWs, '/api/chat-imports')
            ).body;
            const job = now.imports.find(j => j.fileName === 'ten-thousand-chats.zip');
            if (job && (job.state === 'finished' || job.state === 'failed')) {
              expect(job.state).toBe('finished');
              expect(job.came).toHaveLength(250);
              expect(job.notRead).toEqual([expect.objectContaining({ reason: 'format' })]);
              tenkJobCame = job.came;
              return true;
            }
            return false;
          },
          { waitingFor: '250-chat export with 2,000-message file chat into 10,000-chat workspace to complete' },
        );

        const bigChatId = tenkJobCame.find(c => c.title === 'Two Thousand Messages With Diagram')!.chat;
        expect(bigChatId).toBeDefined();
        expect(tenkJobCame.some(c => c.title === 'Ümläut Pläne für München & Zürich')).toBe(true);
        expect(tenkJobCame.some(c => c.title === '中文百万对话记录与架构设计')).toBe(true);
        expect(tenkJobCame.some(c => c.title === long200Title)).toBe(true);

        settingsView.unmount();

        // 4) Open the 2,000-message imported chat, verify its segmented 2,000 messages and paging, and continue it when the AI fails once then thinks slowly!
        await withWorkspaceFetch(importWs, async () => {
          const openedBig = await flujo.api().openChat(bigChatId, {});
          expect(openedBig.before).toBeDefined();
          expect(openedBig.messages.some(m => String(m.content).includes('Turn 1999 of Two Thousand Messages With Diagram'))).toBe(true);
          const { runWithWorkspace } = flujo.part<typeof import('@/utils/workspace')>('utils/workspace');
          const { loadConversationFileMetadata } = flujo.part<typeof import('@/backend/execution/flow/conversationFiles')>('backend/execution/flow/conversationFiles');
          const metaBefore = await runWithWorkspace(importWs, () =>
            loadConversationFileMetadata<{ messageSegments?: Array<{ count: number }> }>(bigChatId),
          );
          expect(metaBefore?.messageSegments?.reduce((sum, seg) => sum + seg.count, 0)).toBe(2_000);

          flujo.ai.refusesWith = 'Temporary upstream overload';
          await flujo.api().sendMessage(bigChatId, {
            clientId: 'cont-fail-1',
            text: 'First try after import that hits a provider error',
            when: 'after',
            setup: realSetup,
          });
          await flujo.rest();

          flujo.ai.thinks = true;
          await flujo.api().sendMessage(bigChatId, {
            clientId: 'cont-ok-2',
            text: `continue-2000msg-${bigChatId}`,
            when: 'after',
            setup: realSetup,
          });
          await flujo.ai.begin(`continue-2000msg-${bigChatId}`, 'Thinking carefully over 2,000 messages... ');
          await flujo.ai.goOn(`continue-2000msg-${bigChatId}`, 'Continued 2,000-message imported chat successfully.');
          flujo.ai.thinks = false;
          await flujo.rest();
        });

        await restartFlujo();
        await withWorkspaceFetch(importWs, async () => {
          const afterRestartBig = await flujo.api().openChat(bigChatId, {});
          expect(afterRestartBig.before).toBeDefined();
          expect(
            afterRestartBig.messages.some(m => String(m.content).includes('Continued 2,000-message imported chat successfully.')),
          ).toBe(true);
          const { runWithWorkspace } = flujo.part<typeof import('@/utils/workspace')>('utils/workspace');
          const { listConversationIds, loadConversationFileMetadata } = flujo.part<typeof import('@/backend/execution/flow/conversationFiles')>('backend/execution/flow/conversationFiles');
          const metaAfter = await runWithWorkspace(importWs, () =>
            loadConversationFileMetadata<{ messageSegments?: Array<{ count: number }> }>(bigChatId),
          );
          expect((metaAfter?.messageSegments?.reduce((sum, seg) => sum + seg.count, 0) ?? 0)).toBeGreaterThanOrEqual(2_002);
          const totalActive = await runWithWorkspace(importWs, () => listConversationIds());
          expect(totalActive.length).toBe(10_397);
          const listedAfterRestart = await flujo.api().list({});
          expect(listedAfterRestart.rows.length).toBeGreaterThan(0);
        });
      } finally {
        flujo.ai.thinks = false;
        flujo.ai.refusesWith = undefined;
        await cleanupWorkspace(backupSrcWs);
        await cleanupWorkspace(importWs);
      }
    },
  },
  {
    what: 'discovers local coding-agent sessions via BringInLine and ChooseChats, reports unknown versions, selectively imports one year-old session, appends external growth while keeping locally continued chats untouched, and stays dismissed across restart',
    state: 'Start-page BringInLine and ChooseChats with recent, year-old, damaged-line, rolled-back-turn and future-version sessions, selective search-and-tick, external session growth vs local continuation, and restart',
    async run() {
      const localWs = await makeWorkspace(nextId('local-sessions-ws'));
      const claudeProjectDir = path.join(process.env.CLAUDE_CONFIG_DIR!, 'projects', nextId('proj-shop'));
      const codexSessionDir = path.join(process.env.CODEX_HOME!, 'sessions', '2025', '01', '15');
      const projectWorkDir = await makeTempDir('local-project-folder');
      try {
        await seedWorkspaceDefaults(localWs);
        await fs.mkdir(claudeProjectDir, { recursive: true });
        await fs.mkdir(codexSessionDir, { recursive: true });

        const nowIso = new Date().toISOString();
        const yearAgoMs = Date.now() - YEAR_MS - 5 * 24 * 60 * 60 * 1_000;
        const yearAgoIso = new Date(yearAgoMs).toISOString();

        // 1) Recent session with umlauts + Chinese + inline damaged JSON line + sidechain helper
        const recentSessionId = 'a2222222-2222-4222-8222-222222222222';
        const recentFile = path.join(claudeProjectDir, `${recentSessionId}.jsonl`);
        const claudeEvent = (uuid: string, parentUuid: string | null, role: 'user' | 'assistant', content: unknown, extra: object = {}) =>
          JSON.stringify({
            uuid,
            parentUuid,
            type: role,
            timestamp: nowIso,
            sessionId: recentSessionId,
            cwd: projectWorkDir,
            version: '1.0.3',
            isSidechain: false,
            message: { role, content, ...(role === 'assistant' ? { id: `msg_${uuid}`, model: 'claude-sonnet-4' } : {}) },
            ...extra,
          });
        await fs.writeFile(
          recentFile,
          [
            claudeEvent('u1', null, 'user', 'Refactor Ümläut & 中文 Router'),
            '{"uuid": "broken-damaged-line-in-middle',
            claudeEvent('a1', 'u1', 'assistant', [{ type: 'text', text: 'Router refactored cleanly.' }]),
            claudeEvent('h1', null, 'user', 'Check router helper', { isSidechain: true }),
            claudeEvent('h2', 'h1', 'assistant', [{ type: 'text', text: 'Helper verified.' }], { isSidechain: true }),
          ].join('\n') + '\n',
        );

        // 2) Unknown future format session -> surfaces CannotRead alert in ChooseChats
        await fs.writeFile(
          path.join(claudeProjectDir, 'future-unknown.jsonl'),
          `${JSON.stringify({ kind: 'turn', version: '9.9.0', body: 'unrecognized future schema' })}\n`,
        );

        // 3) Year-old session with a rolled-back turn that must be omitted
        const codexSessionId = '01946a00-0000-7000-8000-000000000099';
        const codexFile = path.join(codexSessionDir, `rollout-2025-01-15T10-00-00-${codexSessionId}.jsonl`);
        const codexEvent = (type: string, payload: object, ts = yearAgoIso) => JSON.stringify({ timestamp: ts, type, payload });
        const initialCodexLines = [
          codexEvent('session_meta', { id: codexSessionId, cwd: projectWorkDir, cli_version: '0.40.0', originator: 'codex_cli_rs' }),
          codexEvent('response_item', {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: 'Audit Invoice Pipeline' }],
          }),
          codexEvent('response_item', {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: 'Keep this invoice rule.' }],
          }),
          codexEvent('response_item', {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: 'Rolled back mistake turn' }],
          }),
          codexEvent('response_item', {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: 'Rolled back mistake reply' }],
          }),
          codexEvent('event_msg', { type: 'thread_rolled_back', num_turns: 1 }),
        ];
        await fs.writeFile(codexFile, `${initialCodexLines.join('\n')}\n`);
        await fs.utimes(codexFile, new Date(yearAgoMs), new Date(yearAgoMs));

        // Mount BringInLine on the start page in localWs
        const mountLine = () =>
          mountInWorkspace(localWs, '/', () => {
            const { BringInLine } = require('@/frontend/components/BringIn/BringInLine') as typeof import('@/frontend/components/BringIn/BringInLine');
            return h(BringInLine);
          });

        const lineView = await mountLine();
        const lineBtn = await waitUntil(
          () => {
            const buttons = within(lineView.container).queryAllByRole('button');
            return buttons.some(b => (b.textContent ?? '').includes('Claude Code') || (b.textContent ?? '').includes('Codex'));
          },
          { waitingFor: 'BringInLine to discover local sessions and show start-page notice' },
        ).then(() =>
          within(lineView.container)
            .getAllByRole('button')
            .find(b => (b.textContent ?? '').includes('Claude Code') || (b.textContent ?? '').includes('Codex'))!,
        );
        await clickButton(lineBtn);

        // Clicking BringInLine opens BringInSheet (ChooseChats) and permanently dismisses BringInLine!
        await waitUntil(() => document.querySelector('[role="dialog"]') !== null, {
          waitingFor: 'BringInSheet to open from BringInLine',
        });
        const dialog = () => document.querySelector('[role="dialog"]') as HTMLElement;

        await waitUntil(
          () =>
            (dialog().textContent ?? '').includes('9.9.0') &&
            (dialog().textContent ?? '').includes('Refactor Ümläut & 中文 Router') &&
            (dialog().textContent ?? '').includes('Audit Invoice Pipeline'),
          { waitingFor: 'ChooseChats to render discovered sessions and CannotRead notice for 9.9.0' },
        );
        await waitUntil(() => !within(dialog()).queryByText(pageWords('bringIn.looking')), { waitingFor: 'all local sessions to be listed' });

        // Recent session is pre-ticked while year-old session is unticked (All is indeterminate: 1st click ticks all, 2nd click unticks all)!
        const allCheckbox = () => within(dialog()).getByLabelText(pageWords('bringIn.all')) as HTMLInputElement;
        if (allCheckbox().indeterminate) await clickButton(allCheckbox());
        if (allCheckbox().checked) await clickButton(allCheckbox());
        await waitUntil(
          () => !(within(dialog()).getByLabelText('Refactor Ümläut & 中文 Router') as HTMLInputElement).checked,
          { waitingFor: 'All checkbox to untick pre-selected recent session' },
        );

        const searchInput = dialog().querySelector('input[type="search"], input[type="text"]') as HTMLInputElement;
        await changeInput(searchInput, 'Audit Invoice');
        const codexCheckbox = await waitUntil(
          () => Boolean(within(dialog()).queryByLabelText('Audit Invoice Pipeline')),
          { waitingFor: 'filtered ChooseChats list to show Audit Invoice Pipeline checkbox' },
        ).then(() => within(dialog()).getByLabelText('Audit Invoice Pipeline') as HTMLInputElement);
        await clickButton(codexCheckbox);

        await clickButton(within(dialog()).getByRole('button', { name: 'Bring in 1 chat' }));

        let importedCodexChatId = '';
        await waitUntil(async () => {
          const now = (
            await apiJson<{ imports: Array<{ state: string; came: Array<{ chat: string; title: string; isNew: boolean }> }> }>(
              localWs,
              '/api/chat-imports',
            )
          ).body;
          if (now.imports[0]?.state === 'finished' && now.imports[0].came.length === 1) {
            importedCodexChatId = now.imports[0].came[0].chat;
            return true;
          }
          return false;
        }, { waitingFor: 'selective import of only Audit Invoice Pipeline to finish' });

        await withWorkspaceFetch(localWs, async () => {
          const snap = await flujo.api().openChat(importedCodexChatId, {});
          const joined = snap.messages.map(m => String(m.content)).join('\n');
          expect(joined).toContain('Keep this invoice rule.');
          expect(joined).not.toContain('Rolled back mistake');
        });

        // Dismiss first summary card, then bring in "Refactor Ümläut & 中文 Router" (which has 1 damaged JSONL line)
        const fineBtn1 = await waitUntil(
          () => Boolean(within(dialog()).queryByRole('button', { name: pageWords('bringIn.fine') })),
          { waitingFor: 'Fine button after selective import' },
        ).then(() => within(dialog()).getByRole('button', { name: pageWords('bringIn.fine') }));
        await clickButton(fineBtn1);

        const recentCheckbox = await waitUntil(
          () => Boolean(within(dialog()).queryByLabelText('Refactor Ümläut & 中文 Router')),
          { waitingFor: 'ChooseChats to return and show Refactor Ümläut & 中文 Router' },
        ).then(() => within(dialog()).getByLabelText('Refactor Ümläut & 中文 Router') as HTMLInputElement);
        await waitUntil(() => !within(dialog()).queryByText(pageWords('bringIn.looking')), { waitingFor: 'all local sessions to be listed again' });
        if (!recentCheckbox.checked) await clickButton(recentCheckbox);
        await clickButton(within(dialog()).getByRole('button', { name: 'Bring in 1 chat' }));

        let importedRecentChatId = '';
        await waitUntil(async () => {
          const now = (
            await apiJson<{ imports: Array<{ state: string; damaged: number; came: Array<{ chat: string; title: string }> }> }>(
              localWs,
              '/api/chat-imports',
            )
          ).body;
          if (now.imports[0]?.state === 'finished' && now.imports[0].came[0]?.title === 'Refactor Ümläut & 中文 Router') {
            expect(now.imports[0].damaged).toBe(1);
            importedRecentChatId = now.imports[0].came[0].chat;
            return true;
          }
          return false;
        }, { waitingFor: 'import of Refactor Ümläut & 中文 Router with damaged line count to finish' });

        const fineBtn2 = await waitUntil(
          () => Boolean(within(dialog()).queryByRole('button', { name: pageWords('bringIn.fine') })),
          { waitingFor: 'Fine button after second import' },
        ).then(() => within(dialog()).getByRole('button', { name: pageWords('bringIn.fine') }));
        await clickButton(fineBtn2);
        lineView.unmount();

        // Grow codexFile outside FLUJO, while continuing importedRecentChatId locally INSIDE FLUJO!
        const grownIso = new Date().toISOString();
        await fs.appendFile(
          codexFile,
          [
            codexEvent(
              'response_item',
              { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'External follow-up turn in Codex' }] },
              grownIso,
            ),
            codexEvent(
              'response_item',
              { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'External follow-up answer from Codex.' }] },
              grownIso,
            ),
          ].join('\n') + '\n',
        );

        await withWorkspaceFetch(localWs, async () => {
          await flujo.api().sendMessage(importedRecentChatId, {
            clientId: 'local-cont-1',
            text: 'Continue locally inside FLUJO after import',
            when: 'after',
            setup: realSetup,
          });
          await flujo.rest();
        });

        // Open Settings -> bringIn, open BringInSheet: verify "grown" vs "alreadyHere", and re-import the grown session!
        const settingsView = await mountInWorkspace(localWs, '/settings?section=bringIn', () => {
          const Settings = (require('@/frontend/components/Settings') as typeof import('@/frontend/components/Settings')).default;
          return h(Settings);
        });
        const openBtn = await waitUntil(
          () => Boolean(within(settingsView.container).queryByRole('button', { name: pageWords('bringIn.choose') })),
          { waitingFor: 'Settings bringIn button' },
        ).then(() => within(settingsView.container).getByRole('button', { name: pageWords('bringIn.choose') }));
        await clickButton(openBtn);

        await waitUntil(
          () => {
            const d = document.querySelector('[role="dialog"]');
            return (
              Boolean(d) &&
              (d!.textContent ?? '').includes(pageWords('bringIn.grown')) &&
              (d!.textContent ?? '').includes(pageWords('bringIn.alreadyHere'))
            );
          },
          { waitingFor: 'ChooseChats to show grown badge for Audit Invoice Pipeline and alreadyHere badge for locally continued chat' },
        );

        // The grown chat is now recent (ticked automatically); click Bring in 1 chat to append only the new turns!
        await clickButton(within(dialog()).getByRole('button', { name: 'Bring in 1 chat' }));

        await waitUntil(async () => {
          const now = (
            await apiJson<{ imports: Array<{ state: string; came: Array<{ chat: string; isNew: boolean }> }> }>(
              localWs,
              '/api/chat-imports',
            )
          ).body;
          return (
            now.imports[0]?.state === 'finished' &&
            now.imports[0].came.some(c => c.chat === importedCodexChatId && c.isNew === false)
          );
        }, { waitingFor: 'grown session to append new turns in place (isNew: false)' });
        settingsView.unmount();

        await restartFlujo();
        const lineAfterRestart = await mountLine();
        expect((await apiJson<{ apps: string[] }>(localWs, '/api/chat-imports/here?apps=1')).body.apps).toEqual([]);
        expect(lineAfterRestart.container.textContent ?? '').toBe('');
        lineAfterRestart.unmount();

        await withWorkspaceFetch(localWs, async () => {
          const grownSnap = await flujo.api().openChat(importedCodexChatId, {});
          const grownJoined = grownSnap.messages.map(m => String(m.content)).join('\n');
          expect(grownJoined).toContain('Keep this invoice rule.');
          expect(grownJoined).toContain('External follow-up answer from Codex.');

          const localSnap = await flujo.api().openChat(importedRecentChatId, {});
          const localJoined = localSnap.messages.map(m => String(m.content)).join('\n');
          expect(localJoined).toContain('Router refactored cleanly.');
          expect(localJoined).toContain('Continue locally inside FLUJO after import');
        });
      } finally {
        await removeWithRetry(claudeProjectDir).catch(() => undefined);
        await removeWithRetry(codexSessionDir).catch(() => undefined);
        await cleanupWorkspace(localWs);
      }
    },
  },
  {
    what: 'creates, renames, switches, deletes and recovers workspaces across two open windows while chats stream in both, handles umlauts, Chinese, duplicate and 200-letter workspace names, and copies an agent and app into another workspace with same-name items',
    state: 'WorkspaceMenu, WorkspaceElsewhereNotice and WorkspaceBootstrap across two windows with streaming chats, Unicode/200-char/duplicate titles, active deleted workspace recovery, and cross-workspace package copy over same-name agent',
    async run() {
      const createdSlugs: string[] = [];
      const rootFolder = await makeTempDir('ws-project-root');
      try {
        const longWsTitle = `W${'ö'.repeat(188)}rkspace200!`;
        expect(longWsTitle.length).toBe(200);

        // 1) Mount WorkspaceMenu + WorkspaceElsewhereNotice in Window 1 on default-workspace; create workspaces with umlauts/spaces, Chinese, duplicate title, and 200 letters!
        const win1 = await mountInWorkspace('default-workspace', '/chat', () => {
          const WorkspaceMenu = (require('@/frontend/components/WorkspaceMenu') as typeof import('@/frontend/components/WorkspaceMenu')).default;
          const WorkspaceElsewhereNotice = (require('@/frontend/components/WorkspaceElsewhereNotice') as typeof import('@/frontend/components/WorkspaceElsewhereNotice')).default;
          return h('div', null, h(WorkspaceElsewhereNotice), h(WorkspaceMenu));
        });

        const createViaMenu = async (titleToType: string) => {
          const trigger = await waitUntil(
            () => Boolean(within(win1.container).queryByRole('button', { expanded: false })),
            { waitingFor: 'WorkspaceMenu trigger button' },
          ).then(() => within(win1.container).getAllByRole('button')[0]);
          await clickButton(trigger);

          const menuDialog = await waitUntil(
            () => Boolean(document.querySelector('[role="dialog"]')),
            { waitingFor: 'WorkspaceMenu popover to open' },
          ).then(() => document.querySelector('[role="dialog"]') as HTMLElement);

          await clickButton(within(menuDialog).getByRole('button', { name: pageWords('workspace.create') }));
          await waitUntil(
            () => Boolean(document.querySelector('[role="dialog"]') && within(document.querySelector('[role="dialog"]') as HTMLElement).queryByLabelText(pageWords('workspace.name'))),
            { waitingFor: 'NewWorkspace dialog input to open' },
          );
          const createDialog = document.querySelector('[role="dialog"]') as HTMLElement;
          await changeInput(within(createDialog).getByLabelText(pageWords('workspace.name')) as HTMLInputElement, titleToType);
          await clickButton(within(createDialog).getByRole('button', { name: pageWords('workspace.create.action') }));
          await waitUntil(() => document.querySelector('[role="dialog"]') === null, {
            waitingFor: 'NewWorkspace dialog to close after creation',
          });
        };

        await createViaMenu('  Büro München & Zürich  ');
        await createViaMenu('研发工作区 · 北京');
        await createViaMenu('Büro München & Zürich'); // Duplicate display title!
        await createViaMenu(longWsTitle);

        const allWs = (await apiJson<{ workspaces: Array<{ name: string; title?: string }> }>('default-workspace', '/api/workspaces')).body.workspaces;
        const munichWorkspaces = allWs.filter(w => (w.title ?? w.name) === 'Büro München & Zürich');
        expect(munichWorkspaces).toHaveLength(2);
        const cjkWs = allWs.find(w => w.title === '研发工作区 · 北京')!;
        const longWs = allWs.find(w => w.title === longWsTitle)!;
        expect(cjkWs).toBeDefined();
        expect(longWs).toBeDefined();
        for (const w of [...munichWorkspaces, cjkWs, longWs]) createdSlugs.push(w.name);

        const wsA = munichWorkspaces[0].name;
        const wsB = cjkWs.name;
        const played = await seedWorkspaceDefaults(wsA);
        await seedWorkspaceDefaults(wsB);

        // Attach a root folder to wsA and rename wsA via WorkspaceMenu's Edit sheet!
        expect((await apiJson(wsA, '/api/workspaces', 'PATCH', { name: wsA, roots: [rootFolder] })).status).toBe(200);
        const triggerEdit = within(win1.container).getAllByRole('button')[0];
        await clickButton(triggerEdit);
        const popForEdit = await waitUntil(
          () => Boolean(document.querySelector('[role="dialog"]')),
          { waitingFor: 'WorkspaceMenu popover for edit' },
        ).then(() => document.querySelector('[role="dialog"]') as HTMLElement);
        const editBtns = within(popForEdit)
          .getAllByRole('button')
          .filter(b => (b.getAttribute('aria-label') ?? '').startsWith(`${pageWords('workspace.edit')}:`));
        const editTargetBtn =
          editBtns.find(b => (b.getAttribute('aria-label') ?? '').includes(wsA)) ??
          editBtns.find(b => (b.getAttribute('aria-label') ?? '').includes('Büro München'))!;
        await clickButton(editTargetBtn);

        const editSheet = await waitUntil(
          () => {
            const d = document.querySelector('[role="dialog"]');
            return Boolean(
              d &&
                within(d as HTMLElement).queryByLabelText(pageWords('workspace.name')) &&
                (d.textContent ?? '').includes(rootFolder),
            );
          },
          { waitingFor: 'DescribeWorkspace sheet to open with attached rootFolder' },
        ).then(() => document.querySelector('[role="dialog"]') as HTMLElement);
        const titleField = within(editSheet).getByLabelText(pageWords('workspace.name')) as HTMLInputElement;
        await changeInput(titleField, 'Büro München Nord');
        act(() => {
          fireEvent.blur(titleField);
        });
        await waitUntil(async () => {
          const listNow = (await apiJson<{ workspaces: Array<{ name: string; title?: string }> }>('default-workspace', '/api/workspaces')).body.workspaces;
          return listNow.find(w => w.name === wsA)?.title === 'Büro München Nord';
        }, { waitingFor: 'DescribeWorkspace rename to persist' });
        win1.unmount();

        // 2) Start streaming chats concurrently in BOTH wsA and wsB while another tab switches workspace -> WorkspaceElsewhereNotice offers Stay/Switch!
        flujo.ai.thinks = true;
        const chatA = nextId('ws-a-live');
        const chatB = nextId('ws-b-live');
        await withWorkspaceFetch(wsA, async () => {
          await flujo.api().sendMessage(chatA, { clientId: 'a1', text: `stream-in-wsA-${chatA}`, when: 'after', setup: realSetup });
          await flujo.ai.begin(`stream-in-wsA-${chatA}`, 'Working in Munich... ');
        });
        await withWorkspaceFetch(wsB, async () => {
          await flujo.api().sendMessage(chatB, { clientId: 'b1', text: `stream-in-wsB-${chatB}`, when: 'after', setup: realSetup });
          await flujo.ai.begin(`stream-in-wsB-${chatB}`, 'Working in Beijing... ');
        });

        const tabOnWsA = await mountInWorkspace(wsA, '/chat', () => {
          const WorkspaceElsewhereNotice = (require('@/frontend/components/WorkspaceElsewhereNotice') as typeof import('@/frontend/components/WorkspaceElsewhereNotice')).default;
          const WorkspaceMenu = (require('@/frontend/components/WorkspaceMenu') as typeof import('@/frontend/components/WorkspaceMenu')).default;
          return h('div', null, h(WorkspaceElsewhereNotice), h(WorkspaceMenu));
        });

        act(() => {
          const { WORKSPACE_STORAGE_KEY } = require('@/frontend/utils/workspaceSelection') as typeof import('@/frontend/utils/workspaceSelection');
          window.localStorage.setItem(WORKSPACE_STORAGE_KEY, wsB);
          window.dispatchEvent(new StorageEvent('storage', { key: WORKSPACE_STORAGE_KEY, oldValue: wsA, newValue: wsB }));
        });

        const stayBtn = await waitUntil(
          () => Boolean(within(tabOnWsA.container).queryByRole('button', { name: pageWords('shell.workspaceElsewhere.stay') })),
          { waitingFor: 'WorkspaceElsewhereNotice to appear when other tab switches to wsB' },
        ).then(() => within(tabOnWsA.container).getByRole('button', { name: pageWords('shell.workspaceElsewhere.stay') }));
        expect(tabOnWsA.container.textContent ?? '').toContain('研发工作区 · 北京');
        await clickButton(stayBtn);
        await waitUntil(
          () => !within(tabOnWsA.container).queryByRole('button', { name: pageWords('shell.workspaceElsewhere.stay') }),
          { waitingFor: 'WorkspaceElsewhereNotice to dismiss on clicking Stay here' },
        );
        tabOnWsA.unmount();

        await flujo.ai.goOn(`stream-in-wsA-${chatA}`, 'Munich stream finished.');
        await flujo.ai.goOn(`stream-in-wsB-${chatB}`, 'Beijing stream finished.');
        flujo.ai.thinks = false;
        await flujo.rest();

        // 3) Copy an agent + MCP app from wsA into wsB (which ALREADY has a different agent with the same display name!) via /api/packages/build + /api/packages/install, and run it!
        const sharedAgentTitle = 'Cross-Workspace Analyst';
        const agentInA = newAgent(sharedAgentTitle, {
          name: 'Analyze',
          model: played,
          instructions: 'Copied analyst instructions from Munich.',
        });
        const agentInB = newAgent(sharedAgentTitle, {
          name: 'ExistingB',
          model: played,
          instructions: 'Pre-existing analyst in Beijing.',
        });
        await withWorkspaceFetch(wsA, async () => {
          expect((await flowService.addFlow(agentInA)).success).toBe(true);
        });
        await withWorkspaceFetch(wsB, async () => {
          expect((await flowService.addFlow(agentInB)).success).toBe(true);
        });
        expect(
          (
            await apiJson(wsA, '/api/mcp/servers', 'POST', {
              name: 'munich-docs',
              transport: 'streamable',
              serverUrl: 'https://docs.munich.example/mcp',
              headers: {},
              disabled: true,
            })
          ).status,
        ).toBe(201);

        const builtPkg = await apiJson<{ ok: boolean; json?: string }>(wsA, '/api/packages/build', 'POST', {
          selection: { flowIds: [agentInA.id], mcpServerNames: ['munich-docs'], modelIds: [] },
          metadata: { id: 'munich-analyst-pkg', name: 'Munich Analyst Package', version: '1.0.0' },
        });
        expect(builtPkg.status).toBe(200);
        expect(builtPkg.body.ok).toBe(true);
        const manifestJson = builtPkg.body.json!;
        const parsedManifest = JSON.parse(manifestJson) as {
          flows: Array<{ flow: { id: string } }>;
          models?: Array<{ id: string }>;
        };
        const manifestFlowId = parsedManifest.flows[0].flow.id;
        const modelMappings = Object.fromEntries((parsedManifest.models ?? []).map(m => [m.id, played.id]));

        const dryPreview = await apiJson<{ ok: boolean; dryRun: boolean; reviewDigest?: string }>(wsB, '/api/packages/install', 'POST', {
          source: 'file',
          manifest: parsedManifest,
          consentGranted: false,
        });
        expect(dryPreview.status).toBe(200);
        expect(dryPreview.body.reviewDigest).toBeDefined();

        const installedPkg = await apiJson<{ ok: boolean; errors: unknown[] }>(
          wsB,
          '/api/packages/install',
          'POST',
          {
            source: 'file',
            manifest: parsedManifest,
            consentGranted: true,
            reviewDigest: dryPreview.body.reviewDigest,
            modelMappings,
            renames: { flows: { [manifestFlowId]: 'Cross-Workspace Analyst (Munich)' } },
          },
        );
        expect(installedPkg.status).toBe(200);
        expect(installedPkg.body.errors).toEqual([]);

        let copiedFlowId = '';
        await withWorkspaceFetch(wsB, async () => {
          const flowsInB = await flowService.loadFlows();
          expect(flowsInB.some(f => f.name === sharedAgentTitle)).toBe(true);
          const copied = flowsInB.find(f => f.name === 'Cross-Workspace Analyst (Munich)')!;
          expect(copied).toBeDefined();
          copiedFlowId = copied.id;

          const copiedChatId = nextId('copied-agent-chat');
          await flujo.api().sendMessage(copiedChatId, {
            clientId: 'cp-1',
            text: 'Run copied Munich analyst in Beijing',
            when: 'after',
            setup: { answerer: { kind: 'agent', id: copiedFlowId, name: copied.name }, apps: [], level: 'never' },
          });
          await flujo.rest();
          expect(flujo.ai.told.some(t => t.includes('Copied analyst instructions from Munich.'))).toBe(true);
        });
        const appsInB = (await apiJson<Array<{ name: string }>>(wsB, '/api/mcp/servers')).body;
        expect(appsInB.some(a => a.name === 'munich-docs')).toBe(true);

        // 4) Delete wsB in Window 1 while Window 2 opens wsB -> WorkspaceBootstrap renders WaitingRoom deleted-workspace recovery and brings wsB right back!
        expect((await apiJson('default-workspace', '/api/workspaces', 'DELETE', { name: wsB })).status).toBe(200);

        const win2Deleted = await mountInWorkspace(wsB, `/chat?workspace=${encodeURIComponent(wsB)}`, () => {
          const WorkspaceBootstrap = (require('@/frontend/components/WorkspaceBootstrap') as typeof import('@/frontend/components/WorkspaceBootstrap')).default;
          return h(WorkspaceBootstrap, null, h('div', { 'data-testid': 'ws-b-inside' }, 'Recovered Beijing Workspace Ready'));
        });

        const recoverBtn = await waitUntil(
          () => Boolean(within(win2Deleted.container).queryByRole('button', { name: pageWords('gone.bringBack') })),
          { waitingFor: 'WorkspaceBootstrap WaitingRoom to offer Bring it back button for deleted active workspace wsB' },
        ).then(() => within(win2Deleted.container).getByRole('button', { name: pageWords('gone.bringBack') }));
        await clickButton(recoverBtn);

        await waitUntil(
          () => (win2Deleted.container.textContent ?? '').includes('Recovered Beijing Workspace Ready'),
          { waitingFor: 'WorkspaceBootstrap to restore deleted workspace wsB and mount children' },
        );
        win2Deleted.unmount();

        await restartFlujo();
        await withWorkspaceFetch(wsB, async () => {
          const snapB = await flujo.api().openChat(chatB, {});
          expect(snapB.messages.some(m => String(m.content).includes('Beijing stream finished.'))).toBe(true);
          const flowsAfter = await flowService.loadFlows();
          expect(flowsAfter.some(f => f.id === copiedFlowId)).toBe(true);
        });
      } finally {
        flujo.ai.thinks = false;
        for (const slug of createdSlugs) await cleanupWorkspace(slug);
      }
    },
  },
  {
    what: 'inspects candidate data folders on Settings, stops an in-flight data-folder move cleanly, moves the data folder and rewrites stored paths on restart, shows OtherFolderNotice and GoBackToFolder, and falls back with LeftOutNotice when the chosen drive is gone',
    state: 'Settings DataFolderSettings, OtherFolderNotice, GoBackToFolder and LeftOutNotice across real whereToStart launcher restarts, stopped mid-move cleanup, path rewriting, and disconnected data folder drive',
    async run() {
      const originalDataDir = process.env.FLUJO_DATA_DIR!;
      const originalRuntimeEnvDir = process.env.FLUJO_RUNTIME_ENV_DIR;
      const originalStart = process.env.FLUJO_START;
      const runtimeEnvDir = await makeTempDir('runtime-env');
      const nonEmptyParent = await makeTempDir('drive-with-photos');
      const stoppedDest = path.join(await makeTempDir('stopped-move-root'), 'flujo-stopped');
      const movedDest = path.join(await makeTempDir('second-drive'), 'flujo-moved');
      const goneDrivePath = path.join(await makeTempDir('gone-drive-parent'), 'unplugged-drive', 'flujo-data');
      const moveTestWs = await makeWorkspace(nextId('data-move-ws'));

      const setStartEnv = (folder: string, how: 'there' | 'taken' | 'empty', leftOut: unknown[] = []) => {
        process.env.FLUJO_DATA_DIR = folder;
        process.env.FLUJO_RUNTIME_ENV_DIR = runtimeEnvDir;
        process.env.FLUJO_START = JSON.stringify({
          port: '4200',
          given: [],
          leftOut,
          usualFolder: originalDataDir,
          how,
        });
        const startCache = (globalThis as { __flujoStart?: Record<string, unknown> }).__flujoStart;
        if (startCache) for (const k of Object.keys(startCache)) delete startCache[k];
      };

      try {
        await seedWorkspaceDefaults(moveTestWs);
        // Save an MCP server in moveTestWs whose args reference a path inside originalDataDir so takeAlong rewrites it to movedDest!
        const appInsideDataPath = path.join(originalDataDir, 'workspaces', moveTestWs, 'mcp-servers', 'local-helper', 'index.js');
        expect(
          (
            await apiJson(moveTestWs, '/api/mcp/servers', 'POST', {
              name: 'path-bound-app',
              transport: 'stdio',
              command: process.execPath,
              args: [appInsideDataPath],
              env: {},
              disabled: true,
            })
          ).status,
        ).toBe(201);
        const chatInMovedWs = nextId('data-move-chat');
        await withWorkspaceFetch(moveTestWs, async () => {
          await flujo.api().sendMessage(chatInMovedWs, {
            clientId: 'dm-1',
            text: 'Message stored before moving the data folder to another drive',
            when: 'after',
            setup: realSetup,
          });
          await flujo.rest();
        });

        await fs.writeFile(path.join(nonEmptyParent, 'family-photo.jpg'), 'jpeg-bytes');
        setStartEnv(originalDataDir, 'there');
        await flujo.part<typeof import('@/backend/services/theStart')>('backend/services/theStart').noteThisStart();

        const mountDataFolder = () =>
          mountInWorkspace(moveTestWs, '/settings?section=dataFolder', () => {
            const OtherFolderNotice = (require('@/frontend/components/OtherFolderNotice') as typeof import('@/frontend/components/OtherFolderNotice')).default;
            const LeftOutNotice = (require('@/frontend/components/LeftOutNotice') as typeof import('@/frontend/components/LeftOutNotice')).default;
            const Settings = (require('@/frontend/components/Settings') as typeof import('@/frontend/components/Settings')).default;
            return h('div', null, h(LeftOutNotice), h(OtherFolderNotice), h(Settings));
          });

        // 1) Open DataFolderSettings sheet, inspect current folder (same), inside folder (inside), and non-empty folder (<folder>/FLUJO)
        let view = await mountDataFolder();
        const moveBtn = await waitUntil(
          () => Boolean(within(view.container).queryByRole('button', { name: pageWords('dataFolder.move') })),
          { waitingFor: 'DataFolderSettings Change folder button' },
        ).then(() => within(view.container).getByRole('button', { name: pageWords('dataFolder.move') }));
        await clickButton(moveBtn);

        const sheet = await waitUntil(
          () => Boolean(document.querySelector('[role="dialog"]')),
          { waitingFor: 'DataFolderSettings ChooseFolder sheet to open' },
        ).then(() => document.querySelector('[role="dialog"]') as HTMLElement);
        const pathInput = within(sheet).getByLabelText(pageWords('dataFolder.title')) as HTMLInputElement;

        await changeInput(pathInput, originalDataDir);
        await waitUntil(
          () => (sheet.textContent ?? '').includes(pageWords('problem.data-folder-same')),
          { waitingFor: 'ChooseFolder to refuse choosing the current data folder' },
        );

        await changeInput(pathInput, path.join(originalDataDir, 'workspaces', moveTestWs));
        await waitUntil(
          () => (sheet.textContent ?? '').includes(pageWords('problem.data-folder-inside')),
          { waitingFor: 'ChooseFolder to refuse choosing a path inside workspaces/' },
        );

        await changeInput(pathInput, nonEmptyParent);
        await waitUntil(
          () => (sheet.textContent ?? '').includes(path.join(nonEmptyParent, 'FLUJO')),
          { waitingFor: 'ChooseFolder to place data into <nonEmptyParent>/FLUJO beside other files' },
        );

        // 2) Start moving to stoppedDest and click the real Stop button on DataFolderSettings while copying is under way!
        await changeInput(pathInput, stoppedDest);
        const takeAlongBtn1 = await waitUntil(
          () => Boolean(within(sheet).queryByRole('button', { name: pageWords('dataFolder.takeAlong') })),
          { waitingFor: 'Take my data along button for stoppedDest' },
        ).then(() => within(sheet).getByRole('button', { name: pageWords('dataFolder.takeAlong') }));

        const bulkScratchDir = path.join(originalDataDir, 'workspaces', moveTestWs, 'db', 'scratch-copy-load');
        await fs.mkdir(bulkScratchDir, { recursive: true });
        const heldCopyFile = path.join(bulkScratchDir, 'hold-copy.bin');
        await fs.writeFile(heldCopyFile, Buffer.alloc(16 * 1024, 7));

        let releaseCopy!: () => void;
        const copyHeld = new Promise<void>(resolve => { releaseCopy = resolve; });
        let copyEntered = false;
        const realCopyFile = fs.copyFile.bind(fs);
        const copySpy = jest.spyOn(fs, 'copyFile').mockImplementation(async (src, dest, mode) => {
          if (String(src).endsWith('hold-copy.bin') && !copyEntered) {
            copyEntered = true;
            await copyHeld;
          }
          return realCopyFile(src, dest, mode);
        });

        await clickButton(takeAlongBtn1);
        const stopMoveBtn = await waitUntil(
          () => copyEntered && Boolean(within(view.container).queryByRole('button', { name: pageWords('dataFolder.stop') })),
          { waitingFor: 'DataFolderSettings to show Stop button while takeAlong copy is in progress' },
        ).then(() => within(view.container).getByRole('button', { name: pageWords('dataFolder.stop') }));
        await clickButton(stopMoveBtn);
        releaseCopy();
        copySpy.mockRestore();

        await waitUntil(async () => {
          const news = (await apiJson<{ moving?: unknown; isWaiting: boolean }>(moveTestWs, '/api/data-folder')).body;
          if (news.moving) return false;
          expect(news.isWaiting).toBe(false);
          return true;
        }, { waitingFor: 'stopped data-folder move to cancel and clean up without scheduling a move' });
        expect(await fs.readdir(stoppedDest)).toEqual([]);
        await removeWithRetry(bulkScratchDir).catch(() => undefined);

        // 3) Move data folder via DataFolderSettings UI to movedDest ("Take my data along"), then restart FLUJO through real whereToStart()!
        view = await view.reload('/settings?section=dataFolder');
        const moveBtn2 = await waitUntil(
          () => Boolean(within(view.container).queryByRole('button', { name: pageWords('dataFolder.move') })),
          { waitingFor: 'DataFolderSettings Change folder button before real move' },
        ).then(() => within(view.container).getByRole('button', { name: pageWords('dataFolder.move') }));
        await clickButton(moveBtn2);

        const sheet2 = await waitUntil(
          () => Boolean(document.querySelector('[role="dialog"]')),
          { waitingFor: 'ChooseFolder sheet for movedDest' },
        ).then(() => document.querySelector('[role="dialog"]') as HTMLElement);
        await changeInput(within(sheet2).getByLabelText(pageWords('dataFolder.title')) as HTMLInputElement, movedDest);
        const takeAlongBtn2 = await waitUntil(
          () => Boolean(within(sheet2).queryByRole('button', { name: pageWords('dataFolder.takeAlong') })),
          { waitingFor: 'Take my data along button for movedDest' },
        ).then(() => within(sheet2).getByRole('button', { name: pageWords('dataFolder.takeAlong') }));
        await clickButton(takeAlongBtn2);

        await waitUntil(async () => {
          const news = (await apiJson<{ moving?: unknown; isWaiting: boolean }>(moveTestWs, '/api/data-folder')).body;
          return !news.moving && news.isWaiting;
        }, { waitingFor: 'background takeAlong copy to finish and mark FLUJO waiting for restart' });
        view.unmount();

        // Simulate the launcher's next start via real whereToStart() -> completes final delta sync + renamePlaces()!
        const { whereToStart } = require('../../bin/start-values.mjs') as typeof import('../../bin/start-values.mjs');
        const nextLaunch = await whereToStart({
          directory: runtimeEnvDir,
          load: () => undefined,
          given: { NODE_ENV: 'test' },
          givenPort: '4200',
          usualFolder: originalDataDir,
          isRunning: async () => false,
        });
        const realMovedDest = await fs.realpath(movedDest);
        expect(nextLaunch.dataRoot).toBe(realMovedDest);
        expect(nextLaunch.start.how).toBe('taken');

        await restartFlujo(async () => {
          setStartEnv(nextLaunch.dataRoot, nextLaunch.start.how, nextLaunch.start.leftOut);
        });
        await flujo.part<typeof import('@/backend/services/theStart')>('backend/services/theStart').noteThisStart();

        // Mount page after restart into movedDest: OtherFolderNotice renders, chats & rewritten app paths are intact, and GoBackToFolder is offered!
        view = await mountDataFolder();
        await waitUntil(
          () =>
            (view.container.textContent ?? '').includes(realMovedDest) &&
            Boolean(within(view.container).queryAllByRole('button', { name: pageWords('dataFolder.goBack') }).length > 0),
          { waitingFor: 'OtherFolderNotice and DataFolderSettings to show new folder and Go back button' },
        );

        const appsInMoved = (await apiJson<Array<{ name: string; args?: string[] }>>(moveTestWs, '/api/mcp/servers')).body;
        const rewrittenApp = appsInMoved.find(a => a.name === 'path-bound-app')!;
        expect(rewrittenApp.args?.[0]?.startsWith(realMovedDest)).toBe(true);

        await withWorkspaceFetch(moveTestWs, async () => {
          const snapMoved = await flujo.api().openChat(chatInMovedWs, {});
          expect(
            snapMoved.messages.some(m => String(m.content).includes('Message stored before moving the data folder to another drive')),
          ).toBe(true);
        });

        // Click "Go back to the previous folder" in GoBackToFolder and confirm!
        const goBackBtns = within(view.container).getAllByRole('button', { name: pageWords('dataFolder.goBack') });
        await clickButton(goBackBtns[0]);
        const goBackDialog = await waitUntil(
          () => Boolean(document.querySelector('[role="dialog"]')),
          { waitingFor: 'GoBackToFolder confirmation dialog to open' },
        ).then(() => document.querySelector('[role="dialog"]') as HTMLElement);
        await clickButton(within(goBackDialog).getByRole('button', { name: pageWords('dataFolder.goBack') }));
        await waitUntil(async () => {
          const news = (await apiJson<{ isWaiting: boolean }>(moveTestWs, '/api/data-folder')).body;
          return news.isWaiting;
        }, { waitingFor: 'GoBackToFolder to schedule return to originalDataDir on next start' });
        view.unmount();

        // 4) Now simulate the configured data folder being on an unplugged/gone drive (empty mount point after previously working):
        //    whereToStart() falls back to the last working folder and LeftOutNotice warns on the page until the person clicks Keep!
        {
          const { saveRuntimeValue } = flujo.part<typeof import('@/backend/services/runtimeEnvironment')>('backend/services/runtimeEnvironment');
          const { writeLastStart, readLastStart } = require('../../bin/start-values.mjs') as typeof import('../../bin/start-values.mjs');
          await saveRuntimeValue('FLUJO_DATA_DIR', goneDrivePath);
          const prevLast = await readLastStart(runtimeEnvDir);
          await writeLastStart(runtimeEnvDir, {
            ...prevLast,
            worked: { ...prevLast.worked, FLUJO_DATA_DIR: goneDrivePath },
            place: realMovedDest,
            take: undefined,
          });
          // Simulate an unmounted drive directory (exists as empty mountpoint without workspaces/)
          await fs.mkdir(goneDrivePath, { recursive: true });
        }

        const fallbackLaunch = await whereToStart({
          directory: runtimeEnvDir,
          load: () => undefined,
          given: { NODE_ENV: 'test' },
          givenPort: '4200',
          usualFolder: originalDataDir,
          isRunning: async () => false,
        });
        expect(fallbackLaunch.dataRoot).toBe(await fs.realpath(originalDataDir));
        expect(fallbackLaunch.start.leftOut).toEqual([
          expect.objectContaining({ name: 'FLUJO_DATA_DIR', value: goneDrivePath, why: 'gone' }),
        ]);

        await restartFlujo(async () => {
          setStartEnv(fallbackLaunch.dataRoot, fallbackLaunch.start.how, fallbackLaunch.start.leftOut);
        });
        await flujo.part<typeof import('@/backend/services/theStart')>('backend/services/theStart').noteThisStart();

        view = await mountDataFolder();
        await waitUntil(
          () => (view.container.textContent ?? '').includes(goneDrivePath),
          { waitingFor: 'LeftOutNotice warning banner to report the gone drive path on the page' },
        );
        const keepBtns = within(view.container).getAllByRole('button', { name: pageWords('start.left.keep') });
        await clickButton(keepBtns[0]);
        await waitUntil(
          () => !(view.container.textContent ?? '').includes(goneDrivePath),
          { waitingFor: 'clicking Keep on LeftOutNotice to adopt fallback folder and dismiss warning' },
        );
        view.unmount();
      } finally {
        process.env.FLUJO_DATA_DIR = originalDataDir;
        if (originalRuntimeEnvDir === undefined) delete process.env.FLUJO_RUNTIME_ENV_DIR;
        else process.env.FLUJO_RUNTIME_ENV_DIR = originalRuntimeEnvDir;
        if (originalStart === undefined) delete process.env.FLUJO_START;
        else process.env.FLUJO_START = originalStart;
        const startCache = (globalThis as { __flujoStart?: Record<string, unknown> }).__flujoStart;
        if (startCache) for (const k of Object.keys(startCache)) delete startCache[k];
        await restartFlujo();
        await cleanupWorkspace(moveTestWs);
      }
    },
  },
  {
    what: 'puts an agent, an automation, an AI and an app back once, although their entries could not leave the Trash at first',
    state: 'Their files in the Trash are in use while they come back, FLUJO starts again, and they are restored once more',
    run: async () => {
      const ws = await makeWorkspace(nextId('Comes Back Once'));
      try {
        const played = await seedWorkspaceDefaults(ws);
        const ai = { id: 'once-ai', name: 'played', displayName: 'Once AI', provider: 'openai', adapter: 'openai', baseUrl: played.baseUrl, ApiKey: '' };
        expect((await apiJson(ws, '/api/model', 'POST', ai)).status).toBe(201);
        const app = { name: 'once-app', transport: 'stdio', command: 'no-such-program', args: [], env: {}, disabled: true };
        expect((await apiJson(ws, '/api/mcp/servers', 'POST', app)).status).toBe(201);
        const agent = newAgent('Once Agent', { name: 'Write', model: played, instructions: 'Write.' });
        let automation = '';
        await withWorkspaceFetch(ws, async () => {
          expect((await flowService.addFlow(agent)).success).toBe(true);
          const created = await plannedExecutionsService.create(automationInputOf(
            { ...automationDraftOf(), flowId: agent.id, prompt: 'Run once', trigger: { ...newStart('webhook'), type: 'webhook', token: `tok-${randomUUID()}` } },
            'Once Nightly',
          ));
          automation = created.execution!.id;
        });
        const allOfThem = async () => ({
          agents: (await apiJson<Array<{ name: string }>>(ws, '/api/flow')).body.map(({ name }) => name).filter(name => name.startsWith('Once')),
          automations: (await apiJson<{ executions: Array<{ execution: { id: string } }> }>(ws, '/api/planned-executions')).body.executions.map(({ execution }) => execution.id),
          ais: (await apiJson<Model[]>(ws, '/api/model')).body.map(({ displayName }) => displayName).filter(name => name?.startsWith('Once')),
          apps: (await apiJson<Array<{ name: string }>>(ws, '/api/mcp/servers')).body.map(({ name }) => name).filter(name => name.startsWith('once')),
        });
        const oneOfEach = { agents: ['Once Agent'], automations: [automation], ais: ['Once AI'], apps: ['once-app'] };
        expect(await allOfThem()).toEqual(oneOfEach);

        const things: ThingToDelete[] = [
          { kind: 'automation', id: automation, name: 'Once Nightly' },
          { kind: 'agent', id: agent.id, name: agent.name },
          { kind: 'ai', id: ai.id, name: ai.displayName },
          { kind: 'app', id: app.name, name: app.name },
        ];
        await apiJson(ws, '/api/deletions', 'POST', { id: randomUUID(), things });
        const inTrash = async () => (await apiJson<TrashEntry[]>(ws, '/api/trash')).body;
        await waitUntil(async () => (await inTrash()).length === things.length, { waitingFor: 'the four things to be in the Trash' });
        expect(await allOfThem()).toEqual({ agents: [], automations: [], ais: [], apps: [] });

        const entries = await inTrash();
        const restoreAll = async () => {
          const answers: number[] = [];
          for (const { id } of entries) answers.push((await apiJson(ws, `/api/trash/${id}/restore`, 'POST', {})).status);
          return answers;
        };
        const remove = fs.unlink;
        const inUse = jest.spyOn(fs, 'unlink').mockImplementation(async file => {
          if (path.basename(path.dirname(String(file))) === 'trash') throw Object.assign(new Error('The file is in use'), { code: 'EBUSY' });
          await remove(file);
        });
        try {
          expect(await restoreAll()).toEqual([500, 500, 500, 500]);
        } finally {
          inUse.mockRestore();
        }
        expect(await allOfThem()).toEqual(oneOfEach);
        await restartFlujo();
        expect(await restoreAll()).toEqual([200, 200, 200, 200]);
        expect(await allOfThem()).toEqual(oneOfEach);
        expect(await inTrash()).toEqual([]);
      } finally {
        await cleanupWorkspace(ws);
      }
    },
  },
];

describe('second-round everyday work with workspaces, backups, trash, data folder, and chat imports', () => {
  it.each(rows)('$what ($state)', async ({ run }) => {
    await run();
  });
});
