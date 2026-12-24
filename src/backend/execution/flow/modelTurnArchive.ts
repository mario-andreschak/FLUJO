import { createHash, randomUUID } from 'crypto';
import { constants, promises as fs } from 'fs';
import path from 'path';
import { promisify } from 'util';
import { gzip, gunzip, createGzip, type ZlibOptions } from 'zlib';
import { Readable, type TransformOptions } from 'node:stream';
import { finished, pipeline } from 'node:stream/promises';
import { projectArchiveSchema, isOwnedArchiveDescriptor, type ArchiveSchemaProjectionPolicy } from '@/backend/services/model/adapters/ownedArchiveSchema';
import { types as utilTypes } from 'node:util';
import { withArchiveWriteMemory, recheckArchiveWriteMemory, closeArchiveWriteHandle, readArchiveLocalMedia,
  settleArchiveWrites, ModelTurnArchiveMemoryError, archiveOmission, isArchiveSchema, isArchivePlainObject,
  getArchiveSchemaProjectionPolicy, type ArchiveWriteAdmissionOptions } from './modelTurnArchiveWriteBudget';
import { estimateArchiveSnapshotBytes, estimateArchivePayload, MODEL_TURN_ARCHIVE_WRITE_LIMITS } from './modelTurnArchiveWriteBudget';
import type OpenAI from 'openai';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ModelInputSnapshot } from './types';
import type {
  ArchivedMediaParameter,
  ModelDispatchOutcome,
  ModelTurnIndexEntry,
  ModelTurnMediaDescriptor,
  ModelTurnSnapshot,
} from '@/shared/types/modelTurn';
import { MODEL_TURN_OUTCOME_MAX_BYTES, parseModelTurnOutcomeRecord } from '@/shared/types/modelTurn';
import { mediaTypeFromMime } from '@/shared/types/model/media';
import { getWorkspaceDataDir } from '@/utils/workspace';
import { withWorkspaceMutation } from '@/backend/services/workspace/workspaceMutationGate';
import { commitFlowDurableMutation, type FlowDurableMutationContext } from './executionAuthority';
import {
  MODEL_TURN_ARCHIVE_READ_LIMITS,
  readBoundedModelTurnFile,
  readBoundedModelTurnJson,
  withModelTurnArchiveRead,
  withModelTurnArchiveResponse,
} from './modelTurnArchiveReadBudget';
import { rewriteLegacyModelTurnOutcome } from './legacyModelTurnOutcomeStream';
import { closeModelTurnResponseDescriptor, prepareModelTurnSnapshotResponse } from './modelTurnSnapshotResponse';

const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);
const SAFE_ID = /^[A-Za-z0-9_-]+$/;
const CANONICAL_PAGE_MAX_BYTES = 16 * 1024 * 1024;
const ARCHIVE_STREAM_CHUNK_BYTES = 64 * 1024;
const ARCHIVE_STREAM_SCRATCH_BYTES = 4 * 1024 * 1024;
interface CanonicalPageWitness {
  readonly sha256: string;
  readonly count: number;
  readonly compressedBytes: number;
  readonly decodedBytes: number;
  readonly materializationBytes: number;
  readonly ids: readonly string[];
}
// Public constructor arguments are not allocation evidence. Only preparation of
// actual sanitized pages can install these private, immutable witnesses.
const canonicalPageWitnesses = new WeakMap<PagedCanonicalArchive, readonly CanonicalPageWitness[]>();
const archiveStreams = new WeakMap<Readable, { streams: Readable[]; settled: Promise<unknown>[] }>();

function compressedArchive(parts: AsyncIterable<string | Uint8Array>): Readable {
  const source = Readable.from(parts, { objectMode: false, highWaterMark: ARCHIVE_STREAM_CHUNK_BYTES });
  // zlib forwards stream buffering options at runtime; its option type omits them.
  const gzipOptions: ZlibOptions & TransformOptions = { writableHighWaterMark: ARCHIVE_STREAM_CHUNK_BYTES,
    readableHighWaterMark: ARCHIVE_STREAM_CHUNK_BYTES, chunkSize: ARCHIVE_STREAM_CHUNK_BYTES };
  const gzipStream = createGzip(gzipOptions);
  // Observers stay attached for each stream's lifetime, so a secondary error
  // after the first settlement is never unhandled.
  const observe = (stream: Readable) => finished(stream).then(() => undefined, error => error as unknown);
  // Observe both streams and the pipeline before any read can start. The gzip
  // Transform itself is the sink's source: no wrapper stream hides an error,
  // and the pipeline destroys both streams on any failure.
  const settled = [observe(source), observe(gzipStream)];
  settled.push(pipeline(source, gzipStream).then(() => undefined, error => error as unknown));
  archiveStreams.set(gzipStream, { streams: [source, gzipStream], settled });
  return gzipStream;
}

async function settleCompressedArchive(data: Buffer | AsyncIterable<Uint8Array>, primary?: unknown): Promise<void> {
  if (!(data instanceof Readable)) return;
  const owned = archiveStreams.get(data);
  if (!owned) throw new Error('Unowned compressed archive stream');
  if (primary !== undefined) {
    const error = primary instanceof Error ? primary : new Error(String(primary));
    for (const stream of owned.streams) stream.destroy(error);
  }
  const errors = (await Promise.all(owned.settled)).filter(error => error !== undefined);
  // Descriptor uncertainty takes precedence over a secondary sink/abort error.
  const cleanup = errors.find(error => error instanceof ModelTurnArchiveMemoryError && error.code === 'MODEL_TURN_ARCHIVE_WRITE_CLEANUP');
  if (cleanup) throw cleanup;
  if (primary === undefined && errors.length) throw errors[0];
}

