/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
/**
 * Second-round everyday combinations in meetings, second opinions, AI teams and linked machines:
 * the real Chat, Meeting details, UltrateamTeamView and MachinesPage components in jsdom against
 * the real FLUJO server (and paired peer machine / outside A2A agent), across reloads, restarts,
 * two open windows, mid-flight edits, slow or failing AI, year-old rooms and thousands of chats.
 * Only the AI is played.
 */
import '../../jest.setup.jsdom';
import React from 'react';
import { randomUUID } from 'node:crypto';
import { existsSync, promises as fs, readdirSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { act, cleanup, configure, fireEvent, render, screen, within } from '@testing-library/react';
import { OWNER_ACTION_HEADERS } from '@/frontend/utils/ownerAction';
import type { ChatStore } from '@/frontend/chat/store';
import type { ChatSetup, FileReference } from '@/shared/types/chatPage';
import type { Flow } from '@/shared/types/flow';
import type { MeetingPlan } from '@/shared/types/meeting';
import type { Model } from '@/shared/types/model';
import type { StorageKey } from '@/shared/types/storage';
import { currentDataDir, makeMachine, removeMachines, requestOf, SEAL_SECRET, type TestMachine } from '../fleet/fleetMachines';
import { StandInDevice } from '../frontend/chat/standInServer';
import { startA2AAgent } from '../helpers/a2aAgent';
import { letTheBrowserMeasure } from '../helpers/browserParts';
import { PlayedAi, RealChatServer, removeLocks } from '../helpers/realChatServer';
import { stubMatchMedia } from '../helpers/scrollStub';
import { waitUntil } from '../helpers/waitFor';

jest.mock('@/utils/paths', () => ({
  ...jest.requireActual('@/utils/paths'),
  getDataDir: () => jest.requireActual('../fleet/fleetMachines').currentDataDir(),
}));
jest.mock('@/backend/services/fleet/patientFetch', () => ({
  ...jest.requireActual('@/backend/services/fleet/patientFetch'),
  patientFetch: (...args: Parameters<typeof fetch>) => globalThis.fetch(...args),
}));
jest.mock('react', () => {
  jest.requireActual<typeof import('../helpers/nodeParts')>('../helpers/nodeParts').takeNodeParts('Headers', 'Request', 'Response');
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
  return {
    ...actual,
    fetch: (input: RequestInfo | URL, init?: RequestInit & { dispatcher?: unknown }) => {
      if (!init || !('dispatcher' in init)) return globalThis.fetch(input, init);
      const { dispatcher: _dispatcher, ...rest } = init;
      return globalThis.fetch(input, rest);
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

configure({ defaultHidden: true, asyncUtilTimeout: 60_000, getElementError: message => new Error((message ?? 'Element query failed').split('\n')[0]) });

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

interface Row {
  what: string;
  state: string;
  run: () => Promise<void>;
}

const HOME_ORIGIN = 'https://home.fleet.test';
const OFFICE_ORIGIN = 'https://office.fleet.test';
const OFFICE_WORKSPACE = 'default-workspace';
const appRoot = path.resolve(__dirname, '../../src/app');

let flujo: RealChatServer;
let office: TestMachine;
let officeAi: PlayedAi;
let officeProviderServer: Server;
let officeProviderPort = 0;
let baseFetch: typeof fetch;
let restoreMedia: (() => void) | undefined;
let seq = 0;
const nextId = (prefix: string) => `${prefix}-${(seq += 1)}`;

const networkState = {
  officeDown: false,
  officeAsleep: false,
  dropNextOfficeCalls: 0,
  officeBusyStatus: 0 as 0 | 429 | 503,
};

function routeOf(pathname: string): { file: string; params: Record<string, string | string[]> } | undefined {
  let folder = appRoot;
  const parts = pathname.split('/').filter(Boolean);
  const params: Record<string, string | string[]> = {};
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i]!;
    if (existsSync(path.join(folder, part))) {
      folder = path.join(folder, part);
      continue;
    }
    const entries = existsSync(folder) ? readdirSync(folder) : [];
    const single = entries.find(name => /^\[\w+\]$/.test(name));
    if (single) {
      params[single.slice(1, -1)] = decodeURIComponent(part);
      folder = path.join(folder, single);
      continue;
    }
    const catchAll = entries.find(name => /^\[\.\.\.\w+\]$/.test(name));
    if (catchAll) {
      params[catchAll.slice(4, -1)] = parts.slice(i).map(decodeURIComponent);
      folder = path.join(folder, catchAll);
      break;
    }
    return undefined;
  }
  return existsSync(path.join(folder, 'route.ts')) ? { file: path.join(folder, 'route.ts'), params } : undefined;
}

type RouteHandler = (request: Request, context: { params: Promise<Record<string, string | string[]>> }) => Promise<Response>;

async function dispatchToOffice(incoming: Request): Promise<Response> {
  return office.run(async () => {
    const { runWithWorkspace } = flujo.part<typeof import('@/utils/workspace')>('utils/workspace');
    return runWithWorkspace(OFFICE_WORKSPACE, async () => {
      const { NextRequest } = require('next/server') as typeof import('next/server');
      const url = new URL(incoming.url);
      const route = routeOf(url.pathname);
      const handler = route && (require(route.file) as Record<string, RouteHandler | undefined>)[incoming.method];
      if (!handler) return new Response('Not found', { status: 404 });
      const headers = new Headers(incoming.headers);
      if (!headers.has('x-flujo-workspace')) headers.set('x-flujo-workspace', OFFICE_WORKSPACE);
      if (!headers.has('host')) headers.set('host', url.host);
      const hasBody = incoming.method !== 'GET' && incoming.method !== 'HEAD' && incoming.body !== null;
      return handler(
        new NextRequest(url, {
          method: incoming.method,
          headers,
          signal: incoming.signal,
          ...(hasBody ? { body: incoming.body as ReadableStream, duplex: 'half' as const } : {}),
        }),
        { params: Promise.resolve(route.params) },
      );
    });
  });
}

function connectionRefused(origin: string): never {
  throw Object.assign(new TypeError('fetch failed'), {
    cause: Object.assign(new Error(`connect ECONNREFUSED ${origin}`), { code: 'ECONNREFUSED' }),
  });
}

function runOnHome<T>(work: () => T): T {
  const holder = globalThis as typeof globalThis & {
    __flujoFleetTestMachines?: { store: import('node:async_hooks').AsyncLocalStorage<string> };
  };
  const homeDir = process.env.FLUJO_DATA_DIR!;
  return holder.__flujoFleetTestMachines ? holder.__flujoFleetTestMachines.store.run(homeDir, work) : work();
}

function installTwoMachineFetch(): void {
  baseFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const resolved = rawUrl.startsWith('/') ? new URL(rawUrl, flujo.address) : new URL(rawUrl);
    const activeDir = currentDataDir();

    if (resolved.origin === HOME_ORIGIN) {
      return runOnHome(() => baseFetch(new URL(resolved.pathname + resolved.search, flujo.address).href, init));
    }
    if (resolved.origin === flujo.address && activeDir === office.dir) {
      return dispatchToOffice(requestOf(resolved.href, init));
    }
    if (resolved.origin === OFFICE_ORIGIN) {
      if (networkState.officeDown || networkState.officeAsleep) connectionRefused(OFFICE_ORIGIN);
      if (networkState.dropNextOfficeCalls > 0) {
        networkState.dropNextOfficeCalls -= 1;
        connectionRefused(OFFICE_ORIGIN);
      }
      if (networkState.officeBusyStatus && (resolved.pathname.endsWith('/rpc') || resolved.pathname.includes('turn'))) {
        return new Response(JSON.stringify({ error: 'Machine is busy', problem: { code: 'PEER_BUSY', message: 'Machine is busy' } }), {
          status: networkState.officeBusyStatus,
          headers: { 'content-type': 'application/json' },
        });
      }
      return dispatchToOffice(requestOf(resolved.href, init));
    }
    return baseFetch(input, init);
  }) as typeof fetch;
}

async function seedOfficeWorkspace(): Promise<void> {
  await office.run(async () => {
    const { ensureWorkspaceDirs, runWithWorkspace } = flujo.part<typeof import('@/utils/workspace')>('utils/workspace');
    await ensureWorkspaceDirs(OFFICE_WORKSPACE);
    await runWithWorkspace(OFFICE_WORKSPACE, async () => {
      const { saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
      const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
      const { migrateShippedMcpServers } = flujo.part<typeof import('@/backend/services/mcp/shippedServerMigration')>(
        'backend/services/mcp/shippedServerMigration',
      );
      await saveItem('models' as StorageKey, [
        {
          id: 'office-played',
          name: 'office-played',
          provider: 'openai',
          adapter: 'openai',
          ApiKey: 'played',
          baseUrl: `http://127.0.0.1:${officeProviderPort}/v1`,
        },
      ]);
      const mkNode = (id: string, type: string, properties: Record<string, unknown> = {}) => ({
        id,
        type,
        position: { x: 0, y: 0 },
        data: { label: id, type, properties },
      });
      await flowService.saveFlow({
        id: 'office-agent',
        name: 'Office Specialist',
        nodes: [
          mkNode('start', 'start'),
          mkNode('work', 'process', { boundModel: 'office-played', promptTemplate: 'You are the Office Specialist.', allowQuestion: true }),
        ],
        edges: [{ id: 'start-work', source: 'start', target: 'work', data: { edgeType: 'standard' } }],
      } as unknown as Flow);
      await migrateShippedMcpServers();
    });
  });
}

async function stopAllFleetRuntimes(): Promise<void> {
  const stopRuntime = () =>
    flujo.part<typeof import('@/backend/services/fleet/runtime')>('backend/services/fleet/runtime').stopFleetRuntime();
  if (office) {
    await office.run(async () => {
      stopRuntime();
    });
  }
  stopRuntime();
}

async function officeFetch(pathname: string, init?: RequestInit): Promise<Response> {
  return dispatchToOffice(
    requestOf(`${flujo.address}${pathname}`, {
      ...init,
      headers: { ...OWNER_ACTION_HEADERS, ...(init?.headers as Record<string, string> | undefined) },
    }),
  );
}

async function homeOwnerFetch(pathname: string, init?: RequestInit): Promise<Response> {
  return fetch(pathname, {
    ...init,
    headers: { ...OWNER_ACTION_HEADERS, ...(init?.headers as Record<string, string> | undefined) },
  });
}

async function linkHomeToOffice(localName = 'Office Box'): Promise<string> {
  const inviteRes = await officeFetch('/api/fleet/invites', {
    method: 'POST',
    body: JSON.stringify({ address: OFFICE_ORIGIN, scopes: ['read', 'chat', 'models', 'tools', 'manage', 'operate', 'logins', 'impersonate'] }),
  });
  expect(inviteRes.status).toBe(201);
  const { inviteLink } = (await inviteRes.json()) as { inviteLink: string };
  const previewRes = await homeOwnerFetch('/api/fleet/links/preview', {
    method: 'POST',
    body: JSON.stringify({ invite: inviteLink }),
  });
  expect(previewRes.status).toBe(200);
  process.env.FLUJO_FLEET_PUBLIC_URL = HOME_ORIGIN;
  let linkRes: Response;
  try {
    linkRes = await homeOwnerFetch('/api/fleet/links', {
      method: 'POST',
      body: JSON.stringify({
        invite: inviteLink,
        name: localName,
        scopesGranted: ['read', 'chat', 'models', 'tools', 'manage', 'operate', 'logins', 'impersonate'],
      }),
    });
  } finally {
    delete process.env.FLUJO_FLEET_PUBLIC_URL;
  }
  expect(linkRes.status).toBe(201);
  const linked = (await linkRes.json()) as { link: { machineId: string } };
  return linked.link.machineId;
}

async function answerOfficeAi(needle: string, said: Parameters<PlayedAi['goOn']>[1] = 'Done.'): Promise<void> {
  try {
    await wait(() => officeAi.isThinkingAbout(needle), `Office AI prompt "${needle}"`);
  } catch (error) {
    const recent = officeAi.told.slice(-3).map(s => s.slice(-220)).join(' || ');
    throw new Error(`${error instanceof Error ? error.message : String(error)} [officeOpen=${officeAi.thinkersAbout('')}, recent=${recent}]`);
  }
  await officeAi.goOn(needle, said);
}

const wait = (reached: () => boolean | Promise<boolean>, waitingFor: string, timeoutMs?: number) =>
  waitUntil(reached, { waitingFor, timeoutMs });

async function untilFound<T>(find: () => T | null | undefined | false, waitingFor: string, timeoutMs?: number): Promise<T> {
  let latest: T | null | undefined | false;
  await waitUntil(() => {
    latest = find();
    return Boolean(latest);
  }, { waitingFor, timeoutMs });
  return latest as T;
}

async function clickButton(element: HTMLElement): Promise<void> {
  await act(async () => {
    fireEvent.pointerDown(element);
    fireEvent.mouseDown(element);
    element.focus();
    fireEvent.click(element);
  });
}

async function typeInField(field: HTMLElement, value: string): Promise<void> {
  await act(async () => {
    field.focus();
    fireEvent.change(field, { target: { value } });
  });
}

function talkText(): string {
  const talk = document.querySelector<HTMLElement>('[data-talk]');
  return talk?.textContent ?? '';
}

async function ensureSecondAi(id = 'played-two', name = 'Played Two'): Promise<void> {
  const models = (await (await fetch('/api/model')).json()) as Model[];
  if (models.some(m => m.id === id)) return;
  const played = models.find(m => m.id === 'played')!;
  const res = await fetch('/api/model', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id,
      name,
      provider: 'openai',
      adapter: 'openai',
      ApiKey: 'played',
      baseUrl: played.baseUrl,
    } satisfies Model),
  });
  expect(res.status).toBe(201);
}

