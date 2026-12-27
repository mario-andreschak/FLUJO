// A chat only grows, and a finished message never changes. Whoever looks through one again and again looks only at what came since.
import type { FlujoChatMessage } from '@/shared/types/chat';
import { inShortTurns } from '@/utils/shortTurn';

type Messages = readonly FlujoChatMessage[];

/** How many messages at the start of both are the very same. What a new message changes in a long chat comes after them. */
export function sameAtStart(messages: Messages, others: Messages): number {
  let same = 0;
  while (same < messages.length && messages[same] === others[same]) same++;
  return same;
}

/** Remembers of each chat, which is known by its first message, how far somebody looked through it. */
export class LookedThrough {
  private readonly chats = new WeakMap<FlujoChatMessage, Messages>();

  /** How many messages at the start were there at the last look and are still the same. */
  count(messages: Messages): number {
    const seen = messages.length > 0 ? this.chats.get(messages[0]) : undefined;
    return seen ? sameAtStart(messages, seen) : 0;
  }

  note(messages: Messages, end = messages.length): void {
    if (messages.length > 0) this.chats.set(messages[0], messages.slice(0, end));
  }
}

/** Where things stand in one chat. One can stand there twice: the first Codex live-streaming release reused the ids of answers. */
class Places {
  private readonly lastPlaces = new Map<string, number>();
  private readonly earlierPlaces = new Map<string, number[]>();

  get size(): number { return this.lastPlaces.size; }
  has(name: string): boolean { return this.lastPlaces.has(name); }
  last(name: string): number | undefined { return this.lastPlaces.get(name); }
  first(name: string): number | undefined { return this.earlierPlaces.get(name)?.[0] ?? this.lastPlaces.get(name); }

  add(name: string, place: number): void {
    const before = this.lastPlaces.get(name), earlier = this.earlierPlaces.get(name);
    if (earlier && before !== undefined) earlier.push(before);
    else if (before !== undefined) this.earlierPlaces.set(name, [before]);
    this.lastPlaces.set(name, place);
  }

  /** The chat ends at `end` now. */
  shorten(name: string, end: number): void {
    const earlier = this.earlierPlaces.get(name) ?? [];
    let last = this.lastPlaces.get(name);
    while (last !== undefined && last >= end) last = earlier.pop();
    if (last === undefined) this.lastPlaces.delete(name);
    else this.lastPlaces.set(name, last);
    if (earlier.length === 0) this.earlierPlaces.delete(name);
  }
}

export type PlacesInChat = Pick<Places, 'size' | 'has' | 'first' | 'last'>;

/** Knows of each chat where something stands in it. */
export class PlacesInChats {
  private readonly chats = new WeakMap<FlujoChatMessage, { messages: Messages; places: Places }>();

  constructor(private readonly namesOf: (message: FlujoChatMessage) => readonly string[]) {}

  /** The answer follows the chat: whoever asks again later asks here again. */
  of(messages: Messages): PlacesInChat {
    if (messages.length === 0) return new Places();
    const { messages: seen, places } = this.chats.get(messages[0]) ?? { messages: [], places: new Places() };
    const same = sameAtStart(messages, seen);
    if (same === messages.length && same === seen.length) return places;
    for (const gone of seen.slice(same)) for (const name of this.namesOf(gone)) places.shorten(name, same);
    for (let index = same; index < messages.length; index++) this.note(places, messages[index], index);
    this.chats.set(messages[0], { messages: messages.slice(), places });
    return places;
  }

  private note(places: Places, message: FlujoChatMessage, index: number): void {
    for (const name of this.namesOf(message)) places.add(name, index);
  }

  /** The first question would look through a whole chat in one go. This does it in short turns. */
  async learn(messages: Messages): Promise<void> {
    if (messages.length === 0 || this.chats.has(messages[0])) return;
    const learned = { messages: messages.slice(), places: new Places() };
    await inShortTurns(learned.messages, (message, index) => this.note(learned.places, message, index));
    this.chats.set(messages[0], learned);
  }
}

/** Knows of each chat where the messages of one kind stand. A message that is still being written is looked at again. */
export class KindInChats {
  private readonly chats = new WeakMap<FlujoChatMessage, { messages: Messages; places: readonly number[] }>();

  constructor(private readonly isOfKind: (message: FlujoChatMessage) => boolean) {}

  of(messages: Messages): readonly number[] {
    if (messages.length === 0) return [];
    const { messages: seen, places: known } = this.chats.get(messages[0]) ?? { messages: [], places: [] };
    const same = sameAtStart(messages, seen);
    const places = known.filter(place => place < same);
    let finished = same;
    for (let index = same; index < messages.length; index++) {
      if (this.isOfKind(messages[index])) places.push(index);
      if (finished === index && Object.isFrozen(messages[index])) finished++;
    }
    this.chats.set(messages[0], { messages: messages.slice(0, finished), places: places.filter(place => place < finished) });
    return places;
  }
}

const ids = new PlacesInChats(({ id }) => id ? [id] : []);
const results = new PlacesInChats((message) => message.role === 'tool' && message.tool_call_id ? [message.tool_call_id] : []);

const calls = new PlacesInChats((message) => message.role === 'assistant' ? (message.tool_calls ?? []).map(({ id }) => id) : []);

/** Where the messages with an id stand. The last one is meant when somebody names it. */
export const placesInChat = (messages: Messages) => ids.of(messages);

/** Where the results of a tool call stand, by the id of the call. */
export const resultsInChat = (messages: Messages) => results.of(messages);

/** Where a tool call stands, by its id. */
export const callsInChat = (messages: Messages) => calls.of(messages);

export async function learnChat(messages: Messages): Promise<void> {
  for (const places of [ids, results, calls]) await places.learn(messages);
}
