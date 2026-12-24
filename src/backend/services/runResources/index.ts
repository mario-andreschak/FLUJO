import { constants, promises as fs } from 'fs';
import path from 'path';
import { createHash, randomUUID } from 'crypto';
import { createLogger } from '@/utils/logger';
import { getWorkspaceDataDir, workspaceCacheKey } from '@/utils/workspace';
import { loadItem, saveItem, writeFileAtomic, runInWriteChain } from '@/utils/storage/backend';
import { StorageKey } from '@/shared/types/storage';
import { normalizeRunResourceSettings, toolResultLimitUpdate, type ToolResultLimitPatch } from '@/shared/toolResultLimit';
import {
  RUN_RESOURCE_SCHEME,
  RunResourceEntry,
  RunResourceKind,
  RunResourceProducer,
  RunResourceAccess,
  RunResourceSettings,
  DEFAULT_RUN_RESOURCE_SETTINGS,
} from '@/shared/types/runResources';
import type { MCPReadResourceResult } from '@/shared/types/mcp';
import type { VisualArchiveResourceMetadata } from '@/shared/types/visualArchive';
import { withWorkspaceMutation } from '@/backend/services/workspace/workspaceMutationGate';
import { copyChangingFile } from '@/utils/copyChangingFile';
import { readPayloadProjection } from './readPayloadProjection';
import { copyPayloadSnapshot, fingerprintPayloadSnapshot } from './copyPayloadSnapshot';
import { prepareJsonPayload } from './jsonPayload';
import { withRunResourceCopyAdmission } from './copyAdmission';
import { clearRunResourceIndexCache, invalidateRunResourceIndex, loadRunResourceIndex, publishRunResourceIndex } from './indexCache';
export { getRunResourceCopyPressure } from './copyAdmission';
export { getRunResourceIndexPressure, RunResourceIndexPressureError } from './indexCache';

/**
 * Run-scoped resource store (Tier 3 data flow).
 *
 * Persists data artifacts produced during flow runs under
 *   db/run-resources/<conversationId>/index.json   (RunResourceEntry[])
 *   db/run-resources/<conversationId>/<id>.dat     (payload)
 * and serves them back in MCP ReadResourceResult shape.
 *
 * Deliberately dependency-light: this module must never import mcpService or
 * flow modules — both the MCP layer (internal "flujo" server) and the engine
 * (auto-capture) import THIS module, and pulling their imports in here would
 * join the internalTools import cycle.
 *
 * Writes never throw at callers that must not fail a run: writeRunResource
 * returns a `{ skipped }` marker instead when a cap refuses the payload, and
 * capture call sites treat any thrown error as "keep the inline content".
 */

const log = createLogger('backend/services/runResources');

// Mutable so tests can point the store at a temp directory (same seam pattern
// as conversationLog's _setConversationLogDirForTests).
// Resolved per call (never captured at import time) because db/ now lives inside
// the selected workspace (#406). The override keeps the existing temp-dir test
// seam working and wins over the workspace when set.
let runResourcesDirOverride: string | undefined;
const runResourcesDir = () =>
  runResourcesDirOverride ?? path.join(getWorkspaceDataDir(), 'db', 'run-resources');

// Ids and conversation ids become file/directory names, so they must pass the
// same gate as storage collection ids — anything else could escape the store
// directory (path traversal). URIs are PARSED into these ids and re-validated;
// they are never joined into paths directly (Windows-safe: only uuid-shaped
// names ever reach the filesystem).
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

function assertSafeId(id: string, what: string): void {
  if (typeof id !== 'string' || !SAFE_ID.test(id)) {
    throw new Error(`Unsafe run-resource ${what}: ${JSON.stringify(id)}`);
  }
}

const conversationDir = (conversationId: string) => path.join(runResourcesDir(), conversationId);
const indexPath = (conversationId: string) => path.join(conversationDir(conversationId), 'index.json');
const payloadPath = (conversationId: string, id: string) => path.join(conversationDir(conversationId), `${id}.dat`);

// The canonical store stays extension-agnostic, while host tools receive a
// lazily-created hard-link with a useful extension. This preserves the opaque,
// metadata-driven store without leaking `.dat` paths into FFmpeg, image tools,
// upload clients, or other extension-sensitive integrations.
const LOCAL_EXTENSION_BY_MIME: Readonly<Record<string, string>> = {
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
  'audio/mpeg': '.mp3',
  'audio/mp4': '.m4a',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/ogg': '.ogg',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'application/pdf': '.pdf',
  'application/zip': '.zip',
  'application/json': '.json',
  'text/plain': '.txt',
  'text/markdown': '.md',
  'text/csv': '.csv',
};

function materializedPayloadPath(entry: Pick<RunResourceEntry, 'conversationId' | 'id' | 'mimeType'>): string | null {
  const mimeType = entry.mimeType?.split(';', 1)[0].trim().toLowerCase();
  const extension = mimeType ? LOCAL_EXTENSION_BY_MIME[mimeType] : undefined;
  return extension ? path.join(conversationDir(entry.conversationId), `${entry.id}${extension}`) : null;
}

