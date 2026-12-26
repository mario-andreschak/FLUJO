/** The same of an answer, without the signs that make its words bold, a list or a link. */
export function plainLineOf(markdown: unknown): string | undefined {
  if (typeof markdown !== 'string') return undefined;
  return lineOf(markdown.slice(0, 2_000)
    .replace(/^\s*(?:```.*|[-*_]{3,})$/gm, '')
    .replace(/^\s*(?:#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|~~|`)(.+?)\1/g, '$2'));
}

/** One line that fits under a chat in the list. */
export function lineOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  return [...value.replace(/\s+/g, ' ').trim()].slice(0, 200).join('') || undefined;
}
