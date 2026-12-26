/** A text in its sentences and lines, each with the space before it. Together they are the text. */
const sentencesOf = (text: string) => text.split(/(?<=[.!?])(?=\s)|(?<=[。！？])|(?=\n)/);

interface Change { start: number; end: number; sentences: string[] }

/** Which sentences of `base` one person replaced, and by which ones. */
function changeIn(base: readonly string[], now: readonly string[]): Change {
  const shorter = Math.min(base.length, now.length);
  let start = 0;
  while (start < shorter && base[start] === now[start]) start += 1;
  let same = 0;
  while (same < shorter - start && base.at(-1 - same) === now.at(-1 - same)) same += 1;
  return { start, end: base.length - same, sentences: now.slice(start, now.length - same) };
}

const isInsertion = ({ start, end }: Change) => start === end;

/** Whether `now` has every sentence of `before`, in the same order, and none of those that `change` took out. */
function goesOnFrom(now: readonly string[], before: readonly string[], change: Change, base: readonly string[]): boolean {
  let found = 0;
  for (const sentence of now) if (sentence === before[found]) found += 1;
  return found === before.length && !base.slice(change.start, change.end).some(gone => !before.includes(gone) && now.includes(gone));
}

/**
 * Two people changed the same text at different ends: the text with both changes. When they
 * wrote at the same place, it is the text that already has what the other one changed; without such a one it is nothing.
 */
export function mergeTexts(base: string, mine: string, theirs: string): string | undefined {
  const sentences = sentencesOf(base);
  const [mySentences, theirSentences] = [sentencesOf(mine), sentencesOf(theirs)];
  const [myChange, theirChange] = [changeIn(sentences, mySentences), changeIn(sentences, theirSentences)];
  const [first, second] = [myChange, theirChange].toSorted((a, b) => a.start - b.start || a.end - b.end);
  if (first.end > second.start || (first.end === second.start && (isInsertion(first) || isInsertion(second)))) {
    if (goesOnFrom(mySentences, theirSentences, theirChange, sentences)) return mine;
    return goesOnFrom(theirSentences, mySentences, myChange, sentences) ? theirs : undefined;
  }
  return [
    ...sentences.slice(0, first.start), ...first.sentences,
    ...sentences.slice(first.end, second.start), ...second.sentences,
    ...sentences.slice(second.end),
  ].join('');
}
