// A chat only grows, and a finished message never changes. Whoever looks through one again and again looks only at what came since.
import type { FlujoChatMessage } from '@/shared/types/chat';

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

/** Knows of each chat where something stands in it for the first time. */
export class PlacesInChats {
  private readonly chats = new WeakMap<FlujoChatMessage, { messages: Messages; places: Map<string, number> }>();

  constructor(private readonly namesOf: (message: FlujoChatMessage) => readonly string[]) {}

  /** The answer follows the chat: whoever asks again later asks here again. */
  of(messages: Messages): ReadonlyMap<string, number> {
    if (messages.length === 0) return new Map();
    const { messages: seen, places } = this.chats.get(messages[0]) ?? { messages: [], places: new Map<string, number>() };
    const same = sameAtStart(messages, seen);
    if (same === messages.length && same === seen.length) return places;
    for (const gone of seen.slice(same)) {
      for (const name of this.namesOf(gone)) if ((places.get(name) ?? -1) >= same) places.delete(name);
    }
    for (let index = same; index < messages.length; index++) {
      for (const name of this.namesOf(messages[index])) if (!places.has(name)) places.set(name, index);
    }
    this.chats.set(messages[0], { messages: messages.slice(), places });
    return places;
  }
}

const ids = new PlacesInChats(({ id }) => id ? [id] : []);
const results = new PlacesInChats((message) => message.role === 'tool' && message.tool_call_id ? [message.tool_call_id] : []);

/** Where the message with an id stands. */
export const placesInChat = (messages: Messages) => ids.of(messages);

/** Where the result of a tool call stands, by the id of the call. */
export const resultsInChat = (messages: Messages) => results.of(messages);