interface CanonicalDispatchCapture {
  readonly updates: ReadonlyMap<string, FlujoChatMessage>;
  readonly count: number;
  readonly scratchBytes: number;
}

let archiveDirOverride: string | undefined;

const archiveRoot = (workspace?: string) =>
  archiveDirOverride ?? path.join(getWorkspaceDataDir(workspace), 'db', 'model-turns');

export function _setModelTurnArchiveDirForTests(dir: string | undefined): string | undefined {
  const previous = archiveDirOverride;
  archiveDirOverride = dir;
  return previous;
}

function assertSafeId(value: string, label: string): void {
  if (!SAFE_ID.test(value)) throw new Error(`Unsafe ${label}`);
}

function conversationDir(conversationId: string, workspace?: string): string {
  assertSafeId(conversationId, 'conversation id');
  return path.join(archiveRoot(workspace), conversationId);
}

function snapshotPath(conversationId: string, dispatchId: string, version: 1 | 2 = 2, workspace?: string): string {
  assertSafeId(dispatchId, 'dispatch id');
  return path.join(conversationDir(conversationId, workspace), `${dispatchId}${version === 2 ? '.v2' : ''}.json.gz`);
}

function outcomePath(conversationId: string, dispatchId: string, workspace?: string): string {
  assertSafeId(dispatchId, 'dispatch id');
  return path.join(conversationDir(conversationId, workspace), `${dispatchId}.outcome.json`);
}

