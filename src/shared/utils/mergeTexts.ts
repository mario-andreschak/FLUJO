/** A text in its sentences and lines, each with the space before it. Together they are the text. */
const sentencesOf = (text: string) => text.split(/(?<=[.!?])(?=\s)|(?<=[。！？])|(?=\n)/);

/** Which sentences of `base` one person replaced, and by which ones. */
function changeIn(base: readonly string[], text: string) {
  const now = sentencesOf(text);
  const shorter = Math.min(base.length, now.length);
  let start = 0;
  while (start < shorter && base[start] === now[start]) start += 1;
  let same = 0;
  while (same < shorter - start && base.at(-1 - same) === now.at(-1 - same)) same += 1;
  return { start, end: base.length - same, sentences: now.slice(start, now.length - same) };
}

/**
 * Two people changed the same text at different ends: the text with both changes. Nothing when they changed the same
 * sentence or wrote at the same place.
 */
export function mergeTexts(base: string, mine: string, theirs: string): string | undefined {
  const sentences = sentencesOf(base);
  const [first, second] = [changeIn(sentences, mine), changeIn(sentences, theirs)].toSorted((a, b) => a.start - b.start || a.end - b.end);
  if (first.end > second.start || (first.start === second.start && first.end === second.end)) return undefined;
  return [
    ...sentences.slice(0, first.start), ...first.sentences,
    ...sentences.slice(first.end, second.start), ...second.sentences,
    ...sentences.slice(second.end),
  ].join('');
}
