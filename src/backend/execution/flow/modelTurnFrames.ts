import { hash } from 'node:crypto';
import { constants, zstdCompressSync, zstdDecompressSync } from 'node:zlib';
import type { ModelDispatchOutcome, ModelTurnIndexEntry } from '@/shared/types/modelTurn';

/**
 * How a chat keeps its requests to the AIs. A file is a row of frames, and frames are only added. Each begins with a line
 * of JSON that says how long its two parts are. The first tells what the frame brings: requests, outcomes and the names
 * of new pieces of text. The second is that text. A piece is named by its content, so it is stored once, however many
 * requests use it. Both parts are compressed with a checksum: whatever does not read as a whole frame, like the rest of a
 * write that a power cut ended, is passed over.
 */
const MARK = Buffer.from('\n{"turns":3,');
/** Requests are added to the log. The packed file, which the log goes on from, is only ever replaced as a whole. */
export const TURN_FILES = Object.freeze({ packed: 'turns.pack', log: 'turns.log' });
export const isTurnFile = (name: string | undefined): boolean => name === TURN_FILES.packed || name === TURN_FILES.log;
const NAME_LENGTH = 24;
export const CHECKED = { params: { [constants.ZSTD_c_checksumFlag]: 1 } };

export type FinalOutcome = Exclude<ModelDispatchOutcome, 'running'>;

/** A text as the names of its pieces. With a depth, the pieces hold the names of the pieces below them. */
export interface PieceTree { depth: number; pieces: string }

export interface SavedTurn {
  entry: ModelTurnIndexEntry;
  /** The JSON of each part of the request. */
  fields?: Record<string, PieceTree>;
  /** The whole JSON of a request that was archived in a file of its own (version 1 and 2). */
  text?: PieceTree;
}

export interface FrameContent {
  turns?: SavedTurn[];
  outcomes?: Array<[id: string, outcome: FinalOutcome]>;
  pieces?: string;
  lengths?: number[];
}

export interface Frame { content: FrameContent; textsAt: number; end: number }

export const nameOfPiece = (text: string): string => hash('sha256', text, 'base64url').slice(0, NAME_LENGTH);

export function pieceNames(joined: string): string[] {
  const names: string[] = [];
  for (let at = 0; at < joined.length; at += NAME_LENGTH) names.push(joined.slice(at, at + NAME_LENGTH));
  return names;
}

export function encodeFrame(content: FrameContent, texts: Uint8Array): Buffer {
  const about = zstdCompressSync(JSON.stringify(content), CHECKED);
  return Buffer.concat([Buffer.from(`\n${JSON.stringify({ turns: 3, about: about.length, texts: texts.length })}\n`), about, texts]);
}

/** The next place where a frame may begin, or -1. */
export const findFrame = (bytes: Buffer, from: number): number => bytes.indexOf(MARK, from);
export const FRAME_MARK_LENGTH = MARK.length;
export const startsFrame = (bytes: Buffer): boolean => bytes.subarray(0, MARK.length).equals(MARK);

/** The frame at a place, `undefined` when there is none, or `'cut'` when even its first part goes on after these bytes. */
export function frameAt(bytes: Buffer, at: number, mostBytes?: number): Frame | 'cut' | undefined {
  const mark = bytes.subarray(at, at + MARK.length);
  if (!mark.equals(MARK.subarray(0, mark.length))) return undefined;
  const line = bytes.indexOf(10, at + 1);
  if (line < 0) return 'cut';
  try {
    const { about, texts } = JSON.parse(bytes.toString('utf8', at + 1, line)) as { about: number; texts: number };
    const textsAt = line + 1 + about;
    if (textsAt > bytes.length) return 'cut';
    const content = JSON.parse(zstdDecompressSync(bytes.subarray(line + 1, textsAt), { maxOutputLength: mostBytes }).toString('utf8')) as FrameContent;
    return { content, textsAt, end: textsAt + texts };
  } catch (error) {
    if (isTooLarge(error)) throw error;
    return undefined;
  }
}

