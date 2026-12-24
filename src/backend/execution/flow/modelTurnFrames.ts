import { hash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import type { ModelDispatchOutcome, ModelTurnIndexEntry } from '@/shared/types/modelTurn';

/**
 * How a chat keeps its requests to the AIs. A file is a row of frames, and frames are only added. Each begins with a line
 * of JSON, its head. When a frame brings text that the chat did not hold yet, the text follows as gzip data. Such a piece
 * of text is named by its content, so it is stored once, however many requests use it. Whatever does not read as a whole
 * frame, like the rest of a write that a power cut ended, is passed over.
 */
const MARK = Buffer.from('\n{"turns":3,');
const NAME_LENGTH = 24;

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
  turn?: SavedTurn;
  outcome?: { id: string; outcome: FinalOutcome };
}

export interface FrameHead extends FrameContent {
  pieces?: string;
  lengths?: number[];
  bytes?: number;
}

export interface Frame { head: FrameHead; body: number; end: number }

export const nameOfPiece = (text: string): string => hash('sha256', text, 'base64url').slice(0, NAME_LENGTH);

export function pieceNames(joined: string): string[] {
  const names: string[] = [];
  for (let at = 0; at < joined.length; at += NAME_LENGTH) names.push(joined.slice(at, at + NAME_LENGTH));
  return names;
}

export function encodeFrame(head: FrameHead, body: Uint8Array): Buffer {
  return Buffer.concat([Buffer.from(`\n${JSON.stringify({ turns: 3, ...head })}\n`), body]);
}

export const isFrameStart = (bytes: Buffer, at = 0): boolean => bytes.subarray(at, at + MARK.length).equals(MARK);

/** The next place where a frame may begin, or -1. */
export const findFrame = (bytes: Buffer, from: number): number => bytes.indexOf(MARK, from);
export const FRAME_MARK_LENGTH = MARK.length;

/** The frame at a place, `undefined` when there is none, or `'cut'` when its head goes on after these bytes. */
export function frameAt(bytes: Buffer, at: number): Frame | 'cut' | undefined {
  if (!isFrameStart(bytes, at)) return undefined;
  const line = bytes.indexOf(10, at + 1);
  if (line < 0) return 'cut';
  try {
    const head = JSON.parse(bytes.toString('utf8', at + 1, line)) as FrameHead;
    return { head, body: line + 1, end: line + 1 + (head.bytes ?? 0) };
  } catch {
    return undefined;
  }
}

export function readPieces(head: FrameHead, text: string): Map<string, string> {
  const pieces = new Map<string, string>();
  let at = 0;
  for (const [index, name] of pieceNames(head.pieces ?? '').entries()) {
    pieces.set(name, text.slice(at, at += head.lengths![index]));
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
    const unpack = (bytes: Buffer, { head, body, end }: Frame) => {
      if (!head.bytes) return new Map<string, string>();
      let text: Buffer;
      try {
        text = gunzipSync(bytes.subarray(body, end), mostBytes === undefined ? {} : { maxOutputLength: Math.max(1, mostBytes - unpacked) });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') throw error;
        return undefined;
      }
      unpacked += text.length;
      return readPieces(head, text.toString('utf8'));
    };
    for (const bytes of files) {
      for (let at = 0; at >= 0 && at < bytes.length;) {
        const frame = frameAt(bytes, at);
        const pieces = frame && frame !== 'cut' && frame.end <= bytes.length ? unpack(bytes, frame) : undefined;
        if (!pieces) {
          at = findFrame(bytes, at + 1);
          continue;
        }
        const { head } = frame as Frame;
        for (const [name, text] of pieces) this.pieces.set(name, text);
        if (head.turn) this.turns.set(head.turn.entry.id, head.turn);
        if (head.outcome) this.outcomes.set(head.outcome.id, head.outcome.outcome);
        at = (frame as Frame).end;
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
