import { randomUUID } from 'crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';
import { promisify } from 'util';

import { assertSafeCollectionId, runInWriteChain } from '@/utils/storage/backend';
import { retryTransientFileOperation } from '@/utils/transientFileRetry';
import { sharedFreshCheck } from '@/utils/sharedFreshCheck';
import { stableEnduringAgentId } from './ids';
import { traceSpan } from '@/backend/execution/flow/turnTrace';
import {
  getPersonaRuntimeClock, getPersonaFilesystemClock, type PersonaRuntimeClock, type PersonaRuntimeTimer,
} from './runtimeClock';
import {
  ensureWorkspaceDirs,
  getCurrentWorkspace,
  getWorkspaceDbDir,
} from '@/utils/workspace';
import { testSetting } from '@/shared/testSetting';
import { canonicalRealpath } from '@/utils/realpath';

const runtimeClock = getPersonaRuntimeClock();
const systemClock = getPersonaFilesystemClock();
// A paused/accelerated actor clock cannot drive physical filesystem contention.
// The context is shared across route bundles and covers acquisition, cleanup and
// nested Persona locks for the complete admitted mutation/capture.
const systemLockTime = globalThis.__flujo_filesystem_lock_system_time
  ??= new AsyncLocalStorage<boolean>();
const clockForLock = (): PersonaRuntimeClock => systemLockTime.getStore() ? systemClock : runtimeClock;

const LOCK_ROOT_SEGMENTS = ['.runtime-locks', 'enduring-agents'] as const;
const LOCK_ACQUIRE_TIMEOUT_MS = 15_000;
const LOCK_RETRY_MS = 25;
/** Nineteen short waits for a lock file another owner is retiring: about 0.5 s. */
const LOCK_FILE_RETRY_DELAYS_MS: readonly number[] = Object.freeze(Array.from({ length: 19 }, () => LOCK_RETRY_MS));
const PROCESS_BIRTH_CACHE_TTL_MS = 1_000;
/*
 * Process start-time probes run an OS command whose speed depends on the
 * machine (#1452). Each limit starts at a floor and follows how long probes
 * really take here: a timeout raises the next limit to three times the time
 * already spent, and each answer lets it fall back towards the real duration.
 * A timeout is uncertainty and must never be treated as stale-owner evidence.
 */
const PROBE_LIMIT_MULTIPLIER = 3;
// Foreign-PID probes run inside the 15-second lock acquisition budget.
const WINDOWS_FOREIGN_PROBE_FLOOR_MS = 900;
const FOREIGN_PROBE_CEILING_MS = LOCK_ACQUIRE_TIMEOUT_MS / 3;
// Our own and owned-child identities are established before lock acquisition,
// so they may wait much longer for a cold PowerShell on a busy Windows host.
const WINDOWS_OWNED_PROBE_FLOOR_MS = 10_000;
const DARWIN_PROBE_FLOOR_MS = 3_000;
// All tries of one round for our own or an owned child's identity share one
// budget, so a hung PowerShell holds lock callers for a bounded time. It starts
// at two minutes and grows by half after a round that only timed out, up to
// five minutes, so a machine that is merely slow still gets its answer; an
// answer shrinks it again. The next lock attempt starts a new round, so
// nothing waits for a restart.
const OWNED_PROBE_FIRST_ROUND_BUDGET_MS = 120_000;
const OWNED_PROBE_LONGEST_ROUND_BUDGET_MS = 5 * 60_000;
const OWNED_PROBE_ROUND_GROWTH = 1.5;
const OWN_PROCESS_BIRTH_PROBE_ATTEMPTS = 3;
const OWN_PROCESS_BIRTH_PROBE_RETRY_MS = 100;
const PROCESS_BIRTH_MARKER_SUPPORTED = ['darwin', 'linux', 'win32'].includes(process.platform);
const UUID_FILE_SEGMENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const execFileAsync = promisify(execFile);

interface ProcessBirthProbeOptions {
  encoding: 'utf8';
  timeout: number;
  windowsHide?: boolean;
  env?: NodeJS.ProcessEnv;
}

type ProcessBirthProbeRunner = (
  executable: string,
  args: string[],
  options: ProcessBirthProbeOptions,
) => Promise<{ stdout: string }>;

const defaultProcessBirthProbeRunner: ProcessBirthProbeRunner = async (
  executable,
  args,
  options,
) => {
  const { stdout } = await execFileAsync(executable, args, options);
  return { stdout: String(stdout) };
};
let processBirthProbeRunner = defaultProcessBirthProbeRunner;

declare global {
  var __flujo_filesystem_lock_system_time: AsyncLocalStorage<boolean> | undefined;
  // Next can evaluate this module in multiple route bundles in one process.
  // Sharing the incarnation prevents one bundle mistaking another bundle with
  // the same PID for a stale process after a hot reload.
  var __flujo_enduring_agent_process_instance_id: string | undefined;
  var __flujo_enduring_agent_process_birth_marker: Promise<string | null> | undefined;
  var __flujo_enduring_agent_process_birth_marker_v2: Promise<string | null> | undefined;
  var __flujo_enduring_agent_linux_boot_id: Promise<string | null> | undefined;
  // Shared by every bundle: the machine is as slow for all of them.
  var __flujo_process_birth_probe_observed_ms: number | undefined;
  var __flujo_enduring_agent_active_lock_owners: Set<string> | undefined;
  var __flujo_enduring_agent_issued_runtime_lock_scopes_v2: WeakMap<
    object,
    IssuedRuntimeLockScope
  > | undefined;
  var __flujo_enduring_agent_deferred_lock_cleanups: Set<string> | undefined;
  var __flujo_workspace_writer_admission_chains: Map<string, Promise<void>> | undefined;
  var __flujo_shared_workspace_writer_leases: Map<string, SharedWriterLease> | undefined;
  var __flujo_shared_model_catalog_readers_v2: Map<string, SharedCatalogReader> | undefined;
  var __flujo_shared_model_catalog_readers_v3: Map<string, Map<string, SharedCatalogReader>> | undefined;
  var __flujo_pending_model_catalog_writers: Map<string, number> | undefined;
  var __flujo_pending_model_catalog_writers_v2: Map<string, Map<string, ModelCatalogScope>> | undefined;
  var __flujo_pending_workspace_captures: Map<string, number> | undefined;
  var __flujo_model_catalog_lease_scope: AsyncLocalStorage<ModelCatalogLeaseStore> | undefined;
}

const PROCESS_INSTANCE_ID = global.__flujo_enduring_agent_process_instance_id ??= randomUUID();
const ACTIVE_OWNER_IDS = global.__flujo_enduring_agent_active_lock_owners ??= new Set<string>();
const ISSUED_RUNTIME_LOCKS = global.__flujo_enduring_agent_issued_runtime_lock_scopes_v2
  ??= new WeakMap<object, IssuedRuntimeLockScope>();
const DEFERRED_CLEANUP_KEYS = global.__flujo_enduring_agent_deferred_lock_cleanups
  ??= new Set<string>();
/**
 * Exact set of model IDs (including fallback policy members) covered by a
 * catalog reader registration or writer target, or `'*'` when every model is
 * covered (for whole-catalog writes or callers that cannot name a model).
 */
export type ModelCatalogScope = readonly string[] | '*';

export interface ModelCatalogBusyDetails {
  /** Model IDs whose active calls prevented the catalog edit, when known. */
  readonly modelIds?: readonly string[];
  /** Human-readable model names/labels currently in use, when known. */
  readonly modelLabels?: readonly string[];
  /** How many milliseconds the edit waited (0 for an immediate same-call conflict). */
  readonly waitedMs?: number;
  /** Number of live reader registrations holding a conflicting model. */
  readonly activeReaders?: number;
}

export interface ModelCatalogWaitInfo {
  readonly targetScope: ModelCatalogScope;
  readonly blockingModelIds?: readonly string[];
  readonly modelLabels?: readonly string[];
  readonly activeReaders: number;
  readonly waitedMs: number;
  readonly maxWaitMs: number;
}

export interface ModelCatalogLeaseOptions {
  /** Exact model IDs (and fallback policy members) this call will use, if already known. */
  readonly modelIds?: readonly string[];
}

export interface ModelCatalogWriteTarget {
  readonly scope: ModelCatalogScope;
  readonly modelLabels?: readonly string[];
}

export interface ModelCatalogWriteLeaseOptions {
  /** Static target scope when already known before acquiring admission. */
  readonly targetScope?: ModelCatalogScope;
  /** Human-readable labels for the models targeted by this edit. */
  readonly modelLabels?: readonly string[];
  /**
   * Re-evaluated under `.model-catalog-admission.lock` before checking readers
   * and executing the write, so targets always reflect the latest catalog.
   */
  readonly resolveTarget?: () => Promise<ModelCatalogWriteTarget>;
  /** Optional observer invoked when a write begins waiting on conflicting calls. */
  readonly onWait?: (info: ModelCatalogWaitInfo) => void;
}

interface ModelCatalogLeaseStore {
  lock: PersonaRuntimeLock;
  workspace: string;
  writer: boolean;
  readerId?: string;
  /** Scope currently covered by this reader lease; updated atomically on scope transitions. */
  scope?: string[] | '*';
  /** True only for the owning call (never an inherited child), so children cannot narrow a parent. */
  ownsScope?: boolean;
  /** Owning parent store for an inherited child, so widening attaches cleanup to the owner. */
  ownerStore?: ModelCatalogLeaseStore;
  /** Shared reader currently backing this owning call. */
  shared?: SharedCatalogReader;
  /** Earlier shared readers kept alive until this call ends when children overlapped a transition. */
  retainedShareds?: SharedCatalogReader[];
  /** Serializes concurrent scope transitions on this lease store. */
  transition?: Promise<void>;
  /** Absent for writers and for stores of older bundles. */
  call?: CatalogReaderCall;
}
const modelCatalogLeaseScope = global.__flujo_model_catalog_lease_scope
  ??= new AsyncLocalStorage<ModelCatalogLeaseStore>();
const processBirthCache = new Map<number, { checkedAt: number; marker: string | null }>();
const processBirthInFlight = new Map<number, Promise<string | null>>();

interface LockOwnerRecord {
  ownerId: string;
  processInstanceId: string;
  pid: number;
  /** Accepted only when reading old locks; v2 writers intentionally omit it. */
  processBirthMarker?: string;
  /** Canonical, boot-qualified marker used by v2 readers. */
  processBirthMarkerV2?: string;
  workspace: string;
  acquiredAt: number;
  /**
   * For model catalog reader and waiter locks: the exact model IDs covered by
   * this registration, or `'*'` (or omitted by older processes) for all models.
   */
  catalogModels?: string[] | '*';
}

interface RecoveryOwnerRecord extends LockOwnerRecord {
  targetOwnerId: string;
  targetProcessInstanceId: string;
  targetPid: number;
}

interface IssuedRuntimeLockScope {
  personaId: string;
  workspace: string;
  closing: boolean;
  activeOperations: number;
  idleWaiters: Set<() => void>;
}

export interface PersonaRuntimeLock {
  /** Re-check this immediately before each durable transition write. */
  assertOwned(): Promise<void>;
}

function getIssuedPersonaRuntimeLockScope(
  lock: PersonaRuntimeLock,
  personaId: string,
): IssuedRuntimeLockScope {
  const scope = ISSUED_RUNTIME_LOCKS.get(lock);
  if (
    !scope
    || scope.personaId !== personaId
    || scope.workspace !== getCurrentWorkspace()
  ) {
    throw new Error('Persona runtime lock capability was not issued by this runtime.');
  }
  return scope;
}

/** Keep the physical lock alive for the full dynamic extent of a durable write. */
export async function withIssuedPersonaRuntimeLockOperation<T>(
  lock: PersonaRuntimeLock,
  personaId: string,
  task: () => Promise<T>,
): Promise<T> {
  const scope = getIssuedPersonaRuntimeLockScope(lock, personaId);
  if (scope.closing) {
    throw new Error('Persona runtime lock capability is closing.');
  }
  scope.activeOperations += 1;
  try {
    await lock.assertOwned();
    return await task();
  } finally {
    scope.activeOperations -= 1;
    if (scope.activeOperations === 0) {
      for (const resolve of scope.idleWaiters) resolve();
      scope.idleWaiters.clear();
    }
  }
}

async function closeIssuedPersonaRuntimeLock(lock: PersonaRuntimeLock): Promise<void> {
  const scope = ISSUED_RUNTIME_LOCKS.get(lock);
  if (!scope) return;
  scope.closing = true;
  if (scope.activeOperations > 0) {
    await new Promise<void>((resolve) => scope.idleWaiters.add(resolve));
  }
}

export class PersonaRuntimeLockTimeoutError extends Error {
  readonly code = 'PERSONA_RUNTIME_LOCK_TIMEOUT' as const;

  constructor(readonly personaId: string) {
    super(`Timed out acquiring the runtime lock for Persona ${JSON.stringify(personaId)}.`);
    this.name = 'PersonaRuntimeLockTimeoutError';
  }
}

