import uniq from 'lodash/uniq';
import { getPersona } from '@/backend/services/enduringAgents';
import { flowService } from '@/backend/services/flow';
import { chatTimeOf, type ChatListQuery, type ChatSearchAnswer, type ConversationListItem, type FoundChat } from '@/shared/types/chatPage';
import { areLookedForInText, holdsWords, plainText, searchWords } from '@/shared/utils/searchWords';
import { ChatListQueryError, chatListQueryOfUrl, chatsInList, helpersBelow, openChat, type Chats } from './conversationList';
import { flushConversationLogForRead } from './conversationLog';
import { askForChats, askForPlaces, type SearchPlace } from './conversationSearchWorker';

/** A chat found by its name: first those with the words in the title (0), then those of an agent with this name (1). */
type NamePlace = [group: number, time: number, id: string];
type Cursor = { name: NamePlace } | { text: SearchPlace };

interface ChatSearch {
  filter: Omit<ChatListQuery, 'q'>;
  words: string[];
  inTitle: boolean;
  inText: boolean;
  /** Chats with the words in their title are left out: whoever asks has them from the chat list. */
  withoutTitles: boolean;
  /** The chat of a helper is found on its own. Otherwise what a helper said counts for the chat it helps. */
  eachHelper: boolean;
  limit: number;
  after?: Cursor;
}

function cursorOf(text: string): Cursor {
  try {
    const { name, text: place } = JSON.parse(Buffer.from(text, 'base64url').toString('utf8'));
    if (Array.isArray(name) && typeof name[0] === 'number' && typeof name[1] === 'number' && typeof name[2] === 'string') {
      return { name: [name[0], name[1], name[2]] };
    }
    if (typeof place?.chat === 'string' && (place.key === undefined || typeof place.key === 'number')) return { text: place };
  } catch { /* refused below */ }
  throw new ChatListQueryError('This page of the search is not known. Search again from the start.');
}

/** The filters of the chat list, the words to look for, and where: `in=title`, `in=text` or both. */
export function chatSearchOfUrl(params: URLSearchParams): ChatSearch {
  const others = new URLSearchParams(params);
  const places = (others.get('in') ?? 'title,text').split(',');
  const helpers = others.get('helpers');
  const without = others.get('without');
  others.delete('in');
  others.delete('helpers');
  others.delete('without');
  if (places.some(place => place !== 'title' && place !== 'text')) {
    throw new ChatListQueryError('Chats can be searched in "title", in "text" or in "title,text".');
  }
  if (helpers !== null && helpers !== 'own') throw new ChatListQueryError('The only choice for "helpers" is "own".');
  if (without !== null && without !== 'title') throw new ChatListQueryError('The only choice for "without" is "title".');
  const { query: { q = '', ...filter }, limit, cursor } = chatListQueryOfUrl(others);
  const words = searchWords(q);
  return {
    filter, words, limit,
    inTitle: places.includes('title'),
    inText: places.includes('text') && filter.view !== 'deleted' && areLookedForInText(words),
    withoutTitles: without === 'title',
    eachHelper: helpers === 'own',
    ...(cursor === undefined ? {} : { after: cursorOf(cursor) }),
  };
}

/** What the Personas of these chats are called now. The chat of one that was archived does not say its name any more. */
export async function personaNamesOf(chats: ReadonlyArray<NonNullable<FoundChat['persona']>>): Promise<Map<string, string>> {
  const ids = [...new Set(chats.flatMap(chat => chat.personaId && !chat.personaArchived ? [chat.personaId] : []))];
  const names = new Map<string, string>();
  for (let from = 0; from < ids.length; from += 16) {
    const personas = await Promise.all(ids.slice(from, from + 16).map(getPersona));
    for (const persona of personas) if (persona) names.set(persona.id, persona.name);
  }
  return names;
}

async function chatsByName(rows: readonly ConversationListItem[], chats: Chats, words: readonly string[]): Promise<Array<{ chat: ConversationListItem; place: NamePlace }>> {
  const [flows, personaNames] = await Promise.all([flowService.loadFlows(), personaNamesOf(rows.map(({ id }) => chats.get(id) ?? {}))]);
  const flowNames = new Map(flows.map(flow => [flow.id, flow.name]));
  const agentOf = ({ id, flowId, agentName }: ConversationListItem) => {
    const personaId = chats.get(id)?.personaId;
    return personaId ? personaNames.get(personaId) : flowNames.get(flowId!) ?? agentName;
  };
  return rows.flatMap(chat => {
    const group = holdsWords(chat.title, words) ? 0 : holdsWords(`${chat.title}\n${agentOf(chat) ?? ''}`, words) ? 1 : undefined;
    return group === undefined ? [] : [{ chat, place: [group, chatTimeOf(chat), chat.id] as NamePlace }];
  }).sort((left, right) => comparePlaces(left.place, right.place));
}