export const isTooLarge = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE';

export function readPieces({ pieces: names = '', lengths = [] }: FrameContent, text: string): Map<string, string> {
  const pieces = new Map<string, string>();
  let at = 0;
  for (const [index, name] of pieceNames(names).entries()) {
    pieces.set(name, text.slice(at, at += lengths[index]));
  }
  if (at !== text.length) throw new Error('A piece of the archived requests is damaged.');
  return pieces;
}

/** All requests in complete files, for readers that hold them in memory: a backup of an agent, and scripts. */
export class TurnFiles {
  readonly turns = new Map<string, SavedTurn>();
  readonly outcomes = new Map<string, FinalOutcome>();
  private readonly pieces = new Map<string, string>();
  readonly unpackedBytes: number;

  constructor(files: readonly Buffer[], mostBytes?: number) {
    let unpacked = 0;
    const room = () => mostBytes === undefined ? undefined : Math.max(1, mostBytes - unpacked);
    const unpack = ({ content }: Frame, texts: Buffer) => {
      if (!texts.length) return new Map<string, string>();
      try {
        const text = zstdDecompressSync(texts, { maxOutputLength: room() });
        unpacked += text.length;
        return readPieces(content, text.toString('utf8'));
      } catch (error) {
        if (isTooLarge(error)) throw error;
        return undefined;
      }
    };
    for (const bytes of files) {
      for (let at = 0; at >= 0 && at < bytes.length;) {
        const frame = frameAt(bytes, at, room());
        const pieces = frame && frame !== 'cut' && frame.end <= bytes.length ? unpack(frame, bytes.subarray(frame.textsAt, frame.end)) : undefined;
        if (!pieces) {
          at = findFrame(bytes, at + 1);
          continue;
        }
        const { content, end } = frame as Frame;
        for (const [name, text] of pieces) this.pieces.set(name, text);
        for (const turn of content.turns ?? []) this.turns.set(turn.entry.id, turn);
        for (const [id, outcome] of content.outcomes ?? []) this.outcomes.set(id, outcome);
        at = end;
      }
    }
    this.unpackedBytes = unpacked;
  }

  /** Fails unless every piece of every request is there and is what its name says. */
  check(): void {
    for (const [name, text] of this.pieces) if (nameOfPiece(text) !== name) throw new Error('A piece of the archived requests is damaged.');
    const checked = new Set<string>();
    const check = ({ depth, pieces }: PieceTree) => {
      for (const name of pieceNames(pieces)) {
        if (checked.has(`${depth}${name}`)) continue;
        checked.add(`${depth}${name}`);
        const text = this.piece(name);
        if (depth) check({ depth: depth - 1, pieces: text });
      }
    };
    for (const { text, fields } of this.turns.values()) for (const tree of text ? [text] : Object.values(fields ?? {})) check(tree);
  }

  part(turn: SavedTurn, name: string): unknown {
    if (turn.text) return JSON.parse(this.text(turn.text))[name];
    const tree = turn.fields?.[name];
    return tree && JSON.parse(this.text(tree));
  }

  snapshot(id: string): Record<string, unknown> | undefined {
    const turn = this.turns.get(id);
    if (!turn) return undefined;
    const whole = turn.text ? JSON.parse(this.text(turn.text))
      : { version: 3, entry: turn.entry, ...Object.fromEntries(Object.keys(turn.fields ?? {}).map(name => [name, this.part(turn, name)])) };
    return { ...whole, entry: { ...whole.entry, outcome: this.outcomes.get(id) ?? whole.entry.outcome } };
  }

  private piece(name: string): string {
    const text = this.pieces.get(name);
    if (text === undefined) throw new Error('A piece of the archived requests is missing.');
    return text;
  }

  private text({ depth, pieces }: PieceTree): string {
    let text = pieces;
    for (let level = 0; level <= depth; level++) text = pieceNames(text).map(name => this.piece(name)).join('');
    return text;
  }
}
