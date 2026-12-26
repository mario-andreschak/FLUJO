import { constants, promises as fs } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { zstdCompress, zstdDecompress } from 'node:zlib';
import { withWorkspaceMutation } from '@/backend/services/workspace/workspaceMutationGate';
import { aSave } from '@/utils/savesUnderWay';
import { fileErrorCode, retryTransientFileOperation } from '@/utils/transientFileRetry';
import {
  CHECKED,
  encodeFrame,
  findFrame,
  FRAME_MARK_LENGTH,
  frameAt,
  nameOfPiece,
  ONE_TEXT,
  pieceNames,
  readPieces,
  startsFrame,
  TURN_FILES,
  type FinalOutcome,
  type FrameContent,
  type SavedTurn,
} from './modelTurnFrames';

const compress = promisify(zstdCompress);
const decompress = promisify(zstdDecompress);

const FRAME_CHARACTERS = 1024 * 1024;
const READ_BYTES = 256 * 1024;
const OPEN_FRAMES = 8;
const FORGET_AFTER_MS = 10 * 60_000;

/** Where the texts of a frame lie in its file. */
interface StoredFrame { file: string; content: FrameContent; at: number; length: number }
interface KnownFile { identity: string; size: number; read: number }

/** What the files of one chat hold and where. */
class KnownTurns {
  readonly files = new Map<string, KnownFile>();
  readonly pieces = new Map<string, StoredFrame>();
  readonly turns = new Map<string, SavedTurn>();
  readonly outcomes = new Map<string, FinalOutcome>();

  add(frame: StoredFrame): void {
    const { pieces = '', turns = [], outcomes = [] } = frame.content;
    for (const name of pieceNames(pieces)) this.pieces.set(name, frame);
    for (const turn of turns) this.turns.set(turn.entry.id, turn);
    for (const [id, outcome] of outcomes) this.outcomes.set(id, outcome);
  }
}

const host = globalThis as typeof globalThis & {
  /** Kept while a chat is at work; the files can always tell it again. */
  __flujoModelTurnsV1?: Map<string, { known: KnownTurns; forget: ReturnType<typeof setTimeout> }>;
  __flujoPackingLooksV1?: Map<string, { isTidy: boolean }>;
};
const remembered = host.__flujoModelTurnsV1 ??= new Map();
/** What the last look into each folder found, as long as nothing was added since. After a start each one is looked at once. */
export const packingLooks = host.__flujoPackingLooksV1 ??= new Map<string, { isTidy: boolean }>();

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

/** The texts of a frame, or nothing when they are damaged. */
async function textsOf(handle: FileHandle, { content, at, length }: Omit<StoredFrame, 'file'>): Promise<Map<string, string> | undefined> {
  const texts = await readAt(handle, at, length);
  try {
    return readPieces(content, length ? (await decompress(texts, ONE_TEXT)).toString('utf8') : '');
  } catch {
    return undefined;
  }
}

/**
 * The frames after a place. What a chat holds is known without unpacking its texts: a frame that another one follows was
 * on the disk before that one was written. Only a frame that nothing follows, or something that is no frame, is read whole.
 */
async function* framesIn(handle: FileHandle, from: number, size: number): AsyncGenerator<Omit<StoredFrame, 'file'> & { end: number }> {
  let bytes: Buffer = Buffer.alloc(0), start = from;
  for (let at = from; at < size;) {
    const frame = frameAt(bytes, at - start), isLast = start + bytes.length >= size;
    if (frame === 'cut' && !isLast) {
      bytes = await readAt(handle, at, Math.min(size - at, Math.max(READ_BYTES, 2 * (start + bytes.length - at))));
      start = at;
      continue;
    }
    if (frame && frame !== 'cut') {
      const { content, textsAt, end: frameEnd } = frame, end = start + frameEnd;
      const found = { content, at: start + textsAt, length: frameEnd - textsAt, end };
      const isFollowed = startsFrame(bytes.subarray(frameEnd))
        || (end > start + bytes.length - FRAME_MARK_LENGTH && end < size && startsFrame(await readAt(handle, end, FRAME_MARK_LENGTH)));
      if (isFollowed || (end <= size && await textsOf(handle, found))) {
        yield found;
        at = end;
        continue;
      }
    }
    const next = findFrame(bytes, at - start + 1);
    at = next >= 0 ? start + next : isLast ? size : Math.max(at + 1, start + bytes.length - FRAME_MARK_LENGTH + 1);
  }
}

