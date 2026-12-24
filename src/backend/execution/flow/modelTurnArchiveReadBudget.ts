import { constants, promises as fs } from 'fs';
import { AsyncLocalStorage } from 'async_hooks';
import { getHeapStatistics } from 'v8';
import { createGunzip } from 'zlib';
import { shareOfMemory, waitingLine, type RoomShare } from '@/utils/waitingLine';

const READ_CHUNK_BYTES = 64 * 1024;

const MIB = 1024 * 1024;
const jsonBytes = shareOfMemory(1 / 4, 128 * MIB);

/** What one inspection may hold in memory; it grows with the memory of the process. */
export const MODEL_TURN_ARCHIVE_READ_LIMITS = Object.freeze({
  compressedSnapshotBytes: jsonBytes / 4,
  decodedSnapshotBytes: jsonBytes / 2,
  jsonAllocationBytes: jsonBytes,
  jsonHeapHeadroomBytes: 64 * MIB,
});

const line = waitingLine('model turn archive: reading', {
  room: () => jsonBytes,
});

export class ModelTurnArchiveReadError extends Error {
  readonly code = 'MODEL_TURN_ARCHIVE_READ_LIMIT';
  readonly status = 413;

  constructor(message: string) {
    super(message);
    this.name = 'ModelTurnArchiveReadError';
  }
}

/** What a read has asked for; its share of the room may have been set aside before it asked. */
interface ReadRoom { share: RoomShare; needed: number }
const runtime = globalThis as typeof globalThis & {
  __flujoModelTurnArchiveRoom?: AsyncLocalStorage<ReadRoom>;
};
const roomOfThisRead = runtime.__flujoModelTurnArchiveRoom ??= new AsyncLocalStorage<ReadRoom>();

function allocationLimit() {
  return new ModelTurnArchiveReadError(
    'Model-turn JSON exceeds available inspection allocation. The persisted archive is unchanged.');
}

function reserveJsonAllocation(room: ReadRoom, bytes: number) {
  const { heap_size_limit: heapLimit, used_heap_size: heapUsed } = getHeapStatistics();
  room.needed += bytes;
  if (room.needed > MODEL_TURN_ARCHIVE_READ_LIMITS.jsonAllocationBytes
    || room.needed > heapLimit - heapUsed - MODEL_TURN_ARCHIVE_READ_LIMITS.jsonHeapHeadroomBytes) {
    throw allocationLimit();
  }
  if (room.needed > room.share.size) room.share.grow(room.needed - room.share.size);
}

/** Waits for its turn; only the caller's signal ends the wait. A read that streams holds no history in memory. */
export function withModelTurnArchiveRead<T>(task: () => Promise<T>, signal?: AbortSignal,
  holds: 'whole history' | 'stream' = 'stream'): Promise<T> {
  return line.run(async share => {
    const result = await roomOfThisRead.run({ share, needed: 0 }, task);
    signal?.throwIfAborted();
    return result;
  }, { signal, size: holds === 'whole history' ? jsonBytes / 2 : 0 });
}

/** Counters only; never conversation ids, paths or payloads. */
export function getModelTurnArchiveReadDiagnostics() {
  const { working, waiting, used } = line.state;
  return { activeReads: working, waitingReads: waiting, reservedJsonAllocationBytes: used };
}

/** One descriptor and one allocation, including a growth sentinel. */
export async function readBoundedModelTurnFile(file: string, maxBytes = Number.MAX_SAFE_INTEGER, signal?: AbortSignal): Promise<Buffer> {
  signal?.throwIfAborted();
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    signal?.throwIfAborted();
    const stat = await handle.stat();
    signal?.throwIfAborted();
    if (!stat.isFile()) throw new Error('Model-turn archive is not a regular file.');
    if (!Number.isSafeInteger(stat.size) || stat.size < 0 || stat.size > maxBytes) {
      throw new ModelTurnArchiveReadError(
        `Model-turn archive file exceeds the ${maxBytes}-byte inspection limit. The persisted archive is unchanged.`,
      );
    }
    const bytes = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      signal?.throwIfAborted();
      const result = await handle.read(bytes, offset, Math.min(READ_CHUNK_BYTES, bytes.length - offset), offset);
      signal?.throwIfAborted();
      if (!result.bytesRead) break;
      offset += result.bytesRead;
    }
    if (offset !== stat.size) throw new Error('Model-turn archive changed during inspection. Retry the read.');
    return bytes.subarray(0, offset);
  } finally {
    await handle.close();
  }
}