function formatCatalogWaitDuration(ms: number): string {
  if (ms >= 1_000) {
    const seconds = ms / 1_000;
    return `${Number.isInteger(seconds) ? seconds : seconds.toFixed(1)}s`;
  }
  return `${Math.max(1, Math.round(ms))}ms`;
}

function formatModelCatalogBusyMessage(details?: ModelCatalogBusyDetails): string {
  const labels = (details?.modelLabels ?? details?.modelIds ?? [])
    .map(label => label.trim())
    .filter(Boolean);
  const uniqueLabels = [...new Set(labels)];
  const targetText = uniqueLabels.length > 0
    ? uniqueLabels.map(label => `"${label}"`).join(', ')
    : '';
  const waitedMs = details?.waitedMs ?? 0;
  const activeReaders = details?.activeReaders ?? 1;
  if (waitedMs > 0) {
    const duration = formatCatalogWaitDuration(waitedMs);
    const callPhrase = activeReaders > 1 ? `${activeReaders} active model calls` : 'an active model call';
    const pronoun = activeReaders > 1 ? 'they finish' : 'it finishes';
    return targetText
      ? `Waited ${duration} for ${callPhrase} using ${targetText} to finish; retry after ${pronoun}.`
      : `Waited ${duration} for ${callPhrase} to finish; retry after ${pronoun}.`;
  }
  return targetText
    ? `Cannot edit ${targetText} during an active model call using it; retry after it finishes.`
    : 'Cannot edit the model catalog during an active model call; retry after it finishes.';
}

export class ModelCatalogBusyError extends Error {
  readonly code = 'MODEL_CATALOG_BUSY' as const;
  readonly details?: ModelCatalogBusyDetails;

  constructor(details?: ModelCatalogBusyDetails) {
    super(formatModelCatalogBusyMessage(details));
    this.name = 'ModelCatalogBusyError';
    if (details) this.details = details;
  }
}

export class PersonaRuntimeLockLostError extends Error {
  readonly code = 'PERSONA_RUNTIME_LOCK_LOST' as const;

  constructor(readonly personaId: string) {
    super(`Lost the runtime lock for Persona ${JSON.stringify(personaId)}.`);
    this.name = 'PersonaRuntimeLockLostError';
  }
}

export class PersonaRuntimeLockCorruptError extends Error {
  readonly code = 'PERSONA_RUNTIME_LOCK_CORRUPT' as const;

  constructor(readonly lockPath: string) {
    super(
      `Persona runtime lock ${JSON.stringify(lockPath)} is malformed. `
      + 'Stop processes using this workspace and restore or quarantine the damaged lock before restarting.',
    );
    this.name = 'PersonaRuntimeLockCorruptError';
  }
}

function delay(ms: number): Promise<void> {
  return clockForLock().sleep(ms);
}

async function ensureRuntimeLockRoot(): Promise<string> {
  await ensureWorkspaceDirs(getCurrentWorkspace());
  const dbDir = path.resolve(getWorkspaceDbDir());
  const lockRoot = path.join(dbDir, ...LOCK_ROOT_SEGMENTS);
  await fs.mkdir(lockRoot, { recursive: true });

  const [canonicalDb, canonicalRoot] = await Promise.all([
    canonicalRealpath(dbDir),
    canonicalRealpath(lockRoot),
  ]);
  const relative = path.relative(canonicalDb, canonicalRoot);
  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`Persona runtime lock root escapes the workspace database: ${lockRoot}`);
  }
  return canonicalRoot;
}