async function readOutcome(conversationId: string, dispatchId: string, signal?: AbortSignal) {
  let handle;
  try {
    signal?.throwIfAborted();
    handle = await fs.open(outcomePath(conversationId, dispatchId), constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  try {
    signal?.throwIfAborted();
    if (!(await handle.stat()).isFile()) throw new Error('Model-turn outcome is not a regular file');
    // Read at most the limit plus one byte, even if the file grows after open.
    const bytes = Buffer.alloc(MODEL_TURN_OUTCOME_MAX_BYTES + 1);
    let bytesRead = 0;
    while (bytesRead < bytes.length) {
      signal?.throwIfAborted();
      const chunk = await handle.read(bytes, bytesRead, bytes.length - bytesRead, bytesRead);
      signal?.throwIfAborted();
      if (!chunk.bytesRead) break;
      bytesRead += chunk.bytesRead;
    }
    if (bytesRead > MODEL_TURN_OUTCOME_MAX_BYTES) throw new Error('Model-turn outcome exceeds byte limit');
    return parseModelTurnOutcomeRecord(
      JSON.parse(bytes.subarray(0, bytesRead).toString('utf8')), conversationId, dispatchId,
    );
  } finally {
    await handle.close();
  }
}

function mediaPath(conversationId: string, sha256: string): string {
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error('Unsafe media hash');
  return path.join(conversationDir(conversationId), 'media', sha256);
}

function mimeFromDataUrl(value: string): { mimeType: string; data: Buffer } | undefined {
  const match = /^data:([^;,]+)?(?:;[^,]*)?;base64,([A-Za-z0-9+/=\r\n]+)$/i.exec(value);
  if (!match) return undefined;
  try {
    return {
      mimeType: match[1] || 'application/octet-stream',
      data: Buffer.from(match[2].replace(/\s/g, ''), 'base64'),
    };
  } catch {
    return undefined;
  }
}

function inferredMime(parent: Record<string, unknown> | undefined): string | undefined {
  if (!parent) return undefined;
  for (const key of ['mimeType', 'mime_type', 'media_type']) {
    const value = Object.getOwnPropertyDescriptor(parent, key)?.value;
    if (typeof value === 'string' && value.includes('/')) {
      return value;
    }
  }
  const publicFormat = Object.getOwnPropertyDescriptor(parent, 'format')?.value;
  if (typeof publicFormat === 'string') {
    const format = publicFormat.toLowerCase();
    if (['wav', 'mp3', 'flac', 'm4a', 'aac', 'ogg'].includes(format)) return `audio/${format === 'mp3' ? 'mpeg' : format}`;
  }
  return undefined;
}

function isNativeBase64Field(key: string, parent: Record<string, unknown> | undefined): boolean {
  if (!parent || !['data', 'file_data'].includes(key)) return false;
  const type = Object.getOwnPropertyDescriptor(parent, 'type')?.value;
  return type === 'base64'
    || type === 'input_audio'
    || type === 'inline_data'
    || type === 'inlineData'
    || Boolean(inferredMime(parent));
}

function redactRemoteUrl(value: string): string {
  if (!/^https?:\/\//i.test(value)) return value;
  try {
    const url = new URL(value);
    if (url.username) url.username = '[redacted]';
    if (url.password) url.password = '[redacted]';
    for (const key of [...url.searchParams.keys()]) {
      if (/(token|key|signature|credential|auth|secret|password)/i.test(key)) {
        url.searchParams.set(key, '[redacted]');
      }
    }
    return url.toString();
  } catch {
    return value;
  }
}

interface SanitizeContext {
  conversationId: string;
  media: ModelTurnMediaDescriptor[];
  writes: Map<string, Buffer>;
}

async function archiveBinary(
  ctx: SanitizeContext,
  parameterPath: string,
  mimeType: string,
  data: Buffer,
  encoding: 'data-url' | 'base64' | 'file',
  filename?: string,
): Promise<ArchivedMediaParameter> {
  const sha256 = createHash('sha256').update(data).digest('hex');
  const id = randomUUID();
  ctx.writes.set(sha256, data);
  ctx.media.push({
    id,
    parameterPath,
    kind: mediaTypeFromMime(mimeType),
    mimeType,
    byteLength: data.byteLength,
    sha256,
    encoding,
    ...(filename ? { filename } : {}),
  });
  return {
    __flujoArchivedMedia: { id, mimeType, byteLength: data.byteLength, sha256, encoding },
  };
}

function mimeFromFilename(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  return ({
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.avif': 'image/avif',
    '.wav': 'audio/wav',
    '.mp3': 'audio/mpeg',
    '.m4a': 'audio/mp4',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.pdf': 'application/pdf',
  } as Record<string, string>)[ext] ?? 'application/octet-stream';
}

async function sanitizeValue(
  value: unknown,
  parameterPath: string,
  ctx: SanitizeContext,
  parent?: Record<string, unknown>,
  key = '',
  seen = new WeakSet<object>(),
): Promise<unknown> {
  if (value == null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const dataUrl = mimeFromDataUrl(value);
    if (dataUrl) {
      return archiveBinary(ctx, parameterPath, dataUrl.mimeType, dataUrl.data, 'data-url');
    }
    if (isNativeBase64Field(key, parent)) {
      try {
        const bytes = Buffer.from(value.replace(/\s/g, ''), 'base64');
        if (bytes.byteLength > 0) {
          const filenameValue = parent ? Object.getOwnPropertyDescriptor(parent, 'filename')?.value : undefined;
          const filename = typeof filenameValue === 'string' ? filenameValue : undefined;
          return archiveBinary(
            ctx,
            parameterPath,
            inferredMime(parent) ?? 'application/octet-stream',
            bytes,
            'base64',
            filename,
          );
        }
      } catch {
        // Preserve malformed/non-media strings for faithful diagnostics.
      }
    }
    return redactRemoteUrl(value);
  }
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'function') return '[function omitted]';
  if (typeof value !== 'object') return String(value);
  if (isOwnedArchiveDescriptor(value as object)) {
    recheckArchiveWriteMemory(value, true);
    return value;
  }
  if (utilTypes.isProxy(value)) throw new ModelTurnArchiveMemoryError('MODEL_TURN_ARCHIVE_MEMORY_LIMIT');
  if (seen.has(value as object)) return '[circular]';
  seen.add(value as object);
  try {

  // Preserve metered constructor-produced schema representation without
  // traversing Zod internals or invoking a projector/default/lazy closure.
  if (isArchiveSchema(value)) {
    try {
      const projected = projectArchiveSchema(value, getArchiveSchemaProjectionPolicy());
      recheckArchiveWriteMemory(projected, true);
      if (isOwnedArchiveDescriptor(projected)) return projected;
      return await sanitizeValue(projected, parameterPath, ctx, parent, key, seen);
    } catch (error) {
      if (error instanceof ModelTurnArchiveMemoryError) throw error;
      return '[schema could not be serialized]';
    }
  }
  if (Array.isArray(value)) {
    const out = [];
    for (let i = 0; i < value.length; i++) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(i));
      if (descriptor && !('value' in descriptor)) throw new ModelTurnArchiveMemoryError('MODEL_TURN_ARCHIVE_MEMORY_LIMIT');
      out.push(await sanitizeValue(descriptor?.value, `${parameterPath}[${i}]`, ctx, undefined, String(i), seen));
    }
    return out;
  }
  if (!isArchivePlainObject(value as object)) return '[object omitted]';
  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const childKey in source) {
    const descriptor = Object.getOwnPropertyDescriptor(source, childKey);
    if (!descriptor) continue;
    const omitted = archiveOmission(childKey);
    if (omitted !== undefined) { out[childKey] = omitted; continue; }
    if (!('value' in descriptor)) throw new ModelTurnArchiveMemoryError('MODEL_TURN_ARCHIVE_MEMORY_LIMIT');
    const childValue = descriptor.value;
    if (
      childKey === 'path'
      && Object.getOwnPropertyDescriptor(source, 'type')?.value === 'local_image'
      && typeof childValue === 'string'
    ) {
      try {
        out[childKey] = await archiveBinary(
          ctx,
          `${parameterPath}.${childKey}`,
          mimeFromFilename(childValue),
          await readArchiveLocalMedia(childValue),
          'file',
          path.basename(childValue),
        );
        continue;
      } catch (error) {
        if (error instanceof ModelTurnArchiveMemoryError) throw error;
        // Keep the sanitized path if an SDK-provided file is no longer readable.
      }
    }
    out[childKey] = await sanitizeValue(
      childValue,
      `${parameterPath}.${childKey}`,
      ctx,
      source,
      childKey,
      seen,
    );
  }
  return out;
  } finally {
    // Shared immutable constructor descriptors are serialized at each real
    // occurrence. Only active recursion edges become circular markers.
    seen.delete(value as object);
  }
}

async function writeAtomic(file: string, data: Buffer | AsyncIterable<Uint8Array>, durable = false): Promise<void> {
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const handle = await fs.open(temp, 'wx', durable ? 0o600 : 0o666);
    let primary: unknown;
    try { await handle.writeFile(data); await settleCompressedArchive(data); if (durable) await handle.sync(); }
    catch (error) { primary = error; throw error; }
    finally { await closeArchiveWriteHandle(handle, primary); }
    await fs.rename(temp, file);
  }
  catch (error) {
    // The pipeline starts the source before mkdir/open. Every sink failure must
    // settle the gzip/source iterator, including an in-flight page read/close,
    // before the enclosing allocation reservation may be released.
    let failure = error;
    try { await settleCompressedArchive(data, error); } catch (cleanup) { failure = cleanup; }
    // A descriptor with uncertain close still owns this file; preserve it.
    if (!(failure instanceof ModelTurnArchiveMemoryError && failure.code === 'MODEL_TURN_ARCHIVE_WRITE_CLEANUP')) {
      await fs.rm(temp, { force: true }).catch(() => undefined);
    }
    throw failure;
  }
  if (durable) {
    try {
      const directory = await fs.open(path.dirname(file), 'r');
      try { await directory.sync(); } finally { await closeArchiveWriteHandle(directory); }
    } catch (error) {
      if (error instanceof ModelTurnArchiveMemoryError) throw error;
      /* directory fsync is unavailable on some Windows filesystems */
    }
  }
}