const chainKey = (conversationId: string) => `run-resources/${conversationId}`;
// Conversation ids are unique only within a workspace, so the process-wide index
// cache must be namespaced by workspace (#406).
const cacheKey = (conversationId: string) => workspaceCacheKey('run-resources', conversationId);

export function buildRunResourceUri(conversationId: string, id: string): string {
  return `${RUN_RESOURCE_SCHEME}${conversationId}/${id}`;
}

/**
 * Parse a flujo://run/<conversationId>/<id> URI. Returns null for anything
 * else (including URIs whose segments would be unsafe as file names).
 */
export function parseRunResourceUri(uri: string): { conversationId: string; id: string } | null {
  if (typeof uri !== 'string' || !uri.startsWith(RUN_RESOURCE_SCHEME)) return null;
  const rest = uri.slice(RUN_RESOURCE_SCHEME.length);
  const parts = rest.split('/');
  if (parts.length !== 2) return null;
  const [conversationId, id] = parts;
  if (!SAFE_ID.test(conversationId) || !SAFE_ID.test(id)) return null;
  return { conversationId, id };
}

// --- Settings ---------------------------------------------------------------

const settingsCache = new Map<string, { value: RunResourceSettings; at: number }>();
const SETTINGS_TTL_MS = 30_000;

export async function getRunResourceSettings(): Promise<RunResourceSettings> {
  const settingsKey = workspaceCacheKey('run-resource-settings');
  const cachedSettings = settingsCache.get(settingsKey);
  if (cachedSettings && Date.now() - cachedSettings.at < SETTINGS_TTL_MS) {
    return cachedSettings.value;
  }
  let value: RunResourceSettings;
  try {
    const stored = await loadItem<Partial<RunResourceSettings>>(
      StorageKey.RUN_RESOURCE_SETTINGS,
      DEFAULT_RUN_RESOURCE_SETTINGS
    );
    // Merge so a hand-edited partial settings file keeps sane defaults, and a
    // broken value falls back instead of breaking every tool call.
    value = normalizeRunResourceSettings(stored);
  } catch (error) {
    log.warn('Failed to load run-resource settings; using defaults', error);
    value = DEFAULT_RUN_RESOURCE_SETTINGS;
  }
  settingsCache.set(settingsKey, { value, at: Date.now() });
  return value;
}

/**
 * Save the tool result size limit from the Settings page (issue #1226). The
 * patch must already be validated (`validateToolResultLimitPatch`). Other
 * stored fields are kept as they are, and the next tool call sees the change.
 */
export async function updateToolResultLimitSettings(patch: ToolResultLimitPatch): Promise<RunResourceSettings> {
  return runInWriteChain(StorageKey.RUN_RESOURCE_SETTINGS, async () => {
    const stored = await loadItem<Partial<RunResourceSettings>>(StorageKey.RUN_RESOURCE_SETTINGS, {});
    const current = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
    const next = toolResultLimitUpdate(current, patch);
    await saveItem(StorageKey.RUN_RESOURCE_SETTINGS, next);
    settingsCache.delete(workspaceCacheKey('run-resource-settings'));
    return normalizeRunResourceSettings(next);
  });
}

/** Test seam: drop the settings cache. */
export function _clearRunResourceSettingsCache(): void {
  settingsCache.clear();
}

// --- Index cache -------------------------------------------------------------