async function readLockRecord(lockPath: string): Promise<Record<string, unknown> | null> {
  let text: string;
  try {
    // Windows can deny a read while another owner retires the pathname. Read
    // again; never interpret inaccessible bytes as no owner.
    text = await retryTransientFileOperation(() => fs.readFile(lockPath, 'utf8'), {
      label: 'persona-lock-read', delaysMs: LOCK_FILE_RETRY_DELAYS_MS, sleep: delay,
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  let parsed: unknown;
  try { parsed = JSON.parse(text); }
  catch (error) {
    // Published locks have fully flushed bytes. Malformed content remains
    // corruption, never evidence that ownership may be stolen.
    if (error instanceof SyntaxError) throw new PersonaRuntimeLockCorruptError(lockPath);
    throw error;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new PersonaRuntimeLockCorruptError(lockPath);
  return parsed as Record<string, unknown>;
}

type ReadRecord<T> = Record<string, unknown> & T;

function isLockOwnerRecord(parsed: Record<string, unknown>): parsed is ReadRecord<LockOwnerRecord> {
  return !(
    typeof parsed.ownerId !== 'string'
    || !UUID_FILE_SEGMENT.test(parsed.ownerId)
    || typeof parsed.processInstanceId !== 'string'
    || typeof parsed.pid !== 'number'
    || !Number.isInteger(parsed.pid)
    || parsed.pid <= 0
    || (
      parsed.processBirthMarker !== undefined
      && typeof parsed.processBirthMarker !== 'string'
    )
    || (
      parsed.processBirthMarkerV2 !== undefined
      && typeof parsed.processBirthMarkerV2 !== 'string'
    )
    || typeof parsed.workspace !== 'string'
    || typeof parsed.acquiredAt !== 'number'
    || (
      parsed.catalogModels !== undefined
      && parsed.catalogModels !== '*'
      && (!Array.isArray(parsed.catalogModels)
        || parsed.catalogModels.some(item => typeof item !== 'string' || item.trim() === ''))
    )
  );
}

type RecoveryTarget = Pick<RecoveryOwnerRecord, 'targetOwnerId' | 'targetProcessInstanceId' | 'targetPid'>;

function hasRecoveryTarget(parsed: Record<string, unknown>): parsed is ReadRecord<RecoveryTarget> {
  return typeof parsed.targetOwnerId === 'string'
    && UUID_FILE_SEGMENT.test(parsed.targetOwnerId)
    && typeof parsed.targetProcessInstanceId === 'string'
    && typeof parsed.targetPid === 'number'
    && Number.isInteger(parsed.targetPid)
    && parsed.targetPid > 0;
}

function parseOwnerRecord(lockPath: string, parsed: Record<string, unknown>): LockOwnerRecord {
  if (!isLockOwnerRecord(parsed)) throw new PersonaRuntimeLockCorruptError(lockPath);
  return parsed;
}

async function readOwner(lockPath: string): Promise<LockOwnerRecord | null> {
  const parsed = await readLockRecord(lockPath);
  return parsed ? parseOwnerRecord(lockPath, parsed) : null;
}

async function readRecoveryOwner(lockPath: string): Promise<RecoveryOwnerRecord | null> {
  const parsed = await readLockRecord(lockPath);
  if (!parsed) return null;
  const owner = parseOwnerRecord(lockPath, parsed);
  if (!hasRecoveryTarget(parsed)) throw new PersonaRuntimeLockCorruptError(lockPath);
  return { ...owner, ...parsed };
}

async function listRecoveryOwners(
  lockRoot: string,
  lockPath: string,
  directoryNames: readonly string[],
): Promise<Array<{ path: string; owner: RecoveryOwnerRecord }>> {
  const prefix = `${path.basename(lockPath)}.recovery.`;
  const names = directoryNames.filter(
    (name) => name.startsWith(prefix) && UUID_FILE_SEGMENT.test(name.slice(prefix.length)),
  );
  const records = await Promise.all(names.map(async (name) => {
    const recoveryPath = path.join(lockRoot, name);
    const owner = await readRecoveryOwner(recoveryPath);
    return owner ? { path: recoveryPath, owner } : null;
  }));
  return records.filter(
    (record): record is { path: string; owner: RecoveryOwnerRecord } => record !== null,
  );
}

function abandonmentMarkerPath(lockPath: string, ownerId: string): string {
  if (!UUID_FILE_SEGMENT.test(ownerId)) {
    throw new Error(`Persona runtime lock owner id ${JSON.stringify(ownerId)} is malformed.`);
  }
  const lockDirectory = path.dirname(lockPath);
  const markerPath = path.join(
    lockDirectory,
    `${path.basename(lockPath)}.abandoned.${ownerId}`,
  );
  if (path.dirname(markerPath) !== lockDirectory) {
    throw new Error('Persona runtime abandonment marker escapes its lock directory.');
  }
  return markerPath;
}

function abandonedOwnerIdsFromNames(
  lockPath: string,
  directoryNames: readonly string[],
): Set<string> {
  const prefix = `${path.basename(lockPath)}.abandoned.`;
  const ownerIds = directoryNames
    .filter((name) => name.startsWith(prefix) && UUID_FILE_SEGMENT.test(name.slice(prefix.length)))
    .map((name) => name.slice(prefix.length));
  return new Set(ownerIds);
}

async function listAbandonedOwnerIds(
  lockRoot: string,
  lockPath: string,
): Promise<Set<string>> {
  return abandonedOwnerIdsFromNames(lockPath, await fs.readdir(lockRoot));
}

async function listLockCoordinationState(
  lockRoot: string,
  lockPath: string,
): Promise<{
  recoveries: Array<{ path: string; owner: RecoveryOwnerRecord }>;
  abandonedOwnerIds: Set<string>;
}> {
  // This listing belongs only to this acquisition phase. Scan again after
  // installing the canonical owner and on every contention-loop iteration.
  const directoryNames = await fs.readdir(lockRoot);
  return {
    recoveries: await listRecoveryOwners(lockRoot, lockPath, directoryNames),
    abandonedOwnerIds: abandonedOwnerIdsFromNames(lockPath, directoryNames),
  };
}

async function publishOwnerAbandoned(
  lockRoot: string,
  lockPath: string,
  owner: LockOwnerRecord,
): Promise<string> {
  const markerPath = abandonmentMarkerPath(lockPath, owner.ownerId);
  await installCandidateLockWithRetry(lockRoot, markerPath, owner);
  return markerPath;
}

async function cleanupAbandonmentMarker(markerPath: string): Promise<void> {
  try {
    await unlinkWithRetry(markerPath);
  } catch {
    // A leftover marker is safe and owner ids are never reused. A later scan
    // may remove it once no canonical/intent references that owner.
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ESRCH') return false;
    // EPERM or an unknown platform response is uncertainty: fail closed.
    return true;
  }
}

async function getLinuxBootId(): Promise<string | null> {
  const lookup = global.__flujo_enduring_agent_linux_boot_id
    ??= fs.readFile('/proc/sys/kernel/random/boot_id', 'utf8')
      .then((value) => value.trim() || null)
      .catch(() => null);
  const bootId = await lookup;
  if (!bootId && global.__flujo_enduring_agent_linux_boot_id === lookup) {
    global.__flujo_enduring_agent_linux_boot_id = undefined;
  }
  return bootId;
}

function ownedProbeRoundBudgetMs(): number {
  const learned = (global.__flujo_process_birth_probe_observed_ms ?? 0) * OWNED_PROBE_ROUND_GROWTH;
  return Math.min(Math.max(OWNED_PROBE_FIRST_ROUND_BUDGET_MS, learned), OWNED_PROBE_LONGEST_ROUND_BUDGET_MS);
}

/** A try shorter than the platform's own minimum cannot answer, so it is not started. */
function ownedProbeShortestTryMs(): number {
  if (process.platform === 'win32') return WINDOWS_OWNED_PROBE_FLOOR_MS;
  if (process.platform === 'darwin') return DARWIN_PROBE_FLOOR_MS;
  return 1_000;
}

function processBirthProbeTimeoutMs(owned: boolean, floorMs: number, ownedLimitMs = ownedProbeRoundBudgetMs()): number {
  const learned = (global.__flujo_process_birth_probe_observed_ms ?? 0) * PROBE_LIMIT_MULTIPLIER;
  return Math.round(Math.min(Math.max(floorMs, learned), owned ? ownedLimitMs : FOREIGN_PROBE_CEILING_MS));
}

function isProbeTimeout(error: unknown): boolean {
  const details = error as { code?: unknown; killed?: unknown } | null;
  return details?.killed === true || details?.code === 'ETIMEDOUT';
}

async function runProcessBirthProbe(
  executable: string,
  args: string[],
  options: ProcessBirthProbeOptions,
): Promise<{ stdout: string }> {
  const startedAt = systemClock.monotonicNow();
  try {
    const result = await processBirthProbeRunner(executable, args, options);
    const observed = global.__flujo_process_birth_probe_observed_ms ?? 0;
    global.__flujo_process_birth_probe_observed_ms = Math.max(systemClock.monotonicNow() - startedAt, observed / 2);
    return result;
  } catch (error) {
    if (isProbeTimeout(error)) {
      global.__flujo_process_birth_probe_observed_ms = Math.max(
        global.__flujo_process_birth_probe_observed_ms ?? 0,
        options.timeout,
      );
    }
    throw error;
  }
}

/**
 * Asks .NET directly: `Get-Process` first loads PowerShell modules, which took
 * 23-30 s on a fresh Windows Server 2025 profile.
 */
async function queryWindowsProcessBirthMarker(
  pid: number,
  owned = pid === process.pid,
  ownedLimitMs?: number,
): Promise<string | null> {
  const systemRoot = process.env.SystemRoot ?? process.env.WINDIR;
  if (!systemRoot || !path.win32.isAbsolute(systemRoot)) return null;
  const normalizedSystemRoot = path.win32.normalize(systemRoot);
  if (!/^[a-z]:\\/i.test(normalizedSystemRoot)) return null;
  const powershellPath = path.win32.join(
    normalizedSystemRoot,
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  );
  const { stdout } = await runProcessBirthProbe(powershellPath, [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    `[System.Diagnostics.Process]::GetProcessById(${pid}).StartTime.ToUniversalTime().Ticks`,
  ], {
    encoding: 'utf8',
    timeout: processBirthProbeTimeoutMs(
      owned,
      owned ? WINDOWS_OWNED_PROBE_FLOOR_MS : WINDOWS_FOREIGN_PROBE_FLOOR_MS,
      ownedLimitMs,
    ),
    windowsHide: true,
  });
  const value = stdout.trim();
  // Only an actual positive decimal tick count is comparable across processes.
  // Reject warnings, partial output, and other unexpected PowerShell text.
  return /^[1-9]\d*$/.test(value) ? `win32-v2:${value}` : null;
}

async function queryPlatformProcessBirthMarker(
  pid: number,
  owned = pid === process.pid,
  ownedLimitMs?: number,
): Promise<string | null> {
  if (process.platform === 'linux') {
    const [stat, bootId] = await Promise.all([
      fs.readFile(`/proc/${pid}/stat`, 'utf8'),
      getLinuxBootId(),
    ]);
    if (!bootId) return null;
    const closeParen = stat.lastIndexOf(')');
    if (closeParen < 0) return null;
    // Fields after the executable name begin at proc field 3; starttime is 22.
    const fields = stat.slice(closeParen + 1).trim().split(/\s+/);
    if (fields[0] === 'Z') return 'dead:linux-zombie';
    const startTime = fields[19];
    return startTime ? `linux-v2:${bootId}:${startTime}` : null;
  }
  if (process.platform === 'win32') {
    return queryWindowsProcessBirthMarker(pid, owned, ownedLimitMs);
  }
  if (process.platform === 'darwin') {
    const { stdout } = await runProcessBirthProbe('/bin/ps', [
      '-o',
      'state=',
      '-o',
      'lstart=',
      '-p',
      String(pid),
    ], {
      encoding: 'utf8',
      timeout: processBirthProbeTimeoutMs(owned, DARWIN_PROBE_FLOOR_MS, ownedLimitMs),
      env: { ...process.env, LANG: 'C', LC_ALL: 'C', TZ: 'UTC' },
    });
    const value = stdout.trim();
    const parsed = /^(\S+)\s+(.+)$/.exec(value);
    if (!parsed) return null;
    if (parsed[1].includes('Z')) return 'dead:darwin-zombie';
    return `darwin-v2:${parsed[2].trim()}`;
  }
  return null;
}

let processBirthMarkerProbe = queryPlatformProcessBirthMarker;

interface ProcessBirthObservation {
  marker: string | null;
  failure?: string;
}

async function observeProcessBirthMarker(
  pid: number,
  ownedStartup = false,
  ownedLimitMs?: number,
): Promise<ProcessBirthObservation> {
  try {
    const marker = ownedStartup && processBirthMarkerProbe === queryPlatformProcessBirthMarker
      ? await queryPlatformProcessBirthMarker(pid, true, ownedLimitMs)
      : await processBirthMarkerProbe(pid);
    return marker ? { marker } : { marker: null, failure: 'probe returned no valid birth identity' };
  } catch (error) {
    // Probe failures and timeouts are uncertainty. Callers must remain fail
    // closed and may only recover a lock from explicit stale-owner evidence.
    const details = error as { code?: unknown } | null;
    const code = typeof details?.code === 'string' && /^[A-Z0-9_]{1,32}$/.test(details.code)
      ? details.code
      : undefined;
    const failure = isProbeTimeout(error)
      ? 'process birth probe timed out'
      : `process birth probe failed${code ? ` (${code})` : ''}`;
    return { marker: null, failure };
  }
}

async function queryProcessBirthMarker(pid: number, ownedStartup = false): Promise<string | null> {
  return (await observeProcessBirthMarker(pid, ownedStartup)).marker;
}

interface OwnedBirthRound {
  marker?: string;
  failure: string;
  attempts: number;
}

/** Up to three tries for an owned identity, together inside one round budget. */
async function observeOwnedBirthRound(pid: number, clock: PersonaRuntimeClock): Promise<OwnedBirthRound> {
  const endsAt = clock.monotonicNow() + ownedProbeRoundBudgetMs();
  const shortestTry = ownedProbeShortestTryMs();
  let failure = 'probe returned no valid birth identity';
  let attempts = 0;
  for (;;) {
    const remaining = endsAt - clock.monotonicNow();
    if (attempts >= OWN_PROCESS_BIRTH_PROBE_ATTEMPTS || remaining < shortestTry) {
      return { failure, attempts };
    }
    attempts += 1;
    const observation = await observeProcessBirthMarker(pid, true, remaining);
    if (observation.marker && birthMarkerVersion(observation.marker)) {
      return { marker: observation.marker, failure, attempts };
    }
    failure = observation.failure ?? 'probe returned an invalid birth identity';
    const leftAfterPause = endsAt - clock.monotonicNow() - OWN_PROCESS_BIRTH_PROBE_RETRY_MS;
    if (attempts >= OWN_PROCESS_BIRTH_PROBE_ATTEMPTS || leftAfterPause < shortestTry) {
      return { failure, attempts };
    }
    await clock.sleep(OWN_PROCESS_BIRTH_PROBE_RETRY_MS);
  }
}

async function establishOwnProcessBirthMarkerV2(): Promise<string | null> {
  if (!PROCESS_BIRTH_MARKER_SUPPORTED) return queryProcessBirthMarker(process.pid);
  const round = await observeOwnedBirthRound(process.pid, clockForLock());
  if (round.marker) return round.marker;
  throw new Error(
    'Unable to establish this process birth identity for Persona locking. '
    + `Failed after ${round.attempts} attempt${round.attempts === 1 ? '' : 's'}: ${round.failure}.`,
  );
}

async function getOwnProcessBirthMarkerV2(): Promise<string | null> {
  const lookup = global.__flujo_enduring_agent_process_birth_marker_v2
    ??= establishOwnProcessBirthMarkerV2();
  try {
    const marker = await lookup;
    // Older route/dev bundles share this global key but used a single nullable
    // probe. Validate their result too: no supported-platform owner may be
    // issued without a comparable OS identity, regardless of who cached it.
    if (PROCESS_BIRTH_MARKER_SUPPORTED && (!marker || !birthMarkerVersion(marker))) {
      throw new Error(
        'Unable to establish this process birth identity for Persona locking. '
        + 'Shared process birth identity is missing or invalid.',
      );
    }
    if (!marker && global.__flujo_enduring_agent_process_birth_marker_v2 === lookup) {
      global.__flujo_enduring_agent_process_birth_marker_v2 = undefined;
    }
    return marker;
  } catch (error) {
    // Every waiter observes the same exhausted sequence. A later lock attempt
    // can retry, without an old waiter clearing a successor's shared promise.
    if (global.__flujo_enduring_agent_process_birth_marker_v2 === lookup) {
      global.__flujo_enduring_agent_process_birth_marker_v2 = undefined;
    }
    throw error;
  }
}

/**
 * Establish and cache this process's fail-closed birth identity before a
 * readiness boundary is advertised (issue #457).
 *
 * Runtime locks still call the private lookup themselves. This initializer is
 * intentionally narrow: subprocess bootstraps can make "ready" truthful
 * without exposing the marker or weakening PID-reuse protection.
 */
export async function initializePersonaRuntimeLockProcessIdentity(): Promise<void> {
  await getOwnProcessBirthMarkerV2();
}

async function getProcessBirthMarker(pid: number): Promise<string | null> {
  if (pid === process.pid) return getOwnProcessBirthMarkerV2();
  const cached = processBirthCache.get(pid);
  if (cached && clockForLock().monotonicNow() - cached.checkedAt < PROCESS_BIRTH_CACHE_TTL_MS) {
    return cached.marker;
  }
  const existing = processBirthInFlight.get(pid);
  if (existing) return existing;

  const lookup = queryProcessBirthMarker(pid)
    .then((marker) => {
      processBirthCache.set(pid, { checkedAt: clockForLock().monotonicNow(), marker });
      return marker;
    })
    .finally(() => {
      if (processBirthInFlight.get(pid) === lookup) {
        processBirthInFlight.delete(pid);
      }
    });
  processBirthInFlight.set(pid, lookup);
  return lookup;
}

/** Narrow test seam for deterministic process-probe regression coverage. */
export function _setPersonaRuntimeLockProcessBirthProbeForTests(
  probe?: (pid: number) => Promise<string | null>,
): void {
  processBirthMarkerProbe = probe ?? queryPlatformProcessBirthMarker;
  processBirthCache.clear();
  processBirthInFlight.clear();
  global.__flujo_process_birth_probe_observed_ms = undefined;
}

export function _setPersonaRuntimeLockProcessBirthProbeRunnerForTests(
  runner?: ProcessBirthProbeRunner,
): void {
  processBirthProbeRunner = runner ?? defaultProcessBirthProbeRunner;
  global.__flujo_process_birth_probe_observed_ms = undefined;
}

export async function _getPersonaRuntimeLockProcessBirthMarkerForTests(
  pid: number,
): Promise<string | null> {
  return getProcessBirthMarker(pid);
}

export async function _queryWindowsProcessBirthMarkerForTests(
  pid: number,
): Promise<string | null> {
  try {
    return await queryWindowsProcessBirthMarker(pid);
  } catch {
    return null;
  }
}

function birthMarkerVersion(marker: string): string | null {
  if (/^linux-v2:[0-9a-f-]{36}:\d+$/i.test(marker)) return 'linux-v2';
  if (
    /^darwin-v2:[A-Z][a-z]{2} [A-Z][a-z]{2}\s+\d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/
      .test(marker)
  ) return 'darwin-v2';
  if (/^win32-v2:\d+$/.test(marker)) return 'win32-v2';
  return null;
}

function birthMarkersProveDifferent(recorded: string, current: string): boolean {
  if (current.startsWith('dead:')) return true;
  const recordedVersion = birthMarkerVersion(recorded);
  return Boolean(
    recordedVersion
    && recordedVersion === birthMarkerVersion(current)
    && recorded !== current,
  );
}

async function isOwnerProcessAlive(
  owner: LockOwnerRecord,
  abandonedOwnerIds: ReadonlySet<string>,
): Promise<boolean> {
  if (abandonedOwnerIds.has(owner.ownerId)) return false;
  if (owner.pid === process.pid) {
    const ownBirthMarker = await getOwnProcessBirthMarkerV2();
    if (
      owner.processBirthMarkerV2
      && ownBirthMarker
      && birthMarkersProveDifferent(owner.processBirthMarkerV2, ownBirthMarker)
    ) return false;
    if (owner.processInstanceId === PROCESS_INSTANCE_ID) {
      return ACTIVE_OWNER_IDS.has(owner.ownerId);
    }
    // A sibling isolate can share a PID without sharing JS globals. Matching
    // OS birth identity proves the process itself is still alive; fail closed
    // when the platform cannot provide that identity.
    if (!owner.processBirthMarkerV2 || !ownBirthMarker) return true;
    return !birthMarkersProveDifferent(owner.processBirthMarkerV2, ownBirthMarker);
  }
  if (!isProcessAlive(owner.pid)) return false;
  if (!owner.processBirthMarkerV2) {
    // Legacy owners have no comparable v2 identity, but a canonical probe can
    // still prove that their PID is an unreaped zombie. Every other result is
    // uncertainty and remains fail-closed/alive for rolling compatibility.
    let current = await getProcessBirthMarker(owner.pid);
    if (current?.startsWith('dead:')) {
      current = await queryProcessBirthMarker(owner.pid);
      processBirthCache.set(owner.pid, {
        checkedAt: clockForLock().monotonicNow(),
        marker: current,
      });
    }
    return !current?.startsWith('dead:');
  }
  let currentBirthMarker = await getProcessBirthMarker(owner.pid);
  if (
    currentBirthMarker
    && birthMarkersProveDifferent(owner.processBirthMarkerV2, currentBirthMarker)
  ) {
    // A PID can be reused inside the short positive cache window. A mismatch
    // is therefore only evidence of death after a fresh OS observation; a
    // cached match is safe but a cached mismatch is not.
    currentBirthMarker = await queryProcessBirthMarker(owner.pid);
    processBirthCache.set(owner.pid, {
      checkedAt: clockForLock().monotonicNow(),
      marker: currentBirthMarker,
    });
  }
  return !currentBirthMarker
    || !birthMarkersProveDifferent(owner.processBirthMarkerV2, currentBirthMarker);
}

export async function _isPersonaRuntimeLockOwnerAliveForTests(
  pid: number,
  processBirthMarkerV2?: string,
): Promise<boolean> {
  return isOwnerProcessAlive({
    ownerId: randomUUID(),
    processInstanceId: 'runtime-lock-process-probe-test',
    pid,
    processBirthMarkerV2,
    workspace: getCurrentWorkspace(),
    acquiredAt: 0,
  }, new Set());
}

/** Process identity shared by durable local jobs, including detached subflows. */
export interface RuntimeProcessIdentity {
  pid: number;
  processInstanceId: string;
  processBirthMarkerV2?: string;
}

/** Bind a newly spawned child to an OS birth observation, never to PID alone. */
export async function captureRuntimeChildIdentity(pid: number): Promise<RuntimeProcessIdentity> {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Invalid child PID.');
  // Fresh owned-child admission must establish a real incarnation before any
  // protocol traffic. Retry transient startup uncertainty within the existing
  // bounded warmup; foreign contention probes retain their short deadline.
  const { marker } = await observeOwnedBirthRound(pid, systemClock);
  if (!marker) throw new Error('Child process birth identity is unavailable.');
  return { pid, processInstanceId: randomUUID(), processBirthMarkerV2: marker };
}

/** Positive admission evidence, distinct from conservatively retaining an
 * uncertain lock owner. Missing, stale or incomparable OS observations fail. */
export async function probeRuntimeProcessIdentity(identity: RuntimeProcessIdentity): Promise<boolean> {
  if(!Number.isSafeInteger(identity.pid)||identity.pid<=0||!identity.processInstanceId
    ||!identity.processBirthMarkerV2||!birthMarkerVersion(identity.processBirthMarkerV2))return false;
  const observed=await queryProcessBirthMarker(identity.pid);
  return observed===identity.processBirthMarkerV2;
}

export async function getRuntimeProcessIdentity(): Promise<RuntimeProcessIdentity> {
  const birth = await getOwnProcessBirthMarkerV2();
  return {
    pid: process.pid,
    processInstanceId: PROCESS_INSTANCE_ID,
    ...(birth ? { processBirthMarkerV2: birth } : {}),
  };
}

/** Uncertain probes and PID reuse without comparable birth metadata stay live. */
export async function isRuntimeProcessIdentityAlive(identity: RuntimeProcessIdentity): Promise<boolean> {
  if (identity.pid === process.pid && identity.processInstanceId === PROCESS_INSTANCE_ID) return true;
  return isOwnerProcessAlive({
    ...identity,
    ownerId: 'detached-process-owner',
    workspace: getCurrentWorkspace(),
    acquiredAt: 0,
  }, new Set());
}

async function unlinkWithRetry(filePath: string): Promise<void> {
  try {
    await retryTransientFileOperation(() => fs.unlink(filePath), {
      label: 'persona-lock-unlink', delaysMs: LOCK_FILE_RETRY_DELAYS_MS, sleep: delay,
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

async function installCandidateLock(
  lockRoot: string,
  lockPath: string,
  owner: LockOwnerRecord,
): Promise<boolean> {
  const candidatePath = path.join(
    lockRoot,
    `${path.basename(lockPath)}.candidate.${randomUUID()}`,
  );
  try {
    const candidate = await fs.open(candidatePath, 'wx', 0o600);
    try {
      await candidate.writeFile(JSON.stringify(owner), 'utf8');
      // Publishing buffered bytes is atomic for readers but can leave a
      // zero-filled canonical lock after a crash. Flush before publishing the
      // hard link so owner identity is durable before protected work starts.
      await candidate.sync();
    } finally {
      await candidate.close();
    }
    try {
      // Hard-link installation is an atomic create-if-absent operation on the
      // shared local filesystem. Unlike an empty lock directory, the canonical
      // path is never visible without a complete owner record.
      await fs.link(candidatePath, lockPath);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
      throw error;
    }
  } finally {
    try { await fs.unlink(candidatePath); } catch { /* best-effort candidate cleanup */ }
  }
}

async function installCandidateLockWithRetry(
  lockRoot: string,
  lockPath: string,
  owner: LockOwnerRecord,
): Promise<boolean> {
  const startedAt = clockForLock().monotonicNow();
  return retryTransientFileOperation(() => installCandidateLock(lockRoot, lockPath, owner), {
    label: 'persona-lock-install', sleep: delay,
    delaysMs: () => clockForLock().monotonicNow() - startedAt >= LOCK_ACQUIRE_TIMEOUT_MS ? undefined : LOCK_RETRY_MS,
  });
}

function backgroundDelay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = clockForLock().setTimer(resolve, ms);
    timer.unref();
  });
}

function scheduleRecoveryIntentCleanup(
  lockRoot: string,
  lockPath: string,
  intentPath: string,
  intent: RecoveryOwnerRecord,
): void {
  const cleanupKey = `intent:${intentPath}`;
  if (DEFERRED_CLEANUP_KEYS.has(cleanupKey)) return;
  DEFERRED_CLEANUP_KEYS.add(cleanupKey);
  void (async () => {
    while (true) {
      let markerPath: string | null = null;
      try {
        markerPath = await publishOwnerAbandoned(lockRoot, lockPath, intent);
      } catch {
        // The unique intent can still be removed directly once the filesystem
        // becomes writable; its path is never reused by another operation.
      }
      ACTIVE_OWNER_IDS.delete(intent.ownerId);
      try {
        await unlinkWithRetry(intentPath);
        if (markerPath) await cleanupAbandonmentMarker(markerPath);
        return;
      } catch {
        await backgroundDelay(1_000);
      }
    }
  })().finally(() => {
    DEFERRED_CLEANUP_KEYS.delete(cleanupKey);
  });
}

async function withRecoveryIntent<T>(
  lockRoot: string,
  lockPath: string,
  target: LockOwnerRecord,
  task: (intent: RecoveryOwnerRecord) => Promise<T>,
): Promise<T> {
  const processBirthMarkerV2 = await getOwnProcessBirthMarkerV2();
  const intent: RecoveryOwnerRecord = {
    ownerId: randomUUID(),
    processInstanceId: PROCESS_INSTANCE_ID,
    pid: process.pid,
    ...(processBirthMarkerV2 ? { processBirthMarkerV2 } : {}),
    workspace: getCurrentWorkspace(),
    acquiredAt: clockForLock().now(),
    targetOwnerId: target.ownerId,
    targetProcessInstanceId: target.processInstanceId,
    targetPid: target.pid,
  };
  const intentPath = `${lockPath}.recovery.${intent.ownerId}`;
  ACTIVE_OWNER_IDS.add(intent.ownerId);
  let installed = false;
  try {
    installed = await installCandidateLockWithRetry(lockRoot, intentPath, intent);
    if (!installed) {
      throw new Error(`Recovery intent ${JSON.stringify(intent.ownerId)} already exists.`);
    }
    return await task(intent);
  } finally {
    if (installed) {
      let markerPath: string | null = null;
      try {
        markerPath = await publishOwnerAbandoned(lockRoot, lockPath, intent);
      } catch {
        // Unlink may still succeed. If it does not, the deferred cleanup keeps
        // retrying after this logical operation has unwound.
      }
      ACTIVE_OWNER_IDS.delete(intent.ownerId);
      try {
        await unlinkWithRetry(intentPath);
        if (markerPath) await cleanupAbandonmentMarker(markerPath);
      } catch {
        scheduleRecoveryIntentCleanup(lockRoot, lockPath, intentPath, intent);
      }
    } else {
      ACTIVE_OWNER_IDS.delete(intent.ownerId);
    }
  }
}

async function retireOwnedCanonical(
  lockRoot: string,
  lockPath: string,
  owner: LockOwnerRecord,
): Promise<void> {
  // Keep a healthy logical owner live until its unlink completes. Other
  // processes cannot recover this owner while it is live, and acquisition has
  // already drained predecessor recovery intents before protected work began.
  // Publishing abandonment first would require another intent to guard this
  // unlink; that slower protocol is reserved for failed/uncertain retirement.
  if (ACTIVE_OWNER_IDS.has(owner.ownerId)) {
    try {
      const current = await readOwner(lockPath);
      if (current?.ownerId === owner.ownerId
          && current.processInstanceId === owner.processInstanceId
          && current.pid === owner.pid) {
        await unlinkWithRetry(lockPath);
        return;
      }
    } catch {
      // Preserve the intent/abandonment protocol and deferred cleanup below.
    }
  }
  await withRecoveryIntent(lockRoot, lockPath, owner, async () => {
    let markerPath: string | null = null;
    try {
      markerPath = await publishOwnerAbandoned(lockRoot, lockPath, owner);
    } finally {
      // The intent remains a live barrier until the conditional unlink below
      // finishes, so making the logical owner reclaimable here is safe.
      ACTIVE_OWNER_IDS.delete(owner.ownerId);
    }
    let removed = false;
    try {
      const current = await readOwner(lockPath);
      if (
        current?.ownerId === owner.ownerId
        && current.processInstanceId === owner.processInstanceId
        && current.pid === owner.pid
      ) {
        await unlinkWithRetry(lockPath);
      }
      removed = true;
    } finally {
      if (removed && markerPath) await cleanupAbandonmentMarker(markerPath);
    }
  });
}

function scheduleOwnedCanonicalRetirement(
  lockRoot: string,
  lockPath: string,
  owner: LockOwnerRecord,
): void {
  const cleanupKey = `canonical:${lockPath}:${owner.ownerId}`;
  if (DEFERRED_CLEANUP_KEYS.has(cleanupKey)) return;
  DEFERRED_CLEANUP_KEYS.add(cleanupKey);
  void (async () => {
    while (true) {
      try {
        await retireOwnedCanonical(lockRoot, lockPath, owner);
        return;
      } catch {
        try {
          const current = await readOwner(lockPath);
          if (
            !current
            || current.ownerId !== owner.ownerId
            || current.processInstanceId !== owner.processInstanceId
            || current.pid !== owner.pid
          ) return;
        } catch {
          // A transient read failure is uncertainty; retry without touching it.
        }
        await backgroundDelay(1_000);
      }
    }
  })().finally(() => {
    DEFERRED_CLEANUP_KEYS.delete(cleanupKey);
  });
}

async function acquireFilesystemLock(
  personaId: string,
  timeoutMs = LOCK_ACQUIRE_TIMEOUT_MS,
  ownerExtras?: Pick<LockOwnerRecord, 'catalogModels'>,
  sharedLockRoot?: string,
  signal?: AbortSignal,
): Promise<{
  lock: PersonaRuntimeLock;
  release: () => Promise<void>;
  /** Canonical directory holding the lock file. */
  lockRoot: string;
}> {
  const lockRoot = sharedLockRoot ?? await ensureRuntimeLockRoot();
  const lockPath = path.join(lockRoot, `${personaId}.lock`);
  const processBirthMarkerV2 = await getOwnProcessBirthMarkerV2();
  const owner: LockOwnerRecord = {
    ownerId: randomUUID(),
    processInstanceId: PROCESS_INSTANCE_ID,
    pid: process.pid,
    ...(processBirthMarkerV2 ? { processBirthMarkerV2 } : {}),
    workspace: getCurrentWorkspace(),
    acquiredAt: clockForLock().now(),
    ...(ownerExtras?.catalogModels !== undefined ? { catalogModels: ownerExtras.catalogModels } : {}),
  };
  ACTIVE_OWNER_IDS.add(owner.ownerId);
  const acquireStartedAt = clockForLock().monotonicNow();
  let canonicalInstalled = false;

  try {
    while (true) {
      signal?.throwIfAborted();
      const { recoveries, abandonedOwnerIds } = await listLockCoordinationState(lockRoot, lockPath);
      const recoveryStates = await Promise.all(recoveries.map(async (recovery) => ({
        ...recovery,
        alive: await isOwnerProcessAlive(recovery.owner, abandonedOwnerIds),
      })));
      const liveRecoveries = recoveryStates.filter((recovery) => recovery.alive);
      await Promise.all(recoveryStates
        .filter((recovery) => !recovery.alive)
        // Recovery intent paths contain a random acquisition id and are never
        // reused, so removing a proven-dead intent cannot delete a successor.
        .map(async ({ path: recoveryPath, owner: recovery }) => {
          await unlinkWithRetry(recoveryPath);
          await cleanupAbandonmentMarker(abandonmentMarkerPath(lockPath, recovery.ownerId));
        }));
      if (liveRecoveries.length > 0) {
        if (clockForLock().monotonicNow() - acquireStartedAt >= timeoutMs) {
          throw new PersonaRuntimeLockTimeoutError(personaId);
        }
        await delay(LOCK_RETRY_MS);
        continue;
      }

      if (canonicalInstalled) {
        const installed = await readOwner(lockPath);
        if (
          installed?.ownerId === owner.ownerId
          && installed.processInstanceId === owner.processInstanceId
          && installed.pid === owner.pid
        ) break;
        canonicalInstalled = false;
      }

      if (await installCandidateLockWithRetry(lockRoot, lockPath, owner)) {
        canonicalInstalled = true;
        // A recovery intent may have appeared after the scan but before our
        // installation. Do not enter the critical section until every live
        // recovery syscall has finished, then verify none deleted this lock from
        // a stale view of its predecessor.
        const {
          recoveries: afterInstall,
          abandonedOwnerIds: abandonedAfterInstall,
        } = await listLockCoordinationState(lockRoot, lockPath);
        const liveAfterInstall = await Promise.all(afterInstall.map(
          ({ owner: recovery }) => isOwnerProcessAlive(recovery, abandonedAfterInstall),
        ));
        if (liveAfterInstall.some(Boolean)) {
          await delay(LOCK_RETRY_MS);
          continue;
        }
        const installed = await readOwner(lockPath);
        if (
          installed?.ownerId === owner.ownerId
          && installed.processInstanceId === owner.processInstanceId
          && installed.pid === owner.pid
        ) break;
        canonicalInstalled = false;
        continue;
      }
      const current = await readOwner(lockPath);
      if (!current) continue;
      if (!await isOwnerProcessAlive(current, abandonedOwnerIds)) {
        // Every recoverer publishes a unique live intent before its possible
        // unlink. A successor waits for all intents and re-checks ownership, so
        // multiple stale views cannot let a slow recoverer delete a lock that has
        // already begun writing.
        await withRecoveryIntent(lockRoot, lockPath, current, async (recoveryOwner) => {
          const target = await readOwner(lockPath);
          const abandonedAtUnlink = await listAbandonedOwnerIds(lockRoot, lockPath);
          if (
            target
            && target.ownerId === recoveryOwner.targetOwnerId
            && target.processInstanceId === recoveryOwner.targetProcessInstanceId
            && target.pid === recoveryOwner.targetPid
            && !await isOwnerProcessAlive(target, abandonedAtUnlink)
          ) {
            await unlinkWithRetry(lockPath);
            await cleanupAbandonmentMarker(
              abandonmentMarkerPath(lockPath, target.ownerId),
            );
          }
        });
        continue;
      }
      if (clockForLock().monotonicNow() - acquireStartedAt >= timeoutMs) {
        throw new PersonaRuntimeLockTimeoutError(personaId);
      }
      await delay(LOCK_RETRY_MS);
    }
  } catch (error) {
    try {
      if (canonicalInstalled) {
        try {
          await retireOwnedCanonical(lockRoot, lockPath, owner);
        } catch (cleanupError) {
          scheduleOwnedCanonicalRetirement(lockRoot, lockPath, owner);
          throw cleanupError;
        }
      }
    } finally {
      ACTIVE_OWNER_IDS.delete(owner.ownerId);
    }
    throw error;
  }

  // Every covered write verifies ownership before and after it runs; writes
  // that ask together share one fresh read of the lock file (#757).
  const assertOwned = sharedFreshCheck(async (): Promise<void> => {
    const current = await readOwner(lockPath);
    if (
      current?.ownerId !== owner.ownerId
      || current.processInstanceId !== owner.processInstanceId
      || current.pid !== owner.pid
      || current.workspace !== owner.workspace
    ) {
      throw new PersonaRuntimeLockLostError(personaId);
    }
  });
  const runtimeLock: PersonaRuntimeLock = { assertOwned };
  ISSUED_RUNTIME_LOCKS.set(runtimeLock, {
    personaId,
    workspace: owner.workspace,
    closing: false,
    activeOperations: 0,
    idleWaiters: new Set(),
  });

  return {
    lock: runtimeLock,
    lockRoot,
    release: async () => {
      await closeIssuedPersonaRuntimeLock(runtimeLock);
      let assertionError: unknown;
      try {
        await assertOwned();
      } catch (error) {
        assertionError = error;
      }
      try {
        // Retiring is owner-conditional and intent-guarded, so it is safe even
        // when the preceding read lost the path or hit a transient error. It
        // also publishes abandonment before a failed unlink can strand a
        // completed logical owner.
        try {
          await retireOwnedCanonical(lockRoot, lockPath, owner);
        } catch (cleanupError) {
          scheduleOwnedCanonicalRetirement(lockRoot, lockPath, owner);
          throw cleanupError;
        }
      } finally {
        ACTIVE_OWNER_IDS.delete(owner.ownerId);
        ISSUED_RUNTIME_LOCKS.delete(runtimeLock);
      }
      if (assertionError) throw assertionError;
    },
  };
}

/**
 * Serialize Persona runtime mutations both within this module and across local
 * Next.js bundles/processes that share the workspace filesystem.
 */
export function withPersonaRuntimeLock<T>(
  personaId: string,
  task: (lock: PersonaRuntimeLock) => Promise<T>,
): Promise<T> {
  assertSafeCollectionId(personaId);
  return runInWriteChain(`enduring-agent-runtime/${personaId}`, async () => {
    const acquired = await acquireFilesystemLock(personaId);
    try {
      return await task(acquired.lock);
    } finally {
      await acquired.release();
    }
  });
}

/**
 * Filesystem-backed workspace coordinator for non-Persona state machines.
 * The leading dot is intentionally outside the safe Persona-id grammar, so a
 * user-created Persona can never alias one of these physical lock files.
 */
export function withWorkspaceRuntimeLock<T>(
  lockName: string,
  task: (lock: PersonaRuntimeLock) => Promise<T>,
): Promise<T> {
  assertSafeCollectionId(lockName);
  const physicalLockId = `.${lockName}`;
  return runInWriteChain(`workspace-runtime/${lockName}`, async () => {
    const acquired = await acquireFilesystemLock(physicalLockId);
    try {
      return await task(acquired.lock);
    } finally {
      await acquired.release();
    }
  });
}

/**
 * Serializes the writers of one file that several workspaces or installations
 * on this machine share. The lock lives beside the file, so all of them see it.
 * Machines or containers that share the file cannot see each other's processes,
 * so they may take a living owner for a dead one.
 */
export async function withSharedFileRuntimeLock<T>(
  filename: string,
  task: (lock: PersonaRuntimeLock) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const lockRoot = await canonicalRealpath(path.dirname(path.resolve(filename)));
  const acquired = await acquireFilesystemLock(`.${path.basename(filename)}`, LOCK_ACQUIRE_TIMEOUT_MS, undefined, lockRoot, signal);
  try {
    return await task(acquired.lock);
  } finally {
    await acquired.release();
  }
}

/**
 * Cross-process per-model shared readers / targeted exclusive writers for models.json.
 *
 * - Each reader registration (`.model-catalog-reader-<uuid>.lock`) publishes the
 *   exact model IDs (including fallback policy members) its active calls use, or
 *   `'*'` when a caller cannot name a model. Calls of one process using the same
 *   scope share that registration (`SharedCatalogReader`), and it stays published
 *   for `catalogReaderIdleMs` after the last call so consecutive turns reuse it.
 * - `.model-catalog-admission.lock` is held only briefly: to publish a reader
 *   registration or to verify zero conflicting readers and commit a catalog edit.
 *   It is never held across a writer wait, so editing model A never blocks new
 *   chats, helpers, additions, or edits touching unrelated model B.
 * - While a writer waits for active calls on its target model(s), it publishes a
 *   `.model-catalog-waiter-<uuid>.lock` naming its target scope so conflicting
 *   idle readers retire promptly and new top-level calls on the same model do
 *   not starve the writer. Nested helpers inside an active call never wait on a
 *   waiter overlapping their parent, preventing deadlocks while still passing
 *   through `.model-catalog-admission.lock` before using any new model.
 * - None of this enters the workspace mutation gate: preparation can still write
 *   run resources while a workspace snapshot is pending.
 */
const MODEL_CATALOG_LOCK = '.model-catalog-admission';
const MODEL_CATALOG_READER_PREFIX = '.model-catalog-reader-';
const MODEL_CATALOG_READER_LOCK = /^\.model-catalog-reader-[0-9a-f-]{36}\.lock$/;
const MODEL_CATALOG_WAITER_PREFIX = '.model-catalog-waiter-';
const MODEL_CATALOG_WAITER_LOCK = /^\.model-catalog-waiter-[0-9a-f-]{36}\.lock$/;
const MODEL_CATALOG_WAIT_MS = 120_000;
const MODEL_CATALOG_READER_IDLE_MS = 30_000;
const MODEL_CATALOG_READER_WATCH_MS = 250;
export const DEFAULT_MODEL_CATALOG_WRITER_WAIT_MS = 15_000;
const MODEL_CATALOG_WRITER_WAIT_MS = DEFAULT_MODEL_CATALOG_WRITER_WAIT_MS;
const MODEL_CATALOG_WRITER_POLL_MS = 50;

function nonNegativeMsFromEnv(name: string, fallback: number, max: number): number {
  const configured = testSetting(name);
  const value = configured === undefined || configured.trim() === '' ? NaN : Number(configured);
  return Number.isFinite(value) && value >= 0 ? Math.min(value, max) : fallback;
}

/** FLUJO_MODEL_CATALOG_READER_IDLE_MS=0 releases the registration after every model call again. */
function catalogReaderIdleMs(): number {
  return nonNegativeMsFromEnv('FLUJO_MODEL_CATALOG_READER_IDLE_MS', MODEL_CATALOG_READER_IDLE_MS, 300_000);
}

/** How long a catalog edit waits for running calls using its target model(s) before giving up. */
function catalogWriterWaitMs(): number {
  return nonNegativeMsFromEnv('FLUJO_MODEL_CATALOG_WRITER_WAIT_MS', MODEL_CATALOG_WRITER_WAIT_MS, 60_000);
}

function normalizeModelIdKey(id: string): string {
  return id.trim().toLowerCase();
}

function normalizeCatalogScope(scope?: ModelCatalogScope): string[] | '*' {
  if (scope === undefined || scope === '*') return '*';
  const unique = new Map<string, string>();
  for (const raw of scope) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = normalizeModelIdKey(trimmed);
    if (!unique.has(key)) unique.set(key, trimmed);
  }
  return [...unique.values()].sort((a, b) => a.localeCompare(b));
}

function normalizeReaderScope(modelIds?: readonly string[]): string[] | '*' {
  if (!modelIds || modelIds.length === 0) return '*';
  const normalized = normalizeCatalogScope(modelIds);
  return Array.isArray(normalized) && normalized.length > 0 ? normalized : '*';
}

function catalogScopeKey(scope: string[] | '*'): string {
  return scope === '*' ? '*' : JSON.stringify(scope);
}

function catalogScopesOverlap(a: ModelCatalogScope, b: ModelCatalogScope): boolean {
  if (Array.isArray(a) && a.length === 0) return false;
  if (Array.isArray(b) && b.length === 0) return false;
  if (a === '*' || b === '*') return true;
  const setA = new Set(a.map(normalizeModelIdKey));
  return b.some(id => setA.has(normalizeModelIdKey(id)));
}

function catalogScopeCovers(superset: ModelCatalogScope, subset: ModelCatalogScope): boolean {
  if (superset === '*') return true;
  if (subset === '*') return false;
  const set = new Set(superset.map(normalizeModelIdKey));
  return subset.every(id => set.has(normalizeModelIdKey(id)));
}

function unionCatalogScopes(a: ModelCatalogScope, b: ModelCatalogScope): string[] | '*' {
  if (a === '*' || b === '*') return '*';
  return normalizeCatalogScope([...a, ...b]);
}

function overlappingModelIds(readerScope: ModelCatalogScope, targetScope: ModelCatalogScope): string[] {
  if (targetScope === '*') return Array.isArray(readerScope) ? [...readerScope] : [];
  if (readerScope === '*') return [...targetScope];
  const readerKeys = new Set(readerScope.map(normalizeModelIdKey));
  return targetScope.filter(id => readerKeys.has(normalizeModelIdKey(id)));
}

/** One model call's use of a reader registration; children it admitted drain before it ends. */
interface CatalogReaderCall {
  open: boolean;
  children: number;
  drained: Set<() => void>;
}

/** Which catalog lease a task holds; see MODEL_CATALOG_LOCK. */
type CatalogLeaseKind = 'reader' | 'writer' | 'addition';

function activeInheritedCatalogStore(): ModelCatalogLeaseStore | undefined {
  const inherited = modelCatalogLeaseScope.getStore();
  if (!inherited || inherited.workspace !== getCurrentWorkspace()) return undefined;
  const issued = ISSUED_RUNTIME_LOCKS.get(inherited.lock);
  if (!issued || issued.closing || inherited.call?.open === false) return undefined;
  return inherited;
}

async function withModelCatalogPhysicalLease<T>(
  task: () => Promise<T>,
  kind: CatalogLeaseKind,
  readerOptions?: ModelCatalogLeaseOptions,
  writeOptions?: ModelCatalogWriteLeaseOptions,
): Promise<T> {
  const inherited = activeInheritedCatalogStore();
  if (inherited) {
    if (kind === 'addition' && inherited.writer) throw new ModelCatalogBusyError();
    if (kind === 'writer') {
      if (inherited.writer) throw new ModelCatalogBusyError();
      const staticTarget = writeOptions?.resolveTarget ? undefined : normalizeCatalogScope(writeOptions?.targetScope);
      if (staticTarget !== undefined && catalogScopesOverlap(inherited.scope ?? '*', staticTarget)) {
        throw new ModelCatalogBusyError({
          modelIds: Array.isArray(staticTarget) ? staticTarget : undefined,
          modelLabels: writeOptions?.modelLabels,
          waitedMs: 0,
        });
      }
      // If a write targets a model unrelated to the inherited reader (or uses
      // resolveTarget to verify under admission), fall through to the targeted
      // write path below, which checks inherited overlap under admission.
    }
    if (kind === 'reader') {
      if (inherited.writer) throw new Error('Cannot prepare a model during a model catalog edit.');
      const requestedScope = normalizeReaderScope(readerOptions?.modelIds);
      if (catalogScopeCovers(inherited.scope ?? '*', requestedScope)) {
        const call = inherited.call;
        if (call) call.children += 1;
        try {
          return await withIssuedPersonaRuntimeLockOperation(
            inherited.lock,
            inherited.readerId!,
            () => modelCatalogLeaseScope.run(
              { ...inherited, ownsScope: false, ownerStore: inherited.ownerStore ?? inherited },
              task,
            ),
          );
        } finally {
          if (call && --call.children === 0) {
            for (const resolve of call.drained) resolve();
            call.drained.clear();
          }
        }
      }
    }
  }
  return systemLockTime.run(true, async () => {
    const key = getWorkspaceDbDir();
    if (kind === 'addition') return withCatalogAdditionAdmission(task);
    if (kind === 'writer') {
      return withCatalogTargetedWrite(key, task, writeOptions, inherited);
    }
    const requestedScope = normalizeReaderScope(readerOptions?.modelIds);
    const shared = await enterCatalogReader(key, requestedScope, {
      insideInheritedReader: Boolean(inherited && !inherited.writer),
    });
    const readerCall: CatalogReaderCall = { open: true, children: 0, drained: new Set() };
    const store: ModelCatalogLeaseStore = {
      lock: (await shared.registered).lock,
      workspace: getCurrentWorkspace(),
      writer: false,
      readerId: shared.readerId,
      scope: requestedScope,
      ownsScope: true,
      shared,
      call: readerCall,
    };
    try {
      try {
        await store.lock.assertOwned();
      } catch (error) {
        // A lost or unreadable registration admits no further readers.
        closeCatalogReader(key, shared);
        throw error;
      }
      return await modelCatalogLeaseScope.run(store, task);
    } finally {
      if (store.transition) await store.transition.catch(() => undefined);
      if (readerCall.children > 0) await new Promise<void>(resolve => readerCall.drained.add(resolve));
      readerCall.open = false;
      const toRelease: SharedCatalogReader[] = [];
      if (store.shared) toRelease.push(store.shared);
      if (store.retainedShareds?.length) toRelease.push(...store.retainedShareds);
      for (const item of toRelease) {
        await leaveCatalogReader(key, item);
      }
    }
  });
}

/**
 * Narrow an unscoped reader lease to the admitted model(s), or widen a scoped
 * reader lease to include newly discovered fallback policy members or another
 * model before the caller relies on the catalog snapshot.
 */
export async function scopeModelCatalogFilesystemLease(
  modelIds: readonly string[],
): Promise<{ changed: boolean; widened: boolean }> {
  const store = activeInheritedCatalogStore();
  const owner = store?.ownerStore ?? store;
  if (!store || !owner || store.writer || !owner.shared) return { changed: false, widened: false };
  const needed = normalizeCatalogScope(modelIds);
  if (!Array.isArray(needed) || needed.length === 0) return { changed: false, widened: false };

  let result: { changed: boolean; widened: boolean } = { changed: false, widened: false };
  const runTransition = async (): Promise<void> => {
    const currentScope = owner.scope ?? '*';
    if (Array.isArray(currentScope) && catalogScopeCovers(currentScope, needed)) {
      result = { changed: false, widened: false };
      return;
    }
    if (currentScope === '*' && !store.ownsScope) {
      // An inherited child must never narrow its parent's unscoped lease.
      result = { changed: false, widened: false };
      return;
    }
    const widened = currentScope !== '*';
    const nextScope = widened ? unionCatalogScopes(currentScope, needed) : needed;
    await systemLockTime.run(true, async () => {
      const key = getWorkspaceDbDir();
      const oldShared = owner.shared!;
      const newShared = await enterCatalogReader(key, nextScope, { insideInheritedReader: true });
      try {
        const newReader = await newShared.registered;
        await newReader.lock.assertOwned();
        owner.lock = newReader.lock;
        owner.readerId = newShared.readerId;
        owner.scope = nextScope;
        owner.shared = newShared;
        if (store !== owner) {
          store.lock = newReader.lock;
          store.readerId = newShared.readerId;
          store.scope = nextScope;
        }
      } catch (error) {
        await leaveCatalogReader(key, newShared, { retireIfIdle: true }).catch(() => undefined);
        throw error;
      }
      if (owner.call && owner.call.children > 0) {
        (owner.retainedShareds ??= []).push(oldShared);
      } else {
        await leaveCatalogReader(key, oldShared, { retireIfIdle: true }).catch(() => undefined);
      }
    });
    result = { changed: true, widened };
  };

  const previous = owner.transition ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(runTransition);
  owner.transition = next;
  await next;
  return result;
}

/** Hold the admission lock for an independent catalog addition without waiting for readers. */
async function withCatalogAdditionAdmission<T>(task: () => Promise<T>): Promise<T> {
  const admission = await acquireFilesystemLock(MODEL_CATALOG_LOCK, MODEL_CATALOG_WAIT_MS);
  try {
    await admission.lock.assertOwned();
    return await modelCatalogLeaseScope.run(
      { lock: admission.lock, workspace: getCurrentWorkspace(), writer: true },
      task,
    );
  } finally {
    await admission.release();
  }
}

interface ConflictingReaderScan {
  activeReaders: number;
  blockingModelIds: string[];
}

/**
 * Inspect live `.model-catalog-reader-*.lock` files and retire any owned by a
 * crashed process. Only readers whose scope overlaps `targetScope` block.
 */
async function scanConflictingCatalogReaders(
  root: string,
  targetScope: ModelCatalogScope,
  admission?: PersonaRuntimeLock,
): Promise<ConflictingReaderScan> {
  if (Array.isArray(targetScope) && targetScope.length === 0) {
    return { activeReaders: 0, blockingModelIds: [] };
  }
  let activeReaders = 0;
  const blocking = new Set<string>();
  const readers = (await fs.readdir(root)).filter(name => MODEL_CATALOG_READER_LOCK.test(name));
  for (const name of readers) {
    if (admission) await admission.assertOwned();
    const readerPath = path.join(root, name);
    const owner = await readOwner(readerPath);
    if (!owner) continue;
    if (owner.workspace !== getCurrentWorkspace()) throw new Error('Model catalog reader has foreign ownership.');
    const readerScope: ModelCatalogScope = owner.catalogModels ?? '*';
    if (!catalogScopesOverlap(readerScope, targetScope)) continue;
    const abandoned = await listAbandonedOwnerIds(root, readerPath);
    if (await isOwnerProcessAlive(owner, abandoned)) {
      activeReaders += 1;
      for (const id of overlappingModelIds(readerScope, targetScope)) blocking.add(id);
      continue;
    }
    const retired = await acquireFilesystemLock(name.slice(0, -'.lock'.length));
    await retired.release();
  }
  return { activeReaders, blockingModelIds: [...blocking] };
}

/** Whether an edit in this process waits for calls that use one of these models; background calls give way to it. */
export function isModelCatalogEditWaiting(modelIds: readonly string[]): boolean {
  const waiting = PENDING_LOCAL_CATALOG_WRITERS.get(getWorkspaceDbDir());
  return [...waiting?.values() ?? []].some(scope => catalogScopesOverlap(scope, [...modelIds]));
}

function setLocalPendingWriter(key: string, token: string, scope: ModelCatalogScope): void {
  let map = PENDING_LOCAL_CATALOG_WRITERS.get(key);
  if (!map) {
    map = new Map<string, ModelCatalogScope>();
    PENDING_LOCAL_CATALOG_WRITERS.set(key, map);
  }
  map.set(token, scope);
}

function clearLocalPendingWriter(key: string, token: string): void {
  const map = PENDING_LOCAL_CATALOG_WRITERS.get(key);
  if (!map) return;
  map.delete(token);
  if (map.size === 0) PENDING_LOCAL_CATALOG_WRITERS.delete(key);
}

/**
 * Targeted catalog write: resolves its affected model scope under the short
 * admission lock, runs immediately when no live reader uses any affected model,
 * and otherwise publishes a targeted waiter lock and waits (without holding the
 * global admission lock) until conflicting calls finish or the bounded wait ends.
 */
async function withCatalogTargetedWrite<T>(
  key: string,
  task: () => Promise<T>,
  writeOptions?: ModelCatalogWriteLeaseOptions,
  inherited?: ModelCatalogLeaseStore,
): Promise<T> {
  const maxWaitMs = catalogWriterWaitMs();
  const startedAt = clockForLock().monotonicNow();
  const deadline = startedAt + maxWaitMs;
  const waiterToken = randomUUID();
  const root = await ensureRuntimeLockRoot();
  const initialScope = writeOptions?.resolveTarget ? undefined : normalizeCatalogScope(writeOptions?.targetScope);
  if (initialScope !== undefined) {
    setLocalPendingWriter(key, waiterToken, initialScope);
    await retireIdleCatalogReaders(key, initialScope);
  }

  let waiterLock: Awaited<ReturnType<typeof acquireFilesystemLock>> | undefined;
  let waiterLockScopeKey: string | undefined;
  let notifiedWait = false;

  const ensureWaiterLock = async (scope: string[] | '*'): Promise<void> => {
    const scopeKey = catalogScopeKey(scope);
    if (waiterLock && waiterLockScopeKey === scopeKey) return;
    if (waiterLock) {
      await waiterLock.release().catch(() => undefined);
      waiterLock = undefined;
      waiterLockScopeKey = undefined;
    }
    const waiterId = `${MODEL_CATALOG_WAITER_PREFIX}${randomUUID()}`;
    waiterLock = await acquireFilesystemLock(waiterId, MODEL_CATALOG_WAIT_MS, { catalogModels: scope });
    waiterLockScopeKey = scopeKey;
  };

  try {
    while (true) {
      let waitingTarget: ModelCatalogWriteTarget | undefined;
      let waitingScan: ConflictingReaderScan | undefined;

      const admission = await acquireFilesystemLock(MODEL_CATALOG_LOCK, MODEL_CATALOG_WAIT_MS);
      try {
        await admission.lock.assertOwned();
        const rawTarget: ModelCatalogWriteTarget = writeOptions?.resolveTarget
          ? await writeOptions.resolveTarget()
          : { scope: initialScope ?? '*', modelLabels: writeOptions?.modelLabels };
        const targetScope = normalizeCatalogScope(rawTarget.scope);
        const target: ModelCatalogWriteTarget = { scope: targetScope, modelLabels: rawTarget.modelLabels };

        if (inherited && !inherited.writer && catalogScopesOverlap(inherited.scope ?? '*', targetScope)) {
          throw new ModelCatalogBusyError({
            modelIds: Array.isArray(targetScope) ? targetScope : undefined,
            modelLabels: target.modelLabels,
            waitedMs: 0,
          });
        }

        if (Array.isArray(targetScope) && targetScope.length > 0 || targetScope === '*') {
          setLocalPendingWriter(key, waiterToken, targetScope);
          await retireIdleCatalogReaders(key, targetScope);
        } else {
          clearLocalPendingWriter(key, waiterToken);
        }

        const scan = await scanConflictingCatalogReaders(root, targetScope, admission.lock);
        if (scan.activeReaders === 0) {
          await admission.lock.assertOwned();
          return await modelCatalogLeaseScope.run(
            { lock: admission.lock, workspace: getCurrentWorkspace(), writer: true },
            task,
          );
        }

        const now = clockForLock().monotonicNow();
        if (now >= deadline) {
          throw new ModelCatalogBusyError({
            modelIds: scan.blockingModelIds.length > 0
              ? scan.blockingModelIds
              : (Array.isArray(targetScope) ? targetScope : undefined),
            modelLabels: target.modelLabels,
            waitedMs: Math.max(1, now - startedAt),
            activeReaders: scan.activeReaders,
          });
        }

        await ensureWaiterLock(targetScope);
        waitingTarget = target;
        waitingScan = scan;
      } finally {
        await admission.release();
      }

      // Poll outside the global admission lock so unrelated models, helpers,
      // and additions are never stalled while this writer waits.
      if (!notifiedWait && waitingTarget && waitingScan) {
        notifiedWait = true;
        writeOptions?.onWait?.({
          targetScope: waitingTarget.scope,
          blockingModelIds: waitingScan.blockingModelIds,
          modelLabels: waitingTarget.modelLabels,
          activeReaders: waitingScan.activeReaders,
          waitedMs: clockForLock().monotonicNow() - startedAt,
          maxWaitMs,
        });
      }

      while (true) {
        await clockForLock().sleep(MODEL_CATALOG_WRITER_POLL_MS);
        await retireIdleCatalogReaders(key, waitingTarget!.scope);
        const pollScan = await scanConflictingCatalogReaders(root, waitingTarget!.scope);
        if (pollScan.activeReaders === 0 || clockForLock().monotonicNow() >= deadline) break;
      }
    }
  } finally {
    clearLocalPendingWriter(key, waiterToken);
    if (waiterLock) {
      await waiterLock.release().catch(() => undefined);
    }
  }
}

/**
 * One published reader registration covering model calls of this process that
 * share the same model scope (issues #757, #1408, #1768).
 */
interface SharedCatalogReader {
  readonly readerId: string;
  readonly scope: string[] | '*';
  readonly scopeKey: string;
  readonly registered: Promise<Awaited<ReturnType<typeof acquireFilesystemLock>>>;
  /** Restores the registering call's async context for a release by another call. */
  readonly inContext: <R>(fn: () => R) => R;
  users: number;
  closing: boolean;
  idleTimer?: PersonaRuntimeTimer;
  /** Changes whenever a call joins, so a stale idle check stops. */
  idleGeneration: number;
  retiring?: Promise<void>;
}

const SHARED_CATALOG_READERS = global.__flujo_shared_model_catalog_readers_v3
  ??= new Map<string, Map<string, SharedCatalogReader>>();
const PENDING_LOCAL_CATALOG_WRITERS = global.__flujo_pending_model_catalog_writers_v2
  ??= new Map<string, Map<string, ModelCatalogScope>>();

function workspaceSharedReaders(key: string): Map<string, SharedCatalogReader> {
  let map = SHARED_CATALOG_READERS.get(key);
  if (!map) {
    map = new Map<string, SharedCatalogReader>();
    SHARED_CATALOG_READERS.set(key, map);
  }
  return map;
}

function catalogWriterWaiting(key: string, scope: ModelCatalogScope): boolean {
  const pending = PENDING_LOCAL_CATALOG_WRITERS.get(key);
  if (!pending || pending.size === 0) return false;
  for (const targetScope of pending.values()) {
    if (catalogScopesOverlap(targetScope, scope)) return true;
  }
  return false;
}

async function hasLiveConflictingDiskWaiter(
  lockRoot: string,
  scope: ModelCatalogScope,
  retireDead: boolean,
): Promise<boolean> {
  let entries: string[];
  try {
    entries = await fs.readdir(lockRoot);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ENOENT';
  }
  const waiters = entries.filter(name => MODEL_CATALOG_WAITER_LOCK.test(name));
  for (const name of waiters) {
    const waiterPath = path.join(lockRoot, name);
    const owner = await readOwner(waiterPath);
    if (!owner) continue;
    if (owner.workspace !== getCurrentWorkspace()) continue;
    const waiterScope: ModelCatalogScope = owner.catalogModels ?? '*';
    if (!catalogScopesOverlap(waiterScope, scope)) continue;
    const abandoned = await listAbandonedOwnerIds(lockRoot, waiterPath);
    if (await isOwnerProcessAlive(owner, abandoned)) return true;
    if (retireDead) {
      const retired = await acquireFilesystemLock(name.slice(0, -'.lock'.length));
      await retired.release();
    }
  }
  return false;
}

async function catalogAdmissionOrWaiterPresent(shared: SharedCatalogReader): Promise<boolean> {
  const reader = await shared.registered;
  try {
    await fs.lstat(path.join(reader.lockRoot, `${MODEL_CATALOG_LOCK}.lock`));
    return true;
  } catch (error) {
    // Only a definite absence admits a join; uncertainty registers normally.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return true;
  }
  return hasLiveConflictingDiskWaiter(reader.lockRoot, shared.scope, false);
}

async function waitForConflictingDiskWaiters(scope: ModelCatalogScope): Promise<void> {
  const root = await ensureRuntimeLockRoot();
  const deadline = clockForLock().monotonicNow() + MODEL_CATALOG_WAIT_MS;
  while (await hasLiveConflictingDiskWaiter(root, scope, true)) {
    if (clockForLock().monotonicNow() >= deadline) break;
    await clockForLock().sleep(MODEL_CATALOG_WRITER_POLL_MS);
  }
}

async function registerCatalogReader(
  readerId: string,
  scope: string[] | '*',
  options: { insideInheritedReader: boolean },
): Promise<Awaited<ReturnType<typeof acquireFilesystemLock>>> {
  if (!options.insideInheritedReader) {
    await waitForConflictingDiskWaiters(scope);
  }
  let reader: Awaited<ReturnType<typeof acquireFilesystemLock>> | undefined;
  await traceSpan('lock.catalogAdmit', async () => {
    const admission = await acquireFilesystemLock(MODEL_CATALOG_LOCK, MODEL_CATALOG_WAIT_MS);
    try {
      await admission.lock.assertOwned();
      reader = await acquireFilesystemLock(readerId, MODEL_CATALOG_WAIT_MS, { catalogModels: scope });
    } finally {
      try {
        await admission.release();
      } catch (error) {
        await reader?.release();
        throw error;
      }
    }
  });
  return reader!;
}

/** Join this process's published registration for `scope`, or start one that later callers join. */
async function enterCatalogReader(
  key: string,
  scope: string[] | '*',
  options: { insideInheritedReader: boolean },
): Promise<SharedCatalogReader> {
  const sKey = catalogScopeKey(scope);
  const byScope = workspaceSharedReaders(key);
  const open = byScope.get(sKey);
  if (open && !open.closing && !catalogWriterWaiting(key, scope)) {
    // Pin before awaiting so the registration cannot retire under this call.
    open.users += 1;
    open.idleGeneration += 1;
    open.idleTimer?.clear();
    open.idleTimer = undefined;
    let joined = false;
    try {
      await traceSpan('lock.catalogJoin', async () => {
        await open.registered;
        joined = !await catalogAdmissionOrWaiterPresent(open)
          && !catalogWriterWaiting(key, scope)
          && !open.closing;
      });
    } catch (error) {
      open.users -= 1;
      if (open.users === 0 && !open.closing) closeCatalogReader(key, open);
      throw error;
    }
    if (joined) return open;
    // A writer waits for this scope: admit no further calls and register behind it.
    closeCatalogReader(key, open);
    await leaveCatalogReader(key, open).catch(() => undefined);
  }
  const readerId = `${MODEL_CATALOG_READER_PREFIX}${randomUUID()}`;
  const shared: SharedCatalogReader = {
    readerId,
    scope,
    scopeKey: sKey,
    registered: registerCatalogReader(readerId, scope, options),
    inContext: AsyncLocalStorage.snapshot(),
    users: 1,
    closing: false,
    idleGeneration: 0,
  };
  const replaced = byScope.get(sKey);
  byScope.set(sKey, shared);
  // Concurrent first calls each register; the newest is the shared one and an
  // idle older one retires now instead of when it would have expired.
  if (replaced && replaced !== shared && replaced.users === 0) void retireCatalogReader(key, replaced).catch(() => undefined);
  try {
    await shared.registered;
  } catch (error) {
    shared.users -= 1;
    closeCatalogReader(key, shared);
    throw error;
  }
  return shared;
}

function closeCatalogReader(key: string, shared: SharedCatalogReader): void {
  shared.closing = true;
  const byScope = SHARED_CATALOG_READERS.get(key);
  if (byScope?.get(shared.scopeKey) === shared) {
    byScope.delete(shared.scopeKey);
    if (byScope.size === 0) SHARED_CATALOG_READERS.delete(key);
  }
}

function retireCatalogReader(key: string, shared: SharedCatalogReader): Promise<void> {
  if (shared.retiring) return shared.retiring;
  closeCatalogReader(key, shared);
  shared.idleTimer?.clear();
  shared.idleTimer = undefined;
  shared.retiring = shared.registered.then(reader =>
    traceSpan('lock.catalogRelease', () => shared.inContext(() => reader.release())));
  return shared.retiring;
}

async function leaveCatalogReader(
  key: string,
  shared: SharedCatalogReader,
  options?: { retireIfIdle?: boolean },
): Promise<void> {
  shared.users -= 1;
  if (shared.users > 0) return;
  const byScope = SHARED_CATALOG_READERS.get(key);
  let retire = Boolean(options?.retireIfIdle) || shared.closing
    || catalogWriterWaiting(key, shared.scope) || catalogReaderIdleMs() === 0
    || byScope?.get(shared.scopeKey) !== shared;
  if (!retire) retire = await catalogAdmissionOrWaiterPresent(shared);
  // A call may have joined while that check ran; its own departure decides.
  if (shared.users > 0) return;
  if (retire || shared.closing) {
    await retireCatalogReader(key, shared);
    return;
  }
  watchIdleCatalogReader(key, shared, systemClock.monotonicNow() + catalogReaderIdleMs());
}

/** Keep an idle registration until its idle time ends or a conflicting writer waits. */
function watchIdleCatalogReader(key: string, shared: SharedCatalogReader, retireAt: number): void {
  const generation = shared.idleGeneration;
  const wait = Math.max(0, Math.min(MODEL_CATALOG_READER_WATCH_MS, retireAt - systemClock.monotonicNow()));
  const timer = systemClock.setTimer(() => {
    if (shared.idleTimer !== timer) return;
    shared.idleTimer = undefined;
    void (async () => {
      const stale = () => shared.users > 0 || shared.closing || shared.idleGeneration !== generation;
      if (stale()) return;
      const retire = systemClock.monotonicNow() >= retireAt || catalogWriterWaiting(key, shared.scope)
        || await catalogAdmissionOrWaiterPresent(shared);
      if (stale()) return;
      if (retire) await retireCatalogReader(key, shared);
      else watchIdleCatalogReader(key, shared, retireAt);
    })().catch(() => undefined);
  }, wait);
  timer.unref();
  shared.idleTimer?.clear();
  shared.idleTimer = timer;
}

/** Retire idle shared reader registrations in this process whose scope overlaps `targetScope`. */
async function retireIdleCatalogReaders(key: string, targetScope: ModelCatalogScope = '*'): Promise<void> {
  const byScope = SHARED_CATALOG_READERS.get(key);
  if (!byScope) return;
  const idle = [...byScope.values()].filter(
    shared => shared.users === 0 && catalogScopesOverlap(shared.scope, targetScope),
  );
  await Promise.all(idle.map(shared => retireCatalogReader(key, shared).catch(() => undefined)));
}

/**
 * Release this process's idle model catalog reader registrations for a
 * workspace, so a reader of the workspace files sees the lock directory
 * without them while no model call runs.
 */
export async function retireIdleModelCatalogReader(workspace?: string): Promise<void> {
  await retireIdleCatalogReaders(getWorkspaceDbDir(workspace), '*');
}

export function withModelCatalogFilesystemLease<T>(
  task: () => Promise<T>,
  options?: ModelCatalogLeaseOptions,
): Promise<T> {
  return withModelCatalogPhysicalLease(task, 'reader', options);
}

export function withModelCatalogFilesystemWriteLease<T>(
  task: () => Promise<T>,
  options?: ModelCatalogWriteLeaseOptions,
): Promise<T> {
  return withModelCatalogPhysicalLease(task, 'writer', undefined, options);
}

/** For an edit that changes no model a running call may use: it does not wait for model calls. */
export function withModelCatalogFilesystemAdditionLease<T>(task: () => Promise<T>): Promise<T> {
  return withModelCatalogPhysicalLease(task, 'addition');
}

export async function assertModelCatalogFilesystemLeaseOwned(): Promise<void> {
  const inherited = activeInheritedCatalogStore();
  if (!inherited) {
    throw new Error('Model catalog lease is missing.');
  }
  await traceSpan('lock.catalogAssert', () => inherited.lock.assertOwned());
}

/** Serialize Role-version allocation and Role reference creation by definition. */
export function withRoleDefinitionRuntimeLock<T>(
  roleDefinitionId: string,
  task: (lock: PersonaRuntimeLock) => Promise<T>,
): Promise<T> {
  assertSafeCollectionId(roleDefinitionId);
  return withWorkspaceRuntimeLock(
    stableEnduringAgentId('rolelock', {
      purpose: 'role-definition-mutation-v1',
      roleDefinitionId,
    }),
    task,
  );
}

const WORKSPACE_CAPTURE_ADMISSION_LOCK = '.workspace-capture-admission';
const WORKSPACE_WRITER_PREFIX = '.workspace-capture-writer-';
const WORKSPACE_WRITER_LOCK = /^\.workspace-capture-writer-[0-9a-f-]{36}\.lock$/;
const workspaceWriterAdmissionChains = globalThis.__flujo_workspace_writer_admission_chains
  ??= new Map<string, Promise<void>>();

interface WorkspaceWriterRegistration {
  task: (admission: PersonaRuntimeLock) => Promise<void>;
  resolve: () => void;
  reject: (error: unknown) => void;
}
interface WorkspaceWriterRegistrationBatch { requests: WorkspaceWriterRegistration[] }
const writerBatchRuntime = globalThis as typeof globalThis & {
  __flujoWorkspaceWriterRegistrationBatches?: Map<string, WorkspaceWriterRegistrationBatch>;
};
const writerBatches = writerBatchRuntime.__flujoWorkspaceWriterRegistrationBatches ??= new Map();
export const WORKSPACE_WRITER_REGISTRATION_BATCH_SIZE = 8;

/** Coalesce bounded local registrations, never mutation bodies, under one physical admission lease. */
function registerWorkspaceWriter(task: WorkspaceWriterRegistration['task']): Promise<void> {
  const key = getWorkspaceDbDir();
  let batch = writerBatches.get(key);
  const created = !batch;
  if (!batch) { batch = { requests: [] }; writerBatches.set(key, batch); }
  const pending = new Promise<void>((resolve, reject) => batch!.requests.push({ task, resolve, reject }));
  if (created) {
    const current = batch;
    const draining = Promise.resolve().then(async () => {
      while (current.requests.length) {
        const requests = current.requests.splice(0, WORKSPACE_WRITER_REGISTRATION_BATCH_SIZE);
        const outcomes = new Map<WorkspaceWriterRegistration, unknown>();
        let admission: Awaited<ReturnType<typeof acquireFilesystemLock>> | undefined;
        let failure: unknown;
        try {
          admission = await acquireFilesystemLock(WORKSPACE_CAPTURE_ADMISSION_LOCK);
          const admissionLock = admission.lock;
          // Each registration publishes its own writer lock. Hold capture
          // admission until this bounded group settles, then release it before
          // any mutation body starts. Independent writer publication need not
          // wait for the preceding registration's filesystem round trips.
          await Promise.all(requests.map(async (request: WorkspaceWriterRegistration) => {
            try {
              await admissionLock.assertOwned();
              await request.task(admissionLock);
            } catch (error) { outcomes.set(request, error); }
          }));
        } catch (error) { failure = error; }
        finally {
          try { await admission?.release(); }
          catch (error) { failure = error; }
        }
        // No mutation starts before the physical capture-admission lease is released.
        for (const request of requests) {
          if (failure !== undefined) request.reject(failure);
          else if (outcomes.has(request)) request.reject(outcomes.get(request));
          else request.resolve();
        }
      }
      // Detach synchronously before resolved callers can enqueue the next burst.
      if (writerBatches.get(key) === current) writerBatches.delete(key);
    }).finally(() => {
      if (writerBatches.get(key) === current) writerBatches.delete(key);
      if (workspaceWriterAdmissionChains.get(key) === draining) workspaceWriterAdmissionChains.delete(key);
    });
    workspaceWriterAdmissionChains.set(key, draining);
  }
  return pending;
}

/**
 * Cross-process half of workspace mutation admission. This intentionally uses
 * the filesystem primitive, not runInWriteChain: the workspace mutation gate
 * calls it before entering a domain queue, and recursively entering that gate
 * here would deadlock. Nested writes are handled by the gate's async context.
 * Local registrations queue before competing with other processes. A burst of
 * writes must not make every local writer poll the same lock until its timeout.
 * Only registration is serialized; admitted tasks retain independent writer
 * locks and run concurrently, so capture still drains every complete mutation.
 * A published registration may cover further writes of this process while no
 * capture waits; see SharedWriterLease.
 */
export async function withWorkspaceProcessMutation<T>(task: () => Promise<T>): Promise<T> {
  return systemLockTime.run(true, async () => {
    const key = getWorkspaceDbDir();
    let lease = await traceSpan('lock.writerJoin', () => joinWriterLease(key));
    if (!lease) {
      let writer: Awaited<ReturnType<typeof acquireFilesystemLock>> | undefined;
      try {
        await traceSpan('lock.writerAdmit', async () => {
          await registerWorkspaceWriter(async () => {
            writer = await acquireFilesystemLock(`${WORKSPACE_WRITER_PREFIX}${randomUUID()}`);
          });
          await writer!.lock.assertOwned();
        });
      } catch (error) {
        if (writer) await traceSpan('lock.writerRelease', () => writer!.release());
        throw error;
      }
      lease = installWriterLease(key, writer!);
    }
    const covering = lease;
    try {
      return await task();
    } finally {
      await traceSpan('lock.writerRelease', () => finishWriterLeaseWrite(covering));
    }
  });
}

/**
 * One published writer registration covering several writes (issue #1404).
 *
 * A flow turn makes many short durable writes. Registering each with its own
 * writer lock costs two lock files (capture admission and writer), each with a
 * flush to disk and several filesystem round trips. A registration that is
 * already published may instead cover further writes of this process:
 *
 * - A capture still sees a live writer until the last covered write finished,
 *   so it drains every write exactly as before.
 * - A write joins only while no capture waits: never while a capture of this
 *   process is pending, and never while the capture admission lock exists. A
 *   capture holds that lock throughout, so writes stop joining as soon as one
 *   starts and it cannot be starved. Registrations elsewhere hold it briefly;
 *   a write that sees it simply registers as before.
 * - Ownership is verified before and after every covered write, as with a
 *   private writer lock, and a loss is reported to that write.
 * - An idle registration retires after WRITER_LEASE_IDLE_MS, and at once when
 *   a capture waits. A crashed process leaves a writer lock that captures retire
 *   through the existing liveness protocol, exactly as for an unfinished write.
 */
interface SharedWriterLease {
  readonly key: string;
  readonly lock: PersonaRuntimeLock;
  readonly release: () => Promise<void>;
  readonly admissionPath: string;
  /** Restores the registering write's async context for a deferred release. */
  readonly inContext: <R>(fn: () => R) => R;
  users: number;
  closing: boolean;
  idleTimer?: PersonaRuntimeTimer;
  retiring?: Promise<void>;
}

const WRITER_LEASE_IDLE_MS = 1_000;
const SHARED_WRITER_LEASES = global.__flujo_shared_workspace_writer_leases
  ??= new Map<string, SharedWriterLease>();
const PENDING_LOCAL_CAPTURES = global.__flujo_pending_workspace_captures
  ??= new Map<string, number>();

/** FLUJO_WRITER_LEASE_IDLE_MS=0 registers every write separately again. */
function writerLeaseIdleMs(): number {
  return nonNegativeMsFromEnv('FLUJO_WRITER_LEASE_IDLE_MS', WRITER_LEASE_IDLE_MS, 10_000);
}

function localCaptureWaiting(key: string): boolean {
  return (PENDING_LOCAL_CAPTURES.get(key) ?? 0) > 0;
}

async function captureAdmissionPresent(lease: SharedWriterLease): Promise<boolean> {
  try {
    await fs.lstat(lease.admissionPath);
    return true;
  } catch (error) {
    // Only a definite absence admits a join; uncertainty registers normally.
    return (error as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}

function installWriterLease(
  key: string,
  writer: Awaited<ReturnType<typeof acquireFilesystemLock>>,
): SharedWriterLease {
  const lease: SharedWriterLease = {
    key,
    lock: writer.lock,
    release: writer.release,
    admissionPath: path.join(writer.lockRoot, `${WORKSPACE_CAPTURE_ADMISSION_LOCK}.lock`),
    inContext: AsyncLocalStorage.snapshot(),
    users: 1,
    closing: false,
  };
  // Concurrent first writes each publish their own registration; one of them
  // becomes the shared one and the rest retire after their write, as before.
  const current = SHARED_WRITER_LEASES.get(key);
  if ((!current || current.closing) && !localCaptureWaiting(key) && writerLeaseIdleMs() > 0) {
    SHARED_WRITER_LEASES.set(key, lease);
  }
  return lease;
}

function retireWriterLease(lease: SharedWriterLease): Promise<void> {
  if (lease.retiring) return lease.retiring;
  lease.closing = true;
  lease.idleTimer?.clear();
  lease.idleTimer = undefined;
  if (SHARED_WRITER_LEASES.get(lease.key) === lease) SHARED_WRITER_LEASES.delete(lease.key);
  lease.retiring = lease.inContext(() => lease.release());
  return lease.retiring;
}

/** Cover one write with this process's open registration, or return undefined to register normally. */
async function joinWriterLease(key: string): Promise<SharedWriterLease | undefined> {
  const lease = SHARED_WRITER_LEASES.get(key);
  if (!lease || lease.closing || localCaptureWaiting(key)) return undefined;
  // Pin before awaiting so the registration cannot retire under this write.
  lease.users += 1;
  lease.idleTimer?.clear();
  lease.idleTimer = undefined;
  let joined = false;
  try {
    if (!await captureAdmissionPresent(lease) && !localCaptureWaiting(key)) {
      await lease.lock.assertOwned();
      joined = !lease.closing;
    }
  } catch {
    // A lost or unreadable registration admits no further writes.
    lease.closing = true;
  }
  if (joined) return lease;
  await leaveWriterLease(lease, true).catch(() => undefined);
  return undefined;
}

async function leaveWriterLease(lease: SharedWriterLease, retireNow = false): Promise<void> {
  lease.users -= 1;
  if (lease.users > 0) return;
  let retire = retireNow || lease.closing || SHARED_WRITER_LEASES.get(lease.key) !== lease
    || localCaptureWaiting(lease.key) || writerLeaseIdleMs() === 0;
  if (!retire) retire = await captureAdmissionPresent(lease);
  // A write may have joined while that check ran; its own departure decides.
  if (lease.users > 0) return;
  if (retire || lease.closing) {
    await retireWriterLease(lease);
    return;
  }
  const timer = systemClock.setTimer(() => {
    if (lease.idleTimer !== timer) return;
    lease.idleTimer = undefined;
    if (lease.users === 0 && !lease.closing) void retireWriterLease(lease).catch(() => undefined);
  }, writerLeaseIdleMs());
  timer.unref();
  lease.idleTimer?.clear();
  lease.idleTimer = timer;
}

async function finishWriterLeaseWrite(lease: SharedWriterLease): Promise<void> {
  // Report a lost registration to the write it covered, as releasing a private
  // writer lock does, and admit no further writes under it.
  let lost: unknown;
  try {
    await lease.lock.assertOwned();
  } catch (error) {
    lost = error;
    lease.closing = true;
  }
  try {
    await leaveWriterLease(lease);
  } catch (error) {
    lost ??= error;
  }
  if (lost !== undefined) throw lost;
}

/** Retire this process's idle registration before a capture scans for writers. */
async function retireIdleWriterLease(key: string): Promise<void> {
  const lease = SHARED_WRITER_LEASES.get(key);
  if (lease && lease.users === 0) await retireWriterLease(lease).catch(() => undefined);
}

/**
 * Release this process's idle writer registration for a workspace, so a reader
 * of the workspace files sees the lock directory as it was before shared
 * registrations: without writer locks while no write runs.
 */
export async function retireIdleWorkspaceWriterRegistration(workspace?: string): Promise<void> {
  await retireIdleWriterLease(getWorkspaceDbDir(workspace));
}

/**
 * Close cross-process admission and drain already admitted writers. All source
 * writers must use withWorkspaceProcessMutation for this boundary to be a
 * coherent capture. Unregistered/older processes and arbitrary external file
 * writes are outside this protocol. Call outside any admitted mutation.
 *
 * A crashed writer is retired only by the existing birth-identity and ownership
 * protocol. An old timestamp, probe failure or malformed owner is never enough
 * to declare a live writer dead. The capture retains admission until its task
 * has settled, including on abort, so a cancelled read cannot overlap new writes.
 */
export async function withWorkspaceProcessSnapshot<T>(
  task: (lock: PersonaRuntimeLock) => Promise<T>,
  options: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<T> {
  return systemLockTime.run(true, async () => {
    const timeoutMs = options.timeoutMs ?? 30_000;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('Invalid workspace capture timeout.');
    options.signal?.throwIfAborted();
    // Stop this process's writes from joining a shared registration, and retire
    // an idle one, before admission closes; see SharedWriterLease.
    const key = getWorkspaceDbDir();
    PENDING_LOCAL_CAPTURES.set(key, (PENDING_LOCAL_CAPTURES.get(key) ?? 0) + 1);
    try {
      await retireIdleWriterLease(key);
      return await captureWorkspaceProcesses(task, timeoutMs, options.signal);
    } finally {
      const remaining = (PENDING_LOCAL_CAPTURES.get(key) ?? 1) - 1;
      if (remaining > 0) PENDING_LOCAL_CAPTURES.set(key, remaining);
      else PENDING_LOCAL_CAPTURES.delete(key);
    }
  });
}

async function captureWorkspaceProcesses<T>(
  task: (lock: PersonaRuntimeLock) => Promise<T>,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<T> {
  const options = { signal };
  const started = clockForLock().monotonicNow();
  const admission = await acquireFilesystemLock(WORKSPACE_CAPTURE_ADMISSION_LOCK);
  const check = async () => {
    options.signal?.throwIfAborted();
    if (clockForLock().monotonicNow() - started >= timeoutMs) {
      const error = new Error('Timed out waiting for workspace processes to finish writing.');
      error.name = 'WorkspaceSnapshotTimeoutError';
      throw error;
    }
    await admission.lock.assertOwned();
  };
  try {
    const root = await ensureRuntimeLockRoot();
    while (true) {
      await check();
      const writers = (await fs.readdir(root)).filter((name) => WORKSPACE_WRITER_LOCK.test(name));
      let live = false;
      for (const name of writers) {
        await check();
        const owner = await readOwner(path.join(root, name));
        if (!owner) continue;
        if (owner.workspace !== getCurrentWorkspace()) throw new Error('Workspace writer has foreign ownership.');
        const abandoned = await listAbandonedOwnerIds(root, path.join(root, name));
        if (await isOwnerProcessAlive(owner, abandoned)) {
          live = true;
          continue;
        }
        // Use the same conditional recovery protocol as runtime locks, rather
        // than unlinking a filename after a liveness observation.
        const retired = await acquireFilesystemLock(name.slice(0, -'.lock'.length));
        await retired.release();
      }
      if (!live) break;
      await clockForLock().sleep(LOCK_RETRY_MS);
    }
    await check();
    return await task(admission.lock);
  } finally {
    await admission.release();
  }
}
