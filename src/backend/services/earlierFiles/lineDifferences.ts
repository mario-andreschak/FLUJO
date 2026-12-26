import { looksLikeText, utf16Of } from '@/shared/chatAttachments/formats';
import type { ChangedLine, FileStep } from '@/shared/types/earlierFiles';
import type { KeptText } from './earlierFilesWorker';

export type LineDifferences = Pick<FileStep, 'added' | 'removed' | 'lines' | 'noLines'>;

const none = (noLines: FileStep['noLines']): LineDifferences => ({ added: 0, removed: 0, lines: [], noLines });
/** So many lines around a change are shown with it. */
const AROUND = 3;

/** The text in a file, and nothing for any other kind of file. A PDF can look like text. */
function textIn(data: Uint8Array = new Uint8Array()): string | undefined {
  const utf16 = utf16Of(data);
  if (utf16) return new TextDecoder(utf16).decode(data);
  const text = looksLikeText(data) ? Buffer.from(data).toString('utf8') : undefined;
  return text?.startsWith('%PDF-') ? undefined : text;
}

type Pair = [before: number, after: number];
type Range = [from: number, to: number];

/** Lines that stand once in each part, as far as their order is the same in both. */
function fixedPoints(before: string[], after: string[], [from, to]: Range, [start, end]: Range): Pair[] {
  const places = new Map<string, { count: number; before: number; after: number }>();
  for (let at = from; at < to; at++) {
    const place = places.get(before[at]);
    if (place) place.count = Infinity;
    else places.set(before[at], { count: 1, before: at, after: -1 });
  }
  for (let at = start; at < end; at++) {
    const place = places.get(after[at]);
    if (place) Object.assign(place, { count: place.count + 1, after: at });
  }
  const inBoth = [...places.values()].filter(({ count }) => count === 2);
  /** The longest run that also rises in the other text: `ends` holds the best last line for each length. */
  const ends: typeof inBoth = [], previous = new Map<object, (typeof inBoth)[number] | undefined>();
  for (const place of inBoth) {
    let low = 0;
    for (let high = ends.length; low < high;) {
      const middle = (low + high) >> 1;
      if (ends[middle].after < place.after) low = middle + 1;
      else high = middle;
    }
    previous.set(place, ends[low - 1]);
    ends[low] = place;
  }
  const run: Pair[] = [];
  for (let place = ends.at(-1); place; place = previous.get(place)) run.push([place.before, place.after]);
  return run.reverse();
}

/** The lines both texts have, in their order. The work grows with the number of lines, however different the texts are. */
function sameLines(before: string[], after: string[]): Pair[] {
  const same: Pair[] = [];
  const waiting: Array<[Range, Range]> = [[[0, before.length], [0, after.length]]];
  for (let part = waiting.pop(); part; part = waiting.pop()) {
    let [[from, to], [start, end]] = part;
    while (from < to && start < end && before[from] === after[start]) same.push([from++, start++]);
    while (from < to && start < end && before[to - 1] === after[end - 1]) same.push([--to, --end]);
    if (from === to || start === end) continue;
    for (const [line, other] of fixedPoints(before, after, [from, to], [start, end])) {
      waiting.push([[from, line], [start, other]]);
      same.push([line, other]);
      [from, start] = [line + 1, other + 1];
    }
    if (from !== part[0][0]) waiting.push([[from, to], [start, end]]);
  }
  return same.sort(([left], [right]) => left - right);
}

const linesOf = (text: string) => text === '' ? [] : text.split(/(?<=\n)/);

/** The lines that came and went, with a few around them. */
export function lineDifferences(was: KeptText, now: KeptText): LineDifferences {
  if (was.isLarge || now.isLarge) return none('large');
  if (was.isMissing || now.isMissing) return none('missing');
  const [before, after] = [textIn(was.data), textIn(now.data)];
  if (before === undefined || after === undefined) return none('binary');
  const removed = linesOf(before), added = linesOf(after);
  const all: ChangedLine[] = [];
  const add = (kind: ChangedLine['kind'], lines: string[], from: number, to: number) => {
    for (let at = from; at < to; at++) all.push({ kind, text: lines[at].replace(/\n$/, ''), number: at + 1 });
  };
  let [from, start] = [0, 0];
  for (const [line, other] of [...sameLines(removed, added), [removed.length, added.length]]) {
    add('removed', removed, from, line);
    add('added', added, start, other);
    if (line < removed.length) add('same', added, other, other + 1);
    [from, start] = [line + 1, other + 1];
  }
  const isShown = new Uint8Array(all.length);
  all.forEach(({ kind }, at) => { if (kind !== 'same') isShown.fill(1, Math.max(0, at - AROUND), at + AROUND + 1); });
  const lines = all.flatMap((line, at): ChangedLine[] => !isShown[at] ? [] : at > 0 && !isShown[at - 1] ? [{ kind: 'gap', text: '' }, line] : [line]);
  const count = (kind: ChangedLine['kind']) => all.filter(line => line.kind === kind).length;
  return { added: count('added'), removed: count('removed'), lines };
}
