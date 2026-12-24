/** One line that fits under a chat in the list. */
export function lineOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  return [...value.replace(/\s+/g, ' ').trim()].slice(0, 200).join('') || undefined;
}
