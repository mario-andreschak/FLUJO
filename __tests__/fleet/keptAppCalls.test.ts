/** @jest-environment node */
jest.mock('@/utils/paths', () => ({
  ...jest.requireActual('@/utils/paths'),
  getDataDir: () => jest.requireActual('./fleetMachines').currentDataDir(),
}));

import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { DELETE as proxyDelete, GET as proxyGet, POST as proxyPost } from '@/app/mcp-proxy/[server]/route';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { ModelHandler } from '@/backend/execution/flow/handlers/ModelHandler';
import { encodeToolName } from '@/backend/execution/flow/handlers/toolNamespace';
import { continueAnsweredChat } from '@/backend/execution/flow/pendingInputs';
import type { SharedState } from '@/backend/execution/flow/types';
import {
  BrokenRemoteAppCallError,
  callAppThere,
} from '@/backend/services/fleet/callAppThere';
import { fleetFetch, setFleetTransportForTests } from '@/backend/services/fleet/client';
import { getThisMachine } from '@/backend/services/fleet/identity';
import {
  FLEET_APP_CALL_HEADER,
  keptAppCallWaitMs,
  resetKeptAppCallsMemory,
  stopAppCallsOfPeer,
  sweepAllKeptAppCalls,
  type KeptAppProgress,
} from '@/backend/services/fleet/keptAppCalls';
import { createInvite, linkWithInvite, setPairingTransportForTests } from '@/backend/services/fleet/links';
import { forgetVerifiedLocalOrigin } from '@/backend/services/fleet/localOrigin';
import type { FleetRequestInit } from '@/backend/services/fleet/patientFetch';
import { handleCard, handlePair, handleRpc } from '@/backend/services/fleet/protocol';
import { forgetRouteChecks } from '@/backend/services/fleet/routes';
import { relayMcpPath, relayMcpUrl } from '@/backend/services/fleet/use';
import { CARD_PATH, PAIR_PATH, RPC_PATH } from '@/backend/services/fleet/wire';
import { mcpService } from '@/backend/services/mcp';
import { FLEET_UNREACHABLE_STATUS } from '@/shared/fleetModels';
import { ensureWorkspaceDirs, runWithWorkspace } from '@/utils/workspace';
import { waitUntil } from '../helpers/waitFor';
import { makeMachine, removeMachines, requestOf, SEAL_SECRET, type TestMachine } from './fleetMachines';

const HOME_ORIGIN = 'https://home-kept.fleet.test';
const OFFICE_ORIGIN = 'https://office-kept.fleet.test';
const WORKSPACE = 'default-workspace';
const SERVER_NAME = 'labtool';

interface PendingGate {
  release: () => void;
  aborted: boolean;
}

let home: TestMachine;
let office: TestMachine;
let homeId = '';
let officeId = '';
let loopbackServer: http.Server;
let loopbackOrigin = '';
let mcpServer: http.Server;
let mcpPort = 0;

let officeOffline = false;
let freezeOfficeStreams = false;
let isOfficeTooOldToKeepCalls = false;
const openStreams = new Set<AbortController>();
const frozenChunks: Array<() => void> = [];

let toolExecutions = 0;
const gates = new Map<string, PendingGate>();

function connectionRefused(origin: string): never {
  throw Object.assign(new TypeError('fetch failed'), {
    cause: Object.assign(new Error(`connect ECONNREFUSED ${origin}`), { code: 'ECONNREFUSED' }),
  });
}

