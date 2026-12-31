/**
 * Lease-based lazy MCP pool (issue #413).
 *
 * FLUJO used to warm EVERY enabled server at startup and keep it forked for the
 * process lifetime. On a machine with a dozen configured servers that is a dozen
 * node/python trees permanently resident, regardless of whether any flow ever
 * touches them — the dominant contributor to the "FLUJO eats RAM/CPU while idle"
 * reports.
 *
 * The pool inverts that: a consumer ACQUIRES a lease right before it needs a
 * client, and releases it in `finally`. A server with zero leases and zero pins
 * is idle and may be closed by the idle sweep or evicted under capacity
 * pressure; a server with demand is never touched. Because leases live in the
 * process-wide lifecycle coordinator, demand is a global fact — an idle sweep in
 * one module instance cannot close a server another instance is calling.
 *
 * Deliberately NOT here: admission control, global work queues, model/Jest
 * concurrency limits (explicitly out of scope for #413).
 */
import os from 'node:os';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { runningChatsWith } from '@/backend/execution/flow/conversationStateRegistry';
import { isProtectedExecutionServer } from '@/backend/execution/extensions';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { createLogger } from '@/utils/logger';
import { stepUsesApp } from '@/utils/shared/whereUsed';
import { DEFAULT_IDLE_CLOSE_MINUTES } from '@/shared/config/mcpIdleClose';
import { DEFAULT_WORKSPACE, getCurrentWorkspace } from '@/utils/workspace';
import {
  addLease,
  addPin,
  getRuntime,
  hasPinnedWork,
  hasWorkToInterrupt,
  holdRuntime,
  listAllRuntimes,
  listRuntimes,
  peekRuntime,
  removeLease,
  removePin,
  type McpRuntimeRecord,
  type McpRuntimeState,
} from './lifecycleCoordinator';
import type { SafeCloseOptions } from './connection';
import { newestName } from './connectionNames';
import { forgetRetiringServer, keepRetiringServer, retiringServerConfig } from './retiringServers';
import { bundledWorkloadEndsWithin } from './trustedHost';
import { appOff } from './appRefusals';
import { refusalOf, type Refusal } from '@/shared/refusal';

const log = createLogger('backend/services/mcp/mcpLeasePool');

/**
 * How long a zero-lease, unpinned warm server may idle before it is closed,
 * unless Settings, "Apps that stay ready", says otherwise. A closed server starts
 * again on its next use, so no value ever needs a restart to recover from.
 */
export const DEFAULT_IDLE_CLOSE_MS = DEFAULT_IDLE_CLOSE_MINUTES * 60_000;

/** Capacity eviction never takes a server used within the last sweep interval. */
export const CAPACITY_MIN_IDLE_MS = 60_000;

/** An idle bundled FLUJO server is started again once less than this is left of its access. */
export const BUNDLED_RESTART_BEFORE_END_MS = 2 * 60_000;

/** Warm servers across all workspaces before idle-only LRU eviction: one per 2 GiB of memory, between 2 and 16. */
export function maxWarmServers(): number {
  return Math.max(2, Math.min(16, Math.floor(os.totalmem() / (2 * 1024 ** 3))));
}

/**
 * A held claim on one warm MCP server.
 *
 * `client` is the live client at acquisition time and `generation` the runtime
 * generation it belongs to. If a config replacement bumps the generation the
 * lease is stale — `isStale()` says so, and the holder should re-acquire rather
 * than keep talking to a client that is being torn down.
 */
export interface McpLease {
  readonly serverName: string;
  readonly generation: number;
  readonly client: Client;
  /** True once a newer generation replaced the runtime this lease belongs to. */
  isStale(): boolean;
  /** Idempotent: releasing twice is a no-op, so `finally` is always safe. */
  release(): void;
}

