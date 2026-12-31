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

import { execFileSync } from 'node:child_process';
import { existsSync, promises as fsp, mkdirSync, readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { OWNER_ACTION_HEADERS } from '@/frontend/utils/ownerAction';
import { textOf } from '@/frontend/chat/talk/messageContent';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { Flow } from '@/shared/types/flow';
import type { StorageKey } from '@/shared/types/storage';
import { isRunning } from '../helpers/isRunning';
import { PlayedAi, RealChatServer, removeLocks } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';
import { currentDataDir, makeMachine, removeMachines, requestOf, SEAL_SECRET, type TestMachine } from './fleetMachines';

jest.setTimeout(240_000);

interface Row {
  what: string;
  state: string;
  run: () => Promise<void>;
}

const HOME_ORIGIN = 'https://home.fleet.test';
const OFFICE_ORIGIN = 'https://office.fleet.test';
const NAT_ORIGIN = 'https://nat.fleet.test';
const OFFICE_WORKSPACE = 'default-workspace';
const NAT_WORKSPACE = 'default-workspace';

type AiToolCall = { name: string; args: Record<string, unknown> };
type AiAnswer = string | { calls: AiToolCall[] };
type AiMatch = string | ((turn: string, tools: string[]) => boolean);
type ScriptedAi = PlayedAi & {
  reply: (match: AiMatch, out: AiAnswer | ((turn: string, tools: string[]) => AiAnswer)) => void;
  clearReplies: () => void;
};

function toolNamed(tools: readonly string[], suffix: string): string {
  return (
    tools.find(name => name === suffix || name.endsWith(`_${suffix}`) || name.includes(`_${suffix}_`)) ??
    tools.find(name => name.includes(suffix)) ??
    suffix
  );
}

function installAiReplies(ai: PlayedAi): ScriptedAi {
  const { Readable } = require('node:stream') as typeof import('node:stream');
  const rules: Array<{ match: (turn: string, tools: string[]) => boolean; out: (turn: string, tools: string[]) => AiAnswer }> = [];
  const toolsByTurn = new Map<string, string[]>();
  const origHear = ai.hear.bind(ai);
  const pick = (turn: string): string | AiToolCall[] => {
    const tools = toolsByTurn.get(turn) ?? [];
    for (let i = rules.length - 1; i >= 0; i -= 1) {
      if (rules[i]!.match(turn, tools)) {
        const val = rules[i]!.out(turn, tools);
        return typeof val === 'string' ? val : val.calls;
      }
    }
    return 'Done.';
  };
  const openQueue = () => (ai as unknown as { open: Array<{ text: string; answer: (said: unknown) => void }> }).open;
  let captureLock = Promise.resolve();
  ai.hear = async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    const raw = Buffer.concat(chunks);
    let turnKey = '';
    try {
      const parsed = JSON.parse(raw.toString('utf8')) as {
        messages?: unknown[];
        tools?: Array<{ function?: { name?: string } }>;
      };
      turnKey = JSON.stringify(parsed.messages ?? []);
      const names = (parsed.tools ?? [])
        .map(t => t?.function?.name)
        .filter((n): n is string => typeof n === 'string');
      toolsByTurn.set(turnKey, names);
    } catch {
      /* non-json */
    }
    const replay = Object.assign(Readable.from([raw]), {
      headers: req.headers,
      method: req.method,
      url: req.url,
    }) as unknown as import('node:http').IncomingMessage;
    if (ai.thinks || ai.refusesWith !== undefined || rules.length === 0) return origHear(replay, res);
    let latest: { text: string; answer: (said: unknown) => void } | undefined;
    const runCapture = async () => {
      if (ai.thinks || ai.refusesWith !== undefined) {
        await origHear(replay, res);
        return;
      }
      ai.thinks = true;
      try {
        await origHear(replay, res);
        latest = openQueue().pop();
      } finally {
        ai.thinks = false;
      }
    };
    const next = captureLock.then(runCapture, runCapture);
    captureLock = next.then(() => undefined, () => undefined);
    await next;
    if (latest) latest.answer(pick(latest.text));
  };
  ai.finishAll = () => {
    ai.thinks = false;
    for (const item of openQueue().splice(0)) item.answer(pick(item.text));
  };
  return Object.assign(ai, {
    reply(match: AiMatch, out: AiAnswer | ((turn: string, tools: string[]) => AiAnswer)) {
      rules.push({
        match: typeof match === 'string' ? (t: string) => t.includes(match) : match,
        out: typeof out === 'function' ? out : () => out,
      });
    },
    clearReplies() {
      rules.length = 0;
      toolsByTurn.clear();
    },
  });
}
let home: RealChatServer;
let homeAi: ScriptedAi;
let office: TestMachine;
let natPeer: TestMachine;
let officeAi: ScriptedAi;
let officeProviderServer: import('node:http').Server;
let officeProviderPort = 0;
let officeProjectsRoot = '';
let homeProjectsRoot = '';
let baseFetch: typeof fetch;
let seq = 0;
const nextId = (prefix: string) => `${prefix}-${(seq += 1)}`;

const networkState = {
  officeDown: false,
  officeAsleep: false,
  officeBusyStatus: 0 as 0 | 429 | 503,
  officeOlderFlujo: false,
  natDown: false,
  openOfficeStreams: new Set<AbortController>(),
  breakOpenOfficeStreams() {
    for (const ctrl of [...this.openOfficeStreams]) ctrl.abort();
    this.openOfficeStreams.clear();
  },
};

