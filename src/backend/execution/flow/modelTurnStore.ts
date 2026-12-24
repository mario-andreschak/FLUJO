import { constants, promises as fs } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import { fileErrorCode, retryTransientFileOperation } from '@/utils/transientFileRetry';
import {
  encodeFrame,
  findFrame,
  FRAME_MARK_LENGTH,
  frameAt,
  isFrameStart,
  nameOfPiece,
  pieceNames,
  readPieces,
  type FinalOutcome,
  type Frame,
  type FrameContent,
  type FrameHead,
  type SavedTurn,
} from './modelTurnFrames';

const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

/** Requests are added to the log. The packed file, which the log goes on from, is only ever replaced as a whole. */
export const TURN_FILES = Object.freeze({ packed: 'turns.pack', log: 'turns.log' });

const FRAME_CHARACTERS = 1024 * 1024;
const READ_BYTES = 1024 * 1024;
const HEAD_BYTES = 64 * 1024;
const OPEN_FRAMES = 8;
const FORGET_AFTER_MS = 10 * 60_000;

interface StoredFrame { file: string; at: number; head: FrameHead }
interface KnownFile { identity: string; size: number; read: number }

/** What the files of one chat hold and where. */
class KnownTurns {
  readonly files = new Map<string, KnownFile>();
  readonly pieces = new Map<string, StoredFrame>();
  readonly turns = new Map<string, SavedTurn>();
  readonly outcomes = new Map<string, FinalOutcome>();

  add({ file, at, head }: StoredFrame): void {
    if (head.pieces) {
      const frame = { file, at, head };
      for (const name of pieceNames(head.pieces)) this.pieces.set(name, frame);
    }
    if (head.turn) this.turns.set(head.turn.entry.id, head.turn);
    if (head.outcome) this.outcomes.set(head.outcome.id, head.outcome.outcome);
  }
}

const host = globalThis as typeof globalThis & {
  /** Kept while a chat is at work; the files can always tell it again. */
  __flujoModelTurnsV1?: Map<string, { known: KnownTurns; forget: ReturnType<typeof setTimeout> }>;
};
const remembered = host.__flujoModelTurnsV1 ??= new Map();

function remember(directory: string, known: KnownTurns): void {
  clearTimeout(remembered.get(directory)?.forget);
  const forget = setTimeout(() => remembered.delete(directory), FORGET_AFTER_MS);
  forget.unref();
  remembered.set(directory, { known, forget });
}

export function forgetTurns(directory: string): void {
  clearTimeout(remembered.get(directory)?.forget);
  remembered.delete(directory);
}

/** A file of an archive, never a link and never something that would let the reader wait. */
export async function openArchiveFile(file: string, flags = constants.O_RDONLY): Promise<FileHandle | undefined> {
  let handle: FileHandle;
  try {
    handle = await retryTransientFileOperation(
      () => fs.open(file, flags | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)), { label: 'model-turns-open' });
  } catch (error) {
    if (fileErrorCode(error) === 'ENOENT') return undefined;
    throw error;
  }
  if ((await handle.stat()).isFile()) return handle;
  await handle.close();
  throw new Error('The archive of the requests is not a file.');
}

async function readAt(handle: FileHandle, at: number, length: number): Promise<Buffer> {
  const bytes = Buffer.alloc(length);
  let filled = 0;
  while (filled < length) {
    const { bytesRead } = await handle.read(bytes, filled, length - filled, at + filled);
    if (!bytesRead) break;
    filled += bytesRead;
  }
  return bytes.subarray(0, filled);
}

async function readBody(handle: FileHandle, at: number, head: FrameHead): Promise<Map<string, string>> {
  return readPieces(head, (await gunzipAsync(await readAt(handle, at, head.bytes!))).toString('utf8'));
}

/** A frame is on the disk before the next one is added, so only one that no frame follows can be damaged by a power cut. */
async function* framesIn(handle: FileHandle, from: number, size: number): AsyncGenerator<Frame> {
  let loaded: Buffer = Buffer.alloc(0), start = from;
  const view = async (at: number, length: number) => {
    const end = Math.min(size, at + length);
    if (at < start || end > start + loaded.length) {
      loaded = await readAt(handle, at, Math.min(size - at, Math.max(length, READ_BYTES)));
      start = at;
    }
    return loaded.subarray(at - start);
  };
  const frameFrom = async (at: number) => {
    for (let length = HEAD_BYTES; ; length *= 4) {
      const found = frameAt(await view(at, length), 0);
      if (found !== 'cut') return found;
      if (at + length >= size) return undefined;
    }
  };
  const isWhole = async ({ head, body, end }: Frame) => !head.bytes || (end < size && isFrameStart(await view(end, FRAME_MARK_LENGTH)))
    || (end <= size && await readBody(handle, body, head).then(() => true, () => false));
  for (let at = from; at < size;) {
    const found = await frameFrom(at);
    const frame = found && { head: found.head, body: at + found.body, end: at + found.end };
    if (frame && await isWhole(frame)) {
      yield frame;
      at = frame.end;
      continue;
    }
    for (at++; at < size;) {
      const bytes = await view(at, READ_BYTES), next = findFrame(bytes, 0);
      if (next >= 0) { at += next; break; }
      at += Math.max(1, bytes.length - FRAME_MARK_LENGTH + 1);
    }
  }
}

