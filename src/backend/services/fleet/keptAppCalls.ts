import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { holdServers } from '@/backend/services/mcp/mcpLeasePool';
import { MODERN_MCP_BODY_LIMIT } from '@/backend/services/mcp/mcpEraRouting';
import { mcpProtocolError } from '@/backend/services/mcp/protocolErrors';
import { isServerExposed, proxyCallTool } from '@/backend/services/mcp/proxyForward';
import { FLEET_ASK_NOT_KNOWN } from '@/shared/fleetModels';
import { KEEPALIVE_MS } from '@/shared/openaiResponses/sseStream';
import { isStorageError, saveUntilStored } from '@/utils/durableSave';
import { readJsonBodyOr } from '@/utils/http/jsonBody';
import { createLogger } from '@/utils/logger';
import { oneAfterTheOther } from '@/utils/oneAfterTheOther';
import { isNotThere, replaceFileWithRetry, retryTransientFileOperation } from '@/utils/transientFileRetry';
import { DEFAULT_WORKSPACE, getCurrentWorkspace, getWorkspaceDataDir, listWorkspaces, runWithWorkspace, workspaceCacheKey } from '@/utils/workspace';
import { nudgePeer } from './client';
import type { FleetPrincipal } from './internalAuth';
import { LONGEST_CALL_MS } from './patientFetch';
import { installState } from './store';
import { FLEET_APP_CALL_HEADER, FLEET_APP_CALL_KEPT, type KeptAppProgress } from './wire';

export { FLEET_APP_CALL_HEADER, FLEET_APP_CALL_KEPT, type KeptAppProgress };

const log = createLogger('backend/services/fleet/keptAppCalls');

const FILE_END = '.json.gz';
const CALL_NUMBER = /^(?:resp|call)_[A-Za-z0-9_-]{1,128}$/;

export const isAppCallNumber = (value: unknown): value is string =>
  typeof value === 'string' && CALL_NUMBER.test(value);

export function keptAppCallWaitMs(): number {
  return LONGEST_CALL_MS;
}

export type KeptAppOutcome =
  | { kind: 'result'; result: CallToolResult }
  | { kind: 'protocol-error'; code: number; message: string; data?: unknown };

type StoredAppCall =
  | {
      id: string;
      peerId: string;
      server: string;
      status: 'running';
      ownerId: string;
      startedAt: number;
    }
  | {
      id: string;
      peerId: string;
      server: string;
      status: 'done';
      finishedAt: number;
      progress?: KeptAppProgress[];
      outcome: KeptAppOutcome;
    };

interface RunningAppCall {
  key: string;
  id: string;
  peerId: string;
  server: string;
  abort: AbortController;
  progress: KeptAppProgress[];
  listeners: Set<(update: KeptAppProgress) => void>;
  settled: Promise<KeptAppOutcome | null>;
}

interface UnsavedEntry {
  slot: string;
  peerId: string;
  record: StoredAppCall;
  stop: AbortController;
  saved: Promise<void>;
}

interface KeptAppCallsState {
  generation: string;
  starting: Map<string, Promise<unknown>>;
  running: Map<string, RunningAppCall>;
  unsaved: Map<string, UnsavedEntry>;
  stopped: Map<string, number>;
}

const createState = (): KeptAppCallsState => ({
  generation: randomUUID(),
  starting: new Map(),
  running: new Map(),
  unsaved: new Map(),
  stopped: new Map(),
});

const state = (): KeptAppCallsState => installState<KeptAppCallsState>('keptAppCalls', createState);

export async function resetKeptAppCallsMemory(): Promise<void> {
  const current = state();
  current.generation = randomUUID();
  const inFlight = [...current.running.values()];
  for (const live of inFlight) live.abort.abort(new Error('Reset kept app calls memory'));
  for (const entry of current.unsaved.values()) entry.stop.abort();
  current.starting.clear();
  current.running.clear();
  current.unsaved.clear();
  current.stopped.clear();
  await Promise.allSettled(inFlight.map(live => live.settled));
}