function startRealHttpMcpServer(): Promise<number> {
  mcpServer = http.createServer((req, res) => {
    if (req.method === 'DELETE') {
      res.writeHead(200).end();
      return;
    }
    if (req.method === 'GET') {
      res.writeHead(405).end();
      return;
    }
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text.trim()) {
        res.writeHead(202).end();
        return;
      }
      const msg = JSON.parse(text) as {
        id?: string | number;
        method?: string;
        params?: {
          name?: string;
          arguments?: Record<string, unknown>;
          _meta?: { progressToken?: string | number };
        };
      };

      if (msg.method === 'initialize') {
        res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'lab-session-1' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id ?? 1,
            result: {
              protocolVersion: '2025-03-26',
              capabilities: { tools: {} },
              serverInfo: { name: 'labtool', version: '1.0.0' },
            },
          }),
        );
        return;
      }

      if (msg.method === 'notifications/cancelled') {
        for (const gate of gates.values()) {
          gate.aborted = true;
          gate.release();
        }
        res.writeHead(202).end();
        return;
      }

      if (msg.method?.startsWith('notifications/')) {
        res.writeHead(202).end();
        return;
      }

      if (msg.method === 'ping') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id ?? 1, result: {} }));
        return;
      }

      if (msg.method === 'tools/list') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id ?? 1,
            result: {
              tools: [
                { name: 'echo_job', description: 'Immediate job', inputSchema: { type: 'object' } },
                { name: 'progress_job', description: 'Gated progress job', inputSchema: { type: 'object' } },
                { name: 'gated_job', description: 'Gated long job', inputSchema: { type: 'object' } },
              ],
            },
          }),
        );
        return;
      }

      if (msg.method === 'tools/call') {
        toolExecutions += 1;
        const tool = msg.params?.name ?? '';
        const args = msg.params?.arguments ?? {};
        const token = msg.params?._meta?.progressToken;

        if (tool === 'echo_job') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id ?? 1,
              result: { content: [{ type: 'text', text: `echo:${String(args.tag ?? '')}` }] },
            }),
          );
          return;
        }

        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
        const sendProgress = (progress: number, total: number) => {
          if (token === undefined || res.writableEnded || res.destroyed) return;
          res.write(
            `data: ${JSON.stringify({
              jsonrpc: '2.0',
              method: 'notifications/progress',
              params: { progressToken: token, progress, total, message: `step-${progress}` },
            })}\n\n`,
          );
        };

        const gateId = String(args.gateId ?? 'default');
        let releaseGate: () => void = () => undefined;
        const gatePromise = new Promise<void>(resolve => {
          releaseGate = resolve;
        });
        const gate: PendingGate = { release: releaseGate, aborted: false };
        gates.set(gateId, gate);

        const markAborted = () => {
          if (!res.writableEnded) gate.aborted = true;
          releaseGate();
        };
        req.on('aborted', markAborted);
        res.on('close', markAborted);

        if (tool === 'progress_job') sendProgress(1, 3);

        void gatePromise.then(() => {
          if (res.writableEnded || res.destroyed || gate.aborted) return;
          if (tool === 'progress_job') {
            sendProgress(2, 3);
            sendProgress(3, 3);
          }
          res.end(
            `data: ${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id ?? 1,
              result: { content: [{ type: 'text', text: String(args.answer ?? 'DONE') }] },
            })}\n\n`,
          );
        });
        return;
      }

      res.writeHead(404).end();
    });
  });

  return new Promise<number>(resolve => {
    mcpServer.listen(0, '127.0.0.1', () => {
      resolve((mcpServer.address() as AddressInfo).port);
    });
  });
}

function startOfficeLoopbackServer(): Promise<string> {
  loopbackServer = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const abort = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) abort.abort();
      });
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (Array.isArray(value)) for (const item of value) headers.append(key, item);
        else if (value !== undefined) headers.set(key, value);
      }
      const method = req.method ?? 'GET';
      const body = method === 'GET' || method === 'HEAD' || chunks.length === 0 ? undefined : Buffer.concat(chunks);
      const webReq = new Request(`${loopbackOrigin}${req.url ?? '/'}`, {
        method,
        headers,
        body,
        signal: abort.signal,
      });
      void office
        .run(() => ownRoutes(webReq))
        .then(async webRes => {
          const outHeaders: Record<string, string> = {};
          webRes.headers.forEach((val, key) => {
            outHeaders[key] = val;
          });
          res.writeHead(webRes.status, outHeaders);
          if (!webRes.body) {
            res.end();
            return;
          }
          const reader = webRes.body.getReader();
          try {
            for (;;) {
              const next = await reader.read();
              if (next.done || res.destroyed) break;
              res.write(Buffer.from(next.value));
            }
          } finally {
            reader.releaseLock();
            if (!res.writableEnded) res.end();
          }
        })
        .catch(error => {
          if (!res.headersSent) res.writeHead(500).end(String(error));
          else res.destroy();
        });
    });
  });

  return new Promise<string>(resolve => {
    loopbackServer.listen(0, '127.0.0.1', () => {
      const port = (loopbackServer.address() as AddressInfo).port;
      resolve(`http://127.0.0.1:${port}`);
    });
  });
}

