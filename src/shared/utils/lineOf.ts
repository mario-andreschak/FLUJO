const ROWS_OF_TABLES = /^\s*\|.*$/gm;
const HEADINGS = /^\s*#{1,6}\s.*$/gm;

/** The same of an answer, without its tables, headings and the signs that make its words bold, a list or a link. */
export function plainLineOf(markdown: unknown): string | undefined {
  if (typeof markdown !== 'string') return undefined;
  const text = markdown.slice(0, 2_000);
  const words = text.replace(ROWS_OF_TABLES, '');
  return withoutSigns(words.replace(HEADINGS, '')) ?? withoutSigns(words)
    ?? withoutSigns(text.replace(/^[\s|:-]+$/gm, '').replace(/\s*\|\s*/g, ' '));
}

function withoutSigns(text: string): string | undefined {
  return lineOf(text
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