export interface ArchiveModelDispatchInput {
  writeAdmission?: ArchiveWriteAdmissionOptions;
  /** Explicit strict opt-in; default preserves existing arbitrary-Zod compatibility. */
  schemaProjectionPolicy?: ArchiveSchemaProjectionPolicy;
  /** Mandatory preallocated origin ID for a journalled native dispatch. */
  id?: string;
  durableContext?: FlowDurableMutationContext;
  conversationId: string;
  runId?: string;
  nodeId: string;
  nodeName?: string;
  modelId: string;
  modelName: string;
  adapter: string;
  operation: string;
  attempt: number;
  canonicalMessages: FlujoChatMessage[];
  canonicalArchive?: PagedCanonicalArchive;
  genericWire: OpenAI.ChatCompletionMessageParam[];
  sdkRequest: unknown;
  modelInput?: ModelInputSnapshot;
}

/** Immutable, content-addressed pages avoid cloning the entire conversation at
 * every provider dispatch. The ordinary snapshot still contains the complete
 * canonical array, assembled through gzip with bounded backpressure. */
export class PagedCanonicalArchive {
  private readonly updates = new Map<string, FlujoChatMessage>();
  constructor(
    readonly conversationId: string,
    readonly pages: ReadonlyArray<{ sha256: string; count: number }>,
    readonly initialCount: number,
    readonly media: readonly ModelTurnMediaDescriptor[],
    private readonly ids: Set<string>,
  ) {}
  private addedCount = 0;
  get count(): number { return this.initialCount + this.addedCount; }
  capture(): CanonicalDispatchCapture {
    const pages = canonicalPageWitnesses.get(this);
    if (!pages || this.updates.size > MODEL_TURN_ARCHIVE_WRITE_LIMITS.inspectedValues) {
      throw new ModelTurnArchiveMemoryError('MODEL_TURN_ARCHIVE_MEMORY_LIMIT');
    }
    // upsert replaces a private clone; queued dispatches keep their boundary.
    const updates = new Map(this.updates);
    let largestWindow = 0;
    for (const page of pages) {
      const changed = page.ids.some(id => updates.has(id));
      // Inflate retains chunks while assembling a contiguous output Buffer.
      largestWindow = Math.max(largestWindow, page.compressedBytes + 1 + 2 * page.decodedBytes
        + (changed ? page.materializationBytes : 0));
    }
    return { updates, count: this.count, scratchBytes: 2 * largestWindow + ARCHIVE_STREAM_SCRATCH_BYTES };
  }
  upsert(message: FlujoChatMessage): void {
    // Updates are small live transcript deltas, validated by the caller's
    // snapshot reservation before any copy.
    this.updates.set(message.id, structuredClone(message));
    if (!this.ids.has(message.id)) { this.ids.add(message.id); this.addedCount++; }
  }
  async prepareUpdates(ctx: SanitizeContext, capture: CanonicalDispatchCapture): Promise<Map<string, unknown>> {
    const updates = new Map<string, unknown>();
    for (const [id, message] of capture.updates) updates.set(id, await sanitizeValue(message, 'canonicalMessages', ctx));
    return updates;
  }
  async *messages(updates: ReadonlyMap<string, unknown>): AsyncGenerator<string | Uint8Array> {
    const remaining = new Map(updates);
    let first = true;
    const pages = canonicalPageWitnesses.get(this);
    if (!pages) throw new ModelTurnArchiveMemoryError('MODEL_TURN_ARCHIVE_MEMORY_LIMIT');
    for (const page of pages) {
      const bytes = await readCanonicalPage(this.conversationId, page);
      const decoded = await gunzipAsync(bytes, { maxOutputLength: page.decodedBytes });
      if (decoded.length !== page.decodedBytes || decoded[0] !== 91 || decoded[decoded.length - 1] !== 93) {
        throw new Error('Invalid canonical archive page size or framing');
      }
      if (createHash('sha256').update(decoded).digest('hex') !== page.sha256) throw new Error('Canonical archive page digest mismatch');
      if (!page.ids.some(id => remaining.has(id))) {
        if (page.count) {
          if (!first) yield ',';
          // Copies prevent queued chunks retaining whole decoded page buffers.
          for (let offset = 1; offset < decoded.length - 1; offset += ARCHIVE_STREAM_CHUNK_BYTES) {
            yield Buffer.from(decoded.subarray(offset, Math.min(offset + ARCHIVE_STREAM_CHUNK_BYTES, decoded.length - 1)));
          }
          first = false;
        }
        continue;
      }
      const messages = JSON.parse(decoded.toString('utf8')) as FlujoChatMessage[];
      if (!Array.isArray(messages) || messages.length !== page.count) throw new Error('Invalid canonical archive page');
      for (const original of messages) {
        const replacement = remaining.get(original.id);
        if (replacement) remaining.delete(original.id);
        const message = replacement ?? original;
        yield (first ? '' : ',') + JSON.stringify(message);
        first = false;
      }
    }
    for (const message of remaining.values()) {
      yield (first ? '' : ',') + JSON.stringify(message);
      first = false;
    }
  }
}

