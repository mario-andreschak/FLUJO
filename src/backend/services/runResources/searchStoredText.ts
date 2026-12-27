import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import type { RunResourceEntry } from '@/shared/types/runResources';
import { heldTextOf } from './heldTexts';
import { getRunResourceLocalPath } from './index';

const READ_BYTES = 1024 * 1024;
const MAX_MATCHES = 20;
const CONTEXT_BEFORE = 200;
const CONTEXT_AFTER = 400;

function countLines(text: string, end: number): number {
  let count = 0;
  for (let at = text.indexOf('\n'); at >= 0 && at < end; at = text.indexOf('\n', at + 1)) count += 1;
  return count;
}

export interface StoredTextMatch {
  line: number;
  start_char: number;
  end_char: number;
  text: string;
}

export interface StoredTextSearch {
  uri: string;
  search_text: string;
  matches: StoredTextMatch[];
  complete: boolean;
  next_start_char?: number;
  totalChars: number;
  note: string;
}

/**
 * Literal, case-sensitive search inside one stored text result (a tool result
 * moved out of the conversation by the size limit). It returns short excerpts
 * with line numbers and the character range to read, so the model can fetch
 * the part it needs instead of reading the whole result back. The file is read
 * piece by piece, so its size does not matter.
 */
export async function searchStoredTextResource(input: {
  entry: RunResourceEntry;
  text: string;
  startChar: number;
  maxChars: number;
}): Promise<StoredTextSearch> {
  const { entry } = input;
  if (!input.text.length || input.text.length > 512) throw new Error('search_text must contain 1 to 512 characters.');
  if (entry.kind !== 'text' || entry.encoding !== 'utf8') throw new Error('Only stored text can be searched with search_text.');
  const held = heldTextOf(entry.conversationId, entry.id);
  const localPath = held ? null : await getRunResourceLocalPath(entry.uri);
  if (!held && !localPath) throw new Error('The stored text is unavailable.');
  const budget = Math.max(512, Math.min(20_000, input.maxChars));
  const matches: StoredTextMatch[] = [];
  let used = 0;
  let next: number | undefined;
  // The piece of the text in memory, where it starts in the whole text, and that place's line.
  let piece = '';
  let pieceStart = 0;
  let pieceLine = 1;
  let searchFrom = input.startChar;

  const searchPiece = (isLast: boolean) => {
    let found = -1;
    while (next === undefined) {
      found = piece.indexOf(input.text, Math.max(0, searchFrom - pieceStart));
      if (found < 0 || (!isLast && found + input.text.length + CONTEXT_AFTER > piece.length)) break;
      const excerpt = piece.slice(Math.max(0, found - CONTEXT_BEFORE), found + input.text.length + CONTEXT_AFTER);
      if (matches.length && (matches.length >= MAX_MATCHES || used + excerpt.length > budget)) {
        next = pieceStart + found;
        break;
      }
      const start = pieceStart + Math.max(0, found - CONTEXT_BEFORE);
      matches.push({ line: pieceLine + countLines(piece, found), start_char: start, end_char: start + excerpt.length, text: excerpt });
      used += excerpt.length;
      searchFrom = pieceStart + found + 1;
    }
    const needed = next !== undefined ? piece.length : (found >= 0 ? found : piece.length - input.text.length) - CONTEXT_BEFORE;
    if (isLast || needed <= 0) return;
    pieceLine += countLines(piece, needed);
    pieceStart += needed;
    piece = piece.slice(needed);
  };

  const hash = createHash('sha256');
  const decoder = new StringDecoder('utf8');
  const pieces: AsyncIterable<Buffer> | Buffer[] = held ? [Buffer.from(held.text, 'utf8')] : createReadStream(localPath!, { highWaterMark: READ_BYTES });
  for await (const bytes of pieces) {
    hash.update(bytes);
    piece += decoder.write(bytes);
    searchPiece(false);
  }
  piece += decoder.end();
  searchPiece(true);
  if (entry.sha256 && hash.digest('hex') !== entry.sha256) throw new Error('The stored text failed its integrity check.');
  return {
    uri: entry.uri,
    search_text: input.text,
    matches,
    complete: next === undefined,
    ...(next === undefined ? {} : { next_start_char: next }),
    totalChars: pieceStart + piece.length,
    note: 'Literal, case-sensitive matches in this stored result. Read a range with start_char and max_chars; continue a broad search with start_char set to next_start_char.',
  };
}