async function loadIndex(conversationId: string): Promise<RunResourceEntry[]> {
  const filename = indexPath(conversationId);
  return loadRunResourceIndex(cacheKey(conversationId), async () => {
    try {
      return await fs.readFile(filename, 'utf-8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '[]';
      // A failed/corrupt read must not masquerade as an empty history that the
      // next write overwrites. Capture callers retain inline content on errors.
      log.error(`Failed to read run-resource index for ${conversationId}`, error);
      throw error;
    }
  });
}

/**
 * Run the ENTIRE read-modify-write inside one
 * runInWriteChain(chainKey(conversationId)) critical section. `loadIndex`
 * happens INSIDE the chain, so concurrent writers to the SAME conversation are
 * strictly serialized and neither can clobber the other (the lost-update bug).
 * The mutator may be async so it can write the payload file within the same
 * critical section, keeping payload + index mutually consistent. When it
 * returns the SAME array reference (a no-op) no index write happens. Different
 * conversations use different chain keys and stay parallel.
 */
async function mutateIndex<T>(
  conversationId: string,
  mutator: (entries: RunResourceEntry[]) => Promise<{ next: RunResourceEntry[]; result: T }>
): Promise<T> {
  return runInWriteChain(chainKey(conversationId), async () => {
    const entries = await loadIndex(conversationId);
    const { next, result } = await mutator(entries);
    if (next !== entries) {
      try {
        const content = JSON.stringify(next, null, 2);
        await writeFileAtomic(indexPath(conversationId), content);
        publishRunResourceIndex(cacheKey(conversationId), content);
      } catch (error) {
        // A failed/ambiguous publication must reload disk rather than expose an
        // uncommitted new entry or retain stale metadata after a rename.
        invalidateRunResourceIndex(cacheKey(conversationId));
        throw error;
      }
    }
    return result;
  });
}

// --- Store API ---------------------------------------------------------------

export type WriteRunResourceInput = {
  /** Durable effect identity, scoped by workspace + conversation in the index.
   * Reusing it for different bytes/metadata is a conflict, never an overwrite. */
  idempotencyKey?: string;
  conversationId: string;
  name?: string;
  mimeType?: string;
  kind: RunResourceKind;
  /** Payload; absent for kind 'link' (a tracked pointer, no stored bytes).
   * JSON data is measured before admission and persisted in bounded chunks;
   * `file` names a file of FLUJO's own, which moves into the store under `id`:
   * asking again with the same id finds what was kept. */
  data?: { text: string } | { base64: string } | { json: unknown } | { file: string; id: string };
  producedBy: RunResourceProducer;
  origin?: { server: string; uri: string };
  archive?: VisualArchiveResourceMetadata;
};

export type WriteRunResourceResult = RunResourceEntry | { skipped: 'size-cap' | 'conversation-cap' };
export type CopyRunResourceResult = WriteRunResourceResult | { skipped: 'copy-pressure' };

export class RunResourceIdempotencyError extends Error {
  constructor() { super('Run-resource idempotency key conflicts with different content or metadata'); this.name = 'RunResourceIdempotencyError'; }
}

export type CopyRunResourceInput = {
  idempotencyKey?: string;
  /** Existing flujo://run/... resource to copy. */
  uri: string;
  /** Conversation that will own the durable copy. */
  conversationId: string;
  /** Optional stable destination name. Omitted for ordinary generated media. */
  name?: string;
  producedBy: RunResourceProducer;
};

export async function writeRunResource(input: WriteRunResourceInput): Promise<WriteRunResourceResult> {
  assertSafeId(input.conversationId, 'conversationId');
  const settings = await getRunResourceSettings();

  if (input.data && 'json' in input.data) {
    return storePreparedRunResource(input, settings, prepareJsonPayload(input.data.json));
  }

  if (input.data && 'file' in input.data) {
    const { file: source, id } = input.data;
    assertSafeId(id, 'id');
    // An earlier try may have moved the file and then failed to write the index.
    const { size } = await fs.stat(source).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return fs.stat(payloadPath(input.conversationId, id));
    });
    return storePreparedRunResource(input, settings, {
      id, size, encoding: input.kind === 'text' ? 'utf8' : 'base64',
      persist: async filename => {
        await fs.rename(source, filename).catch(async (error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return fs.access(filename);
          if (error.code !== 'EXDEV') throw error;
          await copyChangingFile(source, filename);
          await fs.rm(source, { force: true });
        });
        return undefined;
      },
    });
  }

  // Measure before allocating UTF-8. The per-conversation quota transaction
  // invokes persist only after both quotas (and an existing receipt) pass.
  if (input.data && 'text' in input.data) {
    const text = input.data.text;
    return storePreparedRunResource(input, settings, {
      size: Buffer.byteLength(text, 'utf8'), encoding: 'utf8',
      fingerprint: input.idempotencyKey ? async () => createHash('sha256').update(text).digest('hex') : undefined,
      persist: async filename => {
        const payload = Buffer.from(text, 'utf8');
        await fs.writeFile(filename, payload, { flag: 'wx' });
        return createHash('sha256').update(payload).digest('hex');
      },
    });
  }
  // Binary callers retain their existing decoding semantics.
  let payload: Buffer | null = null;
  let encoding: 'utf8' | 'base64' = 'utf8';
  if (input.data) {
    if ('base64' in input.data) {
      payload = Buffer.from(input.data.base64, 'base64');
      encoding = 'base64';
    }
  }
  return storePreparedRunResource(input, settings, {
    size: payload?.byteLength ?? 0,
    encoding,
    persist: payload ? async filename => {
      await fs.writeFile(filename, payload, { flag: 'wx' });
      return createHash('sha256').update(payload).digest('hex');
    } : undefined,
  });
}

/** What a person added to the chat stays as long as the chat does, whatever its size. */
const isFromPerson = (producer: RunResourceProducer) => producer.source === 'user-input';

/** The entry of this address when it is a file or text a person added to that chat. */
export async function fileFromPerson(uri: string): Promise<RunResourceEntry | undefined> {
  const parsed = parseRunResourceUri(uri);
  if (!parsed) return undefined;
  const entry = (await loadIndex(parsed.conversationId)).find(({ id }) => id === parsed.id);
  return entry && isFromPerson(entry.producedBy) ? structuredClone(entry) : undefined;
}

/** Whether an entry counts toward what tools may leave behind in one conversation. */
function isQuotaExempt(entry: RunResourceEntry): boolean {
  if (isFromPerson(entry.producedBy)) return true;
  if (typeof entry.spillQuotaExempt === 'boolean') return entry.spillQuotaExempt;
  // Older summaries predate the explicit classification. Structured payloads
  // written now always record false, regardless of their supplied MIME label.
  return entry.producedBy.source === 'compaction-artifact' && entry.kind === 'text'
    && entry.encoding === 'utf8' && (!entry.mimeType || /^text\/(plain|markdown)(?:;|$)/i.test(entry.mimeType));
}

