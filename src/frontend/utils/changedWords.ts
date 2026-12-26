export interface TextPart {
  text: string;
  isChanged: boolean;
}

/** Words with the space after them, and each sign of a script without spaces for itself. */
const wordsOf = (text: string): string[] => text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+\s*|\s+/gu) ?? [];

/** The longest row of pairs that go forward in both texts. */
function forwardOnly(pairs: ReadonlyArray<readonly [number, number]>): Array<readonly [number, number]> {
  const ends: number[] = [];
  const cameFrom: number[] = [];
  pairs.forEach(([, now], index) => {
    let [low, high] = [0, ends.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (pairs[ends[middle]][1] < now) low = middle + 1;
      else high = middle;
    }
    cameFrom[index] = low ? ends[low - 1] : -1;
    ends[low] = index;
  });
  const row: Array<readonly [number, number]> = [];
  for (let index = ends.at(-1) ?? -1; index >= 0; index = cameFrom[index]) row.unshift(pairs[index]);
  return row;
}

/** Which words both texts share, as pairs of places: from words that stand once in each text, and on from those to both sides. */
function sharedWords(before: readonly string[], after: readonly string[]): Map<number, number> {
  const once = (words: readonly string[]) => {
    const places = new Map<string, number>();
    words.forEach((word, place) => places.set(word, places.has(word) ? -1 : place));
    return places;
  };
  const later = once(after);
  const anchors = [...once(before)].flatMap(([word, place]) => {
    const now = later.get(word);
    return place >= 0 && now !== undefined && now >= 0 ? [[place, now] as const] : [];
  });
  const shared = new Map<number, number>();
  const taken = new Set<number>();
  const goOn = (place: number, now: number, step: 1 | -1) => {
    for (; place >= 0 && place < before.length && before[place] === after[now] && !shared.has(place) && !taken.has(now); place += step, now += step) {
      shared.set(place, now);
      taken.add(now);
    }
  };
  goOn(0, 0, 1);
  goOn(before.length - 1, after.length - 1, -1);
  for (const [place, now] of forwardOnly(anchors)) {
    goOn(place, now, 1);
    goOn(place - 1, now - 1, -1);
  }
  return shared;
}

function partsOf(words: readonly string[], isShared: (place: number) => boolean): TextPart[] {
  const parts: TextPart[] = [];
  words.forEach((text, place) => {
    const isChanged = !isShared(place);
    const last = parts.at(-1);
    if (last?.isChanged === isChanged) last.text += text;
    else parts.push({ text, isChanged });
  });
  return parts;
}

/** Two states of a text, each with the words marked that the other one does not have. */
export function changedWords(before: string, after: string): { before: TextPart[]; after: TextPart[] } {
  const [old, now] = [wordsOf(before), wordsOf(after)];
  const shared = sharedWords(...[old, now].map(words => words.map(word => word.trimEnd())) as [string[], string[]]);
  const stillThere = new Set(shared.values());
  return { before: partsOf(old, place => shared.has(place)), after: partsOf(now, place => stillThere.has(place)) };
}
