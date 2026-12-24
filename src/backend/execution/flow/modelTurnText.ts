import { setImmediate as nextTurn, setTimeout as sleep } from 'node:timers/promises';
import { pieceNames, type PieceTree } from './modelTurnFrames';
import type { ModelTurnStore } from './modelTurnStore';

const PIECE_CHARACTERS = 4096;
const SHORTEST_PIECE = PIECE_CHARACTERS / 4;
const LONGEST_PIECE = PIECE_CHARACTERS * 8;
const OWN_PIECE_CHARACTERS = 1024;
const GATHERED_CHARACTERS = LONGEST_PIECE * 16;
const READ_CHARACTERS = 64 * 1024;
const NAMES_IN_A_TURN = 8;
const FEWEST_NAMES_TOGETHER = 4;
const MOST_NAMES_TOGETHER = 256;
const AT_ONCE_MS = 10;
const { imul } = Math;

/** Long work looks at this again and again, and lets others have their turn when it is due. */
export class Turns {
  private startedAt = performance.now();

  get isOver(): boolean { return performance.now() - this.startedAt >= AT_ONCE_MS; }

  async next(): Promise<void> {
    await nextTurn();
    this.startedAt = performance.now();
  }

  /** For work that nobody waits for: the others have as long as it took. */
  async rest(): Promise<void> {
    await sleep(performance.now() - this.startedAt);
    this.startedAt = performance.now();
  }
}

const isHalfCharacter = (code: number): boolean => code >= 0xd800 && code < 0xdc00;
const isInAWord = (code: number): boolean => (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
  || code === 45 || code === 95;

/**
 * Cuts a text where its own content says so: a change moves only the cuts beside it. The rest may go on. An id or another
 * word stays in one piece, so a search through the pieces finds it.
 */
export function cutText(text: string): { pieces: string[]; rest: string } {
  const pieces: string[] = [];
  let start = 0, mark = 0, isDue = false;
  for (let at = SHORTEST_PIECE; at < text.length;) {
    const code = text.charCodeAt(at++);
    mark = (mark << 1) + imul(code, 0x9e3779b1) | 0;
    isDue ||= (mark >>> 0) < 2 ** 32 / PIECE_CHARACTERS || at - start >= LONGEST_PIECE;
    if (!isDue || isHalfCharacter(code) || (isInAWord(code) && at - start < 2 * LONGEST_PIECE)) continue;
    pieces.push(text.slice(start, at));
    start = at;
    at += SHORTEST_PIECE;
    mark = 0;
    isDue = false;
  }
  return { pieces, rest: text.slice(start) };
}

export function keepText(store: ModelTurnStore, text: string): string[] {
  if (!text) return [];
  const { pieces, rest } = cutText(text);
  if (rest) pieces.push(rest);
  return pieces.map(piece => store.keep(piece));
}

/** Names are put together in groups that, like the pieces of a text, end where their content says so. */
export const endsGroup = (names: readonly string[]): boolean => names.length >= MOST_NAMES_TOGETHER
  || (names.length >= FEWEST_NAMES_TOGETHER && /[AB]$/.test(names.at(-1)!));

export function treeOf(store: ModelTurnStore, names: string[], depth = 0): PieceTree {
  if (names.length <= NAMES_IN_A_TURN) return { depth, pieces: names.join('') };
  const groups: string[] = [];
  let group: string[] = [];
  for (const [index, name] of names.entries()) {
    group.push(name);
    if (!endsGroup(group) && index < names.length - 1) continue;
    groups.push(store.keep(group.join('')));
    group = [];
  }
  return treeOf(store, groups, depth + 1);
}

/** Writes one long text into the store of a chat, which already holds most of it. */
export class PieceWriter {
  private text = '';
  private names: string[] = [];
  private readonly turns = new Turns();

  constructor(private readonly store: ModelTurnStore) {}

  add(text: string): void {
    this.text += text;
    if (this.text.length < GATHERED_CHARACTERS) return;
    const { pieces, rest } = cutText(this.text);
    for (const piece of pieces) this.names.push(this.store.keep(piece));
    this.text = rest;
  }

  /** An element of a list has pieces of its own, so that it is found again wherever it stands, unless it is tiny. */
  addElement(text: string): void {
    if (text.length < OWN_PIECE_CHARACTERS) {
      this.add(text);
      return;
    }
    this.endText();
    this.text = text;
    this.endText();
  }

  /** To be asked between two parts, and then waited for. */
  get needsPause(): boolean { return this.store.isFull || this.turns.isOver; }

  /** Saves what has gathered and lets others have their turn. */
  async pause(): Promise<void> {
    if (this.store.isFull) await this.store.save();
    await this.turns.next();
  }

  end(): PieceTree {
    this.endText();
    const names = this.names;
    this.names = [];
    return treeOf(this.store, names);
  }

  private endText(): void {
    for (const name of keepText(this.store, this.text)) this.names.push(name);
    this.text = '';
  }
}

/** Names and what they name were written together, so a group is read to its end before the next one is opened. */
export async function* readText(store: ModelTurnStore, tree: PieceTree): AsyncGenerator<string> {
  const open = [{ names: pieceNames(tree.pieces), at: 0 }], turns = new Turns();
  let text = '';
  while (open.length) {
    const group = open.at(-1)!;
    if (group.at === group.names.length) {
      open.pop();
      continue;
    }
    const piece = await store.piece(group.names[group.at++]);
    if (piece === undefined) throw new Error('A piece of the archived requests is missing.');
    if (turns.isOver) await turns.next();
    if (open.length <= tree.depth) {
      open.push({ names: pieceNames(piece), at: 0 });
      continue;
    }
    text += piece;
    if (text.length < READ_CHARACTERS) continue;
    yield text;
    text = '';
  }
  if (text) yield text;
}