async function readCanonicalPage(conversationId: string, page: CanonicalPageWitness): Promise<Buffer> {
  const handle = await fs.open(canonicalPagePath(conversationId, page.sha256), constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  let primary: unknown;
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size !== page.compressedBytes) throw new Error('Canonical archive page size changed');
    const bytes = Buffer.alloc(page.compressedBytes + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const result = await handle.read(bytes, offset, Math.min(ARCHIVE_STREAM_CHUNK_BYTES, bytes.length - offset), offset);
      if (!result.bytesRead) break;
      offset += result.bytesRead;
    }
    if (offset !== page.compressedBytes) throw new Error('Canonical archive page changed during inspection');
    return bytes.subarray(0, offset);
  } catch (error) { primary = error; throw error; }
  finally { await closeArchiveWriteHandle(handle, primary); }
}

function canonicalPagePath(conversationId: string, sha256: string): string {
  assertSafeId(conversationId, 'conversation id');
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error('Invalid canonical archive page digest');
  return path.join(path.dirname(snapshotPath(conversationId, 'page')), 'canonical', sha256 + '.json.gz');
}

export async function preparePagedCanonicalArchive(
  conversationId: string, messages: readonly FlujoChatMessage[], durableContext: FlowDurableMutationContext = {},
  // Ordinary dispatches opt in to waiting for archive capacity; protected and
  // native callers omit this and keep fail-fast admission.
  writeAdmission?: ArchiveWriteAdmissionOptions,
): Promise<PagedCanonicalArchive> {
  const pages: Array<{ sha256: string; count: number }> = [];
  const witnesses: CanonicalPageWitness[] = [];
  const media: ModelTurnMediaDescriptor[] = [];
  if (!Array.isArray(messages) || utilTypes.isProxy(messages) || messages.length > MODEL_TURN_ARCHIVE_WRITE_LIMITS.inspectedValues) throw new ModelTurnArchiveMemoryError('MODEL_TURN_ARCHIVE_MEMORY_LIMIT');
  for (let offset = 0; offset < messages.length;) {
    const page: FlujoChatMessage[] = [];
    let estimatedBytes = 0;
    while (offset < messages.length && page.length < 128) {
      const descriptor = Object.getOwnPropertyDescriptor(messages, offset);
      if (!descriptor || !('value' in descriptor) || !descriptor.value || typeof descriptor.value !== 'object') {
        throw new ModelTurnArchiveMemoryError('MODEL_TURN_ARCHIVE_MEMORY_LIMIT');
      }
      const cost = estimateArchiveSnapshotBytes(descriptor.value);
      if (page.length && estimatedBytes + cost > 8 * 1024 * 1024) break;
      page.push(descriptor.value); estimatedBytes += cost; offset++;
    }
    // Pages hold source references, not a retained structuredClone. The writer
    // separately admits sanitization/media buffers; reserving a full clone here
    // wrongly rejected a handful of large images before extracting their bytes.
    await withArchiveWriteMemory(page, () => withWorkspaceMutation(() => commitFlowDurableMutation(durableContext, async () => {
      const ctx: SanitizeContext = { conversationId, media: [], writes: new Map() };
      const sanitized = await sanitizeValue(page, 'canonicalMessages', ctx);
      recheckArchiveWriteMemory(sanitized, true);
      const bytes = Buffer.from(JSON.stringify(sanitized), 'utf8');
      if (bytes.length > CANONICAL_PAGE_MAX_BYTES) throw new ModelTurnArchiveMemoryError('MODEL_TURN_ARCHIVE_MEMORY_LIMIT');
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      for (const [digest, data] of ctx.writes) await writeAtomic(mediaPath(conversationId, digest), data);
      const target = canonicalPagePath(conversationId, sha256);
      // Identical prefixes are reused by later turns. Publication is atomic.
      let compressedBytes: number;
      try {
        const stat = await fs.stat(target);
        if (!stat.isFile() || !Number.isSafeInteger(stat.size) || stat.size < 1 || stat.size > CANONICAL_PAGE_MAX_BYTES) {
          throw new ModelTurnArchiveMemoryError('MODEL_TURN_ARCHIVE_MEMORY_LIMIT');
        }
        // The same JSON digest can have another valid gzip encoding.
        compressedBytes = stat.size;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        const compressed = await gzipAsync(bytes);
        if (compressed.length > CANONICAL_PAGE_MAX_BYTES) throw new ModelTurnArchiveMemoryError('MODEL_TURN_ARCHIVE_MEMORY_LIMIT');
        await writeAtomic(target, compressed);
        compressedBytes = compressed.length;
      }
      pages.push({ sha256, count: page.length });
      witnesses.push(Object.freeze({ sha256, count: page.length, compressedBytes, decodedBytes: bytes.length,
        materializationBytes: estimateArchivePayload(sanitized) * 4,
        ids: Object.freeze((sanitized as FlujoChatMessage[]).map(message => message.id)) }));
      media.push(...ctx.media);
    })), 'legacy-unbounded', writeAdmission);
  }
  const archive = new PagedCanonicalArchive(conversationId, Object.freeze(pages.map(page => Object.freeze(page))), messages.length,
    media, new Set(messages.map(message => message.id)));
  canonicalPageWitnesses.set(archive, Object.freeze(witnesses));
  return archive;
}