async function connectEchoApp(name: string, echoText: string): Promise<void> {
  const saved = await flujo.withApps(apps =>
    apps.updateServerConfig(
      name,
      {
        name,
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

function encodedTool(server: string, tool: string): string {
  const names = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
    'backend/execution/flow/handlers/toolNamespace',
  );
  return names.encodeToolName(server, tool);
}

async function uploadBytes(name: string, body: Buffer | string, type: string): Promise<FileReference> {
  const id = randomUUID();
  const bytes = typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
  const up = await fetch(`/api/uploads/${id}?offset=0&size=${bytes.byteLength}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: new Uint8Array(bytes),
  });
  expect(up.status).toBe(200);
  const res = await fetch(`/api/chat/attachments/${id}?${new URLSearchParams({ name, type })}`, {
    method: 'PUT',
  });
  expect(res.status).toBe(200);
  return (await res.json()) as FileReference;
}

const saidIn = async (chatId: string) =>
  (await flujo.api().openChat(chatId, {})).messages.flatMap(({ agentMessage, content }) =>
    agentMessage ? [`${agentMessage.senderName}: ${String(content)}`] : [],
  );

async function answerAi(needle: string, said: Parameters<RealChatServer['ai']['goOn']>[1] = 'Done.'): Promise<void> {
  try {
    await wait(async () => {
      if (needle !== 'If nothing is durable enough to retain' && flujo.ai.isThinkingAbout('If nothing is durable enough to retain')) {
        await flujo.ai.goOn('If nothing is durable enough to retain', 'Done.');
      }
      return flujo.ai.isThinkingAbout(needle);
    }, `AI prompt "${needle}"`);
  } catch (error) {
    const recent = flujo.ai.told.slice(-3).map(s => s.slice(-220)).join(' || ');
    throw new Error(`${error instanceof Error ? error.message : String(error)} [open=${flujo.ai.thinkersAbout('')}, recent=${recent}]`);
  }
  await flujo.ai.goOn(needle, said);
}

async function roomEnds(chatId: string): Promise<void> {
  let diag = '';
  try {
    await wait(
      async () => {
        const snap = await flujo.api().openChat(chatId, {});
        const meeting = snap.setup?.answerer.kind === 'meeting' ? await flujo.api().meeting(chatId).catch(() => undefined) : undefined;
        diag = JSON.stringify({
          run: snap.run,
          outbox: snap.outbox,
          kind: snap.setup?.answerer.kind,
          meetingStatus: meeting?.status,
          meetingError: meeting?.error,
          round: meeting?.roundNumber,
        });
        if (snap.run !== undefined || snap.outbox.some(entry => entry.state === 'waiting')) return false;
        if (snap.setup?.answerer.kind !== 'meeting') return snap.messages.length > 0;
        return meeting !== undefined && meeting.status !== 'draft' && meeting.status !== 'running';
      },
      `${chatId} to finish running`,
    );
  } catch (err) {
    throw new Error(`${String(err)} [diag=${diag}]`);
  }
}

async function restAtMost(label = 'flujo.rest'): Promise<void> {
  const { deliveries } = (globalThis as { __flujoChatDelivery?: { deliveries: Map<string, unknown> } }).__flujoChatDelivery!;
  const { getConversationPublicationDiagnostics } = flujo.part<typeof import('@/backend/execution/flow/conversationPublication')>(
    'backend/execution/flow/conversationPublication',
  );
  const { getFlowRunAdmissionDiagnostics } = flujo.part<typeof import('@/backend/execution/flow/runAdmission')>(
    'backend/execution/flow/runAdmission',
  );
  const beingNamed = () => (globalThis as { __flujoChatsBeingNamed?: Map<string, unknown> }).__flujoChatsBeingNamed;
  try {
    await wait(
      () =>
        deliveries.size === 0 &&
        !beingNamed()?.size &&
        getFlowRunAdmissionDiagnostics().activeRuns === 0 &&
        getConversationPublicationDiagnostics().owners === 0,
      label,
    );
  } catch (err) {
    throw new Error(
      `${String(err)} [deliveries=${deliveries.size}, named=${beingNamed()?.size ?? 0}, runs=${JSON.stringify(getFlowRunAdmissionDiagnostics())}, pub=${JSON.stringify(getConversationPublicationDiagnostics())}]`,
    );
  }
}

async function personasAtRest(label = 'personasAtRest'): Promise<void> {
  flujo.ai.thinks = false;
  flujo.ai.finishAll();
  await restAtMost(`${label}:rest1`);
  await flujo
    .part<typeof import('@/backend/services/enduringAgents/behaviorMaintenance')>(
      'backend/services/enduringAgents/behaviorMaintenance',
    )
    .reconcileBehaviorMaintenanceRuns();
  flujo.ai.finishAll();
  const dispatcher = () =>
    flujo.part<typeof import('@/backend/services/enduringAgents/personaDispatcher')>(
      'backend/services/enduringAgents/personaDispatcher',
    );
  try {
    await wait(
      async () => {
        flujo.ai.finishAll();
        return (await dispatcher().listPersonaFlowDispatches()).every(
          ({ state }) => state !== 'queued' && state !== 'running',
        );
      },
      `${label}:dispatches`,
    );
  } catch (err) {
    const dispatches = await dispatcher().listPersonaFlowDispatches();
    throw new Error(`${String(err)} [dispatches=${JSON.stringify(dispatches)}]`);
  }
  await flujo
    .part<typeof import('@/backend/services/enduringAgents/behaviorMaintenance')>(
      'backend/services/enduringAgents/behaviorMaintenance',
    )
    .reconcileBehaviorMaintenanceRuns();
  flujo.ai.finishAll();
  await restAtMost(`${label}:rest2`);
}

async function createMemoryAgent(
  name: string,
  memory: string,
  options: { coreFlowRef?: string; appRefs?: string[] } = {},
) {
  const { rolesService } = require('@/frontend/services/roles') as typeof import('@/frontend/services/roles');
  const { personasService } = require('@/frontend/services/personas') as typeof import('@/frontend/services/personas');
  const role = await rolesService.create({
    name: `${name} Role ${nextId('r')}`,
    prompt: `You are ${name}.`,
  });
  const { persona } = await personasService.create({
    name,
    mission: `Help as ${name}`,
    roleVersionId: role.currentVersionId,
    ...(options.coreFlowRef ? { coreFlowRef: options.coreFlowRef } : {}),
    interruptionPolicy: 'queue',
    appRefs: options.appRefs ?? [],
    behaviorFlowRefs: [],
    idempotencyKey: randomUUID(),
    initialMemories: [{ content: memory }],
  });
  return persona;
}

async function bootUltrateam(): Promise<void> {
  await flujo
    .part<typeof import('@/backend/services/ultrateam')>('backend/services/ultrateam')
    .sweepUltrateamRuntime();
}

async function killInMemoryTeamsForRestart(): Promise<void> {
  const map = (
    globalThis as {
      __flujoUltrateams?: Map<
        string,
        {
          busy: Map<string, unknown>;
          loops: Map<string, AbortController>;
          team: { close: () => Promise<void> };
        }
      >;
    }
  ).__flujoUltrateams;
  if (!map) return;
  for (const live of map.values()) {
    for (const [name, ctrl] of live.loops) {
      if (!live.busy.has(name)) ctrl.abort();
    }
    await live.team.close().catch(() => undefined);
  }
  map.clear();
}

async function restartFlujo(): Promise<void> {
  cleanup();
  await killInMemoryTeamsForRestart();
  await stopAllFleetRuntimes();
  globalThis.fetch = baseFetch;
  await flujo.restart(async () => {
    if (office) await removeLocks(office.dir);
  });
  process.env.__NEXT_PRIVATE_ORIGIN = flujo.address;
  if (office) await seedOfficeWorkspace();
  installTwoMachineFetch();
  await bootUltrateam();
}

const openedChatInUrl = () => new URLSearchParams(window.location.search).get('conversation');

interface MountedChatPage {
  store: ChatStore;
  device: StandInDevice;
  unmount: () => void;
  reload: (atChatId?: string | null) => Promise<MountedChatPage>;
  restartAndReload: (atChatId?: string | null) => Promise<MountedChatPage>;
}

async function mountChatPage(options: { chatId?: string | null; device?: StandInDevice } = {}): Promise<MountedChatPage> {
  const device = options.device ?? new StandInDevice();
  if (options.chatId !== undefined) {
    window.history.replaceState(null, '', options.chatId ? `/chat?conversation=${encodeURIComponent(options.chatId)}` : '/chat');
  }
  const { ThemeProvider } = require('@mui/material/styles') as typeof import('@mui/material/styles');
  const { createAppTheme } = require('@/frontend/utils/muiTheme') as typeof import('@/frontend/utils/muiTheme');
  const { createChatPageApi } = require('@/frontend/chat/api') as typeof import('@/frontend/chat/api');
  const { createChatStore } = require('@/frontend/chat/store') as typeof import('@/frontend/chat/store');
  const { ChatStoreProvider } = require('@/frontend/chat/store/react') as typeof import('@/frontend/chat/store/react');
  const { SetupServicesContext, createSetupServices } = require('@/frontend/chat/setup/services') as typeof import('@/frontend/chat/setup/services');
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
            h(
              SetupServicesContext.Provider,
              { value: { ...createSetupServices(), subscriptions: async () => [] } },
              h(ChatStoreProvider, { create: () => store, children: h(FrameWithChats, null, h(ChatPage)) }),
            ),
          ),
        ),
      ),
    );
  });

  const close = () => rendered.unmount();
  return {
    store,
    device,
    unmount: close,
    async reload(atChatId) {
      const target = atChatId === undefined ? openedChatInUrl() : atChatId;
      close();
      return mountChatPage({ chatId: target, device });
    },
    async restartAndReload(atChatId) {
      const target = atChatId === undefined ? openedChatInUrl() : atChatId;
      close();
      await restartFlujo();
      return mountChatPage({ chatId: target, device });
    },
  };
}

interface MountedTeamView {
  unmount: () => void;
  restartAndReload: () => Promise<MountedTeamView>;
}

async function mountTeamView(teamId: string): Promise<MountedTeamView> {
  const { ThemeProvider } = require('@mui/material/styles') as typeof import('@mui/material/styles');
  const { createAppTheme } = require('@/frontend/utils/muiTheme') as typeof import('@/frontend/utils/muiTheme');
  const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
  const { UltrateamTeamView } = require('@/frontend/components/Ultrateam/UltrateamTeamView') as typeof import('@/frontend/components/Ultrateam/UltrateamTeamView');
  let rendered!: ReturnType<typeof render>;
  await act(async () => {
    rendered = render(
      h(I18nProvider, null, h(ThemeProvider, { theme: createAppTheme('light') }, h(UltrateamTeamView, { teamId }))),
    );
  });
  const close = () => rendered.unmount();
  return {
    unmount: close,
    async restartAndReload() {
      close();
      await restartFlujo();
      return mountTeamView(teamId);
    },
  };
}

async function mountMachinesPage(urlPath = '/machines'): Promise<{ unmount: () => void }> {
  window.history.replaceState(null, '', urlPath);
  const { ThemeProvider } = require('@mui/material/styles') as typeof import('@mui/material/styles');
  const { createAppTheme } = require('@/frontend/utils/muiTheme') as typeof import('@/frontend/utils/muiTheme');
  const { createChatPageApi } = require('@/frontend/chat/api') as typeof import('@/frontend/chat/api');
  const { createChatStore } = require('@/frontend/chat/store') as typeof import('@/frontend/chat/store');
  const { ChatStoreProvider } = require('@/frontend/chat/store/react') as typeof import('@/frontend/chat/store/react');
  const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
  const StorageContext = (require('@/frontend/contexts/StorageContext') as typeof import('@/frontend/contexts/StorageContext')).default;
  const MachinesPage = (require('@/frontend/components/Fleet/page/MachinesPage') as typeof import('@/frontend/components/Fleet/page/MachinesPage')).default;
  const device = new StandInDevice();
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
            h(ChatStoreProvider, { create: () => createChatStore(createChatPageApi(), device.storage()), children: h(MachinesPage) }),
          ),
        ),
      ),
    );
  });
  return { unmount: () => rendered.unmount() };
}

beforeAll(async () => {
  process.env.FLUJO_FLEET_SEAL_SECRET = SEAL_SECRET;
  letTheBrowserMeasure();
  URL.createObjectURL = jest.fn(() => 'blob:flujo-test');
  URL.revokeObjectURL = jest.fn();
  Object.assign(globalThis, { XMLHttpRequest: FetchXmlHttpRequest });
  Object.assign(window, { XMLHttpRequest: FetchXmlHttpRequest });
  officeAi = new PlayedAi();
  officeProviderServer = createServer((req, res) => void officeAi.hear(req, res).catch(() => res.destroy()));
  await new Promise<void>(resolve => officeProviderServer.listen(0, '127.0.0.1', resolve));
  officeProviderPort = (officeProviderServer.address() as AddressInfo).port;
  flujo = await RealChatServer.start();
  process.env.__NEXT_PRIVATE_ORIGIN = flujo.address;
  office = await makeMachine('office');
  await seedOfficeWorkspace();
  installTwoMachineFetch();
  await ensureSecondAi();
  await connectEchoApp('echoapp', 'echo-ok-42');
  await bootUltrateam();
});

afterAll(async () => {
  cleanup();
  globalThis.fetch = baseFetch;
  await killInMemoryTeamsForRestart();
  await stopAllFleetRuntimes();
  await flujo?.close();
  officeProviderServer?.closeAllConnections();
  await new Promise<void>(resolve => officeProviderServer ? officeProviderServer.close(() => resolve()) : resolve());
  await removeMachines();
});

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, '', '/chat');
  restoreMedia = stubMatchMedia(query => query.includes('min-width: 1000px'));
});

afterEach(async () => {
  cleanup();
  restoreMedia?.();
  restoreMedia = undefined;
  networkState.officeDown = false;
  networkState.officeAsleep = false;
  networkState.dropNextOfficeCalls = 0;
  networkState.officeBusyStatus = 0;
  flujo.ai.thinks = false;
  flujo.ai.refusesWith = undefined;
  flujo.ai.finishAll();
  officeAi.thinks = false;
  officeAi.refusesWith = undefined;
  officeAi.finishAll();
  const ultrateam = flujo.part<typeof import('@/backend/services/ultrateam')>('backend/services/ultrateam');
  for (const team of await ultrateam.listUltrateams().catch(() => [])) {
    if (!ultrateam.hasUltrateamEnded(team)) await ultrateam.stopUltrateam(team.teamId).catch(() => null);
  }
  const meetingStore = flujo.part<typeof import('@/backend/services/meetings/store')>('backend/services/meetings/store');
  const { meetingEngine } = flujo.part<typeof import('@/backend/execution/meeting')>('backend/execution/meeting');
  for (const m of await meetingStore.listMeetings().catch(() => [])) {
    if (m.status === 'running') await meetingEngine.cancel(m.id).catch(() => null);
  }
  flujo.ai.finishAll();
  officeAi.finishAll();
  await personasAtRest();
});

const rows: Row[] = [
  {
    what: 'restarts while an agent with memory in a meeting asks the person a question and then a tool approval on the page, and cleans up when stopped',
    state: 'persona seat with memory and app waits for question and tool approval across two FLUJO restarts after the other seat already spoke',
    run: async () => {
      const { flowService } = require('@/frontend/services/flow') as typeof import('@/frontend/services/flow');
      const mkNode = (id: string, type: string, properties: Record<string, unknown> = {}) => ({
        id,
        type,
        position: { x: 0, y: 0 },
        data: { label: id, type, properties },
      });
      const askingFlow = {
        id: nextId('persona-core-flow'),
        name: 'Persona Meeting Core',
        nodes: [
          mkNode('start', 'start'),
          mkNode('echo-mcp', 'mcp', { boundServer: 'echoapp', enabledTools: ['echo'] }),
          mkNode('work', 'process', { boundModel: 'played', promptTemplate: 'You are Maya in a meeting.', allowQuestion: true }),
        ],
        edges: [
          { id: 'start-work', source: 'start', target: 'work', data: { edgeType: 'standard' } },
          { id: 'mcp-work', source: 'echo-mcp', target: 'work', data: { edgeType: 'mcp' } },
        ],
      } as never;
      expect((await flowService.addFlow(askingFlow)).success).toBe(true);

      const maya = await createMemoryAgent('Maya', 'Cloud budget cap is 50k.', {
        coreFlowRef: (askingFlow as { id: string }).id,
        appRefs: ['echoapp'],
      });
      const echoTool = encodedTool('echoapp', 'echo');
      const meetingChat = nextId('persona-ask-meeting');
      const plan: MeetingPlan = {
        participants: [
          { id: 'ben', name: 'Ben', modelId: 'played-two' },
          { id: 'maya', name: 'Maya', personaId: maya.id },
        ],
        policy: { maxRounds: 1 },
      };
      const setup: ChatSetup = {
        answerer: { kind: 'meeting', id: 'meeting', name: '' },
        apps: [],
        level: 'ask',
        meeting: plan,
      };

      flujo.ai.thinks = true;
      await flujo.api().sendMessage(meetingChat, {
        clientId: 'pam-1',
        text: 'Choose our region and verify the echo check.',
        when: 'now',
        setup,
      });

      // Ben finishes his turn first so Maya (the agent with memory) is the ONLY remaining speaker in the round!
      await answerAi('You are Ben', 'Ben votes for a single region.');
      await wait(async () => (await saidIn(meetingChat)).includes('Ben: Ben votes for a single region.'), 'Ben answer in meeting');

      // Maya calls question
      await answerAi('Cloud budget cap is 50k.', [
        {
          name: 'question',
          args: {
            questions: [{ prompt: 'Which cloud region fits the 50k budget?', options: ['eu-west', 'us-east'] }],
          },
        },
      ]);

      await wait(
        async () => (await flujo.api().needsYou()).matters.some(m => m.chat === meetingChat && m.kind === 'question'),
        'Maya question matter to appear under meetingChat',
      );
      const qBefore = (await flujo.api().needsYou()).matters.find(m => m.chat === meetingChat && m.kind === 'question')!;
      await wait(async () => {
        const raw = await fs.readFile(flujo.inDb('conversations', `${qBefore.helper}.json`), 'utf8').catch(() => '{}');
        return ((JSON.parse(raw) as { pendingInputs?: unknown[] }).pendingInputs?.length ?? 0) > 0;
      }, 'Maya pending question persisted on disk');

      // Restart FLUJO while Maya is parked waiting for the person's answer!
      let view = await mountChatPage({ chatId: meetingChat });
      try {
        view = await view.restartAndReload(meetingChat);
        flujo.ai.thinks = true;

        // The meeting must NOT have been killed with ROUND_CUT_OFF; Ben's message and Maya's question card must stand on the page!
        await untilFound(() => talkText().includes('Ben votes for a single region.'), 'Ben message on page after restart');
        await untilFound(() => screen.queryByText('Which cloud region fits the 50k budget?'), 'Maya QuestionCard on page after restart');

        const optionRadio = await untilFound(() => screen.queryByRole('radio', { name: /eu-west/i }), 'eu-west radio option on page');
        await clickButton(optionRadio);
        const sendAnswerBtn = await untilFound(() => screen.queryByRole('button', { name: /^Send$/i }), 'Send button on QuestionCard');
        await clickButton(sendAnswerBtn);

        // Maya resumes with the person's answer ("eu-west") and now calls echoapp (which requires approval under level: 'ask')
        await answerAi('eu-west', [{ name: echoTool, args: {} }]);
        await wait(
          async () => (await flujo.api().needsYou()).matters.some(m => m.chat === meetingChat && m.kind === 'approval'),
          'Maya tool approval matter to appear under meetingChat',
        );
        const aBefore = (await flujo.api().needsYou()).matters.find(m => m.chat === meetingChat && m.kind === 'approval')!;
        await wait(async () => {
          const raw = await fs.readFile(flujo.inDb('conversations', `${aBefore.helper}.json`), 'utf8').catch(() => '{}');
          return ((JSON.parse(raw) as { pendingInputs?: unknown[] }).pendingInputs?.length ?? 0) > 0;
        }, 'Maya pending tool approval persisted on disk');

        // Restart FLUJO a second time while Maya waits for tool approval!
        view = await view.restartAndReload(meetingChat);
        flujo.ai.thinks = true;

        const allowBtn = await untilFound(() => screen.queryByRole('button', { name: 'Allow' }), 'Allow button on Maya ApprovalCard after second restart');
        await clickButton(allowBtn);

        await answerAi('echo-ok-42', 'Maya picked eu-west under the 50k cap after echo-ok-42.');
        flujo.ai.thinks = false;
        flujo.ai.finishAll();
        await roomEnds(meetingChat);
        await personasAtRest();

        await untilFound(() => talkText().includes('Maya picked eu-west under the 50k cap after echo-ok-42.'), 'Maya final answer on page');
        expect((await flujo.api().meeting(meetingChat)).status).toBe('completed');

        // Second step: start a new round where Maya asks another question, restart FLUJO, then click Stop on the meeting page;
        // stopping must drop Maya's parked question so Needs You has no orphan matter left behind!
        flujo.ai.thinks = true;
        const oneMoreBtn = await untilFound(() => screen.queryByRole('button', { name: 'One more round' }), 'One more round button');
        await clickButton(oneMoreBtn);
        await answerAi('You are Ben', 'Ben has nothing further.');
        await answerAi('Cloud budget cap is 50k.', [
          {
            name: 'question',
            args: {
              questions: [{ prompt: 'Should we reserve instances now?', options: ['Yes', 'Later'] }],
            },
          },
        ]);
        await wait(
          async () => (await flujo.api().needsYou()).matters.some(m => m.chat === meetingChat && m.kind === 'question'),
          'round 2 Maya question in needsYou',
        );
        view = await view.restartAndReload(meetingChat);
        flujo.ai.thinks = false;
        await view.store.stopChat(meetingChat);
        await roomEnds(meetingChat);
        await personasAtRest();

        await wait(
          async () => !(await flujo.api().needsYou()).matters.some(m => m.chat === meetingChat && m.kind === 'question'),
          'stopped meeting clears Maya question from needsYou',
        );

        const liveStopChat = nextId('persona-live-stop-meeting');
        flujo.ai.thinks = true;
        await flujo.api().sendMessage(liveStopChat, {
          clientId: 'pam-live-1',
          text: 'Check live stop while asking a question.',
          when: 'now',
          setup,
        });
        await answerAi('You are Ben', 'Ben finished before live stop.');
        await answerAi('Cloud budget cap is 50k.', [
          {
            name: 'question',
            args: {
              questions: [{ prompt: 'Keep warm standby during live stop?', options: ['Yes', 'No'] }],
            },
          },
        ]);
        await wait(
          async () => (await flujo.api().needsYou()).matters.some(m => m.chat === liveStopChat && m.kind === 'question'),
          'live-stop meeting Maya question in needsYou',
        );
        const liveMatter = (await flujo.api().needsYou()).matters.find(m => m.chat === liveStopChat && m.kind === 'question')!;
        await wait(async () => {
          const raw = await fs.readFile(flujo.inDb('conversations', `${liveMatter.helper}.json`), 'utf8').catch(() => '{}');
          return ((JSON.parse(raw) as { pendingInputs?: unknown[] }).pendingInputs?.length ?? 0) > 0;
        }, 'live-stop Maya pending question persisted on disk');
        flujo.ai.thinks = false;
        await view.store.stopChat(liveStopChat);
        await roomEnds(liveStopChat);
        await personasAtRest();
        view = await view.restartAndReload(liveStopChat);
        expect((await flujo.api().needsYou()).matters.some(m => m.chat === liveStopChat)).toBe(false);

        const mayaSeatChat = aBefore.helper!;
        flujo.ai.thinks = true;
        await flujo.api().sendMessage(mayaSeatChat, {
          clientId: 'pam-after-1',
          text: 'Run one final echo in your own chat now that the meeting is over.',
          when: 'after',
        });
        await answerAi('Run one final echo in your own chat', [{ name: echoTool, args: {} }]);
        await wait(
          async () => (await flujo.api().needsYou()).matters.some(m => (m.chat === mayaSeatChat || m.helper === mayaSeatChat) && m.kind === 'approval'),
          'Maya own-chat approval after ended meeting',
        );
        view = await view.restartAndReload(mayaSeatChat);
        flujo.ai.thinks = true;
        const ownAllowBtn = await untilFound(() => screen.queryByRole('button', { name: 'Allow' }), 'Allow button in Maya own chat after ended meeting');
        await clickButton(ownAllowBtn);
        await answerAi('echo-ok-42', 'Maya own chat resumed cleanly after the meeting ended.');
        await personasAtRest();
        await untilFound(() => talkText().includes('Maya own chat resumed cleanly after the meeting ended.'), 'Maya own-chat answer after ended meeting');
      } finally {
        view.unmount();
      }
    },
  },
  {
    what: 'asks for a second opinion in a chat with an agent with memory when the other AI fails once, reads the opinion on the page across reload and restart, and goes on chatting',
    state: 'chat with Persona and attached file shows failed opinion Ask again button, then shows the second opinion text on the page immediately, across reload and after restart before Maya hears it once',
    run: async () => {
      const { personasService } = require('@/frontend/services/personas') as typeof import('@/frontend/services/personas');
      const maya = await createMemoryAgent('Maya', 'Staging freeze starts Thursday.');
      const mayaChat = nextId('maya-opinion-page');
      await personasService.startConversation({
        id: mayaChat,
        title: 'Thursday ship check',
        flowId: null,
        personaTargetId: maya.id,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });

      const specFile = await uploadBytes('rollout.txt', 'Rollout step 1: migrate schema.', 'text/plain');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(mayaChat, {
        clientId: 'mop-1',
        text: 'Can we roll out Thursday noon?',
        files: [specFile],
        when: 'after',
        setup: {
          answerer: { kind: 'memory', id: maya.id, name: maya.name },
          apps: [],
          level: 'never',
        },
      });
      await answerAi('Rollout step 1: migrate schema.', 'Thursday noon looks tight because staging freeze starts Thursday.');
      await personasAtRest();
      await roomEnds(mayaChat);

      let view = await mountChatPage({ chatId: mayaChat });
      try {
        await untilFound(() => talkText().includes('Thursday noon looks tight'), 'Maya answer on page');

        flujo.ai.thinks = true;
        await view.store.askAnotherAi(mayaChat, 'mop-1', {
          answerers: [{ kind: 'ai', id: 'played-two', name: 'Played Two' }],
          question: 'What could break during schema migration?',
        });
        await answerAi('What could break during schema migration?', { refusal: 'Invalid model request', status: 400 });
        flujo.ai.thinks = false;

        await wait(
          () => view.store.getState().work.get(mayaChat)?.opinions?.[0]?.state === 'failed',
          'second opinion state to reach failed in store',
        );
        const failedCardBtn = await untilFound(
          () => [...document.querySelectorAll('button')].find(b => (b.textContent ?? '').includes('Played Two') && b.hasAttribute('aria-expanded')),
          'failed SecondOpinions LineCard button for Played Two',
        );
        if (failedCardBtn.getAttribute('aria-expanded') === 'false') {
          await clickButton(failedCardBtn);
        }
        const askAgainBtn = await untilFound(() => screen.queryByRole('button', { name: 'Ask again' }), 'Ask again button on failed second opinion card');

        flujo.ai.thinks = true;
        await clickButton(askAgainBtn);
        await answerAi('What could break during schema migration?', 'Lock contention on large tables can stall reads.');
        flujo.ai.thinks = false;

        await untilFound(
          () => screen.queryByRole('button', { name: /Played Two/i }) && screen.queryByRole('button', { name: 'Open as meeting' }),
          'Open as meeting button once second opinion answers',
        );

        await untilFound(
          () => talkText().includes('Lock contention on large tables can stall reads.'),
          'Second opinion answer text visible on the Persona chat page',
        );

        view = await view.reload(mayaChat);
        await untilFound(
          () => talkText().includes('Lock contention on large tables can stall reads.'),
          'Second opinion answer text still visible on the Persona chat page after reload',
        );

        view = await view.restartAndReload(mayaChat);
        await untilFound(
          () => talkText().includes('Lock contention on large tables can stall reads.'),
          'Second opinion answer text still visible on the Persona chat page after FLUJO restart',
        );

        flujo.ai.thinks = true;
        const box = await untilFound(() => screen.queryByRole<HTMLTextAreaElement>('textbox', { name: 'Message' }), 'Message input');
        await typeInField(box, 'How do we avoid that lock contention?');
        await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }); });

        await answerAi('Lock contention on large tables can stall reads.', 'Use expand-and-contract migrations with concurrent indexes.');
        await personasAtRest();
        await untilFound(
          () => talkText().includes('Use expand-and-contract migrations with concurrent indexes.'),
          'Maya follow-up answer on page',
        );

        const snap = await flujo.api().openChat(mayaChat, { limit: 100 });
        const opinions = snap.messages.filter(m => String(m.content).includes('Lock contention on large tables can stall reads.'));
        expect(opinions).toHaveLength(1);
      } finally {
        view.unmount();
      }
    },
  },
  {
    what: 'going back, undoing, and correcting or asking to answer again in a chat while an AI team works holds the replaced or reverted team',
    state: 'chat whose turn already finished while its AI team keeps working holds the team on Go back and on Edit / Answer again, and resumes it on Undo of Go back',
    run: async () => {
      const ultrateam = () => flujo.part<typeof import('@/backend/services/ultrateam')>('backend/services/ultrateam');
      const teamChat = nextId('team-goback-fork');
      const chatSetup: ChatSetup = {
        answerer: { kind: 'agent', id: 'agent', name: 'Agent' },
        apps: [],
        level: 'never',
      };

      flujo.ai.thinks = false;
      await flujo.api().sendMessage(teamChat, {
        clientId: 'tgf-1',
        text: 'First outline the release plan.',
        when: 'now',
        setup: chatSetup,
      });
      await roomEnds(teamChat);
      await restAtMost();

      const view = await mountChatPage({ chatId: teamChat });
      try {
        await untilFound(() => talkText().includes('First outline the release plan.'), 'Turn 1 on page');

        flujo.ai.thinks = true;
        await flujo.api().sendMessage(teamChat, {
          clientId: 'tgf-2',
          text: '/ultrateam Build the release checklist',
          when: 'now',
          setup: chatSetup,
        });
        await answerAi('Build the release checklist', [
          {
            name: 'team_start',
            args: {
              goal: 'Build the release checklist',
              members: [
                { name: 'planner', role: 'lead' },
                { name: 'builder', role: 'builder' },
                { name: 'reviewer', role: 'reviewer' },
              ],
            },
          },
        ]);
        await answerAi('The team is at work.', 'Team 1 is on the checklist.');
        await wait(
          async () => (await flujo.api().openChat(teamChat, {})).run === undefined,
          'Turn 2 chat turn to complete while Team 1 continues running',
        );

        const teams1 = await ultrateam().listChatUltrateams(teamChat);
        expect(teams1).toHaveLength(1);
        const team1Id = teams1[0]!.teamId;
        expect((await ultrateam().loadUltrateam(team1Id))?.status).toBe('working');

        await flujo.api().sendMessage(teamChat, { clientId: 'tgf-weather', text: 'How is the weather at the harbour?', when: 'now', setup: chatSetup });
        await answerAi('How is the weather at the harbour?', 'Sunny.');
        await wait(async () => (await flujo.api().openChat(teamChat, {})).run === undefined, 'a question beside Team 1 to be answered');
        const { previewId } = await flujo.api().previewGoBack(teamChat, 'tgf-weather');
        await flujo.api().goBack(teamChat, 'tgf-weather', previewId, 'chat-only', crypto.randomUUID());
        expect((await flujo.api().openChat(teamChat, {})).messages.some(({ id }) => id === 'tgf-weather')).toBe(false);
        expect((await ultrateam().loadUltrateam(team1Id))?.status).toBe('working');

        // Go back to Turn 2 while Team 1 is actively working: Team 1 must be held (paused), not left burning turns!
        const preview = await flujo.api().previewGoBack(teamChat, 'tgf-2');
        await view.store.goBack(teamChat, preview, 'chat-only', { text: '/ultrateam Build the release checklist' });

        await wait(
          async () => (await ultrateam().loadUltrateam(team1Id))?.status === 'paused',
          'Go back to hold running Team 1',
        );

        const undoBtn = await untilFound(() => screen.queryByRole('button', { name: 'Undo' }), 'Undo button on ChatPage after Go back');
        await clickButton(undoBtn);
        await wait(
          async () => (await ultrateam().loadUltrateam(team1Id))?.status === 'working',
          'Undo of Go back to resume Team 1',
        );

        // Go back again for good -> Team 1 stays paused
        const previewAgain = await flujo.api().previewGoBack(teamChat, 'tgf-2');
        await view.store.goBack(teamChat, previewAgain, 'chat-only');
        await wait(
          async () => (await ultrateam().loadUltrateam(team1Id))?.status === 'paused',
          'second Go back to hold Team 1 again',
        );

        // Now send a new Turn 2 starting Team 2, then correct Turn 2 ("Edit" / "Answer again" -> sendCorrected)
        await flujo.api().sendMessage(teamChat, {
          clientId: 'tgf-3',
          text: '/ultrateam Build the migration suite',
          when: 'now',
          setup: chatSetup,
        });
        await answerAi('Build the migration suite', [
          {
            name: 'team_start',
            args: {
              goal: 'Build the migration suite',
              members: [
                { name: 'planner', role: 'lead' },
                { name: 'builder', role: 'builder' },
                { name: 'reviewer', role: 'reviewer' },
              ],
            },
          },
        ]);
        await answerAi('The team is at work.', 'Team 2 is on the migration suite.');
        await wait(
          async () => (await flujo.api().openChat(teamChat, {})).run === undefined,
          'Turn 3 chat turn to complete while Team 2 continues running',
        );

        const teams2 = (await ultrateam().listChatUltrateams(teamChat)).filter(t => t.teamId !== team1Id);
        expect(teams2).toHaveLength(1);
        const team2Id = teams2[0]!.teamId;
        expect((await ultrateam().loadUltrateam(team2Id))?.status).toBe('working');

        flujo.ai.thinks = true;
        const newVersionChat = await view.store.sendCorrected(teamChat, 'tgf-3', {
          text: '/ultrateam Build smoke checks instead',
        });
        await answerAi('Build smoke checks instead', [
          {
            name: 'team_start',
            args: {
              goal: 'Build smoke checks instead',
              members: [
                { name: 'planner', role: 'lead' },
                { name: 'builder', role: 'builder' },
                { name: 'reviewer', role: 'reviewer' },
              ],
            },
          },
        ]);
        await answerAi('The team is at work.', 'Team 3 is on the smoke checks.');
        await wait(
          async () => (await flujo.api().openChat(newVersionChat, {})).run === undefined,
          'newVersionChat turn to complete while Team 3 runs',
        );
        expect((await ultrateam().loadUltrateam(team2Id))?.status).toBe('paused');

        const teams3 = await ultrateam().listChatUltrateams(newVersionChat);
        expect(teams3).toHaveLength(1);
        const team3Id = teams3[0]!.teamId;
        expect((await ultrateam().loadUltrateam(team3Id))?.status).toBe('working');

        const latestUserMsg = (await flujo.api().openChat(newVersionChat, {})).messages.findLast(m => m.role === 'user')!;
        flujo.ai.thinks = false;
        flujo.ai.finishAll();
        const answeredAgainChat = await view.store.sendCorrected(
          newVersionChat,
          latestUserMsg.id,
          { text: '/ultrateam Build smoke checks instead' },
          { again: true },
        );
        await roomEnds(answeredAgainChat);
        expect((await ultrateam().loadUltrateam(team3Id))?.status).toBe('paused');
      } finally {
        view.unmount();
      }
    },
  },
  {
    what: 'pauses an AI team on its page, changes tasks, messages the team, replaces and writes directly to an unstarted builder across a restart, reads a large hand-in, and takes over its chat',
    state: 'paused UltrateamTeamView allows task edits, chat team_message, replacing a builder and opening its unstarted member chat on ChatPage across restart before finishing',
    run: async () => {
      const { actOnTeam, readTeam } = require('@/frontend/components/Ultrateam/api') as typeof import('@/frontend/components/Ultrateam/api');
      const projectFolder = path.resolve(flujo.inDb('..', nextId('health-folder')));
      await fs.mkdir(projectFolder, { recursive: true });
      await flujo.part<typeof import('@/backend/services/projects/projectStore')>('backend/services/projects/projectStore').addProject(projectFolder, false);
      const teamChat = nextId('team-paused-member-page');
      const chatSetup: ChatSetup = {
        answerer: { kind: 'agent', id: 'agent', name: 'Agent' },
        apps: [],
        level: 'never',
        folder: { name: path.basename(projectFolder), path: projectFolder },
      };

      flujo.ai.thinks = true;
      await flujo.api().sendMessage(teamChat, {
        clientId: 'tpmp-1',
        text: '/ultrateam Build HTTP health endpoint',
        when: 'now',
        setup: chatSetup,
      });
      await answerAi('Build HTTP health endpoint', [
        {
          name: 'team_start',
          args: {
            goal: 'Build HTTP health endpoint',
            members: [
              { name: 'planner', role: 'lead' },
              { name: 'builder', role: 'builder' },
              { name: 'reviewer', role: 'reviewer' },
            ],
          },
        },
      ]);
      await answerAi('The team is at work.', 'Started the health endpoint team.');
      await wait(async () => (await flujo.api().openChat(teamChat, {})).run === undefined, 'initial team chat turn to end');

      const ultrateam = () => flujo.part<typeof import('@/backend/services/ultrateam')>('backend/services/ultrateam');
      const teamId = (await ultrateam().listChatUltrateams(teamChat))[0]!.teamId;

      await answerAi('You lead this team.', [
        { name: 'factory_workflow', args: { action: 'claim', taskId: 'goal' } },
        {
          name: 'factory_assign',
          args: {
            taskId: 'part-1',
            assignee: 'builder',
            parentTask: 'goal',
            problem: 'Build /health on port 8080',
            acceptance: '/health returns 200 OK',
            verificationPolicy: { mode: 'review-only', reason: 'Reviewer checks it.' },
          },
        },
      ]);
      await answerAi('part-1', 'Assigned part-1 to builder.');

      // Mount UltrateamTeamView and click Pause while the team is working!
      let teamView: { unmount: () => void } = await mountTeamView(teamId);
      try {
        const pauseBtn = await untilFound(() => screen.queryByRole('button', { name: 'Pause' }), 'Pause button on UltrateamTeamView');
        await clickButton(pauseBtn);
        await untilFound(() => screen.queryByRole('button', { name: 'Go on' }), 'Go on button once team is paused');

        // 1. Change part-1's task text while the team is paused!
        await actOnTeam(teamId, {
          action: 'change-task',
          taskId: 'part-1',
          text: 'Build /health on port 8090 with JSON',
        });
        await untilFound(
          () => (document.querySelector('[data-task="part-1"]')?.textContent ?? '').includes('Build /health on port 8090 with JSON'),
          'Updated task title on paused UltrateamTeamView',
        );

        // 2. Write in the team's chat while paused so the chat agent calls team_message!
        await flujo.api().sendMessage(teamChat, {
          clientId: 'tpmp-2',
          text: 'Tell planner to include build version in JSON.',
          when: 'now',
          setup: chatSetup,
        });
        const toldBefore = flujo.ai.told.length;
        await answerAi('Tell planner to include build version in JSON.', [
          {
            name: 'team_message',
            args: {
              teamId,
              recipient: 'planner',
              text: 'Include build version in JSON.',
            },
          },
        ]);
        await wait(
          () => flujo.ai.told.length > toldBefore && flujo.ai.isThinkingAbout('Tell planner to include build version in JSON.'),
          'team_message result turn',
        );
        expect([...flujo.ai.told].at(-1)).not.toContain('Error:');
        await flujo.ai.goOn('Tell planner to include build version in JSON.', 'Told planner while paused.');
        await wait(async () => (await flujo.api().openChat(teamChat, {})).run === undefined, 'chat team_message turn to end');

        // 3. Expand Members and builder on UltrateamTeamView and click Replace while paused -> fresh unstarted childConversationId!
        const membersFoldBtn = await untilFound(() => screen.queryByRole('button', { name: /Members/i }), 'Members fold button on UltrateamTeamView');
        await clickButton(membersFoldBtn);
        const builderItem = await untilFound(() => document.querySelector<HTMLElement>('[data-member="builder"]'), 'builder member item');
        const builderFoldBtn = within(builderItem).getByRole('button');
        await clickButton(builderFoldBtn);
        const replaceBtn = await untilFound(() => within(builderItem).queryByRole('button', { name: 'Replace' }), 'Replace button for builder');
        await clickButton(replaceBtn);
        await wait(async () => ((await readTeam(teamId)).team.members.find(m => m.name === 'builder')?.formerOccupants?.length ?? 0) === 1, 'builder replaced');
        const expectedBuilderConvId = (await readTeam(teamId)).team.members.find(m => m.name === 'builder')!.childConversationId;

        const openChatLink = await untilFound(() => {
          const el = within(builderItem).queryByRole('link', { name: 'Open chat' }) ?? within(builderItem).queryByRole('button', { name: 'Open chat' });
          return el && (el.getAttribute('href') ?? '').includes(expectedBuilderConvId) ? el : undefined;
        }, 'Open chat link for replaced unstarted builder');
        const href = openChatLink.getAttribute('href') ?? '';
        const builderConvId = new URL(href, 'http://localhost').searchParams.get('conversation')!;
        expect(builderConvId).toBe(expectedBuilderConvId);

        // 4. Unmount UltrateamTeamView and open the unstarted builder's chat directly on ChatPage — must NOT 404, must inherit the team chat's folder, and must let the person write directly to builder!
        const initialSnap = await flujo.api().openChat(builderConvId, {});
        expect(initialSnap.setup?.folder?.path).toBe(projectFolder);
        teamView.unmount();
        let memberChatView = await mountChatPage({ chatId: builderConvId });
        try {
          const msgBox = await untilFound(() => screen.queryByRole<HTMLTextAreaElement>('textbox', { name: 'Message' }), 'Message input in builder chat');
          await typeInField(msgBox, 'Remember to return uptimeSeconds in /health.');
          await act(async () => { fireEvent.keyDown(msgBox, { key: 'Enter' }); });
          await answerAi('Remember to return uptimeSeconds in /health.', 'Got it, I will include uptimeSeconds in /health.');
          await wait(async () => (await flujo.api().openChat(builderConvId, {})).run === undefined, 'direct turn with builder to finish');
        } finally {
          memberChatView.unmount();
        }

        // 5. Restart FLUJO, remount UltrateamTeamView, click Go on, and verify builder continues that conversation AND sees the updated task!
        await restartFlujo();
        flujo.ai.thinks = true;
        teamView = await mountTeamView(teamId);
        const goOnBtn = await untilFound(() => screen.queryByRole('button', { name: 'Go on' }), 'Go on button after restart');
        await clickButton(goOnBtn);

        const bigPayload = `${'H'.repeat(64_000)}\nHEALTH_8090_UPTIME_OK`;
        await answerAi('You lead this team.', [{ name: 'factory_inbox', args: {} }]);
        await answerAi('Include build version in JSON.', 'Noted build version.');

        await answerAi('uptimeSeconds', [
          { name: 'factory_inbox', args: {} },
          { name: 'factory_workflow', args: { action: 'claim', taskId: 'part-1' } },
        ]);
        await answerAi('Build /health on port 8090 with JSON', [
          {
            name: 'factory_submit_workspace',
            args: {
              taskId: 'part-1',
              submissionId: 'sub-health-1',
              summary: 'Built /health on 8090 with uptimeSeconds',
              files: [{ path: 'health-report.txt', content: bigPayload }],
            },
          },
        ]);
        await answerAi('sub-health-1', 'Submitted /health.');

        await answerAi('You are reviewer', [
          { name: 'factory_review', args: { candidateId: 'sub-health-1', accepted: true, rationale: '8090 and uptimeSeconds verified.' } },
        ]);
        await answerAi('accepted', 'Reviewed part-1.');

        await answerAi('integrate', [
          { name: 'factory_workflow', args: { action: 'claim', taskId: 'goal' } },
          {
            name: 'factory_submit_workspace',
            args: {
              taskId: 'goal',
              submissionId: 'sub-health-goal',
              summary: 'Health endpoint delivered with version and uptime.',
              files: [{ path: 'health-report.txt', content: bigPayload }],
            },
          },
        ]);
        await answerAi('sub-health-goal', 'Submitted goal.');

        await answerAi('review goal', [
          { name: 'factory_review', args: { candidateId: 'sub-health-goal', accepted: true, rationale: 'Complete.' } },
        ]);
        await answerAi('Complete.', 'Accepted goal.');

        flujo.ai.thinks = false;
        flujo.ai.finishAll();
        await wait(async () => (await ultrateam().loadUltrateam(teamId))?.status === 'finished', 'team to finish');
        await untilFound(() => screen.queryByText('Finished'), 'UltrateamTeamView to show Finished');

        // 6. Open part-1 on UltrateamTeamView to verify the >64 KB HandIn loads and offers Download!
        const part1Item = await untilFound(() => document.querySelector<HTMLElement>('[data-task="part-1"]'), 'part-1 task on board');
        await clickButton(within(part1Item).getAllByRole('button')[0]!);
        await untilFound(() => within(part1Item).queryByText('health-report.txt'), 'health-report.txt hand-in fold on UltrateamTeamView');
        await untilFound(() => within(part1Item).queryByRole('button', { name: 'Download' }), 'Download button for >60KB hand-in file on UltrateamTeamView');

        // 7. Take over builder's conversation on ChatPage after the team finished!
        teamView.unmount();
        memberChatView = await mountChatPage({ chatId: builderConvId });
        try {
          await untilFound(() => talkText().includes('uptimeSeconds'), 'builder conversation history preserved on ChatPage');
          flujo.ai.thinks = true;
          const followBox = await untilFound(() => screen.queryByRole<HTMLTextAreaElement>('textbox', { name: 'Message' }), 'Message input to take over builder chat');
          await typeInField(followBox, 'Now add a /ready probe beside /health.');
          await act(async () => { fireEvent.keyDown(followBox, { key: 'Enter' }); });
          await answerAi('Now add a /ready probe beside /health.', 'Added /ready beside /health on 8090.');
          flujo.ai.thinks = false;
          flujo.ai.finishAll();
          await untilFound(() => talkText().includes('Added /ready beside /health on 8090.'), 'takeover answer in builder chat');
        } finally {
          memberChatView.unmount();
        }
      } finally {
        teamView.unmount();
      }
    },
  },
  {
    what: 'renames a linked machine on MachinesPage and runs a hybrid AI team whose remote builder survives a busy machine, submits over the Fleet link, and is moved back to Home when the remote machine sleeps',
    state: 'MachinesPage renames paired peer in jsdom, remote builder on peer calls Home board tools over reverse Fleet link, 503 busy does not burn failures, and sleeping peer builder is moved to Home on UltrateamTeamView across restart',
    run: async () => {
      const { actOnTeam, readTeam } = require('@/frontend/components/Ultrateam/api') as typeof import('@/frontend/components/Ultrateam/api');
      const officeId = await linkHomeToOffice('Office Render');
      // Start Fleet runtime on Home so Office can call back to Home's board tools over the reverse inbox!
      flujo.part<typeof import('@/backend/services/fleet/runtime')>('backend/services/fleet/runtime').startFleetRuntime();

      // 1. Mount MachinesPage in jsdom, open Office Render, and rename it to "Render Node" via the page UI!
      const machinesView = await mountMachinesPage(`/machines?machine=${encodeURIComponent(officeId)}`);
      try {
        await untilFound(() => (document.body.textContent ?? '').includes('Office Render'), 'Office Render visible on MachinesPage');
        const officeEntry = await untilFound(
          () => [...document.querySelectorAll<HTMLElement>('button, a, [role="button"]')].find(el => (el.textContent ?? '').includes('Office Render')),
          'Office Render clickable entry on MachinesPage',
        );
        await clickButton(officeEntry);

        const detailsSection = await untilFound(
          () => document.querySelector<HTMLElement>(`[data-machine="${officeId}"]`),
          'MachineDetails section for Office Render on MachinesPage',
        );
        const moreBtn = await untilFound(
          () => detailsSection.querySelector<HTMLElement>('button[aria-haspopup="menu"]'),
          'More options button in MachineDetails',
        );
        await clickButton(moreBtn);
        const renameMenuItem = await untilFound(
          () => screen.queryByRole('menuitem', { name: /Rename/i }),
          'Rename menu item in MachineDetails MoreMenu',
        );
        await clickButton(renameMenuItem);

        const nameInput = await untilFound(
          () => within(detailsSection).queryByRole<HTMLInputElement>('textbox'),
          'NameField textbox in MachineDetails',
        );
        await typeInField(nameInput, 'Render Node');
        const saveNameBtn = await untilFound(
          () => within(detailsSection).queryByRole('button', { name: /^Save$/i }) ?? detailsSection.querySelector<HTMLElement>('button[type="submit"]'),
          'Save button in NameField',
        );
        await clickButton(saveNameBtn);
        await untilFound(() => !within(detailsSection).queryByRole('textbox') && (detailsSection.textContent ?? '').includes('Render Node'), 'Render Node renamed on MachinesPage');
      } finally {
        machinesView.unmount();
      }

      // 2. Start a hybrid AI team on Home where builder runs on Render Node (officeId)!
      flujo.ai.thinks = true;
      officeAi.thinks = true;
      const startRes = await fetch('/api/ultrateam', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          goal: 'Render distributed shader pack and validate checksums',
          members: [
            { name: 'planner', role: 'lead' },
            { name: 'builder', role: 'builder', machineId: officeId, model: 'office-played' },
            { name: 'reviewer', role: 'reviewer' },
          ],
        }),
      });
      expect(startRes.status).toBe(201);
      const { teamId } = (await startRes.json()) as { teamId: string };

      // Simulate Render Node briefly busy (503) when planner assigns part-remote-1: failures must stay 0!
      networkState.officeBusyStatus = 503;
      await answerAi('You lead this team.', [
        { name: 'factory_workflow', args: { action: 'claim', taskId: 'goal' } },
        {
          name: 'factory_assign',
          args: {
            taskId: 'part-remote-1',
            assignee: 'builder',
            parentTask: 'goal',
            problem: 'Compile shader pack on remote GPU',
            acceptance: 'Shader pack compiled.',
            verificationPolicy: { mode: 'review-only', reason: 'Reviewer checks it.' },
          },
        },
        {
          name: 'factory_assign',
          args: {
            taskId: 'part-remote-2',
            assignee: 'builder',
            parentTask: 'goal',
            problem: 'Generate checksum manifest',
            acceptance: 'Manifest written.',
            verificationPolicy: { mode: 'review-only', reason: 'Reviewer checks it.' },
          },
        },
      ]);
      await answerAi('part-remote-2', 'Assigned both shader tasks to remote builder.');

      // Wait until Home recorded the transient unreachable/busy notice on builder WITHOUT counting an agent failure!
      await wait(async () => {
        const m = (await readTeam(teamId)).team.members.find(c => c.name === 'builder');
        return Boolean(m?.lastError);
      }, 'remote builder records busy/unreachable notice');
      expect((await readTeam(teamId)).team.members.find(c => c.name === 'builder')?.failures ?? 0).toBe(0);

      // Clear 503 busy and wake/check Render Node's resources -> remote builder wakes at once on Render Node (officeAi) without waiting out the 30s retry delay!
      networkState.officeBusyStatus = 0;
      const wakeRes = await homeOwnerFetch(`/api/fleet/machines/${officeId}/resources`);
      expect(wakeRes.status).toBe(200);

      await answerOfficeAi('claim part-remote-1', [
        { name: 'factory_workflow', args: { action: 'claim', taskId: 'part-remote-1' } },
        {
          name: 'factory_submit_workspace',
          args: {
            taskId: 'part-remote-1',
            submissionId: 'sub-remote-1',
            summary: 'Compiled shaders on Render Node',
            files: [{ path: 'shaders.bin.txt', content: 'SHADER_REMOTE_OK' }],
          },
        },
      ]);
      await answerOfficeAi('sub-remote-1', 'Submitted part-remote-1 from Render Node.');

      // Put Render Node to sleep BEFORE reviewer finishes so builder hits unreachable sleep on part-remote-2!
      networkState.officeAsleep = true;

      await answerAi('You are reviewer', [
        { name: 'factory_review', args: { candidateId: 'sub-remote-1', accepted: true, rationale: 'Remote shader binary valid.' } },
      ]);
      await answerAi('accepted', 'Accepted part-remote-1.');

      // Wait until builder is parked in its unreachable backoff sleep, then move builder back to Home (set-member machineId: null),
      // which must wake builder immediately onto Home without waiting out the remote backoff!
      await wait(async () => {
        const m = (await readTeam(teamId)).team.members.find(c => c.name === 'builder');
        return Boolean(m?.lastError);
      }, 'remote builder hits asleep outage on part-remote-2');
      await actOnTeam(teamId, {
        action: 'set-member',
        name: 'builder',
        machineId: null,
        model: 'played',
      });
      await wait(() => flujo.ai.isThinkingAbout('claim part-remote-2'), 'set-member to Home immediately wakes builder from unreachable sleep');

      // Pause, restart FLUJO, remount UltrateamTeamView, click Go on, and finish locally!
      await actOnTeam(teamId, { action: 'pause' });
      let teamView = await mountTeamView(teamId);
      try {
        teamView = await teamView.restartAndReload();
        flujo.ai.thinks = true;
        const goOnBtn = await untilFound(() => screen.queryByRole('button', { name: 'Go on' }), 'Go on button on hybrid team after restart');
        await clickButton(goOnBtn);

        await answerAi('claim part-remote-2', [
          { name: 'factory_workflow', args: { action: 'claim', taskId: 'part-remote-2' } },
          {
            name: 'factory_submit_workspace',
            args: {
              taskId: 'part-remote-2',
              submissionId: 'sub-local-2',
              summary: 'Generated manifest locally on Home after Render Node slept',
              files: [{ path: 'manifest.txt', content: 'MANIFEST_HOME_OK' }],
            },
          },
        ]);
        await answerAi('sub-local-2', 'Submitted part-remote-2 locally.');

        await answerAi('review part-remote-2', [
          { name: 'factory_review', args: { candidateId: 'sub-local-2', accepted: true, rationale: 'Manifest matches.' } },
        ]);
        await answerAi('accepted', 'Accepted part-remote-2.');

        await answerAi('integrate', [
          { name: 'factory_workflow', args: { action: 'claim', taskId: 'goal' } },
          {
            name: 'factory_submit_workspace',
            args: {
              taskId: 'goal',
              submissionId: 'sub-hybrid-goal',
              summary: 'Hybrid shader pack and manifest complete.',
              files: [
                { path: 'shaders.bin.txt', content: 'SHADER_REMOTE_OK' },
                { path: 'manifest.txt', content: 'MANIFEST_HOME_OK' },
              ],
            },
          },
        ]);
        await answerAi('sub-hybrid-goal', 'Submitted hybrid goal.');

        await answerAi('review goal', [
          { name: 'factory_review', args: { candidateId: 'sub-hybrid-goal', accepted: true, rationale: 'Hybrid job done.' } },
        ]);
        await answerAi('Hybrid job done.', 'Accepted hybrid goal.');

        flujo.ai.thinks = false;
        flujo.ai.finishAll();
        await untilFound(() => screen.queryByText('Finished'), 'Hybrid UltrateamTeamView shows Finished');
      } finally {
        teamView.unmount();
      }
    },
  },
  {
    what: 'runs a five-seat meeting with local AI, saved agent, memory agent, linked machine and outside A2A agent across two windows, mid-stream file upload, line drop, renamed or missing seats, details panel votes and notes, restart, and duplicate-to-chat',
    state: 'two windows follow the same 5-seat room while a slow stream gets a mid-round file, linked machine survives a brief line break, then seats are renamed or lose their AI/peer before round 2, votes/notes and copyChat',
    run: async () => {
      const { flowService } = require('@/frontend/services/flow') as typeof import('@/frontend/services/flow');
      const { createChatPageApi } = require('@/frontend/chat/api') as typeof import('@/frontend/chat/api');
      const { createChatStore } = require('@/frontend/chat/store') as typeof import('@/frontend/chat/store');

      // 1. Create a temporary AI model for Ben (so we can delete Ben's AI between rounds!), a saved agent Ada, a memory agent Maya, a linked machine Office, and an outside HTTP A2A agent Auditor.
      await ensureSecondAi('ben-ephemeral-ai', 'Ben Ephemeral AI');
      const mkNode = (id: string, type: string, properties: Record<string, unknown> = {}) => ({
        id,
        type,
        position: { x: 0, y: 0 },
        data: { label: id, type, properties },
      });
      const adaFlow = {
        id: nextId('ada-flow'),
        name: 'Ada Architect',
        nodes: [
          mkNode('start', 'start'),
          mkNode('work', 'process', { boundModel: 'played', promptTemplate: 'You are Ada Architect.' }),
        ],
        edges: [{ id: 'start-work', source: 'start', target: 'work', data: { edgeType: 'standard' } }],
      } as unknown as Flow;
      expect((await flowService.addFlow(adaFlow)).success).toBe(true);

      const maya = await createMemoryAgent('Maya', 'DR failover RPO is 5 minutes.');
      const officeId = await linkHomeToOffice('Office Box');
      const useRes = await homeOwnerFetch(`/api/fleet/machines/${officeId}/use`, {
        method: 'POST',
        body: JSON.stringify({ kind: 'agent', id: 'office-agent' }),
      });
      if (useRes.status !== 201) throw new Error(`use status=${useRes.status} body=${await useRes.text()}`);
      const { localId: officeSeatModelId } = (await useRes.json()) as { localId: string };

      const auditor = await startA2AAgent('Auditor', (turn) => ({
        answer: turn.text.includes('18:00 UTC')
          ? 'Auditor approves the 18:00 UTC hotfix window.'
          : 'Auditor reviewed round 1 compliance.',
      }));
      await flujo.part<typeof import('@/backend/services/a2a/peers')>('backend/services/a2a/peers').registerA2APeer({
        id: nextId('a2a-auditor'),
        url: auditor.url,
        name: 'Auditor',
      });
      const peers = await flujo.part<typeof import('@/backend/services/a2a/peers')>('backend/services/a2a/peers').listA2APeers();
      const auditorPeerId = peers.find(p => p.url === auditor.url)!.id;

      const roomChat = nextId('five-seat-room');
      const plan: MeetingPlan = {
        participants: [
          { id: 'ben', name: 'Ben', modelId: 'ben-ephemeral-ai' },
          { id: 'ada', name: 'Ada', flowId: adaFlow.id },
          { id: 'maya', name: 'Maya', personaId: maya.id },
          { id: 'office', name: 'Office Specialist', modelId: officeSeatModelId },
          { id: 'auditor', name: 'Auditor', a2a: { peerId: auditorPeerId } },
        ],
        policy: { maxRounds: 1, errorStrategy: 'collect-all' },
      };

      let win1 = await mountChatPage({ chatId: null });
      const win2 = createChatStore(createChatPageApi(), new StandInDevice().storage());
      const closeWin2 = win2.start();
      try {
        flujo.ai.thinks = true;
        officeAi.thinks = true;
        networkState.dropNextOfficeCalls = 1;

        await flujo.api().sendMessage(roomChat, {
          clientId: 'fsr-1',
          text: 'Plan the regional failover cutover.',
          when: 'now',
          setup: {
            answerer: { kind: 'meeting', id: 'meeting', name: '' },
            apps: [],
            level: 'never',
            meeting: plan,
          },
        });

        win1 = await win1.reload(roomChat);
        win2.openChat(roomChat);

        // Slow stream on Ada while Window 2 sends a message WITH an attached file ('when: now') into the active meeting!
        await wait(() => flujo.ai.isThinkingAbout('You are Ada Architect.'), 'Ada to start thinking in round 1');
        await flujo.ai.begin('You are Ada Architect.', 'Ada proposes active-passive ');

        const hotfixFile = await uploadBytes('cutover-window.txt', 'Hotfix deadline is 18:00 UTC.', 'text/plain');
        await flujo.api().sendMessage(roomChat, {
          clientId: 'fsr-win2-file',
          text: 'Read the attached cutover deadline for the next round.',
          files: [hotfixFile],
          when: 'now',
        });

        await wait(async () => {
          if (flujo.ai.isThinkingAbout('You are Ada Architect.')) {
            await flujo.ai.goOn('You are Ada Architect.', 'Ada proposes active-passive replication.');
          }
          if (flujo.ai.isThinkingAbout('You are Ben')) {
            await flujo.ai.goOn('You are Ben', 'Ben checks DNS TTL.');
          }
          if (flujo.ai.isThinkingAbout('DR failover RPO is 5 minutes.')) {
            await flujo.ai.goOn('DR failover RPO is 5 minutes.', 'Maya confirms RPO is 5 minutes.');
          }
          if (flujo.ai.isThinkingAbout('If nothing is durable enough to retain')) {
            await flujo.ai.goOn('If nothing is durable enough to retain', 'Done.');
          }
          if (officeAi.isThinkingAbout('You are the Office Specialist.')) {
            await officeAi.goOn('You are the Office Specialist.', 'Office Specialist verified replica lag.');
          }
          const snap = await flujo.api().meeting(roomChat).catch(() => undefined);
          return snap !== undefined && snap.status !== 'running' && snap.status !== 'draft';
        }, 'all 5 seats to complete round 1 after mid-round file intervention and brief line break');

        flujo.ai.thinks = false;
        flujo.ai.finishAll();
        officeAi.thinks = false;
        officeAi.finishAll();
        await roomEnds(roomChat);
        await personasAtRest();

        // Both Window 1 (jsdom) and Window 2 (store) must have all 5 speeches + the mid-round intervention + "Open on Office Box"!
        await untilFound(
          () =>
            talkText().includes('Ada proposes active-passive replication.') &&
            talkText().includes('Ben checks DNS TTL.') &&
            talkText().includes('Maya confirms RPO is 5 minutes.') &&
            talkText().includes('Office Specialist verified replica lag.') &&
            talkText().includes('Auditor approves the 18:00 UTC hotfix window.') &&
            talkText().includes('Read the attached cutover deadline') &&
            talkText().includes('Open on Office Box'),
          'all 5 round-1 speeches, mid-round file message, and Open on Office Box on Window 1 page',
        );
        await wait(() => {
          const win2Text = (win2.getState().chats.get(roomChat)?.pages ?? [])
            .flatMap(p => p.messages.map(m => String(m.content)))
            .join('\n');
          return (
            win2Text.includes('Office Specialist verified replica lag.') &&
            win2Text.includes('Auditor approves the 18:00 UTC hotfix window.')
          );
        }, 'Window 2 live store also receives all speeches');
        expect(auditor.asked.length).toBeGreaterThanOrEqual(1);

        // Between rounds ("meanwhile"):
        // - Rename saved agent Ada -> Ada Lovelace
        // - Rename linked machine Office Box -> Studio Mac
        // - Delete Ben's AI model ('ben-ephemeral-ai') so Ben has no AI any more!
        // - Take outside A2A agent Auditor offline!
        await flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow').flowService.saveFlow({ ...adaFlow, name: 'Ada Lovelace' });
        const renameMachineRes = await homeOwnerFetch(`/api/fleet/links/${officeId}`, {
          method: 'PATCH',
          body: JSON.stringify({ name: 'Studio Mac' }),
        });
        expect(renameMachineRes.status).toBe(200);
        await flujo.part<typeof import('@/backend/services/model')>('backend/services/model').modelService.deleteModel('ben-ephemeral-ai');
        auditor.think = () => ({ answer: 'Auditor upstream unavailable', state: 'failed' });

        // Open Meeting Details panel on Window 1, put a motion to vote via Votes UI, and write a private note via Notes UI!
        const detailsBtn = await untilFound(
          () => screen.queryAllByRole('button', { name: /^Details$/i })[0] ?? [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Details'),
          'Details button on ChatPage',
        );
        await clickButton(detailsBtn);

        const writeNoteBtn = await untilFound(() => screen.queryByRole('button', { name: /Write a note/i }), 'Write a note button in Meeting Details');
        await clickButton(writeNoteBtn);
        const noteField = await untilFound(() => screen.queryByRole('textbox', { name: /^Note$/i }), 'Note field in Meeting Details');
        await typeInField(noteField, 'Private chair note: verify 18:00 UTC freeze.');
        const keepNoteBtn = await untilFound(() => screen.queryByRole('button', { name: /Keep it/i }), 'Keep it button');
        await clickButton(keepNoteBtn);
        await untilFound(() => (document.body.textContent ?? '').includes('Private chair note: verify 18:00 UTC freeze.'), 'saved private note in Meeting Details');

        // Put a finish motion to vote via Votes UI: "Let them vote" automatically starts Round 2 while Ben has no AI and Auditor is offline!
        flujo.ai.thinks = true;
        officeAi.thinks = true;
        const putToVoteBtn = await untilFound(() => screen.queryByRole('button', { name: /Put something to the vote/i }), 'Put to vote button in Meeting Details');
        await clickButton(putToVoteBtn);
        const letVoteBtn = await untilFound(() => screen.queryByRole('button', { name: /Let them vote/i }), 'Let them vote button');
        await clickButton(letVoteBtn);
        await wait(async () => (await flujo.api().meeting(roomChat)).motions.length === 1, 'motion recorded on meeting');

        await wait(async () => {
          if (flujo.ai.isThinkingAbout('You are Ada Architect.')) {
            await flujo.ai.goOn('You are Ada Architect.', 'Ada confirms 18:00 UTC cutover.');
          }
          if (flujo.ai.isThinkingAbout('DR failover RPO is 5 minutes.')) {
            await flujo.ai.goOn('DR failover RPO is 5 minutes.', 'Maya aligns RPO with 18:00 UTC.');
          }
          if (flujo.ai.isThinkingAbout('You are Ben')) {
            await flujo.ai.goOn('You are Ben', 'Ben answered via fallback AI.');
          }
          if (flujo.ai.isThinkingAbout('If nothing is durable enough to retain')) {
            await flujo.ai.goOn('If nothing is durable enough to retain', 'Done.');
          }
          if (officeAi.isThinkingAbout('You are the Office Specialist.')) {
            await officeAi.goOn('You are the Office Specialist.', 'Studio Mac ready for 18:00 UTC.');
          }
          const snap = await flujo.api().meeting(roomChat).catch(() => undefined);
          return snap !== undefined && snap.roundNumber >= 2 && snap.status !== 'running' && snap.status !== 'draft';
        }, 'round 2 to complete with failing A2A and deleted Ben AI');

        flujo.ai.thinks = false;
        flujo.ai.finishAll();
        officeAi.thinks = false;
        officeAi.finishAll();
        await roomEnds(roomChat);
        await personasAtRest();

        await untilFound(
          () =>
            talkText().includes('Ada confirms 18:00 UTC cutover.') &&
            talkText().includes('Maya aligns RPO with 18:00 UTC.') &&
            talkText().includes('Studio Mac ready for 18:00 UTC.'),
          'surviving seats round-2 speeches on Window 1 despite offline A2A and deleted Ben AI',
        );

        // Restart FLUJO and reload Window 1: transcript, note, and motion must remain intact!
        win1 = await win1.restartAndReload(roomChat);
        await untilFound(() => talkText().includes('Studio Mac ready for 18:00 UTC.'), 'round-2 speech preserved after restart');
        expect((await flujo.api().notesOfMeeting(roomChat)).map(n => n.content)).toContain('Private chair note: verify 18:00 UTC freeze.');
        expect((await flujo.api().meeting(roomChat)).motions).toHaveLength(1);

        // Continue with the meeting as an ordinary single-AI chat (copyChat / duplicate -> change setup to AI -> send follow-up)!
        const copiedChat = (await win1.store.copyChat(roomChat))!;
        expect(copiedChat).toBeTruthy();
        await win1.store.changeSetup(copiedChat, {
          answerer: { kind: 'ai', id: 'played', name: 'played' },
          apps: [],
          level: 'never',
        });
        flujo.ai.thinks = true;
        await flujo.api().sendMessage(copiedChat, {
          clientId: 'fsr-copy-1',
          text: 'Write the one-line executive summary of our meeting.',
          when: 'now',
        });
        await answerAi('Studio Mac ready for 18:00 UTC.', 'Executive summary: 18:00 UTC cutover with 5-minute RPO.');
        flujo.ai.thinks = false;
        flujo.ai.finishAll();
        await roomEnds(copiedChat);
      } finally {
        await auditor.goAway().catch(() => undefined);
        closeWin2();
        win1.unmount();
      }
    },
  },
  {
    what: 'opens, searches, continues after a year, and deletes then restores a year-old meeting among over a thousand chats across a FLUJO restart',
    state: '370-day-old meeting with notes and motions among 1,005 saved conversations heals on restart, opens on ChatPage, matches search, runs a new round, and survives delete + Undo restore',
    run: async () => {
      const yearAgo = Date.now() - 370 * 24 * 60 * 60 * 1_000;

      // 1. Create a real completed 2-seat meeting with a private note, then backdate it to 370 days ago AND seed 1,005 conversations!
      const yearRoom = nextId('year-old-meeting');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(yearRoom, {
        clientId: 'yom-1',
        text: 'Decide long-term archival format for v1 ledger.',
        when: 'now',
        setup: {
          answerer: { kind: 'meeting', id: 'meeting', name: '' },
          apps: [],
          level: 'never',
          meeting: {
            participants: [
              { id: 'archivist', name: 'Archivist', modelId: 'played' },
              { id: 'auditor-local', name: 'Verifier', modelId: 'played-two' },
            ],
            policy: { maxRounds: 1 },
          },
        },
      });
      await wait(async () => {
        if (flujo.ai.isThinkingAbout('You are Archivist')) {
          await flujo.ai.goOn('You are Archivist', 'Archivist chose Parquet snapshots for v1 ledger.');
        }
        if (flujo.ai.isThinkingAbout('You are Verifier')) {
          await flujo.ai.goOn('You are Verifier', 'Verifier signed off on Parquet checksums.');
        }
        const m = await flujo.api().meeting(yearRoom).catch(() => undefined);
        return m !== undefined && m.status === 'completed';
      }, 'initial meeting round to complete before backdating');
      flujo.ai.thinks = false;
      flujo.ai.finishAll();
      await roomEnds(yearRoom);

      await flujo.api().noteInMeeting(yearRoom, 'Year-old note: retain v1 Parquet key.');

      // Backdate meeting record (with updatedAt !== completedAt so lookAfterOldMeetings exercises putDateRight!) and conversation file
      const meetingPath = flujo.inDb('meetings', `${yearRoom}.json`);
      const meetingRaw = JSON.parse(await fs.readFile(meetingPath, 'utf8')) as Record<string, unknown>;
      meetingRaw.createdAt = yearAgo;
      meetingRaw.startedAt = yearAgo + 1_000;
      meetingRaw.completedAt = yearAgo + 2_000;
      meetingRaw.updatedAt = yearAgo + 9_000;
      await fs.writeFile(meetingPath, JSON.stringify(meetingRaw));

      const convDir = flujo.inDb('conversations');
      await fs.mkdir(convDir, { recursive: true });
      const bulkIds = Array.from({ length: 1_005 }, (_, i) => `bulk-history-chat-${String(i).padStart(4, '0')}`);
      for (let start = 0; start < bulkIds.length; start += 150) {
        const slice = bulkIds.slice(start, start + 150);
        await Promise.all(
          slice.map((id, idx) => {
            const ts = yearAgo + (start + idx) * 1_000;
            return fs.writeFile(
              path.join(convDir, `${id}.json`),
              JSON.stringify({
                conversationId: id,
                title: `Archived chat ${start + idx}`,
                flowId: 'agent',
                messages: [{ id: `m-${id}`, role: 'user', content: `Hello ${start + idx}`, timestamp: ts }],
                status: 'completed',
                createdAt: ts,
                updatedAt: ts,
              }),
            );
          }),
        );
      }

      // 2. Restart FLUJO with >1,005 chats on disk and mount ChatPage on the 370-day-old meeting!
      let view = await mountChatPage({ chatId: null });
      try {
        view = await view.restartAndReload(yearRoom);

        await untilFound(
          () =>
            talkText().includes('Archivist chose Parquet snapshots for v1 ledger.') &&
            talkText().includes('Verifier signed off on Parquet checksums.'),
          '370-day-old meeting speeches visible on ChatPage among >1,000 chats',
        );
        expect((await flujo.api().notesOfMeeting(yearRoom)).map(n => n.content)).toContain('Year-old note: retain v1 Parquet key.');

        // Search inside the year-old meeting chat!
        const foundInChat = await flujo.api().findInChat(yearRoom, 'Parquet');
        expect(foundInChat.hits.length).toBeGreaterThanOrEqual(2);

        // 3. Click "One more round" a year later and verify both participants read the year-old Round 1 speeches and speak Round 2!
        flujo.ai.thinks = true;
        const oneMoreBtn = await untilFound(() => screen.queryByRole('button', { name: 'One more round' }), 'One more round on year-old meeting');
        await clickButton(oneMoreBtn);

        await wait(async () => {
          if (flujo.ai.isThinkingAbout('Parquet') && flujo.ai.isThinkingAbout('You are Archivist')) {
            await flujo.ai.goOn('You are Archivist', 'Archivist adds annual key rotation.');
          }
          if (flujo.ai.isThinkingAbout('Parquet') && flujo.ai.isThinkingAbout('You are Verifier')) {
            await flujo.ai.goOn('You are Verifier', 'Verifier confirms annual rotation.');
          }
          const m = await flujo.api().meeting(yearRoom).catch(() => undefined);
          return m !== undefined && m.roundNumber >= 2 && m.status === 'completed';
        }, 'round 2 on year-old meeting to complete');
        flujo.ai.thinks = false;
        flujo.ai.finishAll();
        await roomEnds(yearRoom);

        await untilFound(
          () => talkText().includes('Archivist adds annual key rotation.') && talkText().includes('Verifier confirms annual rotation.'),
          'round 2 speeches on year-old meeting page',
        );

        // 4. Delete the meeting chat and restore it: speeches, meeting record and notes must return intact!
        await view.store.deleteChats([yearRoom]);
        await expect(flujo.api().openChat(yearRoom, {})).rejects.toMatchObject({ status: 410 });
        await view.store.restoreChats([yearRoom]);

        view = await view.reload(yearRoom);
        await untilFound(
          () =>
            talkText().includes('Archivist chose Parquet snapshots for v1 ledger.') &&
            talkText().includes('Archivist adds annual key rotation.'),
          'restored year-old + round-2 speeches on ChatPage after Undo delete',
        );
        expect((await flujo.api().notesOfMeeting(yearRoom)).map(n => n.content)).toContain('Year-old note: retain v1 Parquet key.');
      } finally {
        view.unmount();
      }
    },
  },
  {
    what: 'says what a normal chat says while a meeting goes on again after a restart',
    state: 'chat page opened during the post-restart hold before the interrupted round resumes',
    run: async () => {
      const holdRoom = nextId('restart-hold-room');
      const holdSetup: ChatSetup = {
        answerer: { kind: 'meeting', id: 'meeting', name: '' },
        apps: [],
        level: 'never',
        meeting: {
          participants: [
            { id: 'ada', name: 'Ada', flowId: 'agent' },
            { id: 'ben', name: 'Ben', flowId: 'agent' },
          ],
          policy: { maxRounds: 1, concurrencyLimit: 1 },
        },
      };

      flujo.ai.thinks = true;
      await flujo.api().sendMessage(holdRoom, {
        clientId: 'hold-open',
        text: 'Pick the release day.',
        when: 'now',
        setup: holdSetup,
      });
      await answerAi('You are Ada', 'Ada picks Tuesday.');
      await wait(async () => (await saidIn(holdRoom)).includes('Ada: Ada picks Tuesday.'), 'Ada speech recorded');
      await wait(() => flujo.ai.isThinkingAbout('You are Ben'), 'Ben turn started before restart');

      cleanup();
      await killInMemoryTeamsForRestart();
      await stopAllFleetRuntimes();
      globalThis.fetch = baseFetch;
      await flujo.restart(async () => {
        if (office) await removeLocks(office.dir);
        const meetingPath = flujo.inDb('meetings', `${holdRoom}.json`);
        const raw = JSON.parse(await fs.readFile(meetingPath, 'utf8')) as {
          personaReservationIntent?: Record<string, unknown>;
        };
        if (raw.personaReservationIntent) {
          delete raw.personaReservationIntent.owner;
          raw.personaReservationIntent.expiresAt = Date.now() + 25_000;
          await fs.writeFile(meetingPath, JSON.stringify(raw));
        }
      });
      process.env.__NEXT_PRIVATE_ORIGIN = flujo.address;
      if (office) await seedOfficeWorkspace();
      installTwoMachineFetch();
      await bootUltrateam();

      const view = await mountChatPage({ chatId: holdRoom });
      try {
        await untilFound(
          () => talkText().includes('Ada picks Tuesday.') && view.store.getState().work.get(holdRoom)?.meeting !== undefined,
          'Ada speech and meeting state loaded after restart',
        );
        await untilFound(
          () =>
            screen.queryByRole('region', { name: 'Who speaks now' }) ??
            screen.queryByRole('button', { name: 'Go on' }),
          'meeting end card rendered after restart',
        );
        expect(screen.queryByRole('button', { name: 'Go on' })).toBeNull();
        expect(
          within(screen.getByRole('region', { name: 'Who speaks now' })).queryByText(
            'FLUJO was closed while this chat worked. It goes on from here.',
          ),
        ).toBeTruthy();
        expect(flujo.ai.isThinkingAbout('You are Ben')).toBe(false);

        const store = flujo.part<typeof import('@/backend/services/meetings/store')>('backend/services/meetings/store');
        const { meetingEngine } = flujo.part<typeof import('@/backend/execution/meeting')>('backend/execution/meeting');
        const held = (await store.getMeeting(holdRoom))!;
        await store.saveMeeting({
          ...held,
          personaReservationIntent: { ...held.personaReservationIntent!, expiresAt: Date.now() - 1 },
        });
        await meetingEngine.healMeetings();

        await untilFound(
          () => {
            const region = screen.queryByRole('region', { name: 'Who speaks now' });
            return (
              flujo.ai.isThinkingAbout('You are Ben') &&
              Boolean(region?.textContent?.includes('Ben')) &&
              !region?.textContent?.includes('FLUJO was closed while this chat worked. It goes on from here.')
            );
          },
          'Ben resumes speaking once the hold ends',
        );

        await answerAi('You are Ben', 'Ben confirms Tuesday.');
        flujo.ai.thinks = false;
        flujo.ai.finishAll();
        await roomEnds(holdRoom);

        await untilFound(
          () =>
            talkText().includes('Ben confirms Tuesday.') &&
            Boolean(screen.queryByRole('button', { name: 'One more round' })),
          'completed round on ChatPage after post-restart resumption',
        );
      } finally {
        view.unmount();
      }
    },
  },
];

jest.setTimeout(240_000);

describe('everyday work in meetings, second opinions, AI teams and linked machines (second round)', () => {
  it.each(rows)('$what ($state)', async ({ run }) => {
    await run();
  });
});
