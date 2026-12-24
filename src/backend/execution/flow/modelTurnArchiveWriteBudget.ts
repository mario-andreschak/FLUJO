import { AsyncLocalStorage } from 'node:async_hooks';
import { constants, promises as fs } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { types } from 'node:util';
import { z } from 'zod';
import { shareOfMemory, waitingLine, type RoomShare } from '@/utils/waitingLine';
import { getOwnedArchiveSchema, isOwnedArchiveDescriptor, type ArchiveSchemaProjectionPolicy } from '@/backend/services/model/adapters/ownedArchiveSchema';

export function archiveOmission(key: string): string | undefined {
  if (/(api[_-]?key|authorization|cookie|(?:^|[_-])(?:access[_-]?|refresh[_-]?|oauth[_-]?)?token$|secret|password|signature)/i.test(key)) return '[redacted]';
  if (key === 'env') return '[environment omitted]';
  if (key === 'abortController') return '[AbortController]';
  if (key === 'signal' || key === 'abortSignal') return '[AbortSignal]';
}

// Use only the installed library's public constructor prototypes. In Zod 4.6
// toJSONSchema moved to a prototype accessor; reading it would evaluate a hook.
const archiveSchemaPrototypes = new Set<object>(Object.entries(z)
  .filter(([name, constructor]) => name.startsWith('Zod') && typeof constructor === 'function')
  .map(([, constructor]) => Object.getOwnPropertyDescriptor(constructor, 'prototype')?.value)
  .filter((prototype): prototype is object => !!prototype && typeof prototype === 'object'));

export function isArchiveSchema(value: object): value is z.ZodType {
  if (types.isProxy(value)) return false;
  // Zod's Symbol.hasInstance reads _zod.traits and can invoke a user getter.
  // Recognize its trusted prototype and opaque own descriptors without
  // following that graph or reading any inherited property.
  const marker = Object.getOwnPropertyDescriptor(value, '_zod');
  const kind = Object.getOwnPropertyDescriptor(value, 'type');
  return !!marker && !marker.enumerable && 'value' in marker
    && typeof kind?.value === 'string' && archiveSchemaPrototypes.has(Object.getPrototypeOf(value));
}

