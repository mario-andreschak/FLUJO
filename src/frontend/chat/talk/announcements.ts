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

interface Written {
  id: string;
  text: string;
  at: number;
  isFinished: boolean;
}

/**
 * Collects what is written while the person listens, and gives it out in finished sentences. What was there before
 * they listened counts as heard, and so does every older message that is loaded while they do.
 */
export function createAnnouncements() {
  const heard = new Map<string, number>();
  let waiting: Written[] = [];
  let listensSince: number | undefined;

  return {
    /**
     * Without messages the person looks at an older part of the talk, so nobody listens to the end of it. `endedAt` is
     * the time of the newest message, also when nothing in it is read out.
     */
    take(messages: readonly Written[] | undefined, endedAt: number) {
      const newest = (messages ?? []).reduce((latest, { at }) => Math.max(latest, at), endedAt);
      const since = listensSince ?? newest;
      listensSince = messages && Math.max(since, newest);
      for (const { id, text, at } of messages ?? []) {
        if (!heard.has(id)) heard.set(id, at > since ? 0 : text.length);
      }
      waiting = (messages ?? []).filter(({ id, text }) => text.length > heard.get(id)!);
      for (const id of [...heard.keys()]) if (!messages?.some(message => message.id === id)) heard.delete(id);
    },
    hasNews: () => waiting.length > 0,
    next(): string {
      const sentences = waiting.map(({ id, text, isFinished }) => {
        const from = heard.get(id)!;
        const last = [...text.slice(from).matchAll(END_OF_SENTENCE)].at(-1);
        const to = isFinished ? text.length : last ? from + last.index + last[0].length : from;
        heard.set(id, to);
        return spoken(text.slice(from, to));
      });
      waiting = waiting.filter(({ id, text }) => text.length > heard.get(id)!);
      return sentences.filter(Boolean).join(' ');
    },
  };
}
