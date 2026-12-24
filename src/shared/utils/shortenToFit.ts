/** Texts that share `room` characters: whole when they fit together, otherwise the longest are shortened to one length that does. */
export function shortenToFit(texts: readonly string[], room: number): string[] {
  let left = Math.max(0, room);
  let longest = 0;
  const lengths = texts.map((text) => text.length).sort((a, b) => a - b);
  for (const [index, length] of lengths.entries()) {
    longest = Math.min(length, Math.floor(left / (lengths.length - index)));
    if (longest < length) break;
    left -= length;
  }
  return texts.map((text) => text.length <= longest ? text : longest > 0 ? `${text.slice(0, longest)}…` : '');
}