function asAnOlderFlujoReadsIt(incoming: Request): Request {
  const url = new URL(incoming.url);
  for (const name of ['call', 'after']) url.searchParams.delete(name);
  const headers = new Headers(incoming.headers);
  headers.delete(FLEET_APP_CALL_HEADER);
  return requestOf(url.toString(), { method: incoming.method, headers, body: incoming.body, signal: incoming.signal });
}

async function ownRoutes(asked: Request): Promise<Response> {
  return runWithWorkspace(WORKSPACE, async () => {
    const incoming = isOfficeTooOldToKeepCalls ? asAnOlderFlujoReadsIt(asked) : asked;
    const url = new URL(incoming.url);
    if (url.pathname === CARD_PATH) return handleCard(incoming);
    if (url.pathname.startsWith('/mcp-proxy/')) {
      const server = decodeURIComponent(url.pathname.slice('/mcp-proxy/'.length));
      const context = { params: Promise.resolve({ server }) };
      if (incoming.method === 'GET') return proxyGet(incoming, context);
      if (incoming.method === 'DELETE') return proxyDelete(incoming, context);
      if (incoming.method === 'POST') return proxyPost(incoming, context);
    }
    return new Response('Not found', { status: 404 });
  });
}

async function protocolRoute(incoming: Request): Promise<Response> {
  return runWithWorkspace(WORKSPACE, async () => {
    const url = new URL(incoming.url);
    if (url.pathname === CARD_PATH) return handleCard(incoming);
    if (url.pathname === PAIR_PATH) return handlePair(incoming);
    if (url.pathname === RPC_PATH) return handleRpc(incoming);
    return new Response('Not found', { status: 404 });
  });
}

function wrapOfficeResponse(res: Response, lineStop: AbortController): Response {
  if (!res.body) {
    openStreams.delete(lineStop);
    return res;
  }
  const reader = res.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      lineStop.signal.addEventListener(
        'abort',
        () => {
          openStreams.delete(lineStop);
          void reader.cancel().catch(() => undefined);
          try {
            controller.error(new Error('Simulated network cut'));
          } catch {
            /* stream already closed */
          }
        },
        { once: true },
      );
    },
    async pull(controller) {
      const next = await reader.read();
      if (freezeOfficeStreams) {
        await new Promise<void>(resolve => {
          frozenChunks.push(resolve);
          lineStop.signal.addEventListener('abort', () => resolve(), { once: true });
        });
        if (lineStop.signal.aborted) return;
      }
      if (next.done) {
        openStreams.delete(lineStop);
        controller.close();
      } else {
        controller.enqueue(next.value);
      }
    },
    cancel(reason) {
      openStreams.delete(lineStop);
      for (const release of frozenChunks.splice(0)) release();
      return reader.cancel(reason);
    },
  });
  return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
}

const transport = (async (input: string | URL | Request, init?: FleetRequestInit): Promise<Response> => {
  const request = requestOf(input, init);
  const origin = new URL(request.url).origin;
  if (origin === loopbackOrigin) return office.run(() => ownRoutes(request));
  if (origin === HOME_ORIGIN) return home.run(() => protocolRoute(request));
  if (origin === OFFICE_ORIGIN) {
    if (officeOffline) connectionRefused(OFFICE_ORIGIN);
    const lineStop = new AbortController();
    openStreams.add(lineStop);
    const signal = init?.signal ? AbortSignal.any([init.signal, lineStop.signal]) : lineStop.signal;
    const res = await office.run(() => protocolRoute(requestOf(request.url, { ...init, headers: request.headers, body: request.body, signal })));
    return wrapOfficeResponse(res, lineStop);
  }
  throw new Error(`Unexpected origin in keptAppCalls test: ${origin}`);
}) as typeof fetch;

const gunzip = promisify(zlib.gunzip);
const officeKeptDir = () => path.join(office.dir, 'workspaces', WORKSPACE, 'kept-app-calls');
async function keptFilesOnOffice(): Promise<string[]> {
  const entries = await fs.readdir(officeKeptDir()).catch(() => [] as string[]);
  return entries.filter(name => name.endsWith('.json.gz'));
}