const comparePlaces = (left: NamePlace, right: NamePlace) =>
  left[0] - right[0] || right[1] - left[1] || (left[2] < right[2] ? -1 : left[2] > right[2] ? 1 : 0);

/** Chats whose name has the words, and behind them chats in which somebody said them. Each chat once. */
export async function searchChats(search: ChatSearch, personas: boolean, signal: AbortSignal): Promise<ChatSearchAnswer> {
  const { filter, words, inTitle, inText, withoutTitles, eachHelper, limit, after } = search;
  if (words.length === 0) return { hits: [] };
  const { rows, chats } = await chatsInList(filter, personas, eachHelper);
  const named = inTitle ? await chatsByName(rows, chats, words) : [];
  const foundChat = (chat: ConversationListItem): FoundChat => {
    const { personaId, personaArchived }: NonNullable<FoundChat['persona']> = chats.get(chat.id) ?? {};
    return { chat, ...(eachHelper && (personaId || personaArchived) ? { persona: { personaId, personaArchived } } : {}) };
  };
  const left = named.filter(({ place }) => !(withoutTitles && place[0] === 0)
    && (after === undefined || ('name' in after && comparePlaces(after.name, place) < 0)));
  const shown = left.slice(0, limit);
  const cursorTo = (cursor: Cursor) => ({ nextCursor: Buffer.from(JSON.stringify(cursor)).toString('base64url') });
  const hits = shown.map(({ chat }) => foundChat(chat));
  if (hits.length === limit || !inText) {
    const last = shown.at(-1);
    return { hits, ...(last && (left.length > shown.length || inText) ? cursorTo({ name: last.place }) : {}) };
  }
  const isNamed = new Set(named.map(({ chat }) => chat));
  const wholeChat = (id: string) => {
    const versions = [id, ...chats.versionsOf(id).filter(version => version !== id)];
    return [...versions, ...helpersBelow(chats, versions)];
  };
  const others = rows.filter(row => !isNamed.has(row)).sort((one, other) => chatTimeOf(other) - chatTimeOf(one))
    .map(row => ({ row, ids: eachHelper ? [row.id] : wholeChat(row.id) }));
  const rowOf = new Map(others.flatMap(({ row, ids }) => ids.map(id => [id, row] as const)));
  const found = await askForChats({
    words, chats: others.map(({ ids }) => ids), limit: limit - hits.length,
    ...(after && 'text' in after ? { after: after.text } : {}),
  }, signal);
  const unread = new Map(found.unread?.map(id => [rowOf.get(id)!.id, rowOf.get(id)!.title]));
  for (const { chat } of found.hits) unread.delete(rowOf.get(chat)!.id);
  return {
    hits: [...hits, ...found.hits.map(hit => ({ ...foundChat(rowOf.get(hit.chat)!), hit }))],
    ...(found.next === undefined ? {} : cursorTo({ text: found.next })),
    ...(found.indexed === undefined ? {} : { indexed: found.indexed }),
    ...(unread.size > 0 ? { unread: [...unread].map(([id, title]) => ({ id, title })) } : {}),
  };
}

/** Every chat the page shows for a query: those of the list, and behind them those in which somebody said the words. */
export async function idsOfList(query: ChatListQuery, personas: boolean, signal: AbortSignal): Promise<string[]> {
  const { q = '', ...filter } = query;
  const words = searchWords(q);
  const { rows } = await chatsInList(query, personas);
  const { hits } = await searchChats({
    filter, words, inTitle: true, inText: areLookedForInText(words), withoutTitles: true, eachHelper: false, limit: Infinity,
  }, personas, signal);
  return uniq([...rows.map(row => row.id), ...hits.map(({ chat }) => chat.id)]);
}

/** Of these chats the ones in which somebody said exactly this. The answer waits until all of them were read. */
export async function chatsWithText(ids: string[], text: string, signal: AbortSignal): Promise<Set<string>> {
  const words = [plainText(text.normalize('NFC'))];
  const { hits } = await askForChats({ words, chats: ids.map(id => [id]), limit: Infinity, isWhole: true }, signal);
  return new Set(hits.map(hit => hit.chat));
}

/** Every place with the words in one chat, or without words everything the person said. Undefined: there is no such chat. */
export async function searchInChat(id: string, query: string, personas: boolean, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer> | undefined> {
  if (!await openChat(id, personas)) return undefined;
  await flushConversationLogForRead(id);
  return askForPlaces(id, searchWords(query), signal);
}
