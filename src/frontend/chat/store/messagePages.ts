import isEqual from 'lodash/isEqual';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { MessagePage } from '@/shared/types/chatPage';

type Pages = readonly MessagePage[];

/** Messages asked for at once, and the size at which a page that grows makes room for the next one. */
export const PAGE_SIZE = 60;

type Index = ReadonlyMap<string, { page: MessagePage; message: FlujoChatMessage }>;
const indexes = new WeakMap<Pages, Index>();

function indexOf(pages: Pages): Index {
  let index = indexes.get(pages);
  if (!index) {
    index = new Map(pages.flatMap(page => page.messages.map(message => [message.id, { page, message }] as const)));
    indexes.set(pages, index);
  }
  return index;
}

export function findMessage(pages: Pages, messageId: string): FlujoChatMessage | undefined {
  return indexOf(pages).get(messageId)?.message;
}

/**
 * The nearest message before or after this one that `fits`. Where messages are missing in between, `readFrom` says
 * from which one on they have to be read first.
 */
export function messageBeside(
  pages: Pages, messageId: string, side: 'before' | 'after', fits: (message: FlujoChatMessage) => boolean,
): { found?: FlujoChatMessage; readFrom?: string } {
  const step = side === 'before' ? -1 : 1;
  let at = pages.findIndex(page => page.messages.some(message => message.id === messageId));
  let index = pages[at]?.messages.findIndex(message => message.id === messageId);
  while (pages[at]) {
    const { messages, [side]: readFrom } = pages[at];
    for (index += step; messages[index]; index += step) {
      if (fits(messages[index])) return { found: messages[index] };
    }
    if (readFrom !== undefined) return { readFrom };
    at += step;
    index = step > 0 ? -1 : pages[at]?.messages.length;
  }
  return {};
}

function makePage(messages: FlujoChatMessage[], before: boolean, after: boolean): MessagePage {
  return {
    messages,
    ...(before && messages.length ? { before: messages[0].id } : {}),
    ...(after && messages.length ? { after: messages.at(-1)!.id } : {}),
  };
}

function withEdges(page: MessagePage, before: boolean, after: boolean): MessagePage {
  return (page.before !== undefined) === before && (page.after !== undefined) === after
    ? page
    : makePage(page.messages, before, after);
}

export function endIsLoaded(pages: Pages): boolean {
  return pages.at(-1)?.after === undefined;
}

/** The first message from which on everything up to the newest is loaded. */
function endBeginsAt(pages: Pages): FlujoChatMessage | undefined {
  let index = pages.length - 1;
  while (index > 0 && pages[index].before === undefined) index -= 1;
  return pages[index]?.before === undefined ? undefined : pages[index].messages[0];
}

/**
 * Puts a message of the server where it belongs. Says no when that place is not loaded: behind the loaded end, or
 * among the older messages when an old message changed.
 */
export function placeMessage(pages: Pages, message: FlujoChatMessage): Pages | undefined {
  const known = indexOf(pages).get(message.id)?.page;
  if (known) {
    const messages = known.messages.map(item => item.id === message.id ? message : item);
    return pages.map(page => page === known ? { ...page, messages } : page);
  }
  if (!endIsLoaded(pages)) return undefined;
  const begin = endBeginsAt(pages);
  if (begin && message.timestamp < begin.timestamp) return undefined;
  const last = pages.at(-1);
  if (!last || last.messages.length >= PAGE_SIZE) return [...pages, makePage([message], false, false)];
  return [...pages.slice(0, -1), { ...last, messages: [...last.messages, message] }];
}

/** There may be more behind the last page. */
export function leaveEndOpen(pages: Pages): Pages {
  const last = pages.at(-1);
  return last ? [...pages.slice(0, -1), withEdges(last, last.before !== undefined, true)] : pages;
}

/**
 * Joins an answer of the server with the loaded pages. Messages that are there already show where it belongs. An answer
 * that touches nothing starts a new place in the talk: only the newest page stays beside it, with the gap marked.
 */
export function joinPages(pages: Pages, answer: MessagePage): Pages {
  const index = indexOf(pages);
  const joined: MessagePage[] = [];
  let fresh: FlujoChatMessage[] = [];
  const closeFresh = () => {
    if (fresh.length) joined.push(makePage(fresh, false, false));
    fresh = [];
  };
  for (const message of answer.messages) {
    const page = index.get(message.id)?.page;
    if (!page) {
      fresh.push(message);
      continue;
    }
    closeFresh();
    if (!joined.includes(page)) joined.push(page);
  }
  closeFresh();
  if (!joined.length) return pages;

  const known = joined.filter(page => pages.includes(page));
  const olderMissing = answer.before !== undefined;
  const newerMissing = answer.after !== undefined;
  const first = joined[0];
  const last = joined.at(-1)!;
  const beginsWithAnswer = first.messages[0].id === answer.messages[0].id;
  const endsWithAnswer = last.messages.at(-1)!.id === answer.messages.at(-1)!.id;
  const middle = joined.map(page => withEdges(
    page,
    page === first && (olderMissing || !beginsWithAnswer) && (page !== known[0] || page.before !== undefined),
    page === last && (newerMissing || !endsWithAnswer) && (page !== known.at(-1) || page.after !== undefined),
  ));
  if (!known.length) {
    const newest = pages.at(-1);
    if (!newerMissing || !newest?.messages.length || !endIsLoaded(pages)) return middle;
    return [...middle, withEdges(newest, true, false)];
  }
  const from = pages.indexOf(known[0]);
  const to = pages.indexOf(known.at(-1)!);
  return [...pages.slice(0, from), ...middle, ...pages.slice(to + 1)];
}

/** The answer to "what stands before (or after) this message". Nothing changes when that message is not loaded any more. */
export function joinBeside(pages: Pages, cursor: string, side: 'before' | 'after', answer: MessagePage): Pages {
  const known = indexOf(pages).get(cursor);
  if (!known) return pages;
  const { page, message } = known;
  return joinPages(pages, side === 'before'
    ? { messages: [...answer.messages, message], before: answer.before, after: page.after }
    : { messages: [message, ...answer.messages], before: page.before, after: answer.after });
}

/** Lets go of all other pages and marks where they were. */
export function keepOnly(pages: Pages, kept: Pages): Pages {
  const stays = pages.map(page => kept.includes(page));
  if (stays.every(Boolean) || !stays.some(Boolean)) return pages;
  return pages.flatMap((page, index) => stays[index]
    ? [withEdges(
        page,
        page.before !== undefined || stays[index - 1] === false,
        page.after !== undefined || stays[index + 1] === false,
      )]
    : []);
}

/** Messages that did not change stay the same objects, so nothing that shows them is painted again. */
export function keepKnownMessages(pages: Pages, messages: readonly FlujoChatMessage[]): FlujoChatMessage[] {
  return messages.map(message => {
    const known = findMessage(pages, message.id);
    return known && isEqual(known, message) ? known : message;
  });
}
