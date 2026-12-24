import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import path from 'path';
import { createLogger } from '@/utils/logger';
import { getHarnessExecution, harnessResourceSnapshot } from '@/backend/services/harness/executionScope';
import { getWorkspaceDataDir, workspaceCacheKey } from '@/utils/workspace';
import { registerWorkspaceCache } from '@/utils/workspaceCaches';
import { replaceFileWithRetry, retryTransientFileOperation } from '@/utils/transientFileRetry';
import { loadItem, writeFileAtomic, runInWriteChain } from '@/utils/storage/backend';
import { StorageKey } from '@/shared/types/storage';
import {
  KvEntry,
  KvRecord,
  KvScopeId,
  KvStoreSettings,
  DEFAULT_KV_STORE_SETTINGS,
} from '@/shared/types/kvStore';

/**
 * Persistent (cross-run) key-value store — Tier 4 state (`${kv:NAME}`).
 *
 * Persists plain strings that SURVIVE ACROSS FLOW RUNS under
 *   db/kv-store/<scope>/index.json      (one record per key; short values inline)
 *   db/kv-store/<scope>/values/<id>.json (each long value in a file of its own)
 * so that saving a value costs the same however much a board holds, and serves them back to the engine (`resolveKvNodeRefs`) and the internal
 * `flujo` MCP tools (`kv_get`/`kv_set`).
 *
 * Mirrors the shape of `services/runResources` (global-backed cache, atomic
 * writes, per-scope write-chain, SAFE_ID path-traversal gate). The one genuinely
 * new concern versus run-scoped vars is CONCURRENCY across runs — two scheduled
 * pulses writing the same scope must not corrupt the index. This is handled by
 * `mutateIndex`, which runs the WHOLE read-modify-write inside a single
 * `runInWriteChain(chainKey(scope), ...)` critical section, so no await boundary
 * lets a concurrent writer to the same scope observe a stale base index (a lost
 * update). Writes to DIFFERENT scopes still run in parallel (distinct keys).
 *
 * Deliberately dependency-light: this module must never import mcpService or
 * flow modules (both import THIS), to stay out of the internalTools import cycle.
 *
 * Writes NEVER throw at a run: `kvSet` returns a `{ skipped }` marker when
 * the master switch is off, and call sites treat that as a no-op.
 */

const log = createLogger('backend/services/kvStore');

// Resolved per call, never captured at import time: db/ lives inside the
// SELECTED workspace (#406), so a module-level constant would pin every request
// to whichever workspace loaded this module first. The override is the existing
// test seam (same shape as runResources' _setRunResourcesDirForTests) and, when
// set, deliberately wins over the workspace so temp-dir tests stay hermetic.
let kvStoreDirOverride: string | undefined;
const kvStoreDir = () =>
  kvStoreDirOverride ?? path.join(getWorkspaceDataDir(), 'db', 'kv-store');

// Scope ids and key names become directory / index-entry names; they must pass
// the same gate as storage collection ids so nothing can escape the store dir
// (path traversal). Windows-safe: only these shapes ever reach the filesystem.
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

function assertSafeScope(scope: string): void {
  if (typeof scope !== 'string' || !SAFE_ID.test(scope)) {
    throw new Error(`Unsafe kv scope id: ${JSON.stringify(scope)}`);
  }
}

function assertSafeName(name: string): void {
  if (typeof name !== 'string' || !SAFE_ID.test(name)) {
    throw new Error(`Unsafe kv key name: ${JSON.stringify(name)}`);
  }
}

const scopeDir = (scope: KvScopeId) => path.join(kvStoreDir(), scope);
const indexPath = (scope: KvScopeId) => path.join(scopeDir(scope), 'index.json');
const valuePath = (scope: KvScopeId, file: string) => path.join(scopeDir(scope), 'values', file);
const chainKey = (scope: KvScopeId) => `kv-store/${scope}`;

// --- Settings ---------------------------------------------------------------

// Keyed by workspace: kv-store settings are ordinary workspace-owned storage, so
// caching a single value would leak workspace A's switch into workspace B.
const settingsCache = new Map<string, { value: KvStoreSettings; at: number }>();
registerWorkspaceCache(settingsCache);
const SETTINGS_TTL_MS = 30_000;