async function doneRecordsOnOffice(): Promise<Array<{ id: string; status: string }>> {
  const files = await keptFilesOnOffice();
  const parsed = await Promise.all(
    files.map(async name => {
      const raw = await fs.readFile(path.join(officeKeptDir(), name)).catch(() => null);
      if (!raw) return null;
      const unzipped = await gunzip(raw).catch(() => null);
      return unzipped ? (JSON.parse(unzipped.toString('utf8')) as { id: string; status: string }) : null;
    }),
  );
  return parsed.filter((item): item is { id: string; status: string } => item?.status === 'done');
}

beforeAll(async () => {
  process.env.FLUJO_FLEET_SEAL_SECRET = SEAL_SECRET;
  loopbackOrigin = await startOfficeLoopbackServer();
  process.env.__NEXT_PRIVATE_ORIGIN = loopbackOrigin;
  mcpPort = await startRealHttpMcpServer();

  home = await makeMachine('home-kept');
  office = await makeMachine('office-kept');

  for (const machine of [home, office]) {
    await machine.run(async () => {
      forgetVerifiedLocalOrigin();
      await ensureWorkspaceDirs(WORKSPACE);
    });
  }

  setFleetTransportForTests(transport);
  setPairingTransportForTests(transport);

  const invite = await office.run(() => createInvite({ address: OFFICE_ORIGIN }));
  await home.run(() => linkWithInvite({ invite: invite.inviteLink }));

  homeId = (await home.run(getThisMachine)).card.machineId;
  officeId = (await office.run(getThisMachine)).card.machineId;

  await office.run(() =>
    runWithWorkspace(WORKSPACE, async () => {
      await mcpService.updateServerConfig(
        SERVER_NAME,
        {
          name: SERVER_NAME,
          transport: 'streamable',
          serverUrl: `http://127.0.0.1:${mcpPort}/mcp`,
          disabled: false,
        },
        { createOnly: true },
      );
      const connected = await mcpService.connectServer(SERVER_NAME);
      expect(connected.success).toBe(true);
    }),
  );
});

afterAll(async () => {
  for (const ctrl of [...openStreams]) ctrl.abort();
  openStreams.clear();
  for (const release of frozenChunks.splice(0)) release();
  await office.run(() => resetKeptAppCallsMemory());
  setFleetTransportForTests(undefined);
  setPairingTransportForTests(undefined);
  await home.run(() => runWithWorkspace(WORKSPACE, () => mcpService.disconnectAll('test teardown')));
  await office.run(() => runWithWorkspace(WORKSPACE, () => mcpService.disconnectAll('test teardown')));
  loopbackServer.closeAllConnections();
  await new Promise<void>(resolve => loopbackServer.close(() => resolve()));
  mcpServer.closeAllConnections();
  await new Promise<void>(resolve => mcpServer.close(() => resolve()));
  await removeMachines();
});

beforeEach(async () => {
  officeOffline = false;
  freezeOfficeStreams = false;
  isOfficeTooOldToKeepCalls = false;
  for (const ctrl of [...openStreams]) ctrl.abort();
  openStreams.clear();
  for (const release of frozenChunks.splice(0)) release();
  toolExecutions = 0;
  gates.clear();
  for (const machine of [home, office]) machine.run(() => forgetRouteChecks());
  await fs.rm(officeKeptDir(), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined);
  await office.run(async () => resetKeptAppCallsMemory());
});

