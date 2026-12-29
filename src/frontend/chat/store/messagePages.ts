import isEqual from 'lodash/isEqual';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { MessagePage, TurnBegin } from '@/shared/types/chatPage';
import { belongsToTalk, startsTurn, turnBeginningWith, turnWith } from '@/shared/utils/talkTurns';
import { PAGE_SIZE } from './pageSize';

type Pages = readonly MessagePage[];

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
 * The next message behind this one that `fits`. Where messages are missing in between, `readFrom` says
 * from which one on they have to be read first. Nothing when this message is not loaded itself.
 */
export function messageAfter(
  pages: Pages, messageId: string, fits: (message: FlujoChatMessage) => boolean,
): { found?: FlujoChatMessage; readFrom?: string } | undefined {
  let at = pages.findIndex(page => page.messages.some(message => message.id === messageId));
  if (at < 0) return undefined;
  let index = pages[at].messages.findIndex(message => message.id === messageId);
  while (pages[at]) {
    const { messages, after: readFrom } = pages[at];
    for (index += 1; messages[index]; index += 1) {
      if (fits(messages[index])) return { found: messages[index] };
    }
    if (readFrom !== undefined) return { readFrom };
    at += 1;
    index = -1;
  }
  return {};
}

/** The turns that go on where messages are missing beside a page. */
type Cut = Pick<MessagePage, 'begin' | 'end'>;

function makePage(messages: FlujoChatMessage[], before = false, after = false, { begin, end }: Cut = {}): MessagePage {
  return {
    messages,
    ...(before && messages.length ? { before: messages[0].id, ...(begin ? { begin } : {}) } : {}),
    ...(after && messages.length ? { after: messages.at(-1)!.id, ...(end !== undefined ? { end } : {}) } : {}),
  };
}

function withEdges(page: MessagePage, before: boolean, after: boolean, cut: Cut = page): MessagePage {
  return (page.before !== undefined) === before && (page.after !== undefined) === after
    ? page
    : makePage(page.messages, before, after, cut);
}

/** Which turns every page would cut if the messages on both sides of it were missing. */
function cutsOf(pages: Pages): Cut[] {
  let turn: TurnBegin | undefined;
  const cuts = pages.map((page, index): Cut => {
    const first = page.messages.find(belongsToTalk);
    if (page.before !== undefined) turn = page.begin;
    else if (index === 0 && first) turn = turnBeginningWith(first);
    const begin = first && startsTurn(first) ? undefined : turn;
    turn = page.messages.reduce(turnWith, turn);
    return { begin };
  });
  let end: string | undefined;
  for (let index = pages.length - 1; index >= 0; index -= 1) {
    const page = pages[index];
    if (page.after !== undefined) end = page.end;
    cuts[index].end = end;
    for (const message of page.messages.filter(belongsToTalk).reverse()) {
      end = startsTurn(message) ? undefined : end ?? message.id;
    }
  }
  return cuts;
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

/** The result of a tool stands behind its call, also when the person wrote something in between. */
function placeBehindCall(pages: Pages, result: FlujoChatMessage, callId: string): Pages | undefined {
  const calls = ({ role, tool_calls: made }: FlujoChatMessage) => role === 'assistant' && made?.some(({ id }) => id === callId);
  const page = pages.findLast(({ messages }) => messages.some(calls));
  if (!page) return undefined;
  let at = page.messages.findLastIndex(calls) + 1;
  while (page.messages[at]?.role === 'tool') at += 1;
  if (at === page.messages.length && page === pages.at(-1)) return undefined;
  return pages.map(other => other === page ? { ...page, messages: page.messages.toSpliced(at, 0, result) } : other);
}

/**
 * Puts a message of the server where it belongs. Says no when that place is not loaded: behind the loaded end, or
 * among the older messages when an old message changed.
 */
export function placeMessage(pages: Pages, message: FlujoChatMessage): Pages | undefined {
  const known = indexOf(pages).get(message.id)?.page;
  if (known) {
    const messages = known.messages.map(item => {
      if (item.id !== message.id) return item;
      const kept = {
        ...(item.changedFiles && !message.changedFiles ? { changedFiles: item.changedFiles } : {}),
        ...(item.answerAgainFiles && !message.answerAgainFiles ? { answerAgainFiles: item.answerAgainFiles } : {}),
      };
      return Object.keys(kept).length > 0 ? { ...message, ...kept } : message;
    });
    return pages.map(page => page === known ? { ...page, messages } : page);
  }
  const answered = message.role === 'tool' ? placeBehindCall(pages, message, message.tool_call_id) : undefined;
  if (answered) return answered;
  if (!endIsLoaded(pages)) return undefined;
  const begin = endBeginsAt(pages);
  if (begin && message.timestamp < begin.timestamp) return undefined;
  const last = pages.at(-1);
  if (!last || last.messages.length >= PAGE_SIZE) return [...pages, makePage([message])];
  return [...pages.slice(0, -1), { ...last, messages: [...last.messages, message] }];
}

/** There may be more behind the last page. */
export function leaveEndOpen(pages: Pages): Pages {
  const last = pages.at(-1);
  return last ? [...pages.slice(0, -1), withEdges(last, last.before !== undefined, true)] : pages;
}

/**
 * Joins an answer of the server with the loaded pages. Messages that are there already show where it belongs, and so
 * does a turn that a loaded page cuts, when the answer holds its beginning or its end. An answer that touches nothing
 * starts a new place in the talk: only the newest page stays beside it, with the gap marked.
 */
export function joinPages(pages: Pages, answer: MessagePage): Pages {
  const index = indexOf(pages);
  const joined: MessagePage[] = [];
  let fresh: FlujoChatMessage[] = [];
  const closeFresh = () => {
    if (fresh.length) joined.push(makePage(fresh));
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
    known.includes(page) ? page : answer,
  ));
  if (!known.length) {
    const answered = new Set(answer.messages.map(message => message.id));
    const below = pages.findIndex(({ begin }) => begin && answered.has(begin.id));
    const above = pages.findLastIndex(({ end }) => end !== undefined && answered.has(end));
    const place = below >= 0 ? below : above + 1;
    if (place > 0 || below === 0) return [...pages.slice(0, place), ...middle, ...pages.slice(place)];
    const newest = pages.at(-1);
    if (!newerMissing || !newest?.messages.length || !endIsLoaded(pages)) return middle;
    return [...middle, withEdges(newest, true, false, cutsOf(pages).at(-1))];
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
    ? { ...page, messages: [...answer.messages, message], before: answer.before, begin: answer.begin }
    : { ...page, messages: [message, ...answer.messages], after: answer.after, end: answer.end });
}

/** Takes the pages out that hold nothing but these messages, and marks where they were. One always stays. */
export function letGo(pages: Pages, messageIds: ReadonlySet<string>): Pages {
  const stays = pages.map(({ messages }) => messages.some(({ id }) => !messageIds.has(id)));
  if (stays.every(Boolean) || !stays.some(Boolean)) return pages;
  const cuts = cutsOf(pages);
  return pages.flatMap((page, index) => stays[index]
    ? [withEdges(
        page,
        page.before !== undefined || stays[index - 1] === false,
        page.after !== undefined || stays[index + 1] === false,
        cuts[index],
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