const wait = (reached: () => boolean | Promise<boolean>, waitingFor: string) => waitUntil(reached, { waitingFor });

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
      if (machine === office) {
        const { addProject } = home.part<typeof import('@/backend/services/projects/projectStore')>(
          'backend/services/projects/projectStore',
        );
        await addProject(officeProjectsRoot);
        const { mcpService } = home.part<typeof import('@/backend/services/mcp')>('backend/services/mcp');
        const configs = await mcpService.loadServerConfigs();
        if (Array.isArray(configs)) {
          const fsCfg = configs.find(c => c.name === 'filesystem');
          if (fsCfg && 'command' in fsCfg) {
            await mcpService.updateServerConfig('filesystem', {
              ...fsCfg,
              env: { ...(fsCfg.env ?? {}), FLUJO_FS_ROOTS: officeProjectsRoot },
            });
          }
          const bashCfg = configs.find(c => c.name === 'bash');
          if (bashCfg && 'command' in bashCfg) {
            await mcpService.updateServerConfig('bash', {
              ...bashCfg,
              env: {
                ...(bashCfg.env ?? {}),
                FLUJO_BASH_ROOTS: officeProjectsRoot,
                FLUJO_FS_ROOTS: officeProjectsRoot,
              },
            });
          }
        }
        await flowService.saveFlow({
          id: 'office-fs-agent',
          name: 'Office File Builder',
          nodes: [
            mkNode('start', 'start'),
            mkNode('fs', 'mcp', { boundServer: 'filesystem', enabledTools: ['read_file', 'write_file', 'list_dir'] }),
            mkNode('sh', 'mcp', { boundServer: 'bash', enabledTools: ['run'] }),
            mkNode('work', 'process', {
              boundModel: 'office-played',
              promptTemplate: 'You are the Office File Builder.',
              allowQuestion: true,
            }),
          ],
          edges: [
            { id: 'start-work', source: 'start', target: 'work', data: { edgeType: 'standard' } },
            { id: 'fs-work', source: 'fs', target: 'work', data: { edgeType: 'mcp' } },
            { id: 'sh-work', source: 'sh', target: 'work', data: { edgeType: 'mcp' } },
          ],
        } as unknown as Flow);
      }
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
      if (networkState.officeOlderFlujo && resolved.pathname.endsWith('/rpc') && init?.body) {
        const parsed = JSON.parse(typeof init.body === 'string' ? init.body : Buffer.from(init.body as Uint8Array).toString('utf8')) as {
          id?: string;
          path?: string;
        };
        if (parsed.path?.startsWith('/api/ultrateam')) {
          return new Response(JSON.stringify({ error: 'Not found' }), {
            status: 404,
            headers: { 'content-type': 'application/json', 'x-flujo-fleet-rpc': parsed.id ?? 'old' },
          });
        }
      }
      const lineStop = new AbortController();
      networkState.openOfficeStreams.add(lineStop);
      const combinedSignal = init?.signal ? AbortSignal.any([init.signal, lineStop.signal]) : lineStop.signal;
      const res = await dispatchToMachine(office, OFFICE_WORKSPACE, requestOf(resolved.href, { ...init, signal: combinedSignal }));
      if (!res.body) {
        networkState.openOfficeStreams.delete(lineStop);
        return res;
      }
      const reader = res.body.getReader();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          lineStop.signal.addEventListener(
            'abort',
            () => {
              networkState.openOfficeStreams.delete(lineStop);
              void reader.cancel().catch(() => undefined);
              try {
                controller.error(new Error('Simulated line break'));
              } catch {
                /* already closed */
              }
            },
            { once: true },
          );
        },
        async pull(controller) {
          const next = await reader.read();
          if (next.done) {
            networkState.openOfficeStreams.delete(lineStop);
            controller.close();
          } else {
            controller.enqueue(next.value);
          }
        },
        cancel(reason) {
          networkState.openOfficeStreams.delete(lineStop);
          return reader.cancel(reason);
        },
      });
      return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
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
  const { mcpService } = home.part<typeof import('@/backend/services/mcp')>('backend/services/mcp');
  for (const machine of [office, natPeer]) {
    await machine.run(async () => {
      stopRuntime();
      await mcpService.disconnectAll('this computer closes');
    });
  }
  stopRuntime();
}
const realNow = Date.now.bind(Date);
let clockAheadMs = 0;
function letTimePass(ms: number): void {
  clockAheadMs += ms;
}
/** Writes down that it runs, and gives its answer once it is let go. */
const GATED_TASK = `const fs = require("node:fs");
const [, , runs, release, answer, pid] = process.argv;
fs.appendFileSync(runs, "run\\n");
if (pid) fs.writeFileSync(pid, String(process.pid));
const waiting = setInterval(() => {
  if (!fs.existsSync(release)) return;
  clearInterval(waiting);
  process.stdout.write(fs.readFileSync(answer, "utf8"));
}, 20);
`;
async function restartHome(): Promise<void> {
  await stopAllFleetRuntimes();
  globalThis.fetch = baseFetch;
  installTwoMachineFetch();
  await home.restart(async () => { for (const machine of [office, natPeer]) await removeLocks(machine.dir); });
  process.env.__NEXT_PRIVATE_ORIGIN = home.address;
  await seedPeerWorkspace(office, OFFICE_WORKSPACE);
  await seedPeerWorkspace(natPeer, NAT_WORKSPACE);
}

beforeAll(async () => {
  jest.spyOn(Date, 'now').mockImplementation(() => realNow() + clockAheadMs);
  process.env.FLUJO_FLEET_SEAL_SECRET = SEAL_SECRET;
  const http = require('node:http') as typeof import('node:http');
  officeAi = installAiReplies(new PlayedAi());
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
  homeAi = installAiReplies(home.ai);
  process.env.__NEXT_PRIVATE_ORIGIN = home.address;
  office = await makeMachine('office');
  natPeer = await makeMachine('nat');
  officeProjectsRoot = path.join(office.dir, 'projects');
  mkdirSync(officeProjectsRoot, { recursive: true });
  officeProjectsRoot = realpathSync(officeProjectsRoot);
  homeProjectsRoot = path.join(home.inDb(), 'home-projects');
  mkdirSync(homeProjectsRoot, { recursive: true });
  homeProjectsRoot = realpathSync(homeProjectsRoot);
  await home
    .part<typeof import('@/backend/services/projects/projectStore')>('backend/services/projects/projectStore')
    .addProject(homeProjectsRoot);
  await seedPeerWorkspace(office, OFFICE_WORKSPACE);
  await seedPeerWorkspace(natPeer, NAT_WORKSPACE);
  installTwoMachineFetch();
});