/** Intrinsic Object prototypes can come from another VM/structuredClone realm. */
export function isArchivePlainObject(value: object): boolean {
  if (types.isProxy(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  if (prototype === null) return true;
  if (types.isProxy(prototype) || Object.getPrototypeOf(prototype) !== null) return false;
  const constructor = Object.getOwnPropertyDescriptor(prototype, 'constructor');
  if (!constructor || !('value' in constructor) || typeof constructor.value !== 'function'
      || types.isProxy(constructor.value)) return false;
  const constructorPrototype = Object.getOwnPropertyDescriptor(constructor.value, 'prototype');
  return constructorPrototype?.value === prototype
    && Function.prototype.toString.call(constructor.value) === Function.prototype.toString.call(Object);
}

/** Nesting beyond this would overflow the stack of the recursive walk; content of any size and count is archived. */
const MAX_DEPTH = 64;
/** A schema nobody measured beforehand counts as this much while it is written. */
export const UNMEASURED_SCHEMA_BYTES = 256 * 1024 * 1024;

const line = waitingLine('model turn archive: writing', {
  room: () => shareOfMemory(1 / 4, 512 * 1024 * 1024),
});

export class ModelTurnArchiveMemoryError extends Error {
  readonly status = 413;
  constructor(readonly code: 'MODEL_TURN_ARCHIVE_MEMORY_LIMIT' | 'MODEL_TURN_ARCHIVE_WRITE_CLEANUP', cause?: unknown,
    readonly diagnostic?: { reason: string }) {
    super(code === 'MODEL_TURN_ARCHIVE_WRITE_CLEANUP'
      ? 'FLUJO could not close an archive file safely. Saved conversation history was not discarded.'
      : `FLUJO could not archive this model turn${diagnostic ? ` (${diagnostic.reason})` : ''}. Saved conversation history was not discarded.`, { cause });
    this.name = 'ModelTurnArchiveMemoryError';
  }
}

const runtime = globalThis as typeof globalThis & { __flujoArchiveWriteScope?: AsyncLocalStorage<WriteScope> };
const scopes = runtime.__flujoArchiveWriteScope ??= new AsyncLocalStorage<WriteScope>();

function refuse(reason?: string): never {
  throw new ModelTurnArchiveMemoryError('MODEL_TURN_ARCHIVE_MEMORY_LIMIT', undefined, reason ? { reason } : undefined);
}

// Printable ASCII that JSON writes unescaped: one native scan instead of a
// JavaScript step per character, which made 80,000-message archives CPU-bound.
const PLAIN_JSON_ASCII = /^[\x20\x21\x23-\x5b\x5d-\x7e]*$/;

/** Escaped JSON, UTF-8 output and compression bytes reserved for one string. */
function serializedStringBytes(item: string): number {
  if (PLAIN_JSON_ASCII.test(item)) return item.length * 3;
  let bytes = 0;
  for (let index = 0; index < item.length; index++) {
    const code = item.charCodeAt(index);
    if (code === 34 || code === 92) bytes += 6;
    else if (code < 32) bytes += (code === 8 || code === 9 || code === 10 || code === 12 || code === 13) ? 6 : 18;
    else if (code < 128) bytes += 3;
    else if (code < 2048) bytes += 4;
    else if (code >= 0xd800 && code <= 0xdbff && item.charCodeAt(index + 1) >= 0xdc00 && item.charCodeAt(index + 1) <= 0xdfff) {
      bytes += 8; index++;
    } else if (code >= 0xd800 && code <= 0xdfff) bytes += 18;
    else bytes += 5;
  }
  return bytes;
}

/** Descriptor walk: no stringify, getters, JSON hooks, or full clones. */
export function estimateArchivePayload(value: unknown, archiveProjection = false, unowned?: (schema: object) => void,
  allocation: 'serialized' | 'clone' = 'serialized'): number {
  let bytes = 0;
  const seen = new WeakSet<object>();
  const seenMediaData = archiveProjection && allocation === 'serialized' ? new Set<string>() : undefined;
  const add = (count: number) => { bytes += count; };
  const visit = (item: unknown, depth: number, schemaData = false): void => {
    if (depth > MAX_DEPTH) refuse('archive nesting limit');
    if (typeof item === 'string') {
      const mediaHeader = archiveProjection && allocation === 'serialized'
        ? /^data:[^;,]{1,128};base64,/.exec(item.slice(0, 160)) : null;
      let mediaData = Boolean(mediaHeader);
      if (mediaHeader) for (let i = mediaHeader[0].length; i < item.length; i++) {
        const code = item.charCodeAt(i);
        if (!(code >= 65 && code <= 90 || code >= 97 && code <= 122 || code >= 48 && code <= 57
          || code === 43 || code === 47 || code === 61 || code === 13 || code === 10)) { mediaData = false; break; }
      }
      if (mediaData) {
        // The archive writes binary media once by digest and small descriptors
        // in JSON. When genericWire and sdkRequest (or repeated image parts)
        // carry the exact same data URL, only one binary blob is retained in
        // ctx.writes; repeated occurrences only add a small descriptor (#1812).
        if (seenMediaData?.has(item)) {
          add(4096);
          return;
        }
        seenMediaData?.add(item);
        add(Math.ceil(item.length * 3 / 4) + 4096);
        return;
      }
      add(item.length * 2 + 40); // Source UTF16 and both serialized quote pairs.
      // structuredClone copies UTF-16; it does not also allocate escaped JSON,
      // UTF-8 output and compression buffers. Those belong to the write scope.
      if (allocation === 'clone') return;
      add(serializedStringBytes(item));
      return;
    }
    if (!item || typeof item !== 'object') { add(32); return; }
    if (types.isProxy(item)) refuse('unsupported proxy in archive');
    if (seen.has(item)) { add(32); return; }
    seen.add(item);
    add(128);
    schemaData ||= isOwnedArchiveDescriptor(item);
    if (archiveProjection && isArchiveSchema(item)) {
      const descriptor = getOwnedArchiveSchema(item);
      if (descriptor) visit(descriptor, depth + 1, true);
      else unowned?.(item);
      seen.delete(item); return;
    }
    if (ArrayBuffer.isView(item)) { add(item.buffer.byteLength); seen.delete(item); return; }
    if (item instanceof ArrayBuffer) { add(item.byteLength); seen.delete(item); return; }
    // Map/Set and arbitrary private graphs are not an admitted archive format.
    if (!Array.isArray(item) && !isArchivePlainObject(item)) {
      if (!archiveProjection) refuse('unsupported object in canonical archive');
      seen.delete(item); return; // Sanitizer omits private graphs without traversal.
    }
    if (Array.isArray(item)) add(item.length * 8); // Holes still allocate clone slots.
    for (const key in item) {
      const descriptor = Object.getOwnPropertyDescriptor(item, key);
      if (!descriptor) continue;
      const omitted = archiveProjection && !schemaData ? archiveOmission(key) : undefined;
      if (omitted !== undefined) { add(key.length * 2 + 128); continue; }
      if (!('value' in descriptor)) refuse('unsupported accessor in archive');
      add(key.length * 2 + 32);
      visit(descriptor.value, depth + 1, schemaData);
    }
    seen.delete(item); // Count each serialization occurrence, not just identity.
  };
  visit(value, 0);
  return bytes;
}

/** The copy of the chat a running turn keeps; writes wait for the room it uses. */
export function reserveArchiveSnapshot(payload: unknown): RoomShare {
  return line.takeRoom(estimateArchiveSnapshotBytes(payload));
}

/** Covers the retained canonical clone and its per-dispatch copy. */
export function estimateArchiveSnapshotBytes(payload: unknown): number {
  return estimateArchivePayload(payload, false, undefined, 'clone') * 2;
}

interface WriteScope {
  room: RoomShare;
  estimate: number;
  scratchBytes: number;
  schemaProjectionPolicy: ArchiveSchemaProjectionPolicy;
}

/** Callback evaluation/cloning must occur inside this boundary. */
export async function withArchiveWriteMemory<T>(payload: unknown, task: () => Promise<T>,
  schemaProjectionPolicy: ArchiveSchemaProjectionPolicy = 'legacy-unbounded', signal?: AbortSignal,
  scratchBytes = 0): Promise<T> {
  const estimate = estimateWrite(payload, true, schemaProjectionPolicy, 0, scratchBytes);
  return line.run(room => scopes.run({ room, estimate, scratchBytes, schemaProjectionPolicy }, async () => {
    // Payload references may change while waiting. Measure again before any clone/factory.
    recheckArchiveWriteMemory(payload);
    return task();
  }), { signal, size: estimate });
}

/** Covers copied object/string views, serialization, UTF8 and compression work. */
function estimateWrite(payload: unknown, archiveProjection: boolean, policy: ArchiveSchemaProjectionPolicy,
  measuredBytes: number, scratchBytes: number): number {
  let unmeasured = false;
  const bytes = (estimateArchivePayload(payload, archiveProjection, () => {
    if (policy === 'owned-only') refuse();
    unmeasured = true;
  }) + measuredBytes) * 4 + scratchBytes;
  return unmeasured ? Math.max(bytes, UNMEASURED_SCHEMA_BYTES) : bytes;
}

/**
 * Recheck references after an ownership await, before clones or serialization.
 * `measuredBytes` is an estimate of archive-owned data written alongside
 * `payload`; it was measured once and is not walked again for every page.
 */
export function recheckArchiveWriteMemory(payload: unknown, serializedData = false, measuredBytes = 0): void {
  const scope = scopes.getStore();
  if (!scope) refuse();
  const required = estimateWrite(payload, !serializedData, scope.schemaProjectionPolicy, measuredBytes, scope.scratchBytes);
  if (required > scope.estimate) {
    scope.room.grow(required - scope.estimate);
    scope.estimate = required;
  }
}

/** FileHandle may cache a rejected close, so it is not repeated; the caller keeps the uncertain temp file. */
export async function closeArchiveWriteHandle(handle: FileHandle, primary?: unknown): Promise<void> {
  try { await handle.close(); }
  catch (error) {
    throw new ModelTurnArchiveMemoryError('MODEL_TURN_ARCHIVE_WRITE_CLEANUP',
      primary === undefined ? error : new AggregateError([primary, error], 'Archive operation and close failed'));
  }
}

export async function readArchiveLocalMedia(file: string): Promise<Buffer> {
  const scope = scopes.getStore();
  if (!scope) refuse();
  let handle: FileHandle | undefined;
  let primary: unknown;
  try {
    handle = await fs.open(file, constants.O_RDONLY | constants.O_NONBLOCK);
    const stat = await handle.stat();
    if (!stat.isFile() || !Number.isSafeInteger(stat.size)) refuse();
    scope.room.grow((stat.size + 1) * 2);
    const bytes = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const read = await handle.read(bytes, offset, Math.min(64 * 1024, bytes.length - offset), offset);
      if (!read.bytesRead) break;
      offset += read.bytesRead;
    }
    if (offset !== stat.size) refuse();
    return bytes.subarray(0, offset);
  } catch (error) { primary = error; throw error; }
  finally { if (handle) await closeArchiveWriteHandle(handle, primary); }
}

/** Await every sibling before surfacing failure and releasing shared memory. */
export async function settleArchiveWrites<T>(tasks: Array<Promise<T>>): Promise<T[]> {
  const settled = await Promise.allSettled(tasks);
  const failures = settled.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) {
    const memoryFailure = failures.find(error => error instanceof ModelTurnArchiveMemoryError);
    if (memoryFailure) throw new ModelTurnArchiveMemoryError(memoryFailure.code, new AggregateError(failures), memoryFailure.diagnostic);
    throw new AggregateError(failures, 'Archive sibling writes failed');
  }
  return settled.map(result => (result as PromiseFulfilledResult<T>).value);
}

export function getArchiveWritePressure() {
  const { working, waiting, used } = line.state;
  return { writers: working, waiting, bytes: used };
}
export function getArchiveSchemaProjectionPolicy(): ArchiveSchemaProjectionPolicy {
  return scopes.getStore()?.schemaProjectionPolicy ?? refuse();
}
