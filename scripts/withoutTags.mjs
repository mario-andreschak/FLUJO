/** The words of a line without its HTML tags. A single "<" that begins no tag only loses itself. */
export const withoutTags = (text) => text
  .split('<')
  .map((part, index) => (index === 0 ? part : part.slice(part.indexOf('>') + 1)))
  .join('');