export async function getKvStoreSettings(options?: { fresh?: boolean }): Promise<KvStoreSettings> {
  const settingsKey = workspaceCacheKey('kv-settings');
  const cached = settingsCache.get(settingsKey);
  if (!options?.fresh && cached && Date.now() - cached.at < SETTINGS_TTL_MS) {
    return cached.value;
  }
  let value: KvStoreSettings;
  try {
    const stored = await loadItem<Partial<KvStoreSettings>>(
      StorageKey.KV_STORE_SETTINGS,
      DEFAULT_KV_STORE_SETTINGS
    );
    value = { ...DEFAULT_KV_STORE_SETTINGS, ...stored };
  } catch (error) {
    log.warn('Failed to load kv-store settings; using defaults', error);
    value = DEFAULT_KV_STORE_SETTINGS;
  }
  settingsCache.set(settingsKey, { value, at: Date.now() });
  return value;
}

/** Test seam: drop the settings cache. */
export function _clearKvStoreSettingsCache(): void {
  settingsCache.clear();
}

// --- Index cache -------------------------------------------------------------

/** The index is written whole for every change, so only values of up to this many bytes stay in it. */
const INLINE_VALUE_BYTES = 4096;

// Global-backed like runResources' __flujo_run_resources: Next.js can
// instantiate this module more than once and every instance must share the
// cache. Disk is the cold-start source of truth.
declare global {
  var __flujo_kv_store: Map<string, KvRecord[]> | undefined;
  var __flujo_kv_store_loads: Map<string, Promise<KvRecord[]>> | undefined;
}
const indexCache: Map<string, KvRecord[]> =
  global.__flujo_kv_store ?? (global.__flujo_kv_store = new Map());
registerWorkspaceCache(indexCache);
// Readers and writers share one load, so only one of them can set a damaged file aside.
const indexLoads: Map<string, Promise<KvRecord[]>> =
  global.__flujo_kv_store_loads ?? (global.__flujo_kv_store_loads = new Map());
registerWorkspaceCache(indexLoads);

// Scope ids are unique only WITHIN a workspace, so the shared process-wide cache
// must be keyed by workspace as well — otherwise workspace B reads workspace A's
// entries straight out of memory (#406).
const cacheKey = (scope: KvScopeId) => workspaceCacheKey('kv', scope);

async function loadIndex(scope: KvScopeId): Promise<KvRecord[]> {
  const evaluation = getHarnessExecution();
  if (evaluation) {
    const boards = evaluation.kvBoards ??= {};
    boards[scope] ??= await harnessResourceSnapshot(`kv:${scope}`, () => loadLiveIndex(scope));
    return boards[scope];
  }
  return loadLiveIndex(scope);
}

async function loadLiveIndex(scope: KvScopeId): Promise<KvRecord[]> {
  const key = cacheKey(scope);
  const cached = indexCache.get(key);
  if (cached) return cached;
  const underWay = indexLoads.get(key);
  if (underWay) return underWay;
  // A workspace that was renamed or deleted meanwhile is forgotten, so its values must not come back into memory.
  const stillWanted = () => indexLoads.get(key) === loading;
  const loading: Promise<KvRecord[]> = readIndex(scope).then((entries) => {
    if (stillWanted()) indexCache.set(key, entries);
    return entries;
  }).finally(() => { if (stillWanted()) indexLoads.delete(key); });
  indexLoads.set(key, loading);
  return loading;
}

function parseIndex(content: string): KvRecord[] | undefined {
  try {
    const parsed: unknown = JSON.parse(content);
    return Array.isArray(parsed) ? parsed as KvRecord[] : undefined;
  } catch {
    return undefined;
  }
}