export async function archiveModelDispatch(
  input: ArchiveModelDispatchInput, prepare?: () => ArchiveModelDispatchInput,
): Promise<ModelTurnIndexEntry> {
  // A journalled native invocation keeps its immediate refusal; every other
  // dispatch, Persona and extension work included, waits its turn (#757).
  const writeAdmission = input.id ? undefined : input.writeAdmission;
  const canonicalCapture = input.canonicalArchive?.capture();
  const pagedProvenance = (input.modelInput?.provenance.length ?? 0) > 1000;
  const modelInput = input.modelInput ? { inputMode: input.modelInput.inputMode, counts: input.modelInput.counts,
    contextCompaction: input.modelInput.contextCompaction,
    provenance: pagedProvenance ? [] : input.modelInput.provenance } : undefined;
  const payload = { canonicalMessages: input.canonicalMessages, genericWire: input.genericWire,
    ...(input.canonicalArchive ? { canonicalUpdates: [...canonicalCapture!.updates.values()], media: input.canonicalArchive.media } : {}),
    sdkRequest: input.sdkRequest, modelInput };
  return withArchiveWriteMemory(payload, () => withWorkspaceMutation(() => commitFlowDurableMutation(
    input.durableContext ?? {}, () => {
      writeAdmission?.signal?.throwIfAborted();
      recheckArchiveWriteMemory(payload);
      const prepared = prepare ? prepare() : input;
      if (prepared.canonicalArchive !== input.canonicalArchive) throw new ModelTurnArchiveMemoryError('MODEL_TURN_ARCHIVE_MEMORY_LIMIT');
      return archiveModelDispatchWithinMutation(prepared, canonicalCapture);
    },
  )), input.schemaProjectionPolicy ?? 'legacy-unbounded', writeAdmission,
    (canonicalCapture?.scratchBytes ?? 0)
      // Provenance still uses object pages; retain its previous conservative
      // allowance until that independent path also has byte-page witnesses.
      + (pagedProvenance ? 80 * 1024 * 1024 : 0));
}