/** The requests of one chat, for as long as its files are open. */
export class ModelTurnStore {
  private readonly bodies = new Map<StoredFrame, Promise<Map<string, string>>>();
  private fresh = new Map<string, string>();
  private freshCharacters = 0;

  private constructor(
    private readonly directory: string,
    private readonly known: KnownTurns,
    private readonly handles: ReadonlyMap<string, FileHandle>,
  ) {}

  /** The log comes first: when the chat is packed right now, its requests are then found in one file or in both. */
  static async open(directory: string, purpose: 'read' | 'write' = 'read'): Promise<ModelTurnStore> {
    const handles = new Map<string, FileHandle>();
    try {
      for (const file of [TURN_FILES.log, TURN_FILES.packed]) {
        const handle = await openArchiveFile(path.join(directory, file), purpose === 'write' && file === TURN_FILES.log
          ? constants.O_RDWR | constants.O_CREAT | constants.O_APPEND : constants.O_RDONLY);
        if (handle) handles.set(file, handle);
      }
      const known = await ModelTurnStore.knownIn(directory, handles);
      if (known.files.size) remember(directory, known);
      return new ModelTurnStore(directory, known, handles);
    } catch (error) {
      await Promise.all([...handles.values()].map(handle => handle.close()));
      throw error;
    }
  }

  private static async knownIn(directory: string, handles: ReadonlyMap<string, FileHandle>): Promise<KnownTurns> {
    const present = new Map<string, { identity: string; size: number }>();
    for (const file of [TURN_FILES.packed, TURN_FILES.log]) {
      const stat = await handles.get(file)?.stat({ bigint: true });
      if (!stat) continue;
      present.set(file, { identity: `${stat.dev}:${stat.ino}`, size: Number(stat.size) });
    }
    const before = remembered.get(directory)?.known;
    const goesOn = before && [...before.files].every(([file, { identity, size }]) => {
      const now = present.get(file);
      return now !== undefined && now.identity === identity && now.size >= size;
    });
    const known = goesOn ? before : new KnownTurns();
    for (const [file, { identity, size }] of present) {
      const seen = known.files.get(file);
      if (seen?.size === size) continue;
      let read = seen?.read ?? 0;
      for await (const { head, body, end } of framesIn(handles.get(file)!, read, size)) {
        known.add({ file, at: body, head });
        read = end;
      }
      known.files.set(file, { identity, size, read });
    }
    return known;
  }

  get turns(): ReadonlyMap<string, SavedTurn> { return this.known.turns; }
  outcomeOf(id: string): FinalOutcome | undefined { return this.known.outcomes.get(id); }
  has(name: string): boolean { return this.known.pieces.has(name) || this.fresh.has(name); }

  /** Keeps a text once. It is on the disk after `save`, which has to follow whenever `isFull`. */
  keep(text: string): string {
    const name = nameOfPiece(text);
    if (!this.has(name)) {
      this.fresh.set(name, text);
      this.freshCharacters += text.length;
    }
    return name;
  }

  get isFull(): boolean { return this.freshCharacters >= FRAME_CHARACTERS; }

  async save(content: FrameContent = {}): Promise<void> {
    const pieces = this.fresh;
    this.fresh = new Map();
    this.freshCharacters = 0;
    const body = pieces.size ? await gzipAsync([...pieces.values()].join('')) : Buffer.alloc(0);
    const head: FrameHead = {
      ...content,
      ...(pieces.size ? { pieces: [...pieces.keys()].join(''), lengths: [...pieces.values()].map(text => text.length), bytes: body.length } : {}),
    };
    const file = TURN_FILES.log, handle = this.handles.get(file)!, frame = encodeFrame(head, body);
    const before = await handle.stat({ bigint: true });
    await handle.appendFile(frame);
    if (pieces.size || content.turn) await handle.datasync();
    const end = Number(before.size) + frame.length;
    this.known.add({ file, at: end - body.length, head });
    this.known.files.set(file, { identity: `${before.dev}:${before.ino}`, size: end, read: end });
    // Another process added frames of its own meanwhile: the files tell the next reader what is where.
    if ((await handle.stat()).size !== end) forgetTurns(this.directory);
  }

  piece(name: string): string | Promise<string> {
    const text = this.fresh.get(name);
    if (text !== undefined) return text;
    const frame = this.known.pieces.get(name);
    if (!frame) throw new Error('A piece of the archived requests is missing.');
    let body = this.bodies.get(frame);
    this.bodies.delete(frame);
    body ??= readBody(this.handles.get(frame.file)!, frame.at, frame.head);
    this.bodies.set(frame, body);
    if (this.bodies.size > OPEN_FRAMES) this.bodies.delete(this.bodies.keys().next().value!);
    return body.then(pieces => pieces.get(name)!);
  }

  async close(): Promise<void> {
    await Promise.allSettled(this.bodies.values());
    await Promise.all([...this.handles.values()].map(handle => handle.close()));
  }
}
