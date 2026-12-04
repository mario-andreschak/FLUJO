import { createHash } from 'node:crypto';
import { readStableFile } from '@/utils/readStableFile';
import type { RunResourceEntry } from '@/shared/types/runResources';
import { getRunResourceLocalPath } from './index';

const MAX_SEARCHED_BYTES = 16 * 1024 * 1024;
const MAX_MATCHES = 20;
const CONTEXT_BEFORE = 200;
const CONTEXT_AFTER = 400;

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
 * the part it needs instead of reading the whole result back.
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
  const localPath = await getRunResourceLocalPath(entry.uri);
  if (!localPath) throw new Error('The stored text is unavailable.');
  const bytes = await readStableFile(localPath, MAX_SEARCHED_BYTES);
  if (entry.sha256 && createHash('sha256').update(bytes).digest('hex') !== entry.sha256) {
    throw new Error('The stored text failed its integrity check.');
  }
  const content = bytes.toString('utf8');
  const budget = Math.max(512, Math.min(20_000, input.maxChars));
  const matches: StoredTextMatch[] = [];
  let used = 0;
  let next: number | undefined;
  let lineAt = 1;
  let lineCountedTo = 0;
  for (let found = content.indexOf(input.text, input.startChar); found >= 0; found = content.indexOf(input.text, found + 1)) {
    const start = Math.max(0, found - CONTEXT_BEFORE);
    const end = Math.min(content.length, found + input.text.length + CONTEXT_AFTER);
    const match = { start_char: start, end_char: end, text: content.slice(start, end) };
    if (matches.length && (matches.length >= MAX_MATCHES || used + match.text.length > budget)) {
      next = found;
      break;
    }
    for (let at = content.indexOf('\n', lineCountedTo); at >= 0 && at < found; at = content.indexOf('\n', at + 1)) {
      lineAt += 1;
      lineCountedTo = at + 1;
    }
    matches.push({ line: lineAt, ...match });
    used += match.text.length;
  }
  return {
    uri: entry.uri,
    search_text: input.text,
    matches,
    complete: next === undefined,
    ...(next === undefined ? {} : { next_start_char: next }),
    totalChars: content.length,
    note: 'Literal, case-sensitive matches in this stored result. Read a range with start_char and max_chars; continue a broad search with start_char set to next_start_char.',
  };
}