async function archiveModelDispatchWithinMutation(
  input: ArchiveModelDispatchInput,
  canonicalCapture?: CanonicalDispatchCapture,
): Promise<ModelTurnIndexEntry> {
  const id = input.id ?? randomUUID();
  assertSafeId(id, 'dispatch id');
  if (input.id) {
    try {
      await fs.access(snapshotPath(input.conversationId, id));
      throw new Error('Native dispatch archive already exists; query the original invocation.');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  const ctx: SanitizeContext = {
    conversationId: input.conversationId,
    media: [...(input.canonicalArchive?.media ?? [])],
    writes: new Map(),
  };
  const [canonicalMessages, genericWire, sdkRequest] = await settleArchiveWrites([
    sanitizeValue(input.canonicalMessages, 'canonicalMessages', ctx),
    sanitizeValue(input.genericWire, 'genericWire', ctx),
    sanitizeValue(input.sdkRequest, 'sdkRequest', ctx),
  ]);
  const canonicalUpdates = canonicalCapture ? await input.canonicalArchive!.prepareUpdates(ctx, canonicalCapture) : undefined;

  const entry: ModelTurnIndexEntry = {
    id,
    conversationId: input.conversationId,
    runId: input.runId,
    node: { nodeId: input.nodeId, nodeName: input.nodeName },
    modelId: input.modelId,
    modelName: input.modelName,
    adapter: input.adapter,
    operation: input.operation,
    timestamp: Date.now(),
    outcome: 'running',
    attempt: input.attempt,
    inputMode: input.modelInput?.inputMode,
    canonicalMessageCount: canonicalCapture?.count ?? input.canonicalMessages.length,
    wireMessageCount: input.genericWire.length,
    mediaCount: ctx.media.length,
    archiveVersion: 2,
  };
  const pagedProvenance = (input.modelInput?.provenance.length ?? 0) > 1000;
  const snapshot: ModelTurnSnapshot = {
    version: 2,
    entry,
    canonicalMessages: canonicalMessages as FlujoChatMessage[],
    genericWire: genericWire as OpenAI.ChatCompletionMessageParam[],
    sdkRequest,
    media: ctx.media,
    provenance: pagedProvenance ? undefined : input.modelInput?.provenance,
    counts: input.modelInput?.counts,
    contextCompaction: input.modelInput?.contextCompaction,
  };
  recheckArchiveWriteMemory(snapshot, true);
  // The sanitized snapshot is archive-owned and no longer changes. Only the
  // caller's provenance pages below need a fresh look while they stream.
  const snapshotBytes = pagedProvenance ? estimateArchivePayload(snapshot) : 0;

  await settleArchiveWrites([...ctx.writes.entries()].map(async ([sha256, bytes]) => {
    const target = mediaPath(input.conversationId, sha256);
    try {
      await fs.access(target);
    } catch {
      await writeAtomic(target, bytes, Boolean(input.id));
    }
  }));
  // Resolve the target before the pipeline starts reading canonical pages, so
  // only writeAtomic (which settles the stream on every path) can fail after.
  const target = snapshotPath(input.conversationId, id);
  const compressed = input.canonicalArchive || pagedProvenance
    ? compressedArchive((async function* () {
        const { canonicalMessages: _canonical, ...metadata } = snapshot;
        yield JSON.stringify(metadata).slice(0, -1) + ',"canonicalMessages":[';
        if (input.canonicalArchive) yield* input.canonicalArchive.messages(canonicalUpdates!);
        else yield JSON.stringify(canonicalMessages).slice(1, -1);
        yield ']';
        if (pagedProvenance) {
          yield ',"provenance":[';
          const entries = input.modelInput!.provenance;
          if (!Array.isArray(entries) || utilTypes.isProxy(entries)) throw new ModelTurnArchiveMemoryError('MODEL_TURN_ARCHIVE_MEMORY_LIMIT');
          for (let offset = 0; offset < entries.length; offset += 128) {
            const page = [];
            for (let index = offset; index < Math.min(offset + 128, entries.length); index++) {
              const descriptor = Object.getOwnPropertyDescriptor(entries, index);
              if (!descriptor || !('value' in descriptor)) throw new ModelTurnArchiveMemoryError('MODEL_TURN_ARCHIVE_MEMORY_LIMIT');
              page.push(descriptor.value);
            }
            recheckArchiveWriteMemory(page, true, snapshotBytes);
            yield (offset ? ',' : '') + JSON.stringify(page).slice(1, -1);
          }
          yield ']';
        }
        yield '}';
      })())
    : await gzipAsync(Buffer.from(JSON.stringify(snapshot), 'utf8'));
  await writeAtomic(target, compressed, Boolean(input.id));
  return entry;
}

export function updateModelDispatchOutcome(
  conversationId: string,
  dispatchId: string,
  outcome: Exclude<ModelDispatchOutcome, 'running'>,
  durableContext: FlowDurableMutationContext = {},
): Promise<void> {
  return withWorkspaceMutation(() => commitFlowDurableMutation(
    durableContext, () => updateModelDispatchOutcomeWithinMutation(conversationId, dispatchId, outcome),
  ));
}

async function updateModelDispatchOutcomeWithinMutation(
  conversationId: string,
  dispatchId: string,
  outcome: Exclude<ModelDispatchOutcome, 'running'>,
): Promise<void> {
  // A v2 outcome never reads, inflates, clones or rewrites the transcript/media.
  // Separate filenames let old v1 archives retain their original semantics.
  let version2 = true;
  try {
    await fs.access(snapshotPath(conversationId, dispatchId));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    version2 = false;
  }
  if (version2) {
    const record = parseModelTurnOutcomeRecord({
      version: 1, archiveVersion: 2, conversationId, dispatchId, outcome,
    }, conversationId, dispatchId);
    const bytes = Buffer.from(JSON.stringify(record), 'utf8');
    if (bytes.length > MODEL_TURN_OUTCOME_MAX_BYTES) throw new Error('Model-turn outcome exceeds byte limit');
    await writeAtomic(outcomePath(conversationId, dispatchId), bytes);
    return;
  }
  // Legacy compatibility retains its JSON shape and complete historical bytes.
  // Stream validation and the outcome edit instead of allocating a transcript
  // buffer, UTF-16 source, parsed object, and serialization for every update.
  const file = snapshotPath(conversationId, dispatchId, 1);
  await withModelTurnArchiveRead(() => rewriteLegacyModelTurnOutcome(file, outcome));
}

export function readModelTurnSnapshotResponse(
  conversationId: string, dispatchId: string, signal?: AbortSignal, framed = false,
): Promise<ReadableStream<Uint8Array> | undefined> {
  return withModelTurnArchiveResponse(async () => {
    if (!SAFE_ID.test(dispatchId)) return undefined;
    let source;
    let version: 1 | 2 = 2;
    try { source = await fs.open(snapshotPath(conversationId, dispatchId), constants.O_RDONLY | constants.O_NONBLOCK); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      version = 1;
      try { source = await fs.open(snapshotPath(conversationId, dispatchId, 1), constants.O_RDONLY | constants.O_NONBLOCK); }
      catch (legacyError) {
        if ((legacyError as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw legacyError;
      }
    }
    let outcome;
    try { outcome = version === 2 ? await readOutcome(conversationId, dispatchId, signal) : undefined; }
    catch (error) { await closeModelTurnResponseDescriptor(source, error); throw error; }
    return prepareModelTurnSnapshotResponse(source, { version, conversationId, dispatchId }, outcome?.outcome, signal, framed);
  }, signal);
}

export async function readModelTurnSnapshot(
  conversationId: string,
  dispatchId: string,
  signal?: AbortSignal,
): Promise<ModelTurnSnapshot | undefined> {
  return withModelTurnArchiveRead(() => readModelTurnSnapshotWithinAdmission(conversationId, dispatchId, signal), signal);
}

async function readModelTurnSnapshotWithinAdmission(
  conversationId: string,
  dispatchId: string,
  signal?: AbortSignal,
): Promise<ModelTurnSnapshot | undefined> {
  if (!SAFE_ID.test(dispatchId)) return undefined;
  let snapshot: ModelTurnSnapshot;
  try {
    snapshot = await readBoundedModelTurnJson<ModelTurnSnapshot>(snapshotPath(conversationId, dispatchId), undefined, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    try {
      return await readBoundedModelTurnJson<ModelTurnSnapshot>(snapshotPath(conversationId, dispatchId, 1), undefined, signal);
    } catch (legacyError) {
      if ((legacyError as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw legacyError;
    }
  }
  if (snapshot.version !== 2 || snapshot.entry.archiveVersion !== 2
    || snapshot.entry.id !== dispatchId || snapshot.entry.conversationId !== conversationId
    || snapshot.entry.outcome !== 'running') throw new Error('Invalid v2 model-turn snapshot');
  const record = await readOutcome(conversationId, dispatchId, signal);
  if (record) snapshot.entry.outcome = record.outcome;
  return snapshot;
}

/** Bounded private read for native original/terminal reconciliation. */
export async function readNativeModelTurnSnapshot(
  conversationId: string, dispatchId: string, workspace: string,
  signal?: AbortSignal,
): Promise<ModelTurnSnapshot> {
  return withModelTurnArchiveRead(async () => {
    signal?.throwIfAborted();
    for (const directory of [archiveRoot(workspace), conversationDir(conversationId, workspace)]) {
      const stat = await fs.lstat(directory);
      if (!stat.isDirectory() || stat.isSymbolicLink()) {
        throw new Error('Native model-turn archive directory is unsafe.');
      }
    }
    let bytes: Buffer;
    let version: 1 | 2 = 2;
    try {
      bytes = await readNativeArchiveFile(snapshotPath(conversationId, dispatchId, 2, workspace),
        8 * 1024 * 1024, signal);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      version = 1;
      bytes = await readNativeArchiveFile(snapshotPath(conversationId, dispatchId, 1, workspace),
        8 * 1024 * 1024, signal);
    }
    const snapshot = JSON.parse((await gunzipAsync(bytes,
      { maxOutputLength: 32 * 1024 * 1024 })).toString('utf8')) as ModelTurnSnapshot;
    signal?.throwIfAborted();
    if (snapshot.version !== version || snapshot.entry?.archiveVersion !== version
      || snapshot.entry.id !== dispatchId || snapshot.entry.conversationId !== conversationId
      || !['running', 'completed', 'error', 'cancelled'].includes(snapshot.entry.outcome)
      || (version === 2 && snapshot.entry.outcome !== 'running')) {
      throw new Error('Invalid native model-turn snapshot');
    }
    if (version === 2) {
      let outcome: Buffer | undefined;
      try {
        outcome = await readNativeArchiveFile(outcomePath(conversationId, dispatchId, workspace),
          MODEL_TURN_OUTCOME_MAX_BYTES, signal);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      if (outcome) snapshot.entry.outcome = parseModelTurnOutcomeRecord(
        JSON.parse(outcome.toString('utf8')), conversationId, dispatchId).outcome;
    }
    return snapshot;
  }, signal);
}

/** The private snapshot and V2 outcome share admission and the same strict
 * descriptor/path identity checks. No public inspection reader is substituted. */
async function readNativeArchiveFile(file: string, maxBytes: number, signal?: AbortSignal): Promise<Buffer> {
  signal?.throwIfAborted();
  // Open first with no-follow and validate the authoritative descriptor before
  // reading any body bytes. A pathname check is not permission to open later.
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  try {
    const stat = await handle.stat({ bigint: true });
    const current = await fs.lstat(file, { bigint: true });
    if (!stat.isFile() || stat.nlink !== BigInt(1) || stat.size < BigInt(1) || stat.size > BigInt(maxBytes)
      || !current.isFile() || current.isSymbolicLink() || current.nlink !== BigInt(1)
      || current.dev !== stat.dev || current.ino !== stat.ino || current.size !== stat.size) {
      throw new Error('Native model-turn archive changed.');
    }
    const bytes = Buffer.alloc(Number(stat.size) + 1);
    let read = 0;
    while (read < bytes.length) {
      signal?.throwIfAborted();
      const result = await handle.read(bytes, read, bytes.length - read, read);
      if (!result.bytesRead) break;
      read += result.bytesRead;
    }
    if (BigInt(read) !== stat.size) throw new Error('Native model-turn archive changed.');
    const after = await handle.stat({ bigint: true });
    const finalPath = await fs.lstat(file, { bigint: true });
    if (!after.isFile() || after.nlink !== BigInt(1) || after.size !== stat.size
      || after.mtimeNs !== stat.mtimeNs || after.ctimeNs !== stat.ctimeNs
      || !finalPath.isFile() || finalPath.isSymbolicLink() || finalPath.nlink !== BigInt(1)
      || finalPath.dev !== stat.dev || finalPath.ino !== stat.ino
      || finalPath.size !== stat.size || finalPath.mtimeNs !== stat.mtimeNs
      || finalPath.ctimeNs !== stat.ctimeNs) throw new Error('Native model-turn archive changed.');
    signal?.throwIfAborted();
    return bytes.subarray(0, read);
  } finally { await handle.close(); }
}

export async function readModelTurnMedia(
  conversationId: string,
  dispatchId: string,
  mediaId: string,
  signal?: AbortSignal,
): Promise<{ descriptor: ModelTurnMediaDescriptor; bytes: Buffer } | undefined> {
  return withModelTurnArchiveRead(() => readModelTurnMediaWithinAdmission(conversationId, dispatchId, mediaId, signal), signal);
}

async function readModelTurnMediaWithinAdmission(
  conversationId: string,
  dispatchId: string,
  mediaId: string,
  signal?: AbortSignal,
): Promise<{ descriptor: ModelTurnMediaDescriptor; bytes: Buffer } | undefined> {
  // Snapshot + media share one slot; nested admission could reject the last
  // admitted media operation or count one pipeline twice.
  const snapshot = await readModelTurnSnapshotWithinAdmission(conversationId, dispatchId, signal);
  const descriptor = snapshot?.media.find(item => item.id === mediaId);
  if (!descriptor) return undefined;
  try {
    return {
      descriptor,
      bytes: await readBoundedModelTurnFile(mediaPath(conversationId, descriptor.sha256), MODEL_TURN_ARCHIVE_READ_LIMITS.mediaBytes, signal),
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

export function deleteModelTurnArchive(conversationId: string): Promise<void> {
  return withWorkspaceMutation(() => deleteModelTurnArchiveWithinMutation(conversationId));
}

async function deleteModelTurnArchiveWithinMutation(conversationId: string): Promise<void> {
  const target = conversationDir(conversationId);
  const resolvedRoot = path.resolve(archiveRoot());
  const resolvedTarget = path.resolve(target);
  if (path.dirname(resolvedTarget) !== resolvedRoot) throw new Error('Unsafe model-turn archive deletion target');
  await fs.rm(resolvedTarget, { recursive: true, force: true });
}