/** The same quota/overwrite transaction serves ordinary writes and streamed copies. */
async function storePreparedRunResource(
  input: WriteRunResourceInput,
  settings: RunResourceSettings,
  payload: { id?: string; size: number; encoding: 'utf8' | 'base64'; fingerprint?: string | (() => Promise<string>); persist?: (filename: string) => Promise<string | undefined> },
): Promise<WriteRunResourceResult> {
  const { size, encoding } = payload;
  let contentFingerprint: string | undefined;
  const fingerprintEffect = async () => {
    if (!input.idempotencyKey) return undefined;
    contentFingerprint = typeof payload.fingerprint === 'function' ? await payload.fingerprint() : payload.fingerprint;
    return createHash('sha256').update(JSON.stringify({
    name: input.name, mimeType: input.mimeType, kind: input.kind, origin: input.origin,
    archive: input.archive, producedBy: input.producedBy, size, encoding,
    content: contentFingerprint,
  })).digest('hex');
  };
  if (input.idempotencyKey && payload.persist && !payload.fingerprint) throw new Error('Run-resource idempotency requires a content fingerprint');
  const durableMemory = input.producedBy.source === 'compaction-artifact' && input.kind === 'text'
    && encoding === 'utf8' && input.data !== undefined && 'text' in input.data
    && (!input.mimeType || /^text\/(plain|markdown)(?:;|$)/i.test(input.mimeType));
  const quotaExempt = durableMemory || isFromPerson(input.producedBy);
  const oversized = !quotaExempt && size > settings.maxResourceBytes;
  if (oversized && !input.idempotencyKey) {
    log.warn(`Run-resource write skipped (size ${size} > cap ${settings.maxResourceBytes})`, {
      conversationId: input.conversationId, name: input.name, kind: input.kind,
    });
    return { skipped: 'size-cap' };
  }

  let replacedToUnlink: RunResourceEntry | undefined;

  // The read (loadIndex), the conversation-byte cap check, the payload file
  // write, and the index compute all run INSIDE one per-conversation critical
  // section, so a concurrent writer to the same conversation can never clobber
  // this write and the payload + index stay mutually consistent.
  const result = await mutateIndex<WriteRunResourceResult>(input.conversationId, async (entries) => {
    const kept = payload.id ? entries.find(entry => entry.id === payload.id) : undefined;
    if (kept) return { next: entries, result: kept };
    const priorEffect = input.idempotencyKey ? entries.find(entry => entry.idempotencyKey === input.idempotencyKey) : undefined;
    if (priorEffect) {
      if (priorEffect.size !== size) throw new RunResourceIdempotencyError();
      if (priorEffect.effectFingerprint !== await fingerprintEffect()) throw new RunResourceIdempotencyError();
      return { next: entries, result: priorEffect };
    }
    if (oversized) return { next: entries, result: { skipped: 'size-cap' } };
    // Named overwrite: a repeated captureResource NAME replaces the previous
    // entry (and its payload) so `${res:NAME}` is stable — mirrors the
    // captureVariable last-write-wins semantics.
    const replaced = input.name ? entries.find(e => e.name === input.name) : undefined;

    const usedBytes = entries.reduce((sum, e) => sum + ((e === replaced && !e.idempotencyKey) || isQuotaExempt(e) ? 0 : e.size), 0);
    if (!quotaExempt && usedBytes + size > settings.maxConversationBytes) {
      log.warn(`Run-resource write skipped (conversation budget ${usedBytes}+${size} > ${settings.maxConversationBytes})`, {
        conversationId: input.conversationId, name: input.name, kind: input.kind,
      });
      return { next: entries, result: { skipped: 'conversation-cap' } };
    }

    let sha256: string | undefined;
    const effectFingerprint = await fingerprintEffect();
    const id = input.idempotencyKey ? createHash('sha256').update(input.conversationId).update('\0')
      .update(input.idempotencyKey).update('\0').update(effectFingerprint!).digest('hex') : payload.id ?? randomUUID();
    if (payload.persist) {
      await fs.mkdir(conversationDir(input.conversationId), { recursive: true });
      const filename = payloadPath(input.conversationId, id);
      if (input.idempotencyKey) {
        // A payload can precede its index commit. Reconcile that exact owned
        // path on retry instead of allocating another file/copy.
        let previous;
        try {
          // Open first: a pathname checked before open can be replaced while
          // leaving the descriptor's fingerprint unrelated to the named file.
          try {
            previous = await fs.open(filename, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          }
          if (previous) {
            const opened = await previous.stat({ bigint: true });
            if (!opened.isFile() || opened.nlink !== BigInt(1) || opened.size < BigInt(0)
                || opened.size > BigInt(Number.MAX_SAFE_INTEGER) || opened.size !== BigInt(size)) throw new RunResourceIdempotencyError();
            const named = await fs.lstat(filename, { bigint: true });
            if (!named.isFile() || named.isSymbolicLink() || named.nlink !== BigInt(1)
                || opened.dev !== named.dev || opened.ino !== named.ino) throw new RunResourceIdempotencyError();
            sha256 = await fingerprintPayloadSnapshot(previous, opened);
            if (sha256 !== contentFingerprint) throw new RunResourceIdempotencyError();
          }
        } finally { await previous?.close(); }
      }
      sha256 ??= await payload.persist(filename);
    }
    const entry: RunResourceEntry = {
      id,
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey, effectFingerprint } : {}),
      uri: buildRunResourceUri(input.conversationId, id),
      conversationId: input.conversationId,
      name: input.name,
      mimeType: input.mimeType,
      size,
      sha256,
      kind: input.kind,
      encoding,
      spillQuotaExempt: quotaExempt,
      createdAt: Date.now(),
      producedBy: input.producedBy,
      origin: input.origin,
      archive: input.archive,
      readBy: [],
      verifications: [],
    };

    // Keep immutable effect receipts/bytes when a later capture reuses a name.
    // An old retry must not overwrite the later visit or invent a fresh URI.
    const next = replaced?.idempotencyKey
      ? entries.map(entry => entry === replaced ? { ...entry, name: undefined } : entry)
      : replaced ? entries.filter(e => e !== replaced) : entries.slice();
    next.push(entry);
    replacedToUnlink = replaced && !replaced.idempotencyKey && replaced.size > 0 ? replaced : undefined;
    log.debug(`Stored run resource ${entry.uri}`, { kind: entry.kind, size, name: entry.name });
    return { next, result: entry };
  });

  if (replacedToUnlink) {
    // Best-effort: the replaced payload is already unreferenced by the index.
    const replaced = replacedToUnlink;
    await withWorkspaceMutation(async () => {
      await fs.unlink(payloadPath(input.conversationId, replaced.id))
        .catch(() => { /* may not exist */ });
      const materialized = materializedPayloadPath(replaced);
      if (materialized) {
        await fs.unlink(materialized).catch(() => { /* may not exist */ });
      }
    });
  }

  return structuredClone(result);
}