/** All texts in one file of an archive, for a search. When it is gone by now, what it held is in the turn files beside it. */
export async function* archivedTexts(file: string): AsyncGenerator<string> {
  const itself = await openArchiveFile(file);
  const beside = itself ? [] : [TURN_FILES.log, TURN_FILES.packed].map(name => path.join(path.dirname(file), name));
  const handles = [itself];
  try {
    for (const name of beside) handles.push(await openArchiveFile(name));
    for (const handle of handles) {
      if (!handle) continue;
      for await (const frame of framesIn(handle, 0, (await handle.stat()).size)) {
        yield JSON.stringify(frame.content);
        yield [...(await textsOf(handle, frame))?.values() ?? []].join('\n');
      }
    }
  } finally {
    await Promise.all(handles.map(handle => handle?.close()));
  }
}

/** The requests of one chat, for as long as its files are open. */
export class ModelTurnStore {
  private readonly bodies = new Map<StoredFrame, Promise<Map<string, string> | undefined>>();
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
    }) && before.files.has(TURN_FILES.packed) === present.has(TURN_FILES.packed);
    const known = goesOn ? before : new KnownTurns();
    for (const [file, { identity, size }] of present) {
      const seen = known.files.get(file);
      if (seen?.size === size) continue;
      let read = seen?.read ?? 0;
      for await (const { content, at, length, end } of framesIn(handles.get(file)!, read, size)) {
        known.add({ file, content, at, length });
        read = end;
      }
      known.files.set(file, { identity, size, read });
    }
    return known;
  }

  /** Reads every piece again and tells whether all that the other one holds is there. */
  async holdsAllOf({ known }: ModelTurnStore, signal: AbortSignal): Promise<boolean> {
    for (const name of known.pieces.keys()) {
      signal.throwIfAborted();
      if (await this.piece(name) === undefined) return false;
    }
    return [...known.turns.keys()].every(id => this.known.turns.has(id)) && [...known.outcomes.keys()].every(id => this.known.outcomes.has(id));
  }

  get turns(): ReadonlyMap<string, SavedTurn> { return this.known.turns; }
  get outcomes(): ReadonlyMap<string, FinalOutcome> { return this.known.outcomes; }
  get savedPieces(): Iterable<string> { return this.known.pieces.keys(); }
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

  save({ turns, outcomes }: Pick<FrameContent, 'turns' | 'outcomes'> = {}): Promise<void> {
    return withWorkspaceMutation(async () => {
      const pieces = this.fresh;
      this.fresh = new Map();
      this.freshCharacters = 0;
      const content: FrameContent = {
        turns, outcomes, ...(pieces.size ? { pieces: [...pieces.keys()].join(''), lengths: [...pieces.values()].map(text => text.length) } : {}),
      };
      const texts = pieces.size ? await compress([...pieces.values()].join(''), CHECKED) : Buffer.alloc(0);
      const file = TURN_FILES.log, handle = this.handles.get(file)!, { identity, size, read } = this.known.files.get(file)!;
      const before = (await handle.stat()).size;
      // An empty line keeps what is no whole frame, like the rest of a write that a power cut ended, from being taken for one.
      const frame = Buffer.concat([Buffer.from(before > read ? '\n' : ''), encodeFrame(content, texts)]);
      await handle.appendFile(frame);
      if (pieces.size || turns) await aSave(() => handle.datasync());
      packingLooks.delete(this.directory);
      const end = before + frame.length;
      this.known.add({ file, content, at: end - texts.length, length: texts.length });
      this.known.files.set(file, { identity, size: end, read: end });
      // Another process added frames of its own meanwhile: the files tell the next reader what is where.
      if (before !== size || (await handle.stat()).size !== end) forgetTurns(this.directory);
    });
  }

  /** Nothing when it is missing or damaged. */
  piece(name: string): string | undefined | Promise<string | undefined> {
    const text = this.fresh.get(name), frame = this.known.pieces.get(name);
    if (text !== undefined || !frame) return text;
    let body = this.bodies.get(frame);
    this.bodies.delete(frame);
    body ??= textsOf(this.handles.get(frame.file)!, frame);
    this.bodies.set(frame, body);
    if (this.bodies.size > OPEN_FRAMES) this.bodies.delete(this.bodies.keys().next().value!);
    return body.then(pieces => pieces?.get(name));
  }

  async close(): Promise<void> {
    await Promise.allSettled(this.bodies.values());
    await Promise.all([...this.handles.values()].map(handle => handle.close()));
  }
}
