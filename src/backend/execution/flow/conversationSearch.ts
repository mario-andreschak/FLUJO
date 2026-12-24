import { chatTimeOf, type ChatListQuery, type ChatSearchAnswer, type ConversationListItem } from '@/shared/types/chatPage';
import { areLookedForInText, holdsWords, searchWords } from '@/shared/utils/searchWords';
import { ChatListQueryError, chatListQueryOfUrl, chatsInList, helpersBelow, openChats } from './conversationList';
import { flushConversationLogForRead } from './conversationLog';
import { askForChats, askForPlaces, type ChatsAnswer, type SearchPlace } from './conversationSearchWorker';

type Cursor = { title: [time: number, id: string] } | { text: SearchPlace };

interface ChatSearch {
  filter: Omit<ChatListQuery, 'q'>;
  words: string[];
  inTitle: boolean;
  inText: boolean;
  limit: number;
  after?: Cursor;
}

function cursorOf(text: string): Cursor {
  try {
    const { title, text: place } = JSON.parse(Buffer.from(text, 'base64url').toString('utf8'));
    if (Array.isArray(title) && typeof title[0] === 'number' && typeof title[1] === 'string') return { title: [title[0], title[1]] };
    if (typeof place === 'string' || typeof place === 'number') return { text: place };
  } catch { /* refused below */ }
  throw new ChatListQueryError('This page of the search is not known. Search again from the start.');
}

/** The filters of the chat list, the words to look for and where: `in=title`, `in=text` or both. */
export function chatSearchOfUrl(params: URLSearchParams): ChatSearch {
  const places = (params.get('in') ?? 'title,text').split(',');
  if (places.some(place => place !== 'title' && place !== 'text')) {
    throw new ChatListQueryError('Chats can be searched in "title", in "text" or in "title,text".');
  }
  const others = new URLSearchParams(params);
  others.delete('in');
  const { query: { q = '', ...filter }, limit, cursor } = chatListQueryOfUrl(others);
  const words = searchWords(q);
  return {
    filter, words, limit,
    inTitle: places.includes('title'),
    inText: places.includes('text') && filter.view !== 'deleted' && areLookedForInText(words),
    ...(cursor === undefined ? {} : { after: cursorOf(cursor) }),
  };
}

const byTime = (left: ConversationListItem, right: ConversationListItem) =>
  chatTimeOf(right) - chatTimeOf(left) || (left.id < right.id ? -1 : 1);

/** Chats whose title has the words, and behind them chats in which somebody said them. Each chat once. */
export async function searchChats(search: ChatSearch, personas: boolean, signal: AbortSignal): Promise<ChatSearchAnswer> {
  const { filter, words, inTitle, inText, limit, after } = search;
  if (words.length === 0) return { hits: [] };
  const { rows, chats } = await chatsInList(filter, personas);
  rows.sort(byTime);
  const titles = new Set(inTitle ? rows.filter(row => holdsWords(row.title, words)) : []);
  const isBehind = (row: ConversationListItem) => after === undefined
    || ('title' in after && (chatTimeOf(row) < after.title[0] || (chatTimeOf(row) === after.title[0] && row.id > after.title[1])));
  const left = [...titles].filter(isBehind);
  const shown = left.slice(0, limit);
  const cursorTo = (cursor: Cursor) => ({ nextCursor: Buffer.from(JSON.stringify(cursor)).toString('base64url') });
  const hits: ChatSearchAnswer['hits'] = shown.map(chat => ({ chat }));
  if (hits.length === limit || !inText) {
    const last = shown.at(-1);
    return { hits, ...(last && (left.length > shown.length || inText) ? cursorTo({ title: [chatTimeOf(last), last.id] }) : {}) };
  }
  const others = rows.filter(row => !titles.has(row)).map(row => ({ row, ids: [row.id, ...helpersBelow(chats, [row.id])] }));
  const rowOf = new Map(others.flatMap(({ row, ids }) => ids.map(id => [id, row] as const)));
  const found = await askForChats({
    words, chats: others.map(({ ids }) => ids), limit: limit - hits.length,
    ...(after && 'text' in after ? { after: after.text } : {}),
  }, signal);
  return {
    hits: [...hits, ...found.hits.map(hit => ({ chat: rowOf.get(hit.chat)!, hit }))],
    ...(found.next === undefined ? {} : cursorTo({ text: found.next })),
    ...(found.indexed === undefined ? {} : { indexed: found.indexed }),
  };
}

/** Of these chats the ones in which somebody said the words, each with its newest place. `isWhole` waits until all were read. */
export async function searchInChats(ids: string[], words: string[], isWhole: boolean, signal: AbortSignal): Promise<Pick<ChatsAnswer, 'indexed'> & {
  hits: Map<string, ChatsAnswer['hits'][number]>;
}> {
  const { hits, indexed } = await askForChats({ words, chats: ids.map(id => [id]), limit: Infinity, isWhole }, signal);
  return { hits: new Map(hits.map(hit => [hit.chat, hit])), indexed };
}

/** Every place with the words in one chat, or without words everything the person said. Undefined: there is no such chat. */
export async function searchInChat(id: string, query: string, personas: boolean, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer> | undefined> {
  if (!(await openChats(personas, [id])).get(id)) return undefined;
  await flushConversationLogForRead(id);
  return askForPlaces(id, searchWords(query), signal);
}