export async function listRunResources(conversationId: string): Promise<RunResourceEntry[]> {
  assertSafeId(conversationId, 'conversationId');
  return structuredClone(await loadIndex(conversationId));
}

/**
 * Newest-first across all conversations, capped. Used by the internal "flujo"
 * server's resources/list. Reads directories on disk (not just cache) so a
 * fresh process still lists resources from earlier runs.
 */
export async function listAllRunResources(limit = 200, offset = 0): Promise<RunResourceEntry[]> {
  let conversationIds: string[] = [];
  try {
    const dirents = await fs.readdir(runResourcesDir(), { withFileTypes: true });
    conversationIds = dirents.filter(d => d.isDirectory() && SAFE_ID.test(d.name)).map(d => d.name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const all: RunResourceEntry[] = [];
  for (const conversationId of conversationIds) {
    all.push(...await loadIndex(conversationId));
  }
  all.sort((a, b) => b.createdAt - a.createdAt);
  return structuredClone(all.slice(Math.max(0, offset), Math.max(0, offset) + Math.max(0, limit)));
}

export async function findRunResourceByName(
  conversationId: string,
  name: string
): Promise<RunResourceEntry | null> {
  assertSafeId(conversationId, 'conversationId');
  const entries = await loadIndex(conversationId);
  const entry = entries.find(e => e.name === name);
  return entry ? structuredClone(entry) : null;
}

/**
 * Read a run resource by URI in MCP ReadResourceResult shape. Appends the
 * access to the entry's lineage (awaited, best-effort persist routed through
 * the per-conversation write chain so it can never clobber a concurrent write;
 * a failed lineage write still never fails the read). Returns null for unknown
 * URIs. Event emission is the CALLER's job — this module stays dependency-light.
 */
export async function readRunResource(
  uri: string,
  access?: RunResourceAccess
): Promise<{ entry: RunResourceEntry; contents: MCPReadResourceResult } | null> {
  const parsed = parseRunResourceUri(uri);
  if (!parsed) return null;
  const entries = await loadIndex(parsed.conversationId);
  const snapshot = entries.find(e => e.id === parsed.id);
  if (!snapshot) return null;
  const entry = structuredClone(snapshot);

  let contents: MCPReadResourceResult;
  if (entry.kind === 'link') {
    // No stored payload; point the reader at the native origin.
    contents = {
      contents: [{
        uri: entry.uri,
        mimeType: entry.mimeType ?? 'text/plain',
        text: `Run resource link → ${entry.origin ? `${entry.origin.server}: ${entry.origin.uri}` : 'unknown origin'}`,
      }],
    };
  } else {
    let payload: Buffer;
    try {
      payload = await fs.readFile(payloadPath(parsed.conversationId, parsed.id));
    } catch (error) {
      log.error(`Run-resource payload missing for ${uri}`, error);
      return null;
    }
    contents = entry.encoding === 'utf8'
      ? { contents: [{ uri: entry.uri, mimeType: entry.mimeType ?? 'text/plain', text: payload.toString('utf8') }] }
      : { contents: [{ uri: entry.uri, mimeType: entry.mimeType ?? 'application/octet-stream', blob: payload.toString('base64') }] };
  }

  if (access) {
    // Route the lineage append through the write chain and AWAIT it (no more
    // fire-and-forget). Re-find the entry by id inside the critical section and
    // build a fresh entry/array so the append is race-safe against concurrent
    // writers. Wrapped in try/catch so a failed persist can never fail the read.
    try {
      await mutateIndex<void>(parsed.conversationId, async (entries) => {
        const target = entries.find(e => e.id === parsed.id);
        if (!target) return { next: entries, result: undefined };
        const updated: RunResourceEntry = { ...target, readBy: [...target.readBy, access] };
        return { next: entries.map(e => (e === target ? updated : e)), result: undefined };
      });
      entry.readBy.push(access);
    } catch (error) {
      log.warn(`Failed to persist readBy for ${uri}`, error);
    }
  }
  return { entry, contents };
}

/**
 * Read one byte range without materializing the complete payload. This powers
 * the browser's paged result viewer; range size controls I/O granularity only
 * and never changes the canonical resource.
 */
export async function readRunResourceRange(
  uri: string,
  start: number,
  endInclusive: number,
  access?: RunResourceAccess,
): Promise<{
  entry: RunResourceEntry;
  data: Buffer;
  start: number;
  end: number;
  total: number;
} | null> {
  const parsed = parseRunResourceUri(uri);
  if (!parsed) return null;
  const entries = await loadIndex(parsed.conversationId);
  const snapshot = entries.find((candidate) => candidate.id === parsed.id);
  if (!snapshot || snapshot.kind === 'link') return null;
  const entry = structuredClone(snapshot);

  let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
  try {
    handle = await fs.open(payloadPath(parsed.conversationId, parsed.id), constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error('Run resource payload is not a regular file');
    const total = stat.size;
    const safeStart = Math.max(0, Math.floor(start));
    if (safeStart >= total) {
      return { entry, data: Buffer.alloc(0), start: safeStart, end: safeStart - 1, total };
    }
    const safeEnd = Math.min(total - 1, Math.max(safeStart, Math.floor(endInclusive)));
    const data = Buffer.allocUnsafe(safeEnd - safeStart + 1);
    const { bytesRead } = await handle.read(data, 0, data.byteLength, safeStart);

    if (access) {
      try {
        await mutateIndex<void>(parsed.conversationId, async (current) => {
          const target = current.find((candidate) => candidate.id === parsed.id);
          if (!target) return { next: current, result: undefined };
          const updated: RunResourceEntry = {
            ...target,
            readBy: [...target.readBy, access],
          };
          return {
            next: current.map((candidate) => candidate === target ? updated : candidate),
            result: undefined,
          };
        });
      } catch (error) {
        log.warn(`Failed to persist ranged readBy for ${uri}`, error);
      }
    }

    return {
      entry,
      data: bytesRead === data.byteLength ? data : data.subarray(0, bytesRead),
      start: safeStart,
      end: safeStart + bytesRead - 1,
      total,
    };
  } catch (error) {
    log.error(`Run-resource range read failed for ${uri}`, error);
    return null;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

/**
 * Copy a run resource into another conversation's resource scope.
 *
 * Subflows persist generated media under the child conversation. Downstream
 * parent steps may only use resources owned by the parent run, so returning the
 * child URI directly creates a visible attachment that `read_resource` quite
 * correctly refuses. This promotion helper preserves the bytes and MIME/kind
 * metadata while issuing a new parent-owned URI. It streams the opened bytes
 * through the same quota/overwrite transaction without text/base64 clones.
 */
export async function copyRunResourceToConversation(
  input: CopyRunResourceInput,
): Promise<CopyRunResourceResult | null> {
  assertSafeId(input.conversationId, 'conversationId');
  const parsed = parseRunResourceUri(input.uri);
  if (!parsed) return null;
  // Enter the workspace gate first: a copy blocked behind a snapshot must not
  // hold a slot needed by an already admitted mutation that the snapshot drains.
  return withWorkspaceMutation(() => withRunResourceCopyAdmission(async () => {
    const entries = await loadIndex(parsed.conversationId);
    const source = entries.find(entry => entry.id === parsed.id);
    if (!source) return null;
    const destination: WriteRunResourceInput = {
      idempotencyKey: input.idempotencyKey,
      conversationId: input.conversationId, name: input.name, mimeType: source.mimeType,
      kind: source.kind, producedBy: input.producedBy, archive: source.archive,
      origin: source.kind === 'link' ? source.origin : { server: 'flujo', uri: source.uri },
    };
    if (source.kind === 'link') {
      return source.conversationId === input.conversationId ? structuredClone(source) : writeRunResource(destination);
    }
    let handle;
    let initial;
    try {
      handle = await fs.open(payloadPath(parsed.conversationId, parsed.id), constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
      initial = await handle.stat({ bigint: true });
      if (!initial.isFile() || initial.size < BigInt(0) || initial.size > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new Error('Invalid run-resource copy source.');
      }
    } catch (error) {
      await handle?.close().catch(() => undefined);
      log.error(`Run-resource copy source missing for ${input.uri}`, error);
      return null;
    }
    try {
      if (source.conversationId === input.conversationId) return structuredClone(source);
      const settings = await getRunResourceSettings();
      return await storePreparedRunResource(destination, settings, {
        size: Number(initial.size), encoding: source.encoding,
        fingerprint: input.idempotencyKey ? () => fingerprintPayloadSnapshot(handle, initial) : undefined,
        persist: filename => copyPayloadSnapshot(handle, initial, filename),
      });
    } finally {
      await handle.close();
    }
  }));
}

/**
 * Resolve a stored run resource to its validated, host-local payload path.
 * Returns null for links, missing resources/payloads, and malformed URIs.
 * Callers must still enforce conversation ownership before exposing this path.
 */
export async function getRunResourceLocalPath(uri: string): Promise<string | null> {
  const parsed = parseRunResourceUri(uri);
  if (!parsed) return null;
  const entries = await loadIndex(parsed.conversationId);
  const entry = entries.find(candidate => candidate.id === parsed.id);
  if (!entry || entry.kind === 'link' || entry.size <= 0) return null;
  const canonicalPath = path.resolve(payloadPath(parsed.conversationId, parsed.id));
  try {
    await fs.access(canonicalPath);
  } catch {
    return null;
  }

  const materialized = materializedPayloadPath(entry);
  if (!materialized) return canonicalPath;
  const localPath = path.resolve(materialized);
  try {
    await withWorkspaceMutation(() => fs.link(canonicalPath, localPath));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
      log.warn(`Could not materialize extension-aware path for ${uri}; using canonical payload`, error);
      return canonicalPath;
    }
  }
  try {
    await fs.access(localPath);
    return localPath;
  } catch {
    return canonicalPath;
  }
}

/**
 * Bounded exact-source fetch used by read_resource. It returns at most
 * `maxChars` of text, verifies the immutable payload hash when requested, and
 * records both the read and verification in the resource lineage.
 */
export async function readRunResourceBounded(
  uri: string,
  options: { maxChars?: number; startChar?: number; expectedSha256?: string; access: RunResourceAccess },
): Promise<{
  entry: RunResourceEntry;
  content: string;
  truncated: boolean;
  verification?: { expectedSha256: string; actualSha256: string; ok: boolean };
  range: { startChar: number; endChar: number; nextChar?: number };
} | null> {
  const parsed = parseRunResourceUri(uri);
  if (!parsed) return null;
  const entries = await loadIndex(parsed.conversationId);
  const entry = entries.find((candidate) => candidate.id === parsed.id);
  if (!entry) return null;
  const requestedMax = typeof options.maxChars === 'number' && !Number.isNaN(options.maxChars)
    ? options.maxChars : 50_000;
  const maxChars = Math.max(1, Math.min(200_000, Math.floor(requestedMax)));
  const startChar = options.startChar ?? 0;
  if (!Number.isSafeInteger(startChar) || startChar < 0 || startChar > Number.MAX_SAFE_INTEGER - maxChars) {
    throw new Error('Invalid run-resource text offset.');
  }
  const expectedSha256 = options.expectedSha256?.trim().toLowerCase();
  if (entry.kind === 'link' && expectedSha256) throw new Error('A resource link has no immutable payload to verify.');
  let projection: Awaited<ReturnType<typeof readPayloadProjection>>;
  try {
    if (entry.kind === 'link') {
      const text = `Run resource link → ${entry.origin ? `${entry.origin.server}: ${entry.origin.uri}` : 'unknown origin'}`;
      projection = { text: text.slice(startChar, startChar + maxChars), truncated: text.length > startChar + maxChars };
    } else {
      projection = await readPayloadProjection(payloadPath(parsed.conversationId, parsed.id), {
        text: entry.encoding === 'utf8', maxChars, startChar, hash: Boolean(expectedSha256),
      });
    }
  } catch (error) {
    log.error(`Run-resource payload missing for ${uri}`, error);
    return null;
  }
  const verification = expectedSha256
    ? { expectedSha256, actualSha256: projection.sha256!, ok: expectedSha256 === projection.sha256 }
    : undefined;
  const raw = entry.kind === 'link' || entry.encoding === 'utf8'
    ? projection.text
    : `[binary run resource ${entry.mimeType ?? entry.kind} (${entry.size} bytes) at ${entry.uri}]`;
  const content = raw.slice(0, maxChars);
  try {
    await mutateIndex<void>(parsed.conversationId, async (current) => {
      const target = current.find((candidate) => candidate.id === parsed.id);
      if (!target) return { next: current, result: undefined };
      const updated: RunResourceEntry = {
        ...target,
        readBy: [...target.readBy, options.access],
        verifications: verification
          ? [...(target.verifications ?? []), {
              at: options.access.at,
              expectedSha256: verification.expectedSha256,
              actualSha256: verification.actualSha256,
              ok: verification.ok,
              source: options.access.source,
              nodeId: options.access.nodeId,
            }]
          : target.verifications,
      };
      return { next: current.map((candidate) => candidate === target ? updated : candidate), result: undefined };
    });
  } catch (error) {
    log.warn(`Failed to persist bounded read lineage for ${uri}`, error);
  }
  const truncated = projection.truncated || raw.length > content.length;
  const endChar = startChar + content.length;
  return { entry: structuredClone(entry), content, truncated, verification,
    range: { startChar, endChar, ...(truncated ? { nextChar: endChar } : {}) } };
}

/** Ids of every store in this workspace whose name starts with `prefix`. */
export async function listRunResourceStoreIds(prefix: string): Promise<string[]> {
  try {
    const dirents = await fs.readdir(runResourcesDir(), { withFileTypes: true });
    return dirents.filter(d => d.isDirectory() && SAFE_ID.test(d.name) && d.name.startsWith(prefix)).map(d => d.name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

/** Runs a change of the whole folder of a conversation behind every write of its resources. */
export function withRunResourcesOf(conversationId: string, task: () => Promise<void>): Promise<void> {
  assertSafeId(conversationId, 'conversationId');
  invalidateRunResourceIndex(cacheKey(conversationId));
  return runInWriteChain(chainKey(conversationId), async () => {
    try { await task(); }
    // A writer ahead of this change may have published after the first
    // invalidation; a cold read meanwhile must not retain that snapshot.
    finally { invalidateRunResourceIndex(cacheKey(conversationId)); }
  });
}

/** Remove a conversation's resources (called from conversation DELETE). */
export async function deleteRunResources(conversationId: string): Promise<void> {
  await withRunResourcesOf(conversationId, async () => {
    try {
      await fs.rm(conversationDir(conversationId), { recursive: true, force: true });
      log.debug(`Deleted run resources for conversation ${conversationId}`);
    } catch (error) {
      log.warn(`Failed to delete run resources for ${conversationId}`, error);
    }
  });
}

/**
 * Retention sweep (issue #251): delete spilled run resources whose `createdAt`
 * is older than `retentionAgeDays` days across ALL conversations. Runs on an
 * hourly background cron (armed in init.ts). Returns the number removed.
 *
 * `retentionAgeDays <= 0` disables the sweep (a no-op). Each conversation's
 * index is rewritten through the same per-conversation write chain as every
 * other mutation, so a concurrent write can never be clobbered; payload files
 * are unlinked best-effort after the index no longer references them.
 */
export async function sweepOldRunResources(now: number = Date.now()): Promise<{ removed: number }> {
  const settings = await getRunResourceSettings();
  const ageDays = settings.retentionAgeDays ?? 0;
  if (!ageDays || ageDays <= 0) return { removed: 0 };
  const cutoff = now - ageDays * 86_400_000;

  let conversationIds: string[] = [];
  try {
    const dirents = await fs.readdir(runResourcesDir(), { withFileTypes: true });
    conversationIds = dirents.filter(d => d.isDirectory() && SAFE_ID.test(d.name)).map(d => d.name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { removed: 0 };
    throw error;
  }

  let removed = 0;
  for (const conversationId of conversationIds) {
    const toUnlink: RunResourceEntry[] = [];
    await mutateIndex<void>(conversationId, async (entries) => {
      // A range may reference older captured tool payloads as well as child
      // ranges. Keep the conversation's resource graph until its conversation
      // is explicitly deleted; time alone cannot invalidate durable memory.
      if (entries.some(entry => entry.producedBy.source === 'compaction-artifact')) {
        return { next: entries, result: undefined };
      }
      const keep = entries.filter((e) => {
        // These are durable conversation memory, not disposable tool spills.
        // Removing a leaf would leave a valid persisted summary pointing at a
        // missing original after restart. Conversation deletion owns cleanup.
        const durableMemory = e.producedBy.source === 'compaction-artifact' || e.producedBy.source === 'image-input'
          || isFromPerson(e.producedBy);
        const expired = !durableMemory && e.createdAt < cutoff;
        if (expired) toUnlink.push(e);
        return !expired;
      });
      // No-op (same reference) when nothing expired — skips the index rewrite.
      return keep.length === entries.length
        ? { next: entries, result: undefined }
        : { next: keep, result: undefined };
    });
    await withWorkspaceMutation(async () => {
      for (const e of toUnlink) {
        if (e.size > 0) {
          await fs.unlink(payloadPath(conversationId, e.id)).catch(() => { /* may not exist */ });
          const materialized = materializedPayloadPath(e);
          if (materialized) await fs.unlink(materialized).catch(() => { /* may not exist */ });
        }
        removed++;
      }
    });
  }

  if (removed > 0) {
    log.debug(`Retention sweep removed ${removed} run resource(s) older than ${ageDays}d`);
  }
  return { removed };
}

/** Test seam: point the store at a temp directory. Returns the previous dir. */
export function _setRunResourcesDirForTests(dir: string): string {
  const previous = runResourcesDir();
  runResourcesDirOverride = dir;
  clearRunResourceIndexCache();
  return previous;
}