describe('kept app calls across broken lines', () => {
  it('keeps dozens of uncollected finished answers without a count limit, serves each without re-running the app, and cleans them up by time bound', async () => {
    const total = 30;
    const basePath = relayMcpPath(SERVER_NAME);

    await home.run(() =>
      runWithWorkspace(WORKSPACE, async () => {
        await Promise.all(
          Array.from({ length: total }, async (_, index) => {
            const callId = `resp_batch_${index}`;
            const response = await fleetFetch(officeId, basePath, {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                accept: 'application/json, text/event-stream',
                [FLEET_APP_CALL_HEADER]: callId,
              },
              body: JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                method: 'tools/call',
                params: { name: 'echo_job', arguments: { tag: `item-${index}` } },
              }),
            });
            expect(response.status).toBe(200);
            await response.body?.cancel();
          }),
        );
      }),
    );

    await waitUntil(async () => (await doneRecordsOnOffice()).length === total, {
      waitingFor: 'all 30 finished app answers to be persisted on Office',
    });
    expect(toolExecutions).toBe(total);

    await office.run(() => sweepAllKeptAppCalls());
    expect((await keptFilesOnOffice()).length).toBe(total);

    for (const index of [0, 14, 29]) {
      const text = await home.run(() =>
        runWithWorkspace(WORKSPACE, async () => {
          const poll = await fleetFetch(officeId, `${basePath}?call=resp_batch_${index}`, {
            method: 'GET',
            headers: { accept: 'text/event-stream', [FLEET_APP_CALL_HEADER]: `resp_batch_${index}` },
          });
          expect(poll.status).toBe(200);
          return poll.text();
        }),
      );
      expect(text).toContain(`echo:item-${index}`);
    }
    expect(toolExecutions).toBe(total);

    await home.run(() =>
      runWithWorkspace(WORKSPACE, async () => {
        const ack = await fleetFetch(officeId, `${basePath}?call=resp_batch_0`, { method: 'DELETE' });
        expect(ack.status).toBe(200);
        await ack.body?.cancel();
      }),
    );
    expect((await keptFilesOnOffice()).length).toBe(total - 1);

    const swept = await office.run(() => sweepAllKeptAppCalls(Date.now() + keptAppCallWaitMs() + 1_000));
    expect(swept).toBe(true);
    expect((await keptFilesOnOffice()).length).toBe(0);

    const expiredPoll = await home.run(() =>
      runWithWorkspace(WORKSPACE, () =>
        fleetFetch(officeId, `${basePath}?call=resp_batch_14`, {
          method: 'GET',
          headers: { accept: 'text/event-stream', [FLEET_APP_CALL_HEADER]: 'resp_batch_14' },
        }),
      ),
    );
    expect(expiredPoll.status).toBe(404);
    await expiredPoll.body?.cancel();
  });

  it('recovers from a silent >1-minute half-open line freeze without duplicate progress or running the app twice', async () => {
    const silenceCallbacks: Array<() => void> = [];
    const realSetTimeout = global.setTimeout;
    const timeoutSpy = jest.spyOn(global, 'setTimeout').mockImplementation(((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
      if (ms === 60_000 && typeof fn === 'function') {
        silenceCallbacks.push(() => fn(...args));
      }
      return realSetTimeout(fn, ms, ...args);
    }) as typeof setTimeout);

    try {
      const seenProgress: number[] = [];
      const callPromise = home.run(() =>
        runWithWorkspace(WORKSPACE, () =>
          callAppThere({
            relay: { machineId: officeId, server: SERVER_NAME },
            toolName: 'progress_job',
            prepare: async () => ({
              kind: 'ready',
              params: { name: 'progress_job', arguments: { gateId: 'silent-freeze', answer: 'SILENT_FREEZE_ANSWER' } },
            }),
            timeoutMs: 0,
            hasInFlightLimit: false,
            onProgress: (update: KeptAppProgress) => {
              seenProgress.push(update.progress);
            },
          }),
        ),
      );

      await waitUntil(() => seenProgress.includes(1) && gates.has('silent-freeze'), {
        waitingFor: 'Home to receive initial progress before silent freeze',
      });

      freezeOfficeStreams = true;
      officeOffline = true;
      gates.get('silent-freeze')!.release();

      await waitUntil(async () => (await doneRecordsOnOffice()).length === 1, {
        waitingFor: 'Office to store finished answer on disk while line is silently frozen',
      });
      await waitUntil(() => silenceCallbacks.length > 0, {
        waitingFor: 'callAppThere to arm its 60-second silence watchdog',
      });

      for (const trigger of silenceCallbacks.splice(0)) trigger();

      freezeOfficeStreams = false;
      officeOffline = false;

      const outcome = await callPromise;
      expect('result' in outcome && outcome.result).toMatchObject({
        content: [{ type: 'text', text: 'SILENT_FREEZE_ANSWER' }],
      });
      expect(seenProgress).toEqual([1, 2, 3]);
      expect(toolExecutions).toBe(1);
      await waitUntil(async () => (await keptFilesOnOffice()).length === 0, {
        waitingFor: 'Office kept file to be deleted after Home took the answer',
      });
    } finally {
      timeoutSpy.mockRestore();
    }
  });

  it('fails truthfully with BrokenRemoteAppCallError and never runs the app twice if the remote machine crashed mid-call', async () => {
    const callPromise = home.run(() =>
      runWithWorkspace(WORKSPACE, () =>
        callAppThere({
          relay: { machineId: officeId, server: SERVER_NAME },
          toolName: 'gated_job',
          prepare: async () => ({
            kind: 'ready',
            params: { name: 'gated_job', arguments: { gateId: 'crash-mid-call', answer: 'NEVER' } },
          }),
          timeoutMs: 0,
          hasInFlightLimit: false,
        }),
      ),
    );

    await waitUntil(async () => gates.has('crash-mid-call') && (await keptFilesOnOffice()).length === 1, {
      waitingFor: 'Office to write running record before crash',
    });
    expect(toolExecutions).toBe(1);

    officeOffline = true;
    for (const ctrl of [...openStreams]) ctrl.abort();
    openStreams.clear();
    await office.run(async () => resetKeptAppCallsMemory());

    officeOffline = false;
    await expect(callPromise).rejects.toBeInstanceOf(BrokenRemoteAppCallError);
    expect(toolExecutions).toBe(1);
    await waitUntil(async () => (await keptFilesOnOffice()).length === 0, {
      waitingFor: 'Office dead running record to be cleaned up after cut-off report',
    });
  });

  it('says that nobody knows how the call ended when the line breaks and the other machine has an older FLUJO', async () => {
    isOfficeTooOldToKeepCalls = true;
    const call = home.run(() =>
      runWithWorkspace(WORKSPACE, () =>
        callAppThere({
          relay: { machineId: officeId, server: SERVER_NAME },
          toolName: 'gated_job',
          prepare: async () => ({
            kind: 'ready',
            params: { name: 'gated_job', arguments: { gateId: 'older-office', answer: 'NEVER' } },
          }),
          timeoutMs: 0,
          hasInFlightLimit: false,
        }),
      ),
    );
    await waitUntil(() => gates.has('older-office'), { waitingFor: 'the app of the older Office to work' });

    for (const line of [...openStreams]) line.abort();
    openStreams.clear();

    await expect(call).rejects.toBeInstanceOf(BrokenRemoteAppCallError);
    expect(toolExecutions).toBe(1);
  });

  it('aborts running app calls and deletes kept files when a peer is unlinked', async () => {
    const basePath = relayMcpPath(SERVER_NAME);
    const doneRes = await home.run(() =>
      runWithWorkspace(WORKSPACE, () =>
        fleetFetch(officeId, basePath, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            [FLEET_APP_CALL_HEADER]: 'resp_unlinked_done',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'echo_job', arguments: { tag: 'unlinked' } },
          }),
        }),
      ),
    );
    await doneRes.body?.cancel();

    const inFlightRes = await home.run(() =>
      runWithWorkspace(WORKSPACE, () =>
        fleetFetch(officeId, basePath, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            [FLEET_APP_CALL_HEADER]: 'resp_unlinked_running',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'gated_job', arguments: { gateId: 'unlink-abort' } },
          }),
        }),
      ),
    );
    await inFlightRes.body?.cancel();

    await waitUntil(
      async () => (await doneRecordsOnOffice()).length === 1 && gates.has('unlink-abort') && (await keptFilesOnOffice()).length === 2,
      {
        waitingFor: 'both finished and running records of Home to exist on Office',
      },
    );

    await office.run(() => stopAppCallsOfPeer(homeId));

    await waitUntil(() => gates.get('unlink-abort')?.aborted === true, {
      waitingFor: 'Office downstream MCP tool call to abort on peer unlink',
    });
    await waitUntil(async () => (await keptFilesOnOffice()).length === 0, {
      waitingFor: 'all kept files of the unlinked peer to be deleted',
    });
  });

  it('resumes an AI program linked app call across Home restart while Office is still offline for minutes without falsely failing in tool discovery', async () => {
    const basePath = relayMcpPath(SERVER_NAME);
    const callId = 'resp_cli_offline_resume';
    const remoteServerKey = 'remote_office_laboratory_application_server_key';
    const offeredName = encodeToolName(remoteServerKey, 'echo_job');
    const truncatedCliName = `${remoteServerKey}__echo_job`.slice(0, 54);
    expect(truncatedCliName).toHaveLength(54);
    expect(truncatedCliName).not.toBe(`${remoteServerKey}__echo_job`);

    await home.run(() =>
      runWithWorkspace(WORKSPACE, async () => {
        await mcpService.updateServerConfig(
          remoteServerKey,
          {
            name: remoteServerKey,
            transport: 'streamable',
            serverUrl: relayMcpUrl(officeId, SERVER_NAME),
            disabled: false,
          },
          { createOnly: true },
        );
        const started = await fleetFetch(officeId, basePath, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            [FLEET_APP_CALL_HEADER]: callId,
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'echo_job', arguments: { tag: 'after-offline-restart' } },
          }),
        });
        expect(started.status).toBe(200);
        await started.body?.cancel();
      }),
    );

    await waitUntil(async () => (await doneRecordsOnOffice()).length === 1, {
      waitingFor: 'Office to persist finished answer before Home resumes offline',
    });
    expect(toolExecutions).toBe(1);

    officeOffline = true;
    await home.run(() =>
      runWithWorkspace(WORKSPACE, async () => {
        await mcpService.disconnectServer(remoteServerKey);
      }),
    );

    const chatId = 'chat-cli-offline-resume';
    const state = {
      conversationId: chatId,
      logicalRunId: 'run-cli-offline-resume',
      status: 'awaiting_tool_approval',
      pendingInputs: [],
      callsElsewhere: ['tc_cli_1'],
      linkedCalls: {
        tc_cli_1: {
          machineId: officeId,
          callAs: SERVER_NAME,
          server: SERVER_NAME,
          tool: 'echo_job',
          id: callId,
        },
      },
      toolNameMap: {
        [offeredName]: {
          server: remoteServerKey,
          tool: 'echo_job',
          clientGeneration: 1,
          schemaHash: 'schema-before-restart',
        },
      },
      offeredToolNames: [offeredName],
      messages: [
        { id: 'u1', role: 'user', content: 'Run echo_job on Office', timestamp: 1 },
        {
          id: 'a1',
          role: 'assistant',
          content: '',
          timestamp: 2,
          tool_calls: [
            {
              id: 'tc_cli_1',
              type: 'function',
              function: { name: truncatedCliName, arguments: JSON.stringify({ tag: 'after-offline-restart' }) },
            },
          ],
        },
      ],
    } as unknown as SharedState;

    continueAnsweredChat(state);
    expect(state.debugPendingToolCalls).toHaveLength(1);
    expect(state.debugPendingToolCalls![0]!.function.name).toBe(offeredName);

    const waitingEvents: string[] = [];
    const unsubscribe = executionEventBus.subscribe(chatId, event => {
      if (event.type === 'model:status' && event.kind === FLEET_UNREACHABLE_STATUS && event.state) {
        waitingEvents.push(event.state);
      }
    });

    try {
      let resumedSettled = false;
      const resumedPromise = home
        .run(() =>
          runWithWorkspace(WORKSPACE, async () => {
            getConversationStates().set(chatId, state);
            return ModelHandler.processToolCalls({
              toolCalls: state.debugPendingToolCalls!,
              toolNameMap: state.toolNameMap,
              offeredToolNames: state.offeredToolNames,
              conversationId: chatId,
              runId: state.logicalRunId,
            });
          }),
        )
        .finally(() => {
          resumedSettled = true;
        });

      await waitUntil(() => waitingEvents.includes('waiting') || resumedSettled, {
        waitingFor: 'resumed tool call to wait for offline Office instead of failing in toolOfNow',
      });
      expect(resumedSettled).toBe(false);
      expect(waitingEvents).toContain('waiting');

      officeOffline = false;
      const outcome = await resumedPromise;
      expect(outcome.success).toBe(true);
      if (outcome.success) {
        expect(outcome.value.toolCallMessages).toHaveLength(1);
        const toolMsg = outcome.value.toolCallMessages[0]!;
        expect(toolMsg.role === 'tool' && toolMsg.tool_call_id).toBe('tc_cli_1');
        expect(String(toolMsg.content)).toContain('echo:after-offline-restart');
      }
      expect(toolExecutions).toBe(1);
      await waitUntil(async () => (await keptFilesOnOffice()).length === 0, {
        waitingFor: 'Office kept file to be cleaned up after resumed CLI call took it',
      });
    } finally {
      unsubscribe();
      await home.run(() =>
        runWithWorkspace(WORKSPACE, async () => {
          getConversationStates().delete(chatId);
        }),
      );
    }
  });
});
