/** How often new text is read out at most. */
export const ANNOUNCE_EVERY = 4000;

const END_OF_SENTENCE = /[.!?…:;]["'”’»)\]*_]*(?=\s)|[。！？；：]|\n/g;

/** What a voice says of a markdown text. */
export function spoken(markdown: string): string {
  return markdown
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(?:[-:| ]+$|[-+*>#|]+|```.*)/gm, ' ')
    .replace(/[*_`~|]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Collects what is written while the person listens, and gives it out in finished sentences. Text that stands in the
 * talk before the first call counts as heard.
 */
export function createAnnouncements() {
  const heard = new Map<string, number>();
  let waiting: Array<{ id: string; text: string; isFinished: boolean }> | undefined;

  return {
    take(messages: ReadonlyArray<{ id: string; text: string; isFinished: boolean }>) {
      if (!waiting) messages.forEach(({ id, text }) => heard.set(id, text.length));
      waiting = messages.filter(({ id, text }) => text.length > (heard.get(id) ?? 0));
      for (const id of [...heard.keys()]) if (!messages.some(message => message.id === id)) heard.delete(id);
    },
    hasNews: () => (waiting?.length ?? 0) > 0,
    next(): string {
      const sentences = (waiting ?? []).map(({ id, text, isFinished }) => {
        const from = heard.get(id) ?? 0;
        const last = [...text.slice(from).matchAll(END_OF_SENTENCE)].at(-1);
        const to = isFinished ? text.length : last ? from + last.index + last[0].length : from;
        heard.set(id, to);
        return spoken(text.slice(from, to));
      });
      waiting = waiting?.filter(({ id, text }) => text.length > heard.get(id)!);
      return sentences.filter(Boolean).join(' ');
    },
  };
}
