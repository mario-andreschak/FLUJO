/** @jest-environment node */
/**
 * Everyday combinations on linked machines (Fleet):
 * linking two real FLUJO machines, naming them, using the other machine's AI,
 * saved agent and app in real chats, copying and keeping items in step,
 * running remote teams, taking changed files back in Git and non-Git folders,
 * line breaks, sleeping/busy/older peers, unlinking while work is going on,
 * and restarting FLUJO on either side. Only the AI is played.
 */
jest.mock('@/utils/paths', () => ({
  ...jest.requireActual('@/utils/paths'),
  getDataDir: () => jest.requireActual('./fleetMachines').currentDataDir(),
}));
jest.mock('@/backend/services/fleet/patientFetch', () => ({
  ...jest.requireActual('@/backend/services/fleet/patientFetch'),
  patientFetch: (...args: Parameters<typeof fetch>) => globalThis.fetch(...args),
}));

import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { OWNER_ACTION_HEADERS } from '@/frontend/utils/ownerAction';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { Flow } from '@/shared/types/flow';
import type { StorageKey } from '@/shared/types/storage';
import { PlayedAi, RealChatServer } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';
import { currentDataDir, makeMachine, removeMachines, requestOf, SEAL_SECRET, type TestMachine } from './fleetMachines';

jest.setTimeout(60_000);

interface Row {
  what: string;
  state: string;
  run: () => Promise<void>;
}

const HOME_ORIGIN = 'https://home.fleet.test';
const OFFICE_ORIGIN = 'https://office.fleet.test';
const NAT_ORIGIN = 'https://nat.fleet.test';
const OFFICE_WORKSPACE = 'office-workspace';
const NAT_WORKSPACE = 'nat-workspace';

let home: RealChatServer;
let office: TestMachine;
let natPeer: TestMachine;
let officeAi: PlayedAi;
let officeProviderServer: import('node:http').Server;
let officeProviderPort = 0;
let baseFetch: typeof fetch;
let seq = 0;
const nextId = (prefix: string) => `${prefix}-${(seq += 1)}`;

const networkState = {
  officeDown: false,
  officeAsleep: false,
  officeBusyStatus: 0 as 0 | 429 | 503,
  natDown: false,
};

const wait = (reached: () => boolean | Promise<boolean>, waitingFor: string, timeoutMs = 8_000) =>
  waitUntil(reached, { timeoutMs, waitingFor });

const appRoot = path.resolve(__dirname, '../../src/app');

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

type RouteHandler = (
  request: Request,
  context: { params: Promise<Record<string, string | string[]>> },
) => Promise<Response>;