/** The connect/lookup surface the pool needs; MCPService satisfies it. */
export interface LeaseBackend {
  getClient(serverName: string): Client | undefined;
  connectServer(serverName: string): Promise<{ success: boolean; errorCode?: string } & Partial<Refusal>>;
  /** `onlyIf` is asked right before the close begins; false leaves the server running. */
  disconnectServer(
    serverName: string,
    options?: { onlyIf?: () => boolean },
  ): Promise<{ success: boolean; error?: string }>;
  isServerDisabled(serverName: string): Promise<boolean>;
}

export interface AcquireResult extends Partial<Refusal> {
  success: boolean;
  lease?: McpLease;
  errorCode?: string;
}

interface PoolCounters {
  acquires: number;
  coalesced: number;
  connects: number;
  failures: number;
  idleClosures: number;
  lruEvictions: number;
}

declare global {
  var __flujo_mcp_pool_counters: PoolCounters | undefined;
  var __flujo_mcp_pool_counters_by_workspace: Map<string, PoolCounters> | undefined;
  var __flujo_mcp_running_calls: Map<Client, RunningCalls> | undefined;
  var __flujo_mcp_clients_ended_during_calls: WeakSet<Client> | undefined;
}

export const RETIREMENT_CHECK_MS = 1_000;

function usedByWork(serverName: string, begunBy: number): boolean {
  const record = peekRuntime(serverName);
  return Boolean(record && (record.leases > 0 || record.holds.size > 0))
    || runningChatsWith((flow) => flow.nodes.some((node) => stepUsesApp(node, serverName)), begunBy) > 0;
}

/**
 * Keeps an app that is being deleted for the work that uses it. The returned
 * function closes it now, or once that work has ended, and then calls `onClosed`.
 * An app that is still trying to start does no work yet: that start ends now.
 */
export function retireServer(
  backend: Pick<LeaseBackend, 'getClient' | 'disconnectServer'>,
  config: MCPServerConfig,
  onClosed: () => Promise<void>,
  deletedAt = Date.now(),
): () => Promise<void> {
  const isRetiring = () => retiringServerConfig(config.name) === config;
  const start = peekRuntime(config.name)?.connectPromise;
  const isStillStarting = () => start !== undefined && peekRuntime(config.name)?.connectPromise === start && !backend.getClient(config.name);
  const mayClose = () => isRetiring() && (isStillStarting() || !usedByWork(config.name, deletedAt));
  keepRetiringServer(config);
  const close = async (): Promise<void> => {
    if (mayClose()) {
      await backend.disconnectServer(config.name, { onlyIf: mayClose })
        .catch((error: unknown) => log.warn(`Could not close the deleted app ${config.name} yet`, error));
      if (isRetiring() && !backend.getClient(config.name)) {
        forgetRetiringServer(config.name);
        await onClosed().catch((error: unknown) => log.warn(`Could not remove the files of the deleted app ${config.name}`, error));
      }
    }
    if (isRetiring()) setTimeout(() => void close(), RETIREMENT_CHECK_MS).unref?.();
  };
  return close;
}

function counters(): PoolCounters {
  const create = (): PoolCounters => ({
    acquires: 0,
    coalesced: 0,
    connects: 0,
    failures: 0,
    idleClosures: 0,
    lruEvictions: 0,
  });
  const workspace = getCurrentWorkspace();
  if (workspace === DEFAULT_WORKSPACE) {
    if (!global.__flujo_mcp_pool_counters) {
      global.__flujo_mcp_pool_counters = create();
    }
    return global.__flujo_mcp_pool_counters;
  }
  const byWorkspace = global.__flujo_mcp_pool_counters_by_workspace ??=
    new Map<string, PoolCounters>();
  let value = byWorkspace.get(workspace);
  if (!value) {
    value = create();
    byWorkspace.set(workspace, value);
  }
  return value;
}

/** Calls still running on each connection, and how to close one that a newer connection replaced meanwhile. */
type RunningCalls = { calls: number; workspace: string; close?: () => Promise<void> };

function runningCalls(): Map<Client, RunningCalls> {
  return global.__flujo_mcp_running_calls ??= new Map<Client, RunningCalls>();
}

/** An app in the middle of a call hardly ends by itself. It gets a moment to finish what it writes. */
const PATIENCE_DURING_CALLS: SafeCloseOptions = { gracePeriodMs: 2_000, killEscalationMs: 2_000 };

/** For whoever closes `client` now although calls may run on it: they are told that FLUJO ended their app, and it ends soon. */
export function endsDuringCalls(client: Client): SafeCloseOptions | undefined {
  if (!runningCalls().get(client)?.calls) return undefined;
  (global.__flujo_mcp_clients_ended_during_calls ??= new WeakSet()).add(client);
  return PATIENCE_DURING_CALLS;
}

export const wasEndedDuringCalls = (client: Client): boolean => global.__flujo_mcp_clients_ended_during_calls?.has(client) === true;

function callEnded(client: Client): void {
  const running = runningCalls().get(client);
  if (!running || --running.calls > 0) return;
  runningCalls().delete(client);
  void running.close?.();
}

/** An isolated or protected app is never started a second time beside its first connection. */
export const mayRunBeside = (serverName: string, config: MCPServerConfig | null | undefined): boolean =>
  config?.isolation === undefined && !isProtectedExecutionServer(serverName);

/** An open App keeps its session in the connection, and some apps may not run twice: such a connection is not replaced while in use. */
export const staysWhileInUse = (serverName: string, config: MCPServerConfig | null | undefined): boolean =>
  hasPinnedWork(serverName) || !mayRunBeside(serverName, config);

/** False when the caller closes `client` now: nothing runs on it, or it may not stay beside a new one. Otherwise its last call closes it. */
export function closeAfterRunningCalls(
  client: Client,
  serverName: string,
  config: MCPServerConfig | null | undefined,
  close: () => Promise<unknown>,
): boolean {
  const running = runningCalls().get(client);
  if (!running || !mayRunBeside(serverName, config)) return false;
  log.info(`The replaced connection of ${serverName} closes when its ${running.calls} running call(s) finish.`);
  running.close = async () => {
    try { await close(); }
    catch (error) { log.warn(`Closing the replaced connection of ${serverName} failed:`, error); }
  };
  return true;
}

/** Shutting down: replaced connections no longer wait for the calls that keep them open. */
export async function closeReplacedConnections(): Promise<void> {
  const workspace = getCurrentWorkspace();
  const replaced = [...runningCalls()].filter(([, running]) => running.close && running.workspace === workspace);
  await Promise.all(replaced.map(([client, running]) => {
    runningCalls().delete(client);
    return running.close!();
  }));
}

function makeLease(serverName: string, client: Client, generation: number): McpLease {
  let released = false;
  addLease(serverName);
  const running = runningCalls().get(client) ?? { calls: 0, workspace: getCurrentWorkspace() };
  running.calls += 1;
  runningCalls().set(client, running);
  return {
    serverName,
    generation,
    client,
    isStale(): boolean {
      const record = peekRuntime(serverName);
      return !record || record.generation !== generation;
    },
    release(): void {
      // Idempotent by design: a `finally` that also runs on an early return path
      // must not decrement the counter twice (that would make a busy server look
      // idle and expose it to the idle sweep mid-call).
      if (released) return;
      released = true;
      removeLease(serverName);
      callEnded(client);
    },
  };
}

/**
 * Acquire a lease on a server, connecting it on demand.
 *
 * The lease is registered BEFORE the client is handed out, so an idle sweep that
 * runs between the connect and the caller's first request still sees demand.
 * Concurrent acquisitions of a cold server coalesce onto one connect because the
 * lifecycle coordinator de-dupes `connectServer`.
 */
export async function acquireLease(
  backend: LeaseBackend,
  serverName: string,
  connectServer: LeaseBackend['connectServer'] = (name) => backend.connectServer(name),
): Promise<AcquireResult> {
  counters().acquires += 1;

  if (await backend.isServerDisabled(serverName)) {
    return {
      success: false,
      ...appOff(serverName),
    };
  }

  // A lease never attaches to a connection that is being closed: wait for the
  // close, then connect afresh below. Nothing awaits between this check and
  // the lease, so a close cannot start in between.
  for (let teardown = peekRuntime(serverName)?.teardownPromise; teardown;
    teardown = peekRuntime(serverName)?.teardownPromise) {
    await teardown.catch(() => undefined);
  }

  let existing = backend.getClient(serverName);
  if (existing && !hasWorkToInterrupt(serverName) && bundledWorkloadEndsWithin(serverName, BUNDLED_RESTART_BEFORE_END_MS)) {
    // The bundled FLUJO server's access ends a few minutes after it starts and
    // is never extended. Start it again while no lease or pin uses it, instead
    // of letting this request run into the end. A hold does not stop it: the
    // /mcp-proxy request asking for this lease holds the server itself.
    log.info(`acquireLease: restarting ${serverName} before its bundled access ends`);
    await backend.disconnectServer(serverName).catch(() => undefined);
    existing = backend.getClient(serverName);
  }
  if (existing) {
    counters().coalesced += 1;
    const record = getRuntime(serverName);
    return { success: true, lease: makeLease(serverName, existing, record.generation) };
  }

  counters().connects += 1;
  const result = await connectServer(serverName);
  const client = backend.getClient(serverName);
  if (!result.success || !client) {
    counters().failures += 1;
    return {
      success: false,
      ...refusalOf(result, `Could not establish an MCP connection to '${serverName}'.`),
      ...(result.errorCode ? { errorCode: result.errorCode } : {}),
    };
  }
  const record = getRuntime(serverName);
  return { success: true, lease: makeLease(serverName, client, record.generation) };
}

/**
 * Pin a server so neither the idle sweep nor LRU eviction may close it.
 *
 * Pins model demand that outlives a single call: resource subscriptions and
 * triggers, MCP App sessions, in-flight remote tasks, and an explicit always-on
 * configuration. Unlike a lease, a pin has a name so the holder can release
 * exactly its own claim.
 */
export function pinServer(serverName: string, pin: string): void {
  addPin(serverName, pin);
}

export function unpinServer(serverName: string, pin: string): void {
  removePin(serverName, pin);
}

/**
 * Hold servers for as long as a model turn, a proxy request or an open App
 * connection uses them. A held server is pinned, so neither the idle sweep nor
 * capacity eviction closes it; the release restarts its idle clock.
 */
export function holdServers(serverNames: Iterable<string>, holder: string): () => void {
  const releases = Array.from(new Set(serverNames), (name) => holdRuntime(name, holder));
  return () => { for (const release of releases) release(); };
}

/** Run `fn` while holding the servers, releasing them however it ends. */
export async function withServersHeld<T>(
  serverNames: Iterable<string>,
  holder: string,
  fn: () => Promise<T>,
): Promise<T> {
  const release = holdServers(serverNames, holder);
  try {
    return await fn();
  } finally {
    release();
  }
}

/**
 * Hold every server a model turn's tools come from while the model works. An
 * agent CLI (Claude, Codex) keeps its tools for the whole turn and cannot
 * re-list them, so a server closed mid-turn would refuse its later calls.
 */
export function withTurnServersHeld<T>(
  toolNameMap: Readonly<Record<string, { server: string }>> | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  return withServersHeld(Object.values(toolNameMap ?? {}).map(tool => tool.server), 'model-turn', fn);
}

function idleFor(record: McpRuntimeRecord, idleMs: number, now = Date.now()): boolean {
  return record.state === 'warm'
    && !record.connectPromise
    && !record.teardownPromise
    && record.leases === 0
    && record.pins.size === 0
    && now - record.lastUsedAt >= idleMs;
}

/**
 * Close one server, but only if it is still idle at the moment the close
 * begins: a lease, pin or request that arrived meanwhile keeps it running.
 */
async function closeIfStillIdle(backend: LeaseBackend, record: McpRuntimeRecord, idleMs: number): Promise<boolean> {
  const result = await backend
    .disconnectServer(record.serverName, { onlyIf: () => idleFor(record, idleMs) })
    .catch(() => ({ success: false }));
  return result.success;
}

/**
 * Close this workspace's warm servers that nobody used for `idleMs`.
 *
 * Only zero-lease, unpinned, warm records are candidates. Never connects
 * anything: an idle sweep that warmed a cold server would defeat the whole
 * point of lazy pooling.
 */
export async function sweepIdleServers(backend: LeaseBackend, idleMs = DEFAULT_IDLE_CLOSE_MS): Promise<string[]> {
  const closed: string[] = [];
  for (const record of listRuntimes()) {
    // A server that stopped by itself has no client; its own reconnect handles it.
    if (!idleFor(record, idleMs) || !backend.getClient(record.serverName)) continue;
    const idleSeconds = Math.round((Date.now() - record.lastUsedAt) / 1000);
    if (!await closeIfStillIdle(backend, record, idleMs)) continue;
    log.info(`sweepIdleServers: closed ${record.serverName} after ${idleSeconds}s idle`);
    counters().idleClosures += 1;
    closed.push(record.serverName);
  }
  return closed;
}

/**
 * The least recently used idle server once more servers run, across all
 * workspaces, than the machine's limit; undefined while within it.
 *
 * Capacity pressure must never interrupt work, so pinned/leased records are
 * not candidates at all: if every warm server is in demand the limit is simply
 * exceeded until something is released.
 */
export function capacityVictim(
  isRunning: (record: McpRuntimeRecord) => boolean,
  mayClose: (record: McpRuntimeRecord) => boolean,
): McpRuntimeRecord | undefined {
  const running = listAllRuntimes().filter(record => record.state === 'warm' && isRunning(record));
  if (running.length <= maxWarmServers()) return undefined;
  return running
    .filter(record => mayClose(record) && idleFor(record, CAPACITY_MIN_IDLE_MS))
    .sort((a, b) => a.lastUsedAt - b.lastUsedAt)[0];
}

/** Close a capacity victim in its own workspace (the caller enters it). */
export async function evictForCapacity(backend: LeaseBackend, record: McpRuntimeRecord): Promise<boolean> {
  if (!await closeIfStillIdle(backend, record, CAPACITY_MIN_IDLE_MS)) return false;
  log.info(`evictForCapacity: closed idle server ${record.serverName} (limit ${maxWarmServers()})`);
  counters().lruEvictions += 1;
  return true;
}

export interface PoolDiagnostics extends PoolCounters {
  servers: Array<{
    server: string;
    state: McpRuntimeState;
    leases: number;
    pins: string[];
    idleMs: number;
  }>;
  idleTtlMs: number;
  maxWarmServers: number;
}

/** Bounded pool snapshot for the diagnostics report. */
export function getPoolDiagnostics(): PoolDiagnostics {
  const now = Date.now();
  return {
    ...counters(),
    idleTtlMs: DEFAULT_IDLE_CLOSE_MS,
    maxWarmServers: maxWarmServers(),
    servers: listRuntimes().map(record => ({
      server: newestName(record.serverName),
      state: record.state,
      leases: record.leases,
      pins: Array.from(record.pins),
      idleMs: Math.max(0, now - record.lastUsedAt),
    })),
  };
}

/** Test-only: reset pool counters (runtime records reset separately). */
export function _resetPoolForTests(): void {
  const workspace = getCurrentWorkspace();
  if (workspace === DEFAULT_WORKSPACE) global.__flujo_mcp_pool_counters = undefined;
  else global.__flujo_mcp_pool_counters_by_workspace?.delete(workspace);
}