async function readIndex(scope: KvScopeId): Promise<KvRecord[]> {
  const file = indexPath(scope);
  let content: string;
  try {
    content = await retryTransientFileOperation(() => fs.readFile(file, 'utf-8'), { label: 'kv-index-read' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  if (content.trim().length === 0) return [];
  const entries = parseIndex(content);
  if (entries) return entries;

  const setAside = `${file}.corrupted.${Date.now()}.bak`;
  await replaceFileWithRetry(file, setAside, { label: 'kv-index-set-aside' });
  log.error(`The kv index for scope ${scope} was damaged; it was set aside and the scope starts empty`, { setAside });
  await reportDamagedIndex(scope, setAside);
  return [];
}

async function reportDamagedIndex(scope: KvScopeId, setAside: string): Promise<void> {
  try {
    const { ticketService } = await import('@/backend/services/ticket');
    const filed = await ticketService.createTicket({
      title: 'Saved values could not be read',
      message: 'A file with values that your agents keep between runs was damaged. FLUJO moved it aside and started an empty list, so your agents keep running. '
        + `Set the values you still need again. The damaged file is kept here: ${setAside}`,
      labels: ['saved-values'],
      source: 'host',
    }, { kind: 'saved-values-damaged', file: setAside });
    if (!filed.success) log.warn('No ticket was filed for the damaged kv index', { scope, error: filed.error });
  } catch (error) {
    log.warn('No ticket was filed for the damaged kv index', { scope, error });
  }
}

/**
 * Run the ENTIRE read-modify-write inside one runInWriteChain(chainKey(scope))
 * critical section. `loadIndex` happens INSIDE the chain, so two concurrent
 * writers to the same scope are strictly serialized and neither can clobber the
 * other's write (the lost-update bug). The mutator returns the new array plus a
 * result value; when it returns the SAME array reference (a no-op) no disk
 * write happens. Different scopes use different chain keys and stay parallel.
 */
async function mutateIndex<T>(
  scope: KvScopeId,
  mutator: (entries: KvRecord[]) => { next: KvRecord[]; result: T }
): Promise<T> {
  return runInWriteChain(chainKey(scope), async () => {
    const entries = await loadIndex(scope);
    const { next, result } = mutator(entries);
    const evaluation = getHarnessExecution();
    if (evaluation) {
      // Run the normal key/value policy and state transitions without durable effects.
      (evaluation.kvBoards ??= {})[scope] = next;
      return result;
    }
    if (next !== entries) {
      await fs.mkdir(scopeDir(scope), { recursive: true });
      const saved = await moveLongValuesToFiles(scope, next);
      await writeFileAtomic(indexPath(scope), JSON.stringify(saved, null, 2));
      indexCache.set(cacheKey(scope), saved);
      await deleteUnusedValueFiles(scope, entries, saved);
    }
    return result;
  });
}

async function moveLongValuesToFiles(scope: KvScopeId, entries: KvRecord[]): Promise<KvRecord[]> {
  const saved = [...entries];
  for (const [index, entry] of entries.entries()) {
    if (entry.value === undefined || entry.size <= INLINE_VALUE_BYTES) continue;
    const { value, ...record } = entry;
    const valueFile = `${randomUUID()}.json`;
    await writeFileAtomic(valuePath(scope, valueFile), JSON.stringify(value));
    saved[index] = { ...record, valueFile };
  }
  return saved;
}

/** Runs in the write chain, where the index just saved names every value file that counts. */
async function deleteUnusedValueFiles(scope: KvScopeId, before: KvRecord[], saved: KvRecord[]): Promise<void> {
  const used = new Set(saved.map(entry => entry.valueFile));
  if (before.every(entry => used.has(entry.valueFile) || entry.valueFile === undefined)) return;
  const files = await fs.readdir(path.join(scopeDir(scope), 'values')).catch(() => []);
  await Promise.allSettled(files.filter(file => !used.has(file)).map(file => fs.unlink(valuePath(scope, file))));
}

/** The value of a record, or undefined when its file is gone. */
async function readValue(scope: KvScopeId, entry: KvRecord): Promise<string | undefined> {
  const { value, valueFile } = entry;
  if (valueFile === undefined) return value;
  try {
    return await harnessResourceSnapshot(`kv-value:${valueFile}`, async () => JSON.parse(
      await retryTransientFileOperation(() => fs.readFile(valuePath(scope, valueFile), 'utf-8'), { label: 'kv-value-read' })) as string);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** An entry is live when it has no TTL or the TTL is still in the future. */
function isLive(entry: Pick<KvEntry, 'expiresAt'>, now: number): boolean {
  return typeof entry.expiresAt !== 'number' || entry.expiresAt > now;
}

// --- Store API ---------------------------------------------------------------

export type KvSetResult =
  | KvEntry
  | { skipped: 'disabled' };

/**
 * Set (create or overwrite) a key on a board. Last-write-wins, mirroring
 * captureVariable/captureResource. Returns a `{ skipped }` marker (never throws)
 * when the master switch is off.
 */
export async function kvSet(
  scope: KvScopeId,
  name: string,
  value: string,
  options?: { expiresAt?: number }
): Promise<KvSetResult> {
  assertSafeScope(scope);
  assertSafeName(name);
  // Writes must reflect a freshly changed admin policy immediately; cached
  // settings remain appropriate for read-only callers.
  const settings = await getKvStoreSettings({ fresh: true });
  if (!settings.enabled) return { skipped: 'disabled' };

  const str = typeof value === 'string' ? value : String(value ?? '');
  const size = Buffer.byteLength(str, 'utf8');
  // The read (loadIndex) and the compute of `next` both run INSIDE one per-scope critical section, so a
  // concurrent writer to the same scope can never clobber this write.
  return mutateIndex<KvSetResult>(scope, (entries) => {
    const existing = entries.find(e => e.name === name);

    const now = Date.now();
    const entry = {
      scope,
      name,
      value: str,
      size,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      expiresAt: options?.expiresAt,
    };

    const next = existing ? entries.map(e => (e === existing ? entry : e)) : [...entries, entry];
    log.debug(`Set kv ${scope}/${name}`, { size });
    return { next, result: entry };
  });
}

/** Read a key's value, or undefined when absent/expired. */
export async function kvGet(scope: KvScopeId, name: string): Promise<string | undefined> {
  assertSafeScope(scope);
  assertSafeName(name);
  const find = async () => (await loadIndex(scope)).find(e => e.name === name);
  let entry = await find();
  // Lazy expiry-on-read (TTL is reserved for a later version, but honour it if
  // an entry somehow carries one).
  while (entry && isLive(entry, Date.now())) {
    const value = await readValue(scope, entry);
    if (value !== undefined) return value;
    const now = await find();
    if (now === entry) {
      log.warn(`The file with the value of kv ${scope}/${name} is gone`, { file: entry.valueFile });
      return undefined;
    }
    entry = now;
  }
  return undefined;
}

/** Delete a key. No-op when absent. */
export async function kvDelete(scope: KvScopeId, name: string): Promise<void> {
  assertSafeScope(scope);
  assertSafeName(name);
  await mutateIndex<void>(scope, (entries) => {
    // Same array reference on a no-op → mutateIndex writes nothing.
    if (!entries.some(e => e.name === name)) return { next: entries, result: undefined };
    return { next: entries.filter(e => e.name !== name), result: undefined };
  });
}

/** All live entries on a board. */
export async function listKv(scope: KvScopeId): Promise<KvEntry[]> {
  assertSafeScope(scope);
  const all: KvEntry[] = [];
  for (const { valueFile: _file, ...entry } of await loadIndex(scope)) {
    const value = await kvGet(scope, entry.name);
    if (value !== undefined) all.push({ ...entry, value });
  }
  return all;
}

/**
 * A `{ name: value }` snapshot of a board for the pure resolver. Reads disk on
 * cold start (the global cache is empty after a fresh process).
 */
export async function loadKvSnapshot(scope: KvScopeId): Promise<Record<string, string>> {
  return Object.fromEntries((await listKv(scope)).map(entry => [entry.name, entry.value]));
}

/** All board ids that exist on disk (for UI/inspection). */
export async function listKvScopes(): Promise<string[]> {
  try {
    const dirents = await fs.readdir(kvStoreDir(), { withFileTypes: true });
    return dirents.filter(d => d.isDirectory() && SAFE_ID.test(d.name)).map(d => d.name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

/** Every live entry across every board (newest-updated first). For inspection. */
export async function listAllKv(): Promise<KvEntry[]> {
  const scopes = await listKvScopes();
  const all: KvEntry[] = [];
  for (const scope of scopes) all.push(...await listKv(scope));
  all.sort((a, b) => b.updatedAt - a.updatedAt);
  return all;
}

/** Test seam: point the store at a temp directory. Returns the previous dir. */
export function _setKvStoreDirForTests(dir: string): string {
  const previous = kvStoreDir();
  kvStoreDirOverride = dir;
  indexCache.clear();
  return previous;
}