const directory = () => path.join(getWorkspaceDataDir(), 'kept-app-calls');
const digest = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 24);
const slotOf = (peerId: string, server: string, id: string) => `${digest(peerId)}-${digest(server)}-${digest(id)}`;
const keyOf = (peerId: string, server: string, id: string) =>
  workspaceCacheKey('fleet-app-call', JSON.stringify([peerId, server, id]));
const fileNameOf = (expiresAt: number, slot: string) => `${expiresAt}-${slot}${FILE_END}`;
const isExpired = (name: string, now = Date.now()) => !(Number(name.split('-', 1)[0]) > now);
const matchesSlot = (slot: string) => (name: string) => name.endsWith(`-${slot}${FILE_END}`);
const matchesPeer = (peerId: string) => {
  const peerDigest = digest(peerId);
  return (name: string) => name.endsWith(FILE_END) && name.split('-')[1] === peerDigest;
};

async function listFiles(): Promise<string[]> {
  try {
    return await retryTransientFileOperation(() => fs.readdir(directory()), { label: 'kept-app-call-list' });
  } catch (error) {
    if (isNotThere(error)) return [];
    throw error;
  }
}

async function writeRecordFile(file: string, record: StoredAppCall): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID().slice(0, 8)}.tmp`;
  try {
    await pipeline(Readable.from([JSON.stringify(record)]), createGzip(), createWriteStream(temporary, { flush: true }));
    await replaceFileWithRetry(temporary, file, { label: 'kept-app-call-replace' });
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function readRecordFile(file: string): Promise<StoredAppCall | undefined> {
  try {
    return await retryTransientFileOperation(async () => {
      const chunks: Buffer[] = [];
      await pipeline(createReadStream(file), createGunzip(), async (source: AsyncIterable<Buffer>) => {
        for await (const chunk of source) chunks.push(chunk);
      });
      return JSON.parse(Buffer.concat(chunks).toString('utf8')) as StoredAppCall;
    }, { label: 'kept-app-call-read' });
  } catch (error) {
    if (isNotThere(error)) return undefined;
    if (isStorageError(error)) throw error;
    log.warn('A kept app call answer on disk is unreadable', { error });
    return undefined;
  }
}

async function removeMatchingFiles(matches: (name: string) => boolean, keepFile?: string): Promise<boolean> {
  const current = state();
  const dir = directory();
  for (const [file, entry] of [...current.unsaved]) {
    if (path.dirname(file) !== dir || file === keepFile || !matches(path.basename(file))) continue;
    entry.stop.abort();
    current.unsaved.delete(file);
    await entry.saved;
  }
  const names = await listFiles().catch((error): string[] => {
    log.warn('Could not list kept app calls to clean up', { error });
    return [];
  });
  const targets = names.filter(name => name.endsWith(FILE_END) && matches(name) && path.join(dir, name) !== keepFile);
  await Promise.all(targets.map(async name => {
    try {
      await retryTransientFileOperation(() => fs.rm(path.join(dir, name), { force: true }), { label: 'kept-app-call-delete' });
    } catch (error) {
      log.warn('Could not delete a kept app call file', { error });
    }
  }));
  return targets.length > 0;
}

function sweepStopped(now = Date.now()): void {
  const current = state();
  const ttl = keptAppCallWaitMs();
  for (const [key, at] of current.stopped) {
    if (now - at >= ttl) current.stopped.delete(key);
  }
}

export async function sweepExpiredAppCalls(now = Date.now()): Promise<boolean> {
  sweepStopped(now);
  return removeMatchingFiles(name => isExpired(name, now));
}

export async function sweepAllKeptAppCalls(now = Date.now()): Promise<boolean> {
  sweepStopped(now);
  const workspaces = new Set<string>([
    DEFAULT_WORKSPACE,
    ...(await listWorkspaces().catch(() => [])).map(entry => entry.name),
  ]);
  const outcomes = await Promise.all([...workspaces].map(workspace =>
    runWithWorkspace(workspace, () => removeMatchingFiles(name => isExpired(name, now)))));
  return outcomes.some(Boolean);
}

async function storeRecord(record: StoredAppCall, waitImmediate: boolean): Promise<void> {
  void sweepExpiredAppCalls();
  const current = state();
  const slot = slotOf(record.peerId, record.server, record.id);
  const ttl = keptAppCallWaitMs();
  const file = path.join(directory(), fileNameOf(Date.now() + ttl, slot));
  if (waitImmediate) {
    try {
      await writeRecordFile(file, record);
      await removeMatchingFiles(matchesSlot(slot), file);
      return;
    } catch (error) {
      if (!isStorageError(error)) throw error;
    }
  }
  const stop = new AbortController();
  const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(ttl)]);
  const saved = saveUntilStored(async () => {
    await writeRecordFile(file, record);
    await removeMatchingFiles(matchesSlot(slot), file);
  }, { kind: 'answer', id: record.id, signal })
    .catch(error => log.warn('A kept app call could not be stored on disk', { id: record.id, error }))
    .finally(() => {
      if (current.unsaved.get(file)?.stop === stop) current.unsaved.delete(file);
    });
  current.unsaved.set(file, { slot, peerId: record.peerId, record, stop, saved });
}

async function readStored(peerId: string, server: string, id: string): Promise<StoredAppCall | undefined> {
  const current = state();
  const dir = directory();
  const slot = slotOf(peerId, server, id);
  const isThisSlot = matchesSlot(slot);
  const now = Date.now();
  const unsavedMatches = [...current.unsaved.entries()]
    .filter(([file]) => path.dirname(file) === dir && isThisSlot(path.basename(file)) && !isExpired(path.basename(file), now))
    .map(([, entry]) => entry.record);
  const doneInMemory = unsavedMatches.find(entry => entry.status === 'done');
  if (doneInMemory) return doneInMemory;
  const names = (await listFiles()).filter(name => isThisSlot(name) && !isExpired(name, now));
  const records = [...unsavedMatches, ...(await Promise.all(names.map(name => readRecordFile(path.join(dir, name)))))];
  const valid = records.filter((entry): entry is StoredAppCall =>
    entry !== undefined && entry.peerId === peerId && entry.server === server && entry.id === id);
  return valid.find(entry => entry.status === 'done') ?? valid[0];
}

function jsonError(status: number, code: string, message: string, kept = true): Response {
  return Response.json(
    { error: { code, message } },
    {
      status,
      headers: {
        'cache-control': 'no-store',
        ...(kept ? { [FLEET_APP_CALL_HEADER]: FLEET_APP_CALL_KEPT } : {}),
      },
    },
  );
}

function rpcMessageOf(rpcId: string | number, outcome: KeptAppOutcome): Record<string, unknown> {
  return outcome.kind === 'result'
    ? { jsonrpc: '2.0', id: rpcId, result: outcome.result }
    : {
        jsonrpc: '2.0',
        id: rpcId,
        error: {
          code: outcome.code,
          message: outcome.message,
          ...(outcome.data === undefined ? {} : { data: outcome.data }),
        },
      };
}

function progressFrame(rpcId: string | number, update: KeptAppProgress): Uint8Array {
  const payload = JSON.stringify({
    jsonrpc: '2.0',
    method: 'notifications/progress',
    params: { ...update, progressToken: rpcId },
  });
  return new TextEncoder().encode(`data: ${payload}\n\n`);
}

function streamOutcome(
  outcome: KeptAppOutcome,
  rpcId: string | number,
  progress: readonly KeptAppProgress[] = [],
  afterProgress = 0,
): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const update of progress.slice(Math.max(0, afterProgress))) {
        controller.enqueue(progressFrame(rpcId, update));
      }
      controller.enqueue(encoder.encode(`data: ${JSON.stringify(rpcMessageOf(rpcId, outcome))}\n\n`));
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: {
      'content-type': 'text/event-stream',
      'cache-control': 'no-store',
      [FLEET_APP_CALL_HEADER]: FLEET_APP_CALL_KEPT,
    },
  });
}

function streamRunning(live: RunningAppCall, rpcId: string | number, afterProgress: number, requestSignal?: AbortSignal): Response {
  const encoder = new TextEncoder();
  let closed = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  let onProgress: ((update: KeptAppProgress) => void) | undefined;
  let onDisconnect: (() => void) | undefined;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (timer) clearInterval(timer);
    if (onProgress) live.listeners.delete(onProgress);
    if (onDisconnect) requestSignal?.removeEventListener('abort', onDisconnect);
  };

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const enqueue = (bytes: Uint8Array) => {
        if (closed) return;
        try {
          controller.enqueue(bytes);
        } catch {
          cleanup();
        }
      };
      enqueue(encoder.encode(': working\n\n'));
      for (const update of live.progress.slice(Math.max(0, afterProgress))) {
        enqueue(progressFrame(rpcId, update));
      }
      onProgress = (update: KeptAppProgress) => enqueue(progressFrame(rpcId, update));
      live.listeners.add(onProgress);
      timer = setInterval(() => enqueue(encoder.encode(': working\n\n')), KEEPALIVE_MS);
      timer.unref?.();
      onDisconnect = () => {
        cleanup();
        try { controller.close(); } catch { /* already closed */ }
      };
      if (requestSignal?.aborted) {
        onDisconnect();
        return;
      }
      requestSignal?.addEventListener('abort', onDisconnect, { once: true });
      void live.settled.then(outcome => {
        if (closed) return;
        cleanup();
        try {
          if (outcome) controller.enqueue(encoder.encode(`data: ${JSON.stringify(rpcMessageOf(rpcId, outcome))}\n\n`));
          controller.close();
        } catch {
          /* caller disconnected */
        }
      });
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(body, {
    status: 200,
    headers: {
      'content-type': 'text/event-stream',
      'cache-control': 'no-store',
      [FLEET_APP_CALL_HEADER]: FLEET_APP_CALL_KEPT,
    },
  });
}

interface ParsedToolCall {
  rpcId: string | number;
  toolName: string;
  args: Record<string, unknown>;
}

async function parseToolCallBody(request: Request): Promise<'too-large' | ParsedToolCall | null> {
  const contentLength = request.headers.get('content-length');
  if (contentLength && Number(contentLength) > MODERN_MCP_BODY_LIMIT) return 'too-large';
  const raw = await readJsonBodyOr(request.clone(), undefined);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { jsonrpc, id, method, params } = raw as {
    jsonrpc?: unknown;
    id?: unknown;
    method?: unknown;
    params?: { name?: unknown; arguments?: unknown };
  };
  if (jsonrpc !== '2.0' || method !== 'tools/call') return null;
  if ((typeof id !== 'string' && typeof id !== 'number') || !params || typeof params.name !== 'string') return null;
  const args = params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
    ? params.arguments as Record<string, unknown>
    : {};
  return { rpcId: id, toolName: params.name, args };
}

function nudgePeerWhenDetached(peerId: string): void {
  void nudgePeer(peerId);
}

async function startOrFollowKeptAppCall(input: {
  principal: FleetPrincipal;
  serverName: string;
  callId: string;
  parsed: ParsedToolCall;
  requestSignal: AbortSignal;
}): Promise<Response> {
  const { principal, serverName, callId, parsed, requestSignal } = input;
  const { peerId } = principal;
  const current = state();
  const key = keyOf(peerId, serverName, callId);
  const workspace = getCurrentWorkspace();

  type Preparation =
    | { kind: 'response'; response: Response }
    | { kind: 'running'; live: RunningAppCall };

  const prepared = await oneAfterTheOther(current.starting, key, async (): Promise<Preparation> => {
    if (current.stopped.has(key)) {
      return { kind: 'response', response: jsonError(409, 'request_stopped', 'The machine that asked has stopped this call.') };
    }
    const active = current.running.get(key);
    if (active) return { kind: 'running', live: active };

    const stored = await readStored(peerId, serverName, callId);
    if (stored?.status === 'done') {
      return { kind: 'response', response: streamOutcome(stored.outcome, parsed.rpcId, stored.progress) };
    }
    if (stored?.status === 'running') {
      return { kind: 'response', response: jsonError(409, 'fleet_cut_off', 'FLUJO on this machine restarted while this tool call ran.') };
    }

    if (!(await isServerExposed(serverName, { linkedMachine: principal.scopes }))) {
      return {
        kind: 'response',
        response: new Response(JSON.stringify({ error: `MCP server '${serverName}' is not found or not exposed.` }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        }),
      };
    }

    await storeRecord({
      id: callId,
      peerId,
      server: serverName,
      status: 'running',
      ownerId: current.generation,
      startedAt: Date.now(),
    }, true);

    if (current.stopped.has(key)) {
      await removeMatchingFiles(matchesSlot(slotOf(peerId, serverName, callId)));
      return { kind: 'response', response: jsonError(409, 'request_stopped', 'The machine that asked has stopped this call.') };
    }

    const generation = current.generation;
    const releaseHold = holdServers([serverName], 'mcp-proxy');
    const abort = new AbortController();
    const progress: KeptAppProgress[] = [];
    const listeners = new Set<(update: KeptAppProgress) => void>();

    const settled = runWithWorkspace(workspace, async (): Promise<KeptAppOutcome | null> => {
      let outcome: KeptAppOutcome;
      try {
        const result = await proxyCallTool(serverName, parsed.toolName, parsed.args, {
          signal: abort.signal,
          onProgress: update => {
            progress.push(update);
            for (const listener of listeners) listener(update);
          },
        });
        outcome = { kind: 'result', result };
      } catch (error) {
        if (abort.signal.aborted || current.stopped.has(key)) {
          outcome = { kind: 'result', result: { content: [{ type: 'text', text: 'Cancelled' }], isError: true } };
        } else {
          const proto = mcpProtocolError(error);
          outcome = proto
            ? { kind: 'protocol-error', code: proto.code, message: error instanceof Error ? error.message : 'Downstream MCP request failed', ...(proto.data === undefined ? {} : { data: proto.data }) }
            : { kind: 'result', result: { content: [{ type: 'text', text: `Error: ${error instanceof Error ? error.message : String(error)}` }], isError: true } };
        }
      } finally {
        releaseHold();
      }

      if (current.generation !== generation) return null;
      const wasStopped = current.stopped.has(key) || abort.signal.aborted;
      const hadListener = listeners.size > 0;
      if (wasStopped) {
        await removeMatchingFiles(matchesSlot(slotOf(peerId, serverName, callId)));
        current.running.delete(key);
        return null;
      }
      await storeRecord({
        id: callId,
        peerId,
        server: serverName,
        status: 'done',
        finishedAt: Date.now(),
        ...(progress.length > 0 ? { progress: [...progress] } : {}),
        outcome,
      }, true);
      current.running.delete(key);
      if (!hadListener) nudgePeerWhenDetached(peerId);
      return outcome;
    });

    const live: RunningAppCall = {
      key,
      id: callId,
      peerId,
      server: serverName,
      abort,
      progress,
      listeners,
      settled,
    };
    current.running.set(key, live);
    return { kind: 'running', live };
  });

  if (prepared.kind === 'response') return prepared.response;
  return streamRunning(prepared.live, parsed.rpcId, 0, requestSignal);
}

async function followKeptAppCall(
  peerId: string,
  serverName: string,
  callId: string,
  afterProgress: number,
  requestSignal: AbortSignal,
): Promise<Response> {
  const current = state();
  const key = keyOf(peerId, serverName, callId);
  await current.starting.get(key)?.catch(() => undefined);

  if (current.stopped.has(key)) {
    return jsonError(409, 'request_stopped', 'The machine that asked has stopped this call.');
  }
  const active = current.running.get(key);
  if (active) return streamRunning(active, 1, afterProgress, requestSignal);

  const stored = await readStored(peerId, serverName, callId);
  if (stored?.status === 'done') return streamOutcome(stored.outcome, 1, stored.progress, afterProgress);
  if (stored?.status === 'running') {
    return jsonError(409, 'fleet_cut_off', 'FLUJO on this machine restarted while this tool call ran.');
  }
  return jsonError(404, FLEET_ASK_NOT_KNOWN, 'This machine never got a tool call with this number.');
}

async function takeKeptAppCall(peerId: string, serverName: string, callId: string): Promise<Response> {
  const current = state();
  const key = keyOf(peerId, serverName, callId);
  await current.starting.get(key)?.catch(() => undefined);
  if (!current.running.has(key)) {
    await removeMatchingFiles(matchesSlot(slotOf(peerId, serverName, callId)));
  }
  return Response.json({ ok: true }, { headers: { 'cache-control': 'no-store' } });
}

async function stopKeptAppCall(peerId: string, serverName: string, callId: string): Promise<Response> {
  const current = state();
  const key = keyOf(peerId, serverName, callId);
  current.stopped.set(key, Date.now());
  current.running.get(key)?.abort.abort(new Error('The machine that made this tool call stopped it.'));
  await current.starting.get(key)?.catch(() => undefined);
  current.running.get(key)?.abort.abort(new Error('The machine that made this tool call stopped it.'));
  await removeMatchingFiles(matchesSlot(slotOf(peerId, serverName, callId)));
  return Response.json({ ok: true }, { headers: { 'cache-control': 'no-store' } });
}

export async function handleKeptAppCallRequest(
  request: Request,
  serverName: string,
  principal: FleetPrincipal,
): Promise<Response | null> {
  const url = new URL(request.url, 'http://fleet.invalid');
  const queryCall = url.searchParams.get('call');
  const headerCall = request.headers.get(FLEET_APP_CALL_HEADER);
  const callId = isAppCallNumber(queryCall) ? queryCall : isAppCallNumber(headerCall) ? headerCall : null;
  if (!callId) return null;

  if (request.method === 'POST' && url.searchParams.get('stop') === '1') {
    return stopKeptAppCall(principal.peerId, serverName, callId);
  }
  if (request.method === 'DELETE' && isAppCallNumber(queryCall)) {
    return takeKeptAppCall(principal.peerId, serverName, callId);
  }
  if (request.method === 'GET' && isAppCallNumber(queryCall)) {
    const after = Number(url.searchParams.get('after') ?? '0');
    return followKeptAppCall(principal.peerId, serverName, callId, Number.isSafeInteger(after) && after > 0 ? after : 0, request.signal);
  }
  if (request.method === 'POST' && isAppCallNumber(headerCall)) {
    const parsed = await parseToolCallBody(request);
    if (parsed === 'too-large') {
      return new Response(JSON.stringify({ error: 'MCP request body exceeds the limit.' }), {
        status: 413,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (!parsed) return null;
    return startOrFollowKeptAppCall({ principal, serverName, callId, parsed, requestSignal: request.signal });
  }
  return null;
}

export async function stopAppCallsOfPeer(peerId: string): Promise<void> {
  const current = state();
  const now = Date.now();
  for (const [key, live] of current.running) {
    if (live.peerId !== peerId) continue;
    current.stopped.set(key, now);
    live.abort.abort(new Error('The linked machine was disconnected.'));
  }
  const workspaces = new Set<string>([
    DEFAULT_WORKSPACE,
    ...(await listWorkspaces().catch(() => [])).map(entry => entry.name),
  ]);
  await Promise.all([...workspaces].map(workspace =>
    runWithWorkspace(workspace, () => removeMatchingFiles(matchesPeer(peerId)))));
}