async function closeInMemoryTeams(): Promise<void> {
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

afterAll(async () => {
  globalThis.fetch = baseFetch;
  await closeInMemoryTeams();
  await stopAllFleetRuntimes();
  await home
    .part<typeof import('@/backend/services/earlierFiles/earlierFilesWorker')>(
      'backend/services/earlierFiles/earlierFilesWorker',
    )
    .withoutEarlierFiles(async () => undefined);
  await home.close();
  officeProviderServer.closeAllConnections();
  await new Promise<void>(resolve => officeProviderServer.close(() => resolve()));
  await removeMachines();
});

afterEach(async () => {
  networkState.officeDown = false;
  networkState.officeAsleep = false;
  networkState.officeBusyStatus = 0;
  networkState.officeOlderFlujo = false;
  networkState.natDown = false;
  networkState.openOfficeStreams.clear();
  homeAi.clearReplies();
  officeAi.clearReplies();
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
      await wait(() => officeAi.thinkersAbout('') === 0, 'Office to abort work for unlinked machine');

      // Home's chat turn MUST end promptly with an error (not hang waiting for Office!)
      await wait(
        async () => (await home.api().openChat(chatId, {})).run === undefined,
        'Home chat turn to end promptly after unlinking Office',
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
        await linkWithInvite({ invite: homeInvite, scopes: ['read', 'models', 'tools'] });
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
      );
      await wait(
        async () => (await natPeer.run(() => answeringThrough(homeId))) === 0,
        'natPeer to stop answering unlinked Home',
      );

      await restartHome();
      const linksAfter = (await (await fetch('/api/fleet/links')).json()) as { links: Array<{ machineId: string }> };
      expect(linksAfter.links.map(l => l.machineId)).not.toContain(officeId);
      expect(linksAfter.links.map(l => l.machineId)).not.toContain(natId);
    },
  },
  {
    what: 'links two machines, names both sides, uses the remote AI, saved agent and app in a real chat, and reconnects after disconnect',
    state: 'renamed machine updates Fleet model display names, remote AI/agent/app run end-to-end with caller tools and remote tool approval, and connectAgain restores the link across restart',
    run: async () => {
      const officeId = await linkHomeToOffice('Office Initial');

      const nameThisRes = await homeOwnerFetch('/api/fleet/this', {
        method: 'PATCH',
        body: JSON.stringify({ name: 'Home Studio' }),
      });
      expect(nameThisRes.status).toBe(200);
      expect(((await nameThisRes.json()) as { card: { name: string } }).card.name).toBe('Home Studio');

      const useModelRes = await homeOwnerFetch(`/api/fleet/machines/${officeId}/use`, {
        method: 'POST',
        body: JSON.stringify({ kind: 'model', id: 'office-played' }),
      });
      expect(useModelRes.status).toBe(201);
      const { localId: remoteModelId } = (await useModelRes.json()) as { localId: string };

      const useAgentRes = await homeOwnerFetch(`/api/fleet/machines/${officeId}/use`, {
        method: 'POST',
        body: JSON.stringify({ kind: 'agent', id: 'office-fs-agent' }),
      });
      expect(useAgentRes.status).toBe(201);
      const { localId: remoteAgentId } = (await useAgentRes.json()) as { localId: string };

      const useAppRes = await homeOwnerFetch(`/api/fleet/machines/${officeId}/use`, {
        method: 'POST',
        body: JSON.stringify({ kind: 'tool-server', id: 'filesystem' }),
      });
      expect(useAppRes.status).toBe(201);
      const { localId: remoteAppKey } = (await useAppRes.json()) as { localId: string };

      const renameOfficeRes = await homeOwnerFetch(`/api/fleet/links/${officeId}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: 'Office Rig' }),
      });
      expect(renameOfficeRes.status).toBe(200);

      const { modelService } = home.part<typeof import('@/backend/services/model')>('backend/services/model');
      const loadedModels = await modelService.loadModels();
      const renamedModel = loadedModels.find(m => m.id === remoteModelId);
      expect(renamedModel?.displayName).toContain('Office Rig');

      const useCallerAgentRes = await homeOwnerFetch(`/api/fleet/machines/${officeId}/use`, {
        method: 'POST',
        body: JSON.stringify({ kind: 'agent', id: 'office-agent' }),
      });
      expect(useCallerAgentRes.status).toBe(201);
      const { localId: callerAgentId } = (await useCallerAgentRes.json()) as { localId: string };

      const homeNotePath = path.join(homeProjectsRoot, 'home-context.txt');
      await fsp.writeFile(homeNotePath, 'SECRET_FROM_HOME_DISK=amber-42\n', 'utf8');

      officeAi.reply(
        turn => turn.includes('Read Home note from Office') && !turn.includes('amber-42'),
        (_turn, tools) => ({
          calls: [{ name: toolNamed(tools, 'read_file'), args: { path: homeNotePath } }],
        }),
      );
      officeAi.reply(turn => turn.includes('amber-42'), 'Office read amber-42 via Home caller tool.');

      const callerChatId = nextId('fleet-caller-tool-chat');
      await home.api().sendMessage(callerChatId, {
        clientId: 'fc-1',
        text: 'Read Home note from Office',
        when: 'now',
        setup: {
          answerer: { kind: 'ai', id: callerAgentId, name: 'Office Specialist · Office Rig' },
          apps: [{ server: 'filesystem', tools: ['read_file'] }],
          level: 'never',
        },
      });
      await home.rest();
      const callerTalk = (await home.api().messages(callerChatId, { limit: 20 })).messages.map(textOf).join('\n');
      expect(callerTalk).toContain('Office read amber-42 via Home caller tool.');

      officeAi.reply(
        turn => turn.includes('Run Office shell with approval') && !turn.includes('OFFICE_UNAME_OK'),
        (_turn, tools) => ({
          calls: [
            {
              name: toolNamed(tools, 'run'),
              args: { command: 'node -e "process.stdout.write(\'OFFICE_UNAME_OK\')"', cwd: officeProjectsRoot },
            },
          ],
        }),
      );
      officeAi.reply(
        turn => turn.includes('OFFICE_UNAME_OK'),
        'Approved and ran OFFICE_UNAME_OK on Office Rig.',
      );

      const agentChatId = nextId('fleet-agent-chat');
      await home.api().sendMessage(agentChatId, {
        clientId: 'fa-1',
        text: 'Run Office shell with approval',
        when: 'now',
        setup: {
          answerer: { kind: 'ai', id: remoteAgentId, name: 'Office File Builder · Office Rig' },
          apps: [],
          level: 'matters',
        },
      });

      let remoteApprovalId = '';
      await wait(async () => {
        const matters = (await home.api().needsYou()).matters;
        const approval = matters.find(m => m.chat === agentChatId && m.kind === 'approval' && !m.answeredAt);
        if (!approval) return false;
        remoteApprovalId = approval.id;
        return true;
      }, 'remote Office tool approval to appear in Home chat');

      await home.api().answerMatter(remoteApprovalId, { action: 'approve' });
      await home.rest();

      const agentTalk = (await home.api().messages(agentChatId, { limit: 30 })).messages.map(textOf).join('\n');
      expect(agentTalk).toContain('Approved and ran OFFICE_UNAME_OK on Office Rig.');

      const officeRemoteFile = path.join(officeProjectsRoot, 'via-remote-app.txt');
      await fsp.writeFile(officeRemoteFile, 'READ_VIA_OFFICE_MCP_PROXY=crystal-9\n', 'utf8');
      homeAi.reply(
        turn => turn.includes('Read Office file through remote app') && !turn.includes('crystal-9'),
        (_turn, tools) => ({
          calls: [{ name: toolNamed(tools, 'read_file'), args: { path: officeRemoteFile } }],
        }),
      );
      homeAi.reply(turn => turn.includes('crystal-9'), 'Home read crystal-9 from Office filesystem app.');

      const appChatId = nextId('fleet-app-chat');
      await home.api().sendMessage(appChatId, {
        clientId: 'app-1',
        text: 'Read Office file through remote app',
        when: 'now',
        setup: {
          answerer: { kind: 'ai', id: 'played', name: 'Played' },
          apps: [{ server: remoteAppKey, tools: ['read_file'] }],
          level: 'never',
        },
      });
      await home.rest();
      const appTalk = (await home.api().messages(appChatId, { limit: 20 })).messages.map(textOf).join('\n');
      expect(appTalk).toContain('Home read crystal-9 from Office filesystem app.');

      networkState.officeDown = true;
      const unlinkRes = await homeOwnerFetch(`/api/fleet/links/${officeId}`, { method: 'DELETE' });
      expect(unlinkRes.status).toBe(200);
      networkState.officeDown = false;

      const reconnectRes = await homeOwnerFetch(`/api/fleet/links/deleted/${officeId}`, { method: 'POST' });
      expect(reconnectRes.status).toBe(200);

      await restartHome();

      officeAi.reply('Reconnected Office model works after restart', 'Office Rig model answered after reconnect and restart.');
      const modelChatId = nextId('fleet-model-chat');
      await home.api().sendMessage(modelChatId, {
        clientId: 'm-1',
        text: 'Reconnected Office model works after restart',
        when: 'now',
        setup: {
          answerer: { kind: 'ai', id: remoteModelId, name: 'office-played · Office Rig' },
          apps: [],
          level: 'never',
        },
      });
      await home.rest();
      const modelTalk = (await home.api().messages(modelChatId, { limit: 20 })).messages.map(textOf).join('\n');
      expect(modelTalk).toContain('Office Rig model answered after reconnect and restart.');
    },
  },
  {
    what: 'sends work to a machine and takes changed files back in a Git copy with the person’s own uncommitted edits and in a plain non-Git folder',
    state: 'GET/POST /api/fleet/changes/:id undoes only the linked machine’s file changes while keeping the person’s uncommitted Git edits intact',
    run: async () => {
      const officeId = await linkHomeToOffice('Office Files Box');

      const gitFolder = path.join(officeProjectsRoot, nextId('git-repo'));
      mkdirSync(gitFolder, { recursive: true });
      execFileSync('git', ['init'], { cwd: gitFolder, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.email', 'person@flujo.test'], { cwd: gitFolder, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.name', 'Person'], { cwd: gitFolder, stdio: 'ignore' });
      await fsp.writeFile(path.join(gitFolder, 'shared.txt'), 'committed baseline\n', 'utf8');
      await fsp.writeFile(path.join(gitFolder, 'readme.md'), '# Repo\n', 'utf8');
      execFileSync('git', ['add', '.'], { cwd: gitFolder, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'baseline'], { cwd: gitFolder, stdio: 'ignore' });

      await fsp.writeFile(path.join(gitFolder, 'shared.txt'), 'person uncommitted edit\n', 'utf8');
      await fsp.writeFile(path.join(gitFolder, 'person-untracked.txt'), 'person local draft\n', 'utf8');

      const plainFolder = path.join(officeProjectsRoot, nextId('plain-folder'));
      mkdirSync(plainFolder, { recursive: true });
      await fsp.writeFile(path.join(plainFolder, 'notes.txt'), 'person plain baseline\n', 'utf8');
      await fsp.writeFile(path.join(plainFolder, 'untouched.txt'), 'stay as is\n', 'utf8');

      await office.run(async () => {
        const { runWithWorkspace } = home.part<typeof import('@/utils/workspace')>('utils/workspace');
        const { addProject } = home.part<typeof import('@/backend/services/projects/projectStore')>(
          'backend/services/projects/projectStore',
        );
        await runWithWorkspace(OFFICE_WORKSPACE, async () => {
          await addProject(gitFolder);
          await addProject(plainFolder);
        });
      });

      const useAppRes = await homeOwnerFetch(`/api/fleet/machines/${officeId}/use`, {
        method: 'POST',
        body: JSON.stringify({ kind: 'tool-server', id: 'filesystem' }),
      });
      expect(useAppRes.status).toBe(201);
      const { localId: remoteFsKey } = (await useAppRes.json()) as { localId: string };
      homeAi.reply(
        turn => turn.includes('Update Office Git and plain folders') && !turn.includes('machine-plain.txt'),
        (_turn, tools) => ({
          calls: [
            {
              name: toolNamed(tools, 'write_file'),
              args: { path: path.join(gitFolder, 'shared.txt'), content: 'machine overwrote git file\n' },
            },
            {
              name: toolNamed(tools, 'write_file'),
              args: { path: path.join(gitFolder, 'machine-added.txt'), content: 'machine new file in git\n' },
            },
            {
              name: toolNamed(tools, 'write_file'),
              args: { path: path.join(plainFolder, 'notes.txt'), content: 'machine overwrote plain file\n' },
            },
            {
              name: toolNamed(tools, 'write_file'),
              args: { path: path.join(plainFolder, 'machine-plain.txt'), content: 'machine new file in plain\n' },
            },
          ],
        }),
      );
      homeAi.reply(turn => turn.includes('machine-plain.txt'), 'Updated all files on Office.');

      const editChatId = nextId('edit-office-files');
      await home.api().sendMessage(editChatId, {
        clientId: 'ef-1',
        text: 'Update Office Git and plain folders',
        when: 'now',
        setup: {
          answerer: { kind: 'ai', id: 'played', name: 'Played' },
          apps: [{ server: remoteFsKey, tools: ['write_file', 'read_file'] }],
          level: 'never',
        },
      });
      await home.rest();

      expect(await fsp.readFile(path.join(gitFolder, 'shared.txt'), 'utf8')).toBe('machine overwrote git file\n');
      expect(await fsp.readFile(path.join(plainFolder, 'notes.txt'), 'utf8')).toBe('machine overwrote plain file\n');

      let gitChange: { id: string; revision: string } | undefined;
      let plainChange: { id: string; revision: string } | undefined;
      await wait(async () => {
        const res = await officeFetch('/api/fleet/changes');
        if (!res.ok) return false;
        const { changes } = (await res.json()) as {
          changes: Array<{ id: string; revision: string; kind: string; itemId: string }>;
        };
        gitChange = changes.find(c => c.kind === 'files' && c.itemId === gitFolder);
        plainChange = changes.find(c => c.kind === 'files' && c.itemId === plainFolder);
        return Boolean(gitChange && plainChange);
      }, 'Office to record machine file changes for both Git and plain folders');

      const gitDetailRes = await officeFetch(`/api/fleet/changes/${gitChange!.id}`);
      expect(gitDetailRes.status).toBe(200);
      const gitDetail = (await gitDetailRes.json()) as {
        canUndo: boolean;
        files: Array<{ shown: string; kind: string }>;
      };
      expect(gitDetail.canUndo).toBe(true);
      expect(gitDetail.files.map(f => f.shown).sort()).toEqual(['machine-added.txt', 'shared.txt']);

      const undoGitRes = await officeFetch(`/api/fleet/changes/${gitChange!.id}`, {
        method: 'POST',
        body: JSON.stringify({ action: 'undo', revision: gitChange!.revision }),
      });
      expect(undoGitRes.status).toBe(200);
      expect(await undoGitRes.json()).toEqual({ filesLeft: [] });

      expect(existsSync(path.join(gitFolder, 'machine-added.txt'))).toBe(false);
      expect(await fsp.readFile(path.join(gitFolder, 'shared.txt'), 'utf8')).toBe('person uncommitted edit\n');
      expect(await fsp.readFile(path.join(gitFolder, 'person-untracked.txt'), 'utf8')).toBe('person local draft\n');

      const undoPlainRes = await officeFetch(`/api/fleet/changes/${plainChange!.id}`, {
        method: 'POST',
        body: JSON.stringify({ action: 'undo', revision: plainChange!.revision }),
      });
      expect(undoPlainRes.status).toBe(200);
      expect(await undoPlainRes.json()).toEqual({ filesLeft: [] });

      expect(existsSync(path.join(plainFolder, 'machine-plain.txt'))).toBe(false);
      expect(await fsp.readFile(path.join(plainFolder, 'notes.txt'), 'utf8')).toBe('person plain baseline\n');
      expect(await fsp.readFile(path.join(plainFolder, 'untouched.txt'), 'utf8')).toBe('stay as is\n');
    },
  },
  {
    what: 'copies an agent with its dependent AI model and keeps agents in step without overwriting a conflicting peer edit',
    state: 'POST /api/fleet/machines/:id/copy transfers needed models automatically, Keep in step syncs Home updates, and Office’s own conflicting edit is preserved',
    run: async () => {
      const officeId = await linkHomeToOffice('Office Sync Peer');
      const HOME_SYNC_WS = 'home-sync-workspace';
      const { ensureWorkspaceDirs, runWithWorkspace } = home.part<typeof import('@/utils/workspace')>('utils/workspace');
      await ensureWorkspaceDirs(HOME_SYNC_WS);

      const { modelService } = home.part<typeof import('@/backend/services/model')>('backend/services/model');
      const { flowService } = home.part<typeof import('@/backend/services/flow')>('backend/services/flow');
      const mkNode = (id: string, type: string, properties: Record<string, unknown> = {}) => ({
        id,
        type,
        position: { x: 0, y: 0 },
        data: { label: id, type, properties },
      });

      const syncModelId = await runWithWorkspace(HOME_SYNC_WS, async () => {
        const addedModel = await modelService.addModel({
          id: 'model-sync-special',
          name: 'sync-special',
          displayName: 'Sync Special Model',
          provider: 'openai',
          adapter: 'openai',
          ApiKey: 'sk-sync-secret',
          baseUrl: `http://127.0.0.1:${officeProviderPort}/v1`,
        });
        expect(addedModel.success).toBe(true);
        const id = addedModel.model!.id;
        await flowService.saveFlow({
          id: 'flow-copied-writer',
          name: 'Copied Writer',
          nodes: [
            mkNode('start', 'start'),
            mkNode('write', 'process', { boundModel: id, promptTemplate: 'Version 1 from Home.' }),
          ],
          edges: [{ id: 's-w', source: 'start', target: 'write', data: { edgeType: 'standard' } }],
        } as unknown as Flow);
        return id;
      });

      const copyRes = await homeOwnerFetch(`/api/fleet/machines/${officeId}/copy`, {
        method: 'POST',
        headers: { 'x-flujo-workspace': HOME_SYNC_WS },
        body: JSON.stringify({
          items: [{ kind: 'flow', id: 'flow-copied-writer' }],
          withSecrets: true,
        }),
      });
      expect(copyRes.status).toBe(200);
      const copyBody = (await copyRes.json()) as {
        results: Array<{ item: { kind: string; id: string }; ok: boolean; neededBy?: { kind: string; id: string } }>;
      };
      expect(copyBody.results.some(r => r.item.kind === 'flow' && r.item.id === 'flow-copied-writer' && r.ok)).toBe(true);
      expect(
        copyBody.results.some(
          r => r.item.kind === 'model' && r.item.id === syncModelId && r.neededBy?.id === 'flow-copied-writer',
        ),
      ).toBe(true);
      const officeFlowV1 = await office.run(async () => {
        return runWithWorkspace(OFFICE_WORKSPACE, () => flowService.getFlow('flow-copied-writer'));
      });
      expect(officeFlowV1?.nodes.find(n => n.id === 'write')?.data.properties?.promptTemplate).toBe('Version 1 from Home.');

      const inStepRes = await homeOwnerFetch(`/api/fleet/machines/${officeId}/in-step`, {
        method: 'PATCH',
        headers: { 'x-flujo-workspace': HOME_SYNC_WS },
        body: JSON.stringify({ kinds: ['flow'], withKeys: true }),
      });
      expect(inStepRes.status).toBe(200);

      const { keepInStepNow } = home.part<typeof import('@/backend/services/fleet/keepInStep')>(
        'backend/services/fleet/keepInStep',
      );
      await keepInStepNow(HOME_SYNC_WS, officeId);

      await runWithWorkspace(HOME_SYNC_WS, () =>
        flowService.saveFlow({
          id: 'flow-copied-writer',
          name: 'Copied Writer',
          nodes: [
            mkNode('start', 'start'),
            mkNode('write', 'process', { boundModel: syncModelId, promptTemplate: 'Version 2 synced from Home.' }),
          ],
          edges: [{ id: 's-w', source: 'start', target: 'write', data: { edgeType: 'standard' } }],
        } as unknown as Flow),
      );
      await keepInStepNow(HOME_SYNC_WS, officeId);

      const officeFlowV2 = await office.run(async () => {
        return runWithWorkspace(OFFICE_WORKSPACE, () => flowService.getFlow('flow-copied-writer'));
      });
      expect(officeFlowV2?.nodes.find(n => n.id === 'write')?.data.properties?.promptTemplate).toBe(
        'Version 2 synced from Home.',
      );

      await office.run(async () => {
        await runWithWorkspace(OFFICE_WORKSPACE, () =>
          flowService.saveFlow({
            id: 'flow-office-own',
            name: 'Office Own Agent',
            nodes: [
              mkNode('start', 'start'),
              mkNode('write', 'process', { boundModel: 'office-played', promptTemplate: 'Edited by Office person.' }),
            ],
            edges: [{ id: 's-w', source: 'start', target: 'write', data: { edgeType: 'standard' } }],
          } as unknown as Flow),
        );
      });
      await runWithWorkspace(HOME_SYNC_WS, () =>
        flowService.saveFlow({
          id: 'flow-office-own',
          name: 'Office Own Agent',
          nodes: [
            mkNode('start', 'start'),
            mkNode('write', 'process', { boundModel: syncModelId, promptTemplate: 'Conflicting Home version.' }),
          ],
          edges: [{ id: 's-w', source: 'start', target: 'write', data: { edgeType: 'standard' } }],
        } as unknown as Flow),
      );

      await keepInStepNow(HOME_SYNC_WS, officeId);

      const officeOwnAfter = await office.run(async () => {
        return runWithWorkspace(OFFICE_WORKSPACE, () => flowService.getFlow('flow-office-own'));
      });
      expect(officeOwnAfter?.nodes.find(n => n.id === 'write')?.data.properties?.promptTemplate).toBe(
        'Edited by Office person.',
      );
      const viewRes = await fetch(`/api/fleet/machines/${officeId}/in-step`, {
        headers: { 'x-flujo-workspace': HOME_SYNC_WS },
      });
      expect(viewRes.status).toBe(200);
      const view = (await viewRes.json()) as { leftAlone: Array<{ item: { id: string } }> };
      expect(view.leftAlone.some(c => c.item.id === 'flow-office-own')).toBe(true);
    },
  },
  {
    what: 'recovers from a 1-second line drop, a busy peer, and a FLUJO restart mid-turn, and refuses cleanly when the peer is older or its agent was deleted',
    state: 'detached numbered run survives transient line break and Home restart without losing words, while deleted agent and older FLUJO fail truthfully',
    run: async () => {
      const officeId = await linkHomeToOffice('Office Resilient');
      const useAgentRes = await homeOwnerFetch(`/api/fleet/machines/${officeId}/use`, {
        method: 'POST',
        body: JSON.stringify({ kind: 'agent', id: 'office-agent' }),
      });
      expect(useAgentRes.status).toBe(201);
      const { localId: fleetAgentId } = (await useAgentRes.json()) as { localId: string };

      const dropChatId = nextId('line-drop-chat');
      officeAi.thinks = true;
      await home.api().sendMessage(dropChatId, {
        clientId: 'd-1',
        text: 'Survive transient line drop on Office',
        when: 'now',
        setup: { answerer: { kind: 'ai', id: fleetAgentId, name: 'Office Specialist' }, apps: [], level: 'never' },
      });
      await wait(
        () => officeAi.isThinkingAbout('Survive transient line drop on Office'),
        'Office to begin turn before transient line drop',
      );

      networkState.officeDown = true;
      networkState.breakOpenOfficeStreams();
      networkState.officeDown = false;
      networkState.officeBusyStatus = 503;
      officeAi.thinks = false;
      officeAi.reply('Survive transient line drop on Office', 'Answer survived 1-second drop and busy peer.');
      officeAi.finishAll();
      networkState.officeBusyStatus = 0;

      await home.rest();
      const dropTalk = (await home.api().messages(dropChatId, { limit: 20 })).messages.map(textOf).join('\n');
      expect(dropTalk).toContain('Answer survived 1-second drop and busy peer.');

      networkState.officeOlderFlujo = true;
      const oldTeamRes = await homeOwnerFetch(`/api/fleet/machines/${officeId}/teams`, {
        method: 'POST',
        body: JSON.stringify({
          goal: 'Team on older FLUJO',
          members: [{ name: 'worker', role: 'builder' }],
        }),
      });
      expect(oldTeamRes.status).toBeGreaterThanOrEqual(400);
      networkState.officeOlderFlujo = false;

      await office.run(async () => {
        const { runWithWorkspace } = home.part<typeof import('@/utils/workspace')>('utils/workspace');
        const { flowService } = home.part<typeof import('@/backend/services/flow')>('backend/services/flow');
        await runWithWorkspace(OFFICE_WORKSPACE, async () => {
          await flowService.saveFlow({
            id: 'office-temp-agent',
            name: 'Temp Agent',
            nodes: [
              { id: 's', type: 'start', position: { x: 0, y: 0 }, data: { label: 's', type: 'start', properties: {} } },
              {
                id: 'p',
                type: 'process',
                position: { x: 0, y: 0 },
                data: { label: 'p', type: 'process', properties: { boundModel: 'office-played', promptTemplate: 'Temp' } },
              },
            ],
            edges: [{ id: 'e', source: 's', target: 'p', data: { edgeType: 'standard' } }],
          } as unknown as Flow);
        });
      });
      const useTempRes = await homeOwnerFetch(`/api/fleet/machines/${officeId}/use`, {
        method: 'POST',
        body: JSON.stringify({ kind: 'agent', id: 'office-temp-agent' }),
      });
      expect(useTempRes.status).toBe(201);
      const { localId: tempModelId } = (await useTempRes.json()) as { localId: string };

      await office.run(async () => {
        const { runWithWorkspace } = home.part<typeof import('@/utils/workspace')>('utils/workspace');
        const { flowService } = home.part<typeof import('@/backend/services/flow')>('backend/services/flow');
        await runWithWorkspace(OFFICE_WORKSPACE, () => flowService.deleteFlow('office-temp-agent'));
      });

      const deletedChatId = nextId('deleted-remote-agent');
      await home.api().sendMessage(deletedChatId, {
        clientId: 'del-1',
        text: 'Ask deleted remote agent',
        when: 'now',
        setup: { answerer: { kind: 'ai', id: tempModelId, name: 'Temp Agent' }, apps: [], level: 'never' },
      });
      await home.rest();
      const openedDeleted = await home.api().openChat(deletedChatId, {});
      expect(openedDeleted.run).toBeUndefined();
      const endMatters = (await home.api().needsYou()).matters;
      expect(endMatters.some(m => m.id === `${deletedChatId}~ended`)).toBe(true);
    },
  },
  {
    what: 'starts an AI team on a linked machine, pauses and resumes it from Home, and reads its finished outcome',
    state: 'POST and PATCH /api/fleet/machines/:id/teams run a real Ultrateam on Office and forward pause/resume controls',
    run: async () => {
      const officeId = await linkHomeToOffice('Office Team Host');
      const teamFolder = path.join(officeProjectsRoot, nextId('remote-team-dir'));
      mkdirSync(teamFolder, { recursive: true });
      await office.run(async () => {
        const { runWithWorkspace } = home.part<typeof import('@/utils/workspace')>('utils/workspace');
        const { addProject } = home.part<typeof import('@/backend/services/projects/projectStore')>(
          'backend/services/projects/projectStore',
        );
        await runWithWorkspace(OFFICE_WORKSPACE, () => addProject(teamFolder));
      });
      const reviewed = { mode: 'review-only', reason: 'Reviewed by team reviewer.' };
      const moduleFile = { path: 'module.ts', content: 'export const remoteOk = true;\n' };
      officeAi.reply(
        (turn, tools) =>
          tools.some(t => t.includes('factory_assign')) &&
          !turn.includes('part-1') &&
          !turn.includes('sub-goal'),
        (_turn, tools) => ({
          calls: [
            { name: toolNamed(tools, 'factory_workflow'), args: { action: 'claim', taskId: 'goal' } },
            {
              name: toolNamed(tools, 'factory_assign'),
              args: {
                taskId: 'part-1',
                assignee: 'builder',
                problem: 'Build remote module',
                acceptance: 'Module built',
                parentTask: 'goal',
                verificationPolicy: reviewed,
              },
            },
          ],
        }),
      );
      officeAi.reply(
        (turn, tools) =>
          tools.some(t => t.includes('factory_assign')) &&
          (turn.includes('Built remote module') || turn.includes('Solid.') || turn.includes('integrate')) &&
          !turn.includes('sub-goal'),
        (_turn, tools) => ({
          calls: [
            {
              name: toolNamed(tools, 'factory_submit_workspace'),
              args: {
                taskId: 'goal',
                submissionId: 'sub-goal',
                summary: 'Remote Office team finished the module.',
                files: [moduleFile],
              },
            },
          ],
        }),
      );
      officeAi.reply(
        (turn, tools) =>
          tools.some(t => t.includes('factory_workflow')) &&
          !tools.some(t => t.includes('factory_assign')) &&
          !tools.some(t => t.includes('factory_review')) &&
          !turn.includes('sub-part-1'),
        (_turn, tools) => ({
          calls: [
            { name: toolNamed(tools, 'factory_workflow'), args: { action: 'claim', taskId: 'part-1' } },
            {
              name: toolNamed(tools, 'factory_submit_workspace'),
              args: {
                taskId: 'part-1',
                submissionId: 'sub-part-1',
                summary: 'Built remote module and verified.',
                files: [moduleFile],
              },
            },
          ],
        }),
      );
      officeAi.reply(
        (turn, tools) =>
          tools.some(t => t.includes('factory_review')) &&
          (turn.includes('review goal') || turn.includes('sub-goal') || turn.includes('Remote Office team finished')) &&
          !turn.includes('Complete.'),
        (_turn, tools) => ({
          calls: [
            {
              name: toolNamed(tools, 'factory_review'),
              args: { candidateId: 'sub-goal', accepted: true, rationale: 'Complete.' },
            },
          ],
        }),
      );
      officeAi.reply(
        (turn, tools) =>
          tools.some(t => t.includes('factory_review')) &&
          !turn.includes('review goal') &&
          !turn.includes('sub-goal') &&
          !turn.includes('Remote Office team finished') &&
          !turn.includes('Solid.'),
        (_turn, tools) => ({
          calls: [
            {
              name: toolNamed(tools, 'factory_review'),
              args: { candidateId: 'sub-part-1', accepted: true, rationale: 'Solid.' },
            },
          ],
        }),
      );
      const startRes = await homeOwnerFetch(`/api/fleet/machines/${officeId}/teams`, {
        method: 'POST',
        body: JSON.stringify({
          goal: 'Build remote module on Office',
          title: 'Office Module Team',
          folder: teamFolder,
          members: [
            { name: 'captain', role: 'lead', model: 'office-played' },
            { name: 'builder', role: 'builder', model: 'office-played' },
            { name: 'reviewer', role: 'reviewer', model: 'office-played' },
          ],
        }),
      });
      expect(startRes.status).toBe(201);
      const started = (await startRes.json()) as { teamId: string };
      expect(started.teamId).toMatch(/^team-/);
      const pauseRes = await homeOwnerFetch(`/api/fleet/machines/${officeId}/teams/${started.teamId}`, {
        method: 'PATCH',
        body: JSON.stringify({ action: 'pause' }),
      });
      expect(pauseRes.status).toBe(200);

      const resumeRes = await homeOwnerFetch(`/api/fleet/machines/${officeId}/teams/${started.teamId}`, {
        method: 'PATCH',
        body: JSON.stringify({ action: 'resume' }),
      });
      expect(resumeRes.status).toBe(200);

      await wait(async () => {
        const getRes = await fetch(`/api/fleet/machines/${officeId}/teams/${started.teamId}`);
        if (!getRes.ok) return false;
        const view = (await getRes.json()) as { status?: string; team?: { status?: string } };
        const status = view.status ?? view.team?.status;
        return status === 'finished';
      }, 'remote Office Ultrateam to finish');

      const fileRes = await fetch(
        `/api/fleet/machines/${officeId}/teams/${started.teamId}?changesOf=goal&file=module.ts`,
      );
      expect(fileRes.status).toBe(200);
      const fileView = (await fileRes.json()) as {
        team: { tasks: Array<{ taskId: string; handIn?: { summary: string; files: Array<{ path: string; text?: string }> } }> };
      };
      const goalTask = fileView.team.tasks.find(t => t.taskId === 'goal');
      expect(goalTask?.handIn?.summary).toContain('Remote Office team finished');
      expect(goalTask?.handIn?.files.find(f => f.path === 'module.ts')?.text).toBe('export const remoteOk = true;\n');

      await wait(async () => {
        return office.run(async () => {
          const { runWithWorkspace } = home.part<typeof import('@/utils/workspace')>('utils/workspace');
          const { loadUltrateam } = home.part<typeof import('@/backend/services/ultrateam')>(
            'backend/services/ultrateam',
          );
          return runWithWorkspace(OFFICE_WORKSPACE, async () => Boolean((await loadUltrateam(started.teamId))?.fleetSummary));
        });
      }, 'remote Office Ultrateam fleetSummary to persist');
    },
  },
  {
    what: 'delivers the finished answer of an app on another machine after the line was gone for more than a minute and across a restart on either side, never runs the app twice, cleans up once taken, and stops there when stopped here',
    state: 'kept app call on Office survives >1 minute line break, Office restart and Home restart without running twice, cleans its file once taken, and stops on Office once reachable after Stop on Home',
    run: async () => {
      const officeId = await linkHomeToOffice('Office App Host');
      const useBashRes = await homeOwnerFetch(`/api/fleet/machines/${officeId}/use`, {
        method: 'POST',
        body: JSON.stringify({ kind: 'tool-server', id: 'bash' }),
      });
      expect(useBashRes.status).toBe(201);
      const { localId: remoteBashKey } = (await useBashRes.json()) as { localId: string };

      const officeKeptDir = path.join(office.dir, 'workspaces', OFFICE_WORKSPACE, 'kept-app-calls');
      const keptFilesOnOffice = async (): Promise<string[]> => {
        const names = await fsp.readdir(officeKeptDir).catch(() => [] as string[]);
        return names.filter(name => name.endsWith('.json.gz'));
      };
      const finishedOnOffice = async (): Promise<string[]> => {
        const names = await keptFilesOnOffice();
        const states = await Promise.all(names.map(async name => {
          const packed = await fsp.readFile(path.join(officeKeptDir, name)).catch(() => undefined);
          return packed && (JSON.parse(gunzipSync(packed).toString('utf8')) as { status: string }).status;
        }));
        return names.filter((_name, index) => states[index] === 'done');
      };
      const linesIn = async (file: string): Promise<string[]> => {
        const text = await fsp.readFile(file, 'utf8').catch(() => '');
        return text.split('\n').filter(Boolean);
      };
      const gatedNodeCommand = async (runsFile: string, releaseFile: string, answerText: string, pidFile?: string): Promise<string> => {
        const program = path.join(officeProjectsRoot, 'gated-task.cjs'), answerFile = path.join(officeProjectsRoot, `${nextId('answer')}.txt`);
        await fsp.writeFile(program, GATED_TASK);
        await fsp.writeFile(answerFile, answerText);
        return ['node', ...[program, runsFile, releaseFile, answerFile, ...(pidFile ? [pidFile] : [])].map(file => path.basename(file))].join(' ');
      };

      const runsA = path.join(officeProjectsRoot, nextId('runs-a') + '.txt');
      const releaseA = path.join(officeProjectsRoot, nextId('release-a') + '.txt');
      const taskA = await gatedNodeCommand(runsA, releaseA, 'OFFICE_APP_SURVIVED_LINE_GONE');
      homeAi.reply(
        turn => turn.includes('Run long task A on Office bash') && !turn.includes('OFFICE_APP_SURVIVED_LINE_GONE'),
        (_turn, tools) => ({
          calls: [
            {
              name: toolNamed(tools, 'run'),
              args: {
                command: taskA,
                cwd: officeProjectsRoot,
                yieldAfter: -1,
              },
            },
          ],
        }),
      );
      homeAi.reply(
        turn => turn.includes('OFFICE_APP_SURVIVED_LINE_GONE'),
        'Home received OFFICE_APP_SURVIVED_LINE_GONE from Office.',
      );

      const chatA = nextId('fleet-app-line-gone');
      await home.api().sendMessage(chatA, {
        clientId: 'alg-1',
        text: 'Run long task A on Office bash',
        when: 'now',
        setup: {
          answerer: { kind: 'ai', id: 'played', name: 'Played' },
          apps: [{ server: remoteBashKey, tools: ['run'] }],
          level: 'never',
        },
      });

      await wait(async () => (await linesIn(runsA)).length === 1, 'Office bash app to start task A');

      networkState.officeDown = true;
      networkState.breakOpenOfficeStreams();

      await wait(async () => {
        const opened = await home.api().openChat(chatA, { limit: 20 });
        return opened.run?.waitsFor === 'machine';
      }, 'Home chat A to report waiting for Office');

      letTimePass(90_000);
      await fsp.writeFile(releaseA, 'go\n', 'utf8');
      await wait(async () => (await finishedOnOffice()).length === 1, 'Office to persist finished answer A while line is gone');

      await office.run(async () => {
        const { stopFleetRuntime } = home.part<typeof import('@/backend/services/fleet/runtime')>(
          'backend/services/fleet/runtime',
        );
        const { mcpService } = home.part<typeof import('@/backend/services/mcp')>('backend/services/mcp');
        const { resetKeptAppCallsMemory } = home.part<typeof import('@/backend/services/fleet/keptAppCalls')>(
          'backend/services/fleet/keptAppCalls',
        );
        stopFleetRuntime();
        await mcpService.disconnectAll('this computer closes');
        await resetKeptAppCallsMemory();
      });

      letTimePass(60_000);
      await office.run(async () => {
        const { sweepAllKeptAppCalls } = home.part<typeof import('@/backend/services/fleet/keptAppCalls')>(
          'backend/services/fleet/keptAppCalls',
        );
        await sweepAllKeptAppCalls();
      });
      expect((await keptFilesOnOffice()).length).toBe(1);

      networkState.officeDown = false;
      await home.rest();

      const talkA = (await home.api().messages(chatA, { limit: 30 })).messages.map(textOf).join('\n');
      expect(talkA).toContain('Home received OFFICE_APP_SURVIVED_LINE_GONE from Office.');
      expect(talkA).not.toContain('outcome is unknown');
      expect(talkA).not.toContain('nobody knows whether it finished');
      expect(await linesIn(runsA)).toEqual(['run']);
      await wait(async () => (await keptFilesOnOffice()).length === 0, 'Office to clean up answer A once Home took it');

      const runsB = path.join(officeProjectsRoot, nextId('runs-b') + '.txt');
      const releaseB = path.join(officeProjectsRoot, nextId('release-b') + '.txt');
      const taskB = await gatedNodeCommand(runsB, releaseB, 'OFFICE_APP_AFTER_HOME_RESTART');
      homeAi.reply(
        turn => turn.includes('Run long task B across Home restart') && !turn.includes('OFFICE_APP_AFTER_HOME_RESTART'),
        (_turn, tools) => ({
          calls: [
            {
              name: toolNamed(tools, 'run'),
              args: {
                command: taskB,
                cwd: officeProjectsRoot,
                yieldAfter: -1,
              },
            },
          ],
        }),
      );
      homeAi.reply(
        turn => turn.includes('OFFICE_APP_AFTER_HOME_RESTART'),
        'Home resumed and received OFFICE_APP_AFTER_HOME_RESTART.',
      );

      const chatB = nextId('fleet-app-home-restart');
      await home.api().sendMessage(chatB, {
        clientId: 'ahr-1',
        text: 'Run long task B across Home restart',
        when: 'now',
        setup: {
          answerer: { kind: 'ai', id: 'played', name: 'Played' },
          apps: [{ server: remoteBashKey, tools: ['run'] }],
          level: 'never',
        },
      });

      await wait(async () => (await linesIn(runsB)).length === 1, 'Office bash app to start task B');
      networkState.officeDown = true;
      networkState.breakOpenOfficeStreams();
      await fsp.writeFile(releaseB, 'go\n', 'utf8');
      await wait(async () => (await finishedOnOffice()).length === 1, 'Office to persist finished answer B');

      await restartHome();
      networkState.officeDown = false;
      await home.rest();

      const talkB = (await home.api().messages(chatB, { limit: 30 })).messages.map(textOf).join('\n');
      expect(talkB).toContain('Home resumed and received OFFICE_APP_AFTER_HOME_RESTART.');
      expect(talkB).not.toContain('nobody knows whether it finished');
      expect(talkB).not.toContain('outcome is unknown');
      expect(await linesIn(runsB)).toEqual(['run']);
      await wait(async () => (await keptFilesOnOffice()).length === 0, 'Office to clean up answer B once resumed Home took it');

      const runsC = path.join(officeProjectsRoot, nextId('runs-c') + '.txt');
      const releaseC = path.join(officeProjectsRoot, nextId('release-c') + '.txt');
      const pidFileC = path.join(officeProjectsRoot, nextId('pid-c') + '.txt');
      const taskC = await gatedNodeCommand(runsC, releaseC, 'NEVER_FINISHED', pidFileC);

      homeAi.reply(
        turn => turn.includes('Run task C then Stop while line is gone'),
        (_turn, tools) => ({
          calls: [
            {
              name: toolNamed(tools, 'run'),
              args: {
                command: taskC,
                cwd: officeProjectsRoot,
                yieldAfter: -1,
              },
            },
          ],
        }),
      );

      const chatC = nextId('fleet-app-stop-offline');
      await home.api().sendMessage(chatC, {
        clientId: 'aso-1',
        text: 'Run task C then Stop while line is gone',
        when: 'now',
        setup: {
          answerer: { kind: 'ai', id: 'played', name: 'Played' },
          apps: [{ server: remoteBashKey, tools: ['run'] }],
          level: 'never',
        },
      });

      let pidC = 0;
      await wait(async () => {
        const raw = await fsp.readFile(pidFileC, 'utf8').catch(() => '');
        const parsed = Number(raw.trim());
        if (Number.isInteger(parsed) && parsed > 0 && isRunning(parsed)) {
          pidC = parsed;
          return true;
        }
        return false;
      }, 'Office bash child process C to report its live pid');

      networkState.officeDown = true;
      networkState.breakOpenOfficeStreams();

      await wait(async () => {
        const opened = await home.api().openChat(chatC, { limit: 20 });
        return opened.run?.waitsFor === 'machine';
      }, 'Home chat C to report waiting for Office before Stop');

      const runC = (await home.api().openChat(chatC, { limit: 20 })).run!;
      await home.api().stopChat(chatC, { run: runC.id, messages: [] });
      await wait(async () => (await home.api().openChat(chatC, { limit: 20 })).run === undefined, 'Home chat C to stop locally');
      expect(isRunning(pidC)).toBe(true);

      networkState.officeDown = false;
      await wait(() => !isRunning(pidC), 'Office child process C to be stopped once Home and Office see each other again');
      await wait(async () => (await keptFilesOnOffice()).length === 0, 'Office to have no kept answer for stopped task C');

      const runsD = path.join(officeProjectsRoot, nextId('runs-d') + '.txt');
      const releaseD = path.join(officeProjectsRoot, nextId('release-d') + '.txt');
      const taskD = await gatedNodeCommand(runsD, releaseD, 'STOPPED_ACROSS_RESTART');
      homeAi.reply(
        turn => turn.includes('Run task D then Stop and restart Home'),
        (_turn, tools) => ({
          calls: [
            {
              name: toolNamed(tools, 'run'),
              args: {
                command: taskD,
                cwd: officeProjectsRoot,
                yieldAfter: -1,
              },
            },
          ],
        }),
      );
      const chatD = nextId('fleet-app-stop-restart');
      await home.api().sendMessage(chatD, {
        clientId: 'asr-1',
        text: 'Run task D then Stop and restart Home',
        when: 'now',
        setup: {
          answerer: { kind: 'ai', id: 'played', name: 'Played' },
          apps: [{ server: remoteBashKey, tools: ['run'] }],
          level: 'never',
        },
      });
      await wait(async () => (await linesIn(runsD)).length === 1, 'Office bash app to start task D');
      networkState.officeDown = true;
      networkState.breakOpenOfficeStreams();
      await fsp.writeFile(releaseD, 'go\n', 'utf8');
      await wait(async () => (await finishedOnOffice()).length === 1, 'Office to keep task D while line is gone');
      const runD = (await home.api().openChat(chatD, { limit: 20 })).run!;
      await home.api().stopChat(chatD, { run: runD.id, messages: [] });
      await wait(async () => (await home.api().openChat(chatD, { limit: 20 })).run === undefined, 'Home chat D to stop locally');
      await restartHome();
      expect((await keptFilesOnOffice()).length).toBe(1);
      networkState.officeDown = false;
      await wait(async () => (await keptFilesOnOffice()).length === 0, 'restarted Home to deliver unheard stop to Office');
    },
  },
];

describe('everyday work across linked machines', () => {
  it.each(rows)('$what ($state)', async ({ run }) => {
    await run();
  });
});