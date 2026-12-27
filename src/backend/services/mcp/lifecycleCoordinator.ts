/**
 * One process-wide MCP lifecycle coordinator (issue #413).
 *
 * MCPService owns several parallel registries (clients, transports,
 * generations, retry timers, in-flight connects). Most are global-backed so
 * every Next.js module instance shares them — but `inFlightConnects` was
 * INSTANCE-local, so two module instances could each believe they were the only
 * one connecting a server and fork two child processes for one config. This
 * module hoists the connect/teardown bookkeeping into ONE global registry keyed
 * by workspace + server name, so de-duplication, retry accounting and teardown
 * are process-wide facts rather than per-instance guesses.
 *
 * Design rules:
 *  - The coordinator holds *bookkeeping only*: promises, counters, timestamps,
 *    generation and state. Clients/transports keep living in MCPService's
 *    existing global maps, so nothing here changes what a caller receives.
 *  - `beginConnect` and `beginTeardown` are the two chokepoints. Both fold a
 *    concurrent caller onto the SAME promise, so a connect can never overlap
 *    itself and a teardown can never run twice.
 *  - A teardown always ends and awaits the previous connect, and a connect
 *    awaits the previous teardown, so a replacement connection can never be
 *    established while its predecessor's child process is still exiting.
 *  - Leases/pins live here (not in the pool) because the record is the single
 *    place that knows a server is still in demand while an idle sweep runs.
 */
import { createLogger } from '@/utils/logger';
import { abortable } from '@/utils/abortable';
import { getCurrentWorkspace } from '@/utils/workspace';
import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { connectionName, newestName } from './connectionNames';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { MCPShutdownObservation, MCPShutdownReceipt } from '@/shared/types/mcp/shutdown';

const log = createLogger('backend/services/mcp/lifecycleCoordinator');

/** Observable lifecycle state of one server runtime. */
export type McpRuntimeState =
  | 'cold'
  | 'starting'
  | 'warm'
  | 'stopping'
  | 'error';

interface McpRuntimeDrain {
  over: Promise<void>;
  end(): void;
  owners: number;
}

export interface McpRuntimeRecord {
  /** `${workspace}\0${serverName}` — the canonical runtime identity. */
  readonly key: string;
  readonly workspace: string;
  readonly serverName: string;
  /** Opaque process-local identity; generations are never portable across restarts. */
  readonly runtimeId: string;
  state: McpRuntimeState;
  /**
   * Incremented when an accepted connection replaces the client. A callback (onclose/onerror) or a
   * lease that captured an older generation is stale and must be a no-op.
   */
  generation: number;
  /** Fingerprint of the configuration the current runtime was built from. */
  configFingerprint?: string;
  /** Shared connect promise — concurrent callers fold onto this. */
  connectPromise?: Promise<unknown>;
  /** Ends the attempt behind `connectPromise`: nobody wants that connection any more. */
  endConnect?: AbortController;
  /** Shared teardown promise — idempotent and awaitable. */
  teardownPromise?: Promise<MCPShutdownReceipt>;
  shutdownReceipt?: MCPShutdownReceipt;
  /** Reason recorded for the in-flight/last teardown (diagnostics only). */
  teardownReason?: string;
  /** Consecutive failed connect attempts (drives backoff elsewhere). */
  retryAttempts: number;
  /** Cumulative connect failures for this record (bounded counter). */
  connectFailures: number;
  /** Cumulative handshake failures (connect threw after transport creation). */
  handshakeFailures: number;
  /** Cumulative teardowns that needed a forced kill. */
  forcedKills: number;
  /** Last teardown duration, ms. */
  lastTeardownMs?: number;
  /** Active leases (see mcpLeasePool). Zero means idle-eligible. */
  leases: number;
  /** An App update fences new work here while the old connection drains. */
  drain?: McpRuntimeDrain;
  /** Named pins: subscriptions, MCP App sessions, tasks, always-on config. */
  pins: Set<string>;
  /** The pins that only keep the server from closing while a turn, proxy request or App uses it. */
  holds: Set<string>;
  /** Last time the runtime served a lease/call. */
  lastUsedAt: number;
  /** When the current runtime became warm. */
  warmSince?: number;
  lastError?: string;
}

declare global {
  var __flujo_mcp_lifecycle: Map<string, McpRuntimeRecord> | undefined;
  var __flujo_mcp_runtime_admissions: AsyncLocalStorage<Set<string>> | undefined;
}

const admissions = global.__flujo_mcp_runtime_admissions ??= new AsyncLocalStorage<Set<string>>();

function registry(): Map<string, McpRuntimeRecord> {
  if (!global.__flujo_mcp_lifecycle) {
    global.__flujo_mcp_lifecycle = new Map<string, McpRuntimeRecord>();
  }
  return global.__flujo_mcp_lifecycle;
}

/** Canonical runtime key, the same under every name of a running app. Server names are only unique WITHIN a workspace (#406). */
export function runtimeKey(serverName: string, workspace = getCurrentWorkspace()): string {
  return `${workspace}\u0000${connectionName(serverName, workspace)}`;
}

/** Get (creating if needed) the runtime record for a server in this workspace. */
export function getRuntime(serverName: string): McpRuntimeRecord {
  return runtimeIn(getCurrentWorkspace(), serverName);
}

function runtimeIn(workspace: string, serverName: string): McpRuntimeRecord {
  const key = runtimeKey(serverName, workspace);
  let record = registry().get(key);
  if (!record) {
    record = {
      key,
      workspace,
      serverName,
      runtimeId: randomUUID(),
      state: 'cold',
      generation: 0,
      retryAttempts: 0,
      connectFailures: 0,
      handshakeFailures: 0,
      forcedKills: 0,
      leases: 0,
      pins: new Set<string>(),
      holds: new Set<string>(),
      lastUsedAt: Date.now(),
    };
    registry().set(key, record);
  }
  return record;
}

/** Peek at a record without creating one. */
export function peekRuntime(serverName: string): McpRuntimeRecord | undefined {
  return registry().get(runtimeKey(serverName));
}

/** Another app is called so from now on. What still runs for the one before holds its own record. */
export function forgetRuntime(serverName: string): void {
  registry().delete(runtimeKey(serverName));
}

/** All records of the CURRENT workspace. */
export function listRuntimes(): McpRuntimeRecord[] {
  const workspace = getCurrentWorkspace();
  return Array.from(registry().values()).filter(r => r.workspace === workspace);
}

/** All records across every workspace (process shutdown / diagnostics). */
export function listAllRuntimes(): McpRuntimeRecord[] {
  return Array.from(registry().values());
}

/**
 * De-duplicated connect.
 *
 * Folds a concurrent caller onto the in-flight attempt (process-wide, unlike the
 * old instance-local map) and always awaits a pending teardown first, so a fresh
 * client is never built while the previous child is still exiting.
 */
export async function beginConnect<T>(
  serverName: string,
  attempt: (record: McpRuntimeRecord, ended: AbortSignal) => Promise<T>,
): Promise<T> {
  const record = getRuntime(serverName);

  // Never start a connection on top of a teardown that has not finished: the
  // old child may still hold the port/profile/lock the new one needs.
  if (record.teardownPromise) {
    await record.teardownPromise.catch(() => undefined);
  }

  const existing = record.connectPromise as Promise<T> | undefined;
  if (existing) {
    log.debug(`beginConnect: reusing in-flight attempt for ${serverName}`);
    return existing;
  }

  record.state = record.state === 'warm' ? 'warm' : 'starting';
  record.shutdownReceipt = undefined;
  const endConnect = new AbortController();
  const promise = (async () => attempt(record, endConnect.signal))()
    .finally(() => {
      if (record.connectPromise !== promise) return;
      record.connectPromise = undefined;
      record.endConnect = undefined;
    });
  record.connectPromise = promise;
  record.endConnect = endConnect;
  return promise;
}

/**
 * What decides which program or address an app is started with. It only tells that a runtime belongs to an older
 * configuration, and never holds a resolved secret.
 */
export function configFingerprint(config: MCPServerConfig | string): string | undefined {
  if (typeof config === 'string') return undefined;
  const { transport, command, args, url, websocketUrl, rootPath, disabled } = config as MCPServerConfig & {
    command?: string; args?: string[]; url?: string; websocketUrl?: string;
  };
  return [transport, command ?? '', (args ?? []).join(' '), url ?? '', websocketUrl ?? '', rootPath ?? '', disabled ? 'disabled' : 'enabled'].join('\0');
}

/** Record success without invalidating leases when the same client was revalidated. */
export function markConnected(serverName: string, configFingerprint?: string, reusedClient = false): number {
  const record = getRuntime(serverName);
  const newGeneration = !reusedClient || record.generation === 0;
  if (newGeneration) record.generation += 1;
  record.shutdownReceipt = undefined;
  record.state = 'warm';
  if (newGeneration || configFingerprint !== undefined) record.configFingerprint = configFingerprint;
  record.retryAttempts = 0;
  record.lastError = undefined;
  if (newGeneration) record.warmSince = Date.now();
  record.lastUsedAt = Date.now();
  return record.generation;
}

/** Record a failed connect. `handshake` distinguishes post-transport failures. */
export function markConnectFailed(
  serverName: string,
  error: string,
  handshake = false,
): void {
  const record = getRuntime(serverName);
  record.state = 'error';
  record.lastError = error;
  record.connectFailures = Math.min(record.connectFailures + 1, Number.MAX_SAFE_INTEGER);
  if (handshake) record.handshakeFailures += 1;
  record.retryAttempts += 1;
}

/**
 * ONE idempotent, awaitable teardown per runtime.
 *
 * Used for handshake failures, fatal transport errors, invalid clients,
 * reconnect replacement, disable/delete and application shutdown. Repeated calls
 * while a teardown is in flight fold onto the same promise, so "close it" is
 * safe to shout from several code paths at once — which is what previously
 * produced double-close races and orphaned grandchildren.
 */
export function beginTeardown(
  serverName: string,
  reason: string,
  close: (record: McpRuntimeRecord) => Promise<Partial<MCPShutdownObservation> | void>,
): Promise<MCPShutdownReceipt> {
  const record = getRuntime(serverName);
  if (record.teardownPromise) {
    log.debug(`beginTeardown: folding onto in-flight teardown for ${serverName} (${reason})`);
    return record.teardownPromise;
  }

  const startedAt = Date.now();
  record.state = 'stopping';
  record.teardownReason = reason;
  record.endConnect?.abort();

  const promise = Promise.resolve().then(async () => {
    // A teardown must not race the connect it is replacing.
    if (record.connectPromise) {
      await record.connectPromise.catch(() => undefined);
    }
    // A connect in flight may have registered a new generation while we waited.
    const generation = record.generation;
    record.state = 'stopping';
    let observation: MCPShutdownObservation = {
      processOwnership: 'unknown', exitOutcome: 'unknown', forced: false,
      errorClassification: 'exit_unobserved',
    };
    try {
      const result = await close(record);
      if (result) {
        observation = { ...observation, ...result };
        if (observation.forced) record.forcedKills += 1;
      }
    } catch (error) {
      observation.errorClassification = 'close_failed';
      log.warn(
        `beginTeardown: close failed for ${serverName} (${reason}): ` +
          `${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      record.lastTeardownMs = Math.max(0, Date.now() - startedAt);
      if (record.generation === generation) {
        record.state = 'cold';
        record.warmSince = undefined;
        record.configFingerprint = undefined;
      }
      if (record.teardownPromise === promise) record.teardownPromise = undefined;
    }
    const receipt: MCPShutdownReceipt = Object.freeze({
      schemaVersion: 1, runtimeId: record.runtimeId,
      workspace: record.workspace, serverName: record.serverName, generation,
      observedAt: new Date().toISOString(), durationMs: record.lastTeardownMs!,
      // Whitelist fields; never retain raw errors, commands or caller extras.
      processOwnership: observation.processOwnership,
      exitOutcome: observation.exitOutcome, forced: observation.forced,
      errorClassification: observation.errorClassification,
      ...(observation.isolation?.schemaVersion === 1
        && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(observation.isolation.generation)
        && ['removed', 'absent', 'unknown'].includes(observation.isolation.cleanupOutcome)
        ? { isolation: Object.freeze({ schemaVersion: 1 as const,
          generation: observation.isolation.generation, cleanupOutcome: observation.isolation.cleanupOutcome }) } : {}),
    });
    if (record.generation === generation) record.shutdownReceipt = receipt;
    return receipt;
  });

  record.teardownPromise = promise;
  return promise;
}

/** Only the current generation's receipt, never one from a replacement runtime. */
export function getShutdownReceipt(serverName: string): MCPShutdownReceipt | undefined {
  const record = peekRuntime(serverName);
  if (!record || record.connectPromise) return undefined;
  return record.shutdownReceipt?.generation === record.generation
    ? record.shutdownReceipt : undefined;
}

// --- Demand accounting (leases + pins) --------------------------------------

export function addLease(serverName: string): void {
  const record = getRuntime(serverName);
  record.leases += 1;
  record.lastUsedAt = Date.now();
}

export function removeLease(serverName: string): void {
  const record = getRuntime(serverName);
  record.leases = Math.max(0, record.leases - 1);
  record.lastUsedAt = Date.now();
}

export function addPin(serverName: string, pin: string): void {
  getRuntime(serverName).pins.add(pin);
}

export function removePin(serverName: string, pin: string): void {
  peekRuntime(serverName)?.pins.delete(pin);
}

/** Restart the idle clock of an existing runtime; never creates a record. */
export function touchRuntime(serverName: string, workspace = getCurrentWorkspace()): void {
  const record = registry().get(runtimeKey(serverName, workspace));
  if (record) record.lastUsedAt = Date.now();
}

interface RuntimeHoldOptions {
  workspace?: string;
  signal?: AbortSignal;
}

function releaseOf(record: McpRuntimeRecord, pin: string): () => void {
  let released = false;
  return () => {
    if (released) return;
    released = true;
    record.pins.delete(pin);
    record.holds.delete(pin);
    record.lastUsedAt = Date.now();
  };
}

/**
 * Pin servers under fresh names once no update is draining their current
 * connections. The admission check and all pin inserts are one synchronous
 * turn, so a drain cannot begin between them.
 */
export async function holdRuntimes(
  serverNames: Iterable<string>,
  holder: string,
  { workspace = getCurrentWorkspace(), signal }: RuntimeHoldOptions = {},
): Promise<() => void> {
  const names = [...new Set(serverNames)];
  for (;;) {
    signal?.throwIfAborted();
    const records = new Map(names.map(name => {
      const record = runtimeIn(workspace, name);
      return [record.key, record] as const;
    }));
    const drains = [...records.values()].flatMap(record => record.drain ? [record.drain.over] : []);
    if (drains.length > 0) {
      await abortable(Promise.race(drains), signal);
      continue;
    }
    const releases = [...records.values()].map(record => {
      const pin = `${holder}:${randomUUID()}`;
      record.pins.add(pin);
      record.holds.add(pin);
      return releaseOf(record, pin);
    });
    return () => { for (const release of releases) release(); };
  }
}

export function holdRuntime(
  serverName: string,
  holder: string,
  options?: RuntimeHoldOptions,
): Promise<() => void> {
  return holdRuntimes([serverName], holder, options);
}

export function hasRuntimeAdmission(
  serverName: string,
  workspace = getCurrentWorkspace(),
): boolean {
  return admissions.getStore()?.has(runtimeKey(serverName, workspace)) ?? false;
}

export function runWithRuntimeAdmission<T>(
  serverNames: Iterable<string>,
  task: () => T,
  workspace = getCurrentWorkspace(),
): T {
  const admitted = new Set(admissions.getStore());
  for (const serverName of serverNames) admitted.add(runtimeKey(serverName, workspace));
  return admissions.run(admitted, task);
}

/**
 * Stop admitting new work to this runtime until the returned release is called.
 * Existing borrowers remain counted and drain normally.
 */
export function beginRuntimeDrain(
  serverName: string,
  workspace = getCurrentWorkspace(),
): () => void {
  const record = runtimeIn(workspace, serverName);
  let drain = record.drain;
  if (!drain) {
    let end = () => {};
    drain = { over: new Promise<void>(resolve => { end = resolve; }), end, owners: 0 };
    record.drain = drain;
  }
  drain.owners += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    drain!.owners -= 1;
    if (drain!.owners > 0 || record.drain !== drain) return;
    record.drain = undefined;
    drain!.end();
  };
}

/** A runtime is in demand while any lease, pin or hold exists; the idle sweep asks this, a reconnect or restart asks hasWorkToInterrupt. */
export function hasDemand(serverName: string): boolean {
  const record = peekRuntime(serverName);
  if (!record) return false;
  return record.leases > 0 || record.pins.size > 0;
}

/** How long a reconnect waits for other borrowers of a server to finish. */
export const IN_USE_WAIT_MS = 30_000;

/**
 * A reconnect would interrupt a lease or a pin, but not a hold: a hold only
 * keeps the server from closing while unused, and the request that reconnects
 * may be the one holding it.
 */
export function hasWorkToInterrupt(serverName: string): boolean {
  return (peekRuntime(serverName)?.leases ?? 0) > 0 || hasPinnedWork(serverName);
}

/** Keeps a server on that the person wants on all the time. It is no work, so its connection may be replaced. */
export const ALWAYS_ON_PIN = 'always-on';

/** An App session, a subscription or a task lives in the server's current connection. */
export function hasPinnedWork(serverName: string): boolean {
  const record = peekRuntime(serverName);
  return !!record && Array.from(record.pins).some((pin) => pin !== ALWAYS_ON_PIN && !record.holds.has(pin));
}

/**
 * Resolves true once nothing leases or pins the server, or false when that has
 * not happened within `timeoutMs`. A caller that must not interrupt another
 * borrower waits here instead of refusing at once. Reconnects ignore their own
 * holds; callers replacing a running program can include every live request.
 */
export async function waitUntilUnused(
  serverName: string,
  timeoutMs = IN_USE_WAIT_MS,
  { includeHolds = false }: { includeHolds?: boolean } = {},
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  const isUsed = () => hasWorkToInterrupt(serverName)
    || (includeHolds && (peekRuntime(serverName)?.holds.size ?? 0) > 0);
  while (isUsed()) {
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => { setTimeout(resolve, 100); });
  }
  return true;
}

// --- Diagnostics ------------------------------------------------------------

export interface McpRuntimeDiagnostics {
  server: string;
  workspace: string;
  state: McpRuntimeState;
  generation: number;
  leases: number;
  pins: string[];
  idleMs: number;
  connectFailures: number;
  handshakeFailures: number;
  forcedKills: number;
  lastTeardownMs?: number;
  lastError?: string;
  shutdownReceipt?: MCPShutdownReceipt;
  draining: boolean;
}

/**
 * Bounded snapshot for the diagnostics report. Deliberately carries counters and
 * state only — never stderr, provider payloads or command lines.
 */
export function getLifecycleDiagnostics(allWorkspaces = false): McpRuntimeDiagnostics[] {
  const now = Date.now();
  const records = allWorkspaces ? listAllRuntimes() : listRuntimes();
  return records.map(record => ({
    server: newestName(record.serverName, record.workspace),
    workspace: record.workspace,
    state: record.state,
    generation: record.generation,
    leases: record.leases,
    pins: Array.from(record.pins),
    idleMs: Math.max(0, now - record.lastUsedAt),
    connectFailures: record.connectFailures,
    handshakeFailures: record.handshakeFailures,
    forcedKills: record.forcedKills,
    lastTeardownMs: record.lastTeardownMs,
    lastError: record.lastError,
    shutdownReceipt: record.connectPromise ? undefined : record.shutdownReceipt,
    draining: record.drain !== undefined,
  }));
}

/** Test-only: drop every runtime record. */
export function _resetLifecycleForTests(): void {
  for (const record of registry().values()) {
    const drain = record.drain;
    record.drain = undefined;
    drain?.end();
  }
  global.__flujo_mcp_lifecycle = undefined;
}