export async function readBoundedModelTurnJson<T>(
  file: string,
  limits = {
    compressedBytes: MODEL_TURN_ARCHIVE_READ_LIMITS.compressedSnapshotBytes,
    decodedBytes: MODEL_TURN_ARCHIVE_READ_LIMITS.decodedSnapshotBytes,
  },
  signal?: AbortSignal,
): Promise<T> {
  if (!Number.isSafeInteger(limits.decodedBytes) || limits.decodedBytes < 1
    || limits.decodedBytes > MODEL_TURN_ARCHIVE_READ_LIMITS.decodedSnapshotBytes
    || limits.compressedBytes > MODEL_TURN_ARCHIVE_READ_LIMITS.compressedSnapshotBytes) {
    throw new RangeError('Invalid model-turn snapshot inspection limits.');
  }
  const compressed = await readBoundedModelTurnFile(file, limits.compressedBytes, signal);
  return parseBoundedModelTurnJson<T>(compressed, limits, signal);
}

/** Also usable after a private reader has verified its own descriptor/path identity. */
export async function parseBoundedModelTurnJson<T>(
  compressed: Buffer,
  limits = {
    compressedBytes: MODEL_TURN_ARCHIVE_READ_LIMITS.compressedSnapshotBytes,
    decodedBytes: MODEL_TURN_ARCHIVE_READ_LIMITS.decodedSnapshotBytes,
  },
  signal?: AbortSignal,
): Promise<T> {
  if (!Number.isSafeInteger(limits.decodedBytes) || limits.decodedBytes < 1
    || limits.decodedBytes > MODEL_TURN_ARCHIVE_READ_LIMITS.decodedSnapshotBytes
    || !Number.isSafeInteger(limits.compressedBytes) || limits.compressedBytes < 0
    || limits.compressedBytes > MODEL_TURN_ARCHIVE_READ_LIMITS.compressedSnapshotBytes) {
    throw new RangeError('Invalid model-turn snapshot inspection limits.');
  }
  if (compressed.length > limits.compressedBytes) throw allocationLimit();
  const inherited = roomOfThisRead.getStore();
  const room = inherited ?? { share: line.takeRoom(0), needed: 0 };
  // Without assuming GC, parsing retains the gunzip chunks, their
  // concatenation, the decoded source string and parsed value strings. Pure
  // ASCII decodes to one-byte strings (one byte per decoded byte each); any
  // non-ASCII byte may make the source and values two-byte, so that case is
  // topped up before decoding. No caller re-serializes inside this admission:
  // legacy outcome rewrites stream separately. Structural tokens receive
  // additional charges; encoded bytes alone cannot bound dense JSON objects.
  let inString = false, escaped = false, inScalar = false, nonAscii = false;
  let total = 0;
  const chunks: Buffer[] = [];
  const decoder = createGunzip({ chunkSize: READ_CHUNK_BYTES });
  try {
    reserveJsonAllocation(room, compressed.length * 2);
    signal?.throwIfAborted();
    decoder.end(compressed);
    for await (const chunk of decoder) {
      signal?.throwIfAborted();
      const bytes = chunk as Buffer;
      total += bytes.length;
      if (total > limits.decodedBytes) throw new ModelTurnArchiveReadError(
        `Model-turn snapshot exceeds the ${limits.decodedBytes}-byte decoded inspection limit. The persisted archive is unchanged.`,
      );
      let allocation = bytes.length * 4;
      for (const byte of bytes) {
        if (byte > 127) nonAscii = true;
        if (inString) {
          if (escaped) escaped = false;
          else if (byte === 92) escaped = true;
          else if (byte === 34) inString = false;
          continue;
        }
        if (byte === 34) { inString = true; inScalar = false; allocation += 64; }
        else if (byte === 123 || byte === 91 || byte === 58 || byte === 44) {
          allocation += 128; inScalar = false;
        } else if (byte === 125 || byte === 93 || byte === 32 || byte === 10 || byte === 13 || byte === 9) {
          inScalar = false;
        } else if (!inScalar) { allocation += 64; inScalar = true; }
      }
      reserveJsonAllocation(room, allocation);
      chunks.push(bytes);
    }
    signal?.throwIfAborted();
    if (nonAscii) reserveJsonAllocation(room, total * 2);
    return JSON.parse(Buffer.concat(chunks, total).toString('utf8')) as T;
  } catch (error) {
    signal?.throwIfAborted();
    throw error;
  } finally {
    const closed = decoder.closed ? Promise.resolve() : new Promise<void>(resolve => decoder.once('close', resolve));
    decoder.destroy();
    await closed;
    if (!inherited) room.share.release();
  }
}