async function dispatchToMachine(
  machine: TestMachine,
  workspace: string,
  incoming: Request,
): Promise<Response> {
  return machine.run(async () => {
    const { runWithWorkspace } = home.part<typeof import('@/utils/workspace')>('utils/workspace');
    return runWithWorkspace(workspace, async () => {
      const { NextRequest } = require('next/server') as typeof import('next/server');
      const url = new URL(incoming.url);
      const route = routeOf(url.pathname);
      const handler = route && (require(route.file) as Record<string, RouteHandler | undefined>)[incoming.method];
      if (!handler) return new Response('Not found', { status: 404 });
      const headers = new Headers(incoming.headers);
      if (!headers.has('x-flujo-workspace')) headers.set('x-flujo-workspace', workspace);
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

async function seedPeerWorkspace(machine: TestMachine, workspace: string): Promise<void> {
  await machine.run(async () => {
    const { ensureWorkspaceDirs, runWithWorkspace } = home.part<typeof import('@/utils/workspace')>('utils/workspace');
    await ensureWorkspaceDirs(workspace);
    await runWithWorkspace(workspace, async () => {
      const { saveItem } = home.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
      const { flowService } = home.part<typeof import('@/backend/services/flow')>('backend/services/flow');
      const { migrateShippedMcpServers } = home.part<typeof import('@/backend/services/mcp/shippedServerMigration')>(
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
          mkNode('work', 'process', {
            boundModel: 'office-played',
            promptTemplate: 'You are the Office Specialist.',
            allowQuestion: true,
          }),
        ],
        edges: [{ id: 'start-work', source: 'start', target: 'work', data: { edgeType: 'standard' } }],
      } as unknown as Flow);
      await migrateShippedMcpServers();
    });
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
    const resolved = rawUrl.startsWith('/') ? new URL(rawUrl, home.address) : new URL(rawUrl);
    const activeDir = currentDataDir();

    if (resolved.origin === HOME_ORIGIN) {
      if (networkState.natDown && activeDir === natPeer.dir) connectionRefused(HOME_ORIGIN);
      return runOnHome(() => baseFetch(new URL(resolved.pathname + resolved.search, home.address).href, init));
    }

    // Loopback self-calls made while executing inside office or natPeer stay on that peer!
    if (resolved.origin === home.address && activeDir === office.dir) {
      return dispatchToMachine(office, OFFICE_WORKSPACE, requestOf(resolved.href, init));
    }
    if (resolved.origin === home.address && activeDir === natPeer.dir) {
      return dispatchToMachine(natPeer, NAT_WORKSPACE, requestOf(resolved.href, init));
    }

    if (resolved.origin === OFFICE_ORIGIN) {
      if (networkState.officeDown || networkState.officeAsleep) connectionRefused(OFFICE_ORIGIN);
      if (networkState.officeBusyStatus && resolved.pathname.endsWith('/rpc')) {
        return new Response(JSON.stringify({ error: { message: 'Machine is busy' } }), {
          status: networkState.officeBusyStatus,
          headers: { 'content-type': 'application/json' },
        });
      }
      return dispatchToMachine(office, OFFICE_WORKSPACE, requestOf(resolved.href, init));
    }

    if (resolved.origin === NAT_ORIGIN) {
      if (networkState.natDown) connectionRefused(NAT_ORIGIN);
      return dispatchToMachine(natPeer, NAT_WORKSPACE, requestOf(resolved.href, init));
    }

    return baseFetch(input, init);
  }) as typeof fetch;
}

async function stopAllFleetRuntimes(): Promise<void> {
  const stopRuntime = () =>
    home.part<typeof import('@/backend/services/fleet/runtime')>('backend/services/fleet/runtime').stopFleetRuntime();
  await office.run(async () => stopRuntime());
  await natPeer.run(async () => stopRuntime());
  stopRuntime();
}

async function restartHome(): Promise<void> {
  await stopAllFleetRuntimes();
  globalThis.fetch = baseFetch;
  await home.restart();
  process.env.__NEXT_PRIVATE_ORIGIN = home.address;
  installTwoMachineFetch();
}

beforeAll(async () => {
  process.env.FLUJO_FLEET_SEAL_SECRET = SEAL_SECRET;
  const http = require('node:http') as typeof import('node:http');
  officeAi = new PlayedAi();
  officeProviderServer = http.createServer((req, res) => {
    void officeAi.hear(req, res).catch(() => res.destroy());
  });
  await new Promise<void>(resolve => officeProviderServer.listen(0, '127.0.0.1', resolve));
  officeProviderPort = (officeProviderServer.address() as import('node:net').AddressInfo).port;

  Object.assign(globalThis, {
    window: Object.assign(new EventTarget(), { location: new URL('http://localhost') }),
    document: Object.assign(new EventTarget(), { visibilityState: 'visible', documentElement: { lang: 'en' } }),
    requestAnimationFrame: setTimeout,
    cancelAnimationFrame: clearTimeout,
  });

  home = await RealChatServer.start();
  process.env.__NEXT_PRIVATE_ORIGIN = home.address;
  office = await makeMachine('office');
  natPeer = await makeMachine('nat');
  await seedPeerWorkspace(office, OFFICE_WORKSPACE);
  await seedPeerWorkspace(natPeer, NAT_WORKSPACE);
  installTwoMachineFetch();
});

afterAll(async () => {
  globalThis.fetch = baseFetch;
  const stopRuntime = () =>
    home.part<typeof import('@/backend/services/fleet/runtime')>('backend/services/fleet/runtime').stopFleetRuntime();
  await office.run(async () => stopRuntime());
  await natPeer.run(async () => stopRuntime());
  stopRuntime();
  await home.close();
  officeProviderServer.closeAllConnections();
  await new Promise<void>(resolve => officeProviderServer.close(() => resolve()));
  await removeMachines();
});

afterEach(async () => {
  networkState.officeDown = false;
  networkState.officeAsleep = false;
  networkState.officeBusyStatus = 0;
  networkState.natDown = false;
  home.ai.thinks = false;
  home.ai.finishAll();
  officeAi.thinks = false;
  officeAi.finishAll();
  await home.rest();
});

async function officeFetch(pathname: string, init?: RequestInit): Promise<Response> {
  return dispatchToMachine(
    office,
    OFFICE_WORKSPACE,
    requestOf(`${home.address}${pathname}`, {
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

  const linkRes = await homeOwnerFetch('/api/fleet/links', {
    method: 'POST',
    body: JSON.stringify({
      invite: inviteLink,
      name: localName,
      scopesGranted: ['read', 'chat', 'models', 'tools', 'manage', 'operate', 'logins', 'impersonate'],
    }),
  });
  expect(linkRes.status).toBe(201);
  const linked = (await linkRes.json()) as { link: { machineId: string } };
  return linked.link.machineId;
}

const rows: Row[] = [
  {
    what: 'unlinks a connected machine while a chat turn and a reverse-inbox call are running on it',
    state: 'both the caller and the worker stop at once instead of hanging or running after disconnect',
    run: async () => {
      // Part 1: Direct HTTP chat turn on Office via "Use here" -> unlink mid-turn!
      const officeId = await linkHomeToOffice('Office Workhorse');
      const useRes = await homeOwnerFetch(`/api/fleet/machines/${officeId}/use`, {
        method: 'POST',
        body: JSON.stringify({ kind: 'agent', id: 'office-agent' }),
      });
      expect(useRes.status).toBe(201);
      const { localId: fleetAgentModelId } = (await useRes.json()) as { localId: string };

      const chatId = nextId('unlink-mid-turn');
      officeAi.thinks = true;
      const setup: ChatSetup = {
        answerer: { kind: 'ai', id: fleetAgentModelId, name: 'Office Specialist' },
        apps: [],
        level: 'never',
      };
      await home.api().sendMessage(chatId, {
        clientId: 'u-1',
        text: 'Long task on Office before disconnect',
        when: 'now',
        setup,
      });

      await wait(
        () => officeAi.isThinkingAbout('Long task on Office before disconnect'),
        'Office AI to start working on Home chat turn',
      );

      // Unlink Office from Home WHILE Office is mid-turn!
      const unlinkRes = await homeOwnerFetch(`/api/fleet/links/${officeId}`, { method: 'DELETE' });
      expect(unlinkRes.status).toBe(200);
      expect(((await unlinkRes.json()) as { peerTold: boolean }).peerTold).toBe(true);

      // Office MUST cancel the detached run for the unlinked machine at once!
      await wait(() => officeAi.open.length === 0, 'Office to abort work for unlinked machine', 4_000);

      // Home's chat turn MUST end promptly with an error (not hang waiting for Office!)
      await wait(
        async () => (await home.api().openChat(chatId, {})).run === undefined,
        'Home chat turn to end promptly after unlinking Office',
        5_000,
      );

      // Part 2: Reverse-inbox call to natPeer (no reachable address) -> unlink mid-call!
      const homeInviteRes = await homeOwnerFetch('/api/fleet/invites', {
        method: 'POST',
        body: JSON.stringify({ address: HOME_ORIGIN, scopes: ['read', 'models', 'tools'] }),
      });
      expect(homeInviteRes.status).toBe(201);
      const { inviteLink: homeInvite } = (await homeInviteRes.json()) as { inviteLink: string };

      const natId = await natPeer.run(async () => {
        const { linkWithInvite } = home.part<typeof import('@/backend/services/fleet/links')>(
          'backend/services/fleet/links',
        );
        const { getThisMachine } = home.part<typeof import('@/backend/services/fleet/identity')>(
          'backend/services/fleet/identity',
        );
        const { reconsiderInboxes } = home.part<typeof import('@/backend/services/fleet/runtime')>(
          'backend/services/fleet/runtime',
        );
        await linkWithInvite({ invite: homeInvite, scopesGranted: ['read', 'models', 'tools'] });
        await reconsiderInboxes();
        return (await getThisMachine()).card.machineId;
      });

      const { hasOpenInbox, answeringThrough } = home.part<typeof import('@/backend/services/fleet/inbox')>(
        'backend/services/fleet/inbox',
      );
      await wait(() => hasOpenInbox(natId), 'natPeer reverse inbox to open on Home');

      const { getThisMachine } = home.part<typeof import('@/backend/services/fleet/identity')>(
        'backend/services/fleet/identity',
      );
      const homeId = (await getThisMachine()).card.machineId;

      const natUseRes = await homeOwnerFetch(`/api/fleet/machines/${natId}/use`, {
        method: 'POST',
        body: JSON.stringify({ kind: 'model', id: 'office-played' }),
      });
      expect(natUseRes.status).toBe(201);
      const { localId: natModelId } = (await natUseRes.json()) as { localId: string };

      const natChatId = nextId('unlink-nat-turn');
      officeAi.thinks = true;
      await home.api().sendMessage(natChatId, {
        clientId: 'n-1',
        text: 'Reverse inbox work before disconnect',
        when: 'now',
        setup: { answerer: { kind: 'ai', id: natModelId, name: 'NAT Model' }, apps: [], level: 'never' },
      });

      await wait(
        () => officeAi.isThinkingAbout('Reverse inbox work before disconnect'),
        'natPeer AI to start working via reverse inbox',
      );
      expect(await natPeer.run(() => answeringThrough(homeId))).toBeGreaterThan(0);

      // Unlink natPeer on Home WHILE reverse-inbox call is in flight -> must NOT hang 120s!
      const natUnlinkRes = await homeOwnerFetch(`/api/fleet/links/${natId}`, { method: 'DELETE' });
      expect(natUnlinkRes.status).toBe(200);

      await wait(
        async () => (await home.api().openChat(natChatId, {})).run === undefined,
        'Home reverse-inbox chat turn to fail immediately on unlink (not hang 120s)',
        4_000,
      );
      await wait(
        async () => (await natPeer.run(() => answeringThrough(homeId))) === 0,
        'natPeer to stop answering unlinked Home',
        4_000,
      );

      await restartHome();
      const linksAfter = (await (await fetch('/api/fleet/links')).json()) as { links: Array<{ machineId: string }> };
      expect(linksAfter.links.map(l => l.machineId)).not.toContain(officeId);
      expect(linksAfter.links.map(l => l.machineId)).not.toContain(natId);
    },
  },
];

describe('everyday work across linked machines', () => {
  it.each(rows)('$what ($state)', async ({ run }) => {
    await run();
  });
});
