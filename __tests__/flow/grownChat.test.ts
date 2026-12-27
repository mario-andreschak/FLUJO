import { NewMessages, freezeFinishedMessage, upsertMessageById, upsertMessagesById } from '@/backend/execution/flow/conversationMessages';
import { KindInChats, LookedThrough, placesInChat, resultsInChat } from '@/backend/execution/flow/grownChat';
import { mergeShownMessages } from '@/backend/execution/flow/shownMessages';
import { answeredUpTo, giveToolCallsOwnIds, hasUnansweredToolCalls, withOwnToolCallIds } from '@/backend/execution/flow/toolCallIds';
import type { SharedState } from '@/backend/execution/flow/types';
import type { FlujoChatMessage } from '@/shared/types/chat';

/** The same numbers for each seed. */
function numbersOf(seed: number): (below: number) => number {
  let value = seed + 1;
  return below => {
    value = Math.imul(value ^ (value >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0;
    return (value >>> 0) % below;
  };
}

let count = 0;
const say = (fields: Partial<FlujoChatMessage>): FlujoChatMessage =>
  freezeFinishedMessage({ id: `m${count++}`, timestamp: count, content: `Message ${count}`, ...fields } as FlujoChatMessage);
const call = (...ids: string[]) =>
  say({ role: 'assistant', content: '', tool_calls: ids.map(id => ({ id, type: 'function' as const, function: { name: 'read', arguments: `{"n":${count}}` } })) });
const result = (id: string) => say({ role: 'tool', tool_call_id: id });

/** What a person, an AI, a repair and going back do to a chat. */
function change(chat: FlujoChatMessage[], number: (below: number) => number): FlujoChatMessage[] {
  const at = number(chat.length + 1);
  switch (number(8)) {
    case 0: return [...chat, say({ role: 'user' })];
    case 1: return [...chat, say({ role: 'assistant', ...(number(3) === 0 ? { id: `stream_codex_item_${number(2)}` } : {}) })];
    case 2: return [...chat, call(`call_${number(4)}`), result(`call_${number(4)}`)];
    case 3: return [...chat, call(`call_${number(4)}`, `call_${number(9)}`)];
    case 4: return [...chat, result(`call_${number(4)}`)];
    case 5: return chat.slice(0, Math.max(1, at));
    case 6: return at < chat.length ? chat.with(at, freezeFinishedMessage({ ...chat[at], content: 'Changed' } as FlujoChatMessage)) : chat;
    default: return chat.length > 2 ? chat.toSpliced(at, 1) : chat;
  }
}

const shown = (logged: readonly FlujoChatMessage[], chat: readonly FlujoChatMessage[]) =>
  mergeShownMessages(logged, chat, id => logged.find(message => message.id === id));
const answersOf = (message: FlujoChatMessage) => message.role === 'tool' ? message.tool_call_id : undefined;
const questions = new KindInChats(({ role }) => role === 'user');
const copyOf = (chat: readonly FlujoChatMessage[]) => structuredClone(chat) as FlujoChatMessage[];

test.each(Array.from({ length: 60 }, (_, seed) => seed))('a chat that somebody looks through again and again says the same as one seen for the first time (%i)', seed => {
  const number = numbersOf(seed);
  let chat = [say({ role: 'user' })];
  for (let step = 0; step < 120; step++) {
    chat = change(chat, number);
    const places = placesInChat(chat);
    const ids = chat.map(({ id }) => id);
    expect(ids.map(id => places.first(id))).toEqual(ids.map(id => ids.indexOf(id)));
    expect(ids.map(id => places.last(id))).toEqual(ids.map(id => ids.lastIndexOf(id)));
    expect(places.size).toBe(new Set(ids).size);
    const results = [...new Set(chat.flatMap(message => answersOf(message) ?? []))];
    expect(resultsInChat(chat).size).toBe(results.length);
    expect(results.map(id => resultsInChat(chat).first(id))).toEqual(results.map(id => chat.findIndex(message => answersOf(message) === id)));
    expect(questions.of(chat)).toEqual(chat.flatMap(({ role }, index) => role === 'user' ? [index] : []));
    const open = chat.findIndex(({ tool_calls: calls }) => calls?.some(({ id }) => !results.includes(id)));
    expect(answeredUpTo(chat)).toBe(open < 0 ? chat.length : open);
    expect(hasUnansweredToolCalls({ messages: chat })).toBe(open >= 0);
    if (number(3) === 0) {
      const state = { messages: chat } as SharedState;
      giveToolCallsOwnIds(state);
      expect(state.messages).toEqual(withOwnToolCallIds(copyOf(chat)));
      chat = state.messages;
    }
  }
});

test('what is looked for in a long chat is looked for only in its new messages', () => {
  const looked = new LookedThrough();
  const chat = Array.from({ length: 5_000 }, () => say({ role: 'user' }));
  expect(looked.count(chat)).toBe(0);
  looked.note(chat);
  expect(looked.count([...chat, say({ role: 'assistant' })])).toBe(5_000);
  expect(looked.count(chat.slice(0, 40))).toBe(40);
  expect(looked.count(chat.with(17, say({ role: 'user' })))).toBe(17);
  expect(looked.count(copyOf(chat))).toBe(0);
});

test('a message that is still being written is looked at again, and so is what stands behind it', () => {
  const withPictures = new KindInChats(({ media }) => Boolean(media?.length));
  const finished = Array.from({ length: 3 }, () => say({ role: 'user' }));
  const open = { ...say({ role: 'assistant' }) } as FlujoChatMessage;
  const chat = [...finished, open, say({ role: 'user', media: [{ id: 'one' }] as unknown as FlujoChatMessage['media'] })];
  expect(withPictures.of(chat)).toEqual([4]);
  Object.assign(open, { media: [{ id: 'two' }] });
  expect(withPictures.of(chat)).toEqual([3, 4]);
});

test('new messages are found until they are noted, wherever they stand', () => {
  const first = say({ role: 'user' }), second = say({ role: 'assistant' });
  const news = new NewMessages([first, second]);
  expect(news.in([first, second])).toEqual([]);
  const third = say({ role: 'user' }), fourth = say({ role: 'assistant' });
  expect(news.in([first, second, third, fourth])).toEqual([third, fourth]);
  news.note(fourth.id);
  expect(news.in([first, second, third, fourth])).toEqual([third]);
  news.note(third.id);
  expect(news.in([first, second, third, fourth])).toEqual([]);
  expect(news.in([first, { ...second, content: 'Changed' } as FlujoChatMessage, third, fourth])).toEqual([]);
  const between = say({ role: 'user' });
  expect(news.in([first, between, second, third, fourth])).toEqual([between]);
  const withoutId = [first, second, third, fourth, { role: 'assistant', content: 'New' } as FlujoChatMessage];
  expect(news.in(withoutId)).toEqual([withoutId[4]]);
  expect(withoutId[4].id).toBeTruthy();
});

test('a message goes in place of the one with its id, or at the end', () => {
  const chat = [say({ role: 'user' }), say({ role: 'assistant' })];
  const changed = { ...chat[0], content: 'Changed' } as FlujoChatMessage, added = say({ role: 'user' });
  const again = { ...added, content: 'Again' } as FlujoChatMessage;
  expect(upsertMessagesById(chat, [changed, added, again])).toEqual([changed, chat[1], again]);
  upsertMessageById(chat, added);
  upsertMessageById(chat, again);
  expect(chat).toHaveLength(3);
  expect(chat[2]).toBe(again);
});

test('answers of an old chat that share an id stay two answers', () => {
  const [one, two] = ['One', 'Two'].map(content => say({ id: 'stream_codex_item_0', role: 'assistant', content }));
  const chat = [one, say({ role: 'user' }), two];
  expect(upsertMessagesById(chat, chat)).toEqual(chat);
  const changed = { ...two, content: 'Changed' } as FlujoChatMessage;
  expect(upsertMessagesById(chat, [changed])).toEqual([one, chat[1], changed]);
  upsertMessageById(chat, changed);
  expect(chat).toEqual([one, chat[1], changed]);
});

test('a chat whose log has another order than the chat is put together like one that is looked through as a whole', () => {
  const number = numbersOf(7);
  for (let round = 0; round < 300; round++) {
    const chat = Array.from({ length: number(12) }, () => say({ role: number(4) === 0 ? 'system' : 'user' }));
    const logged = chat.filter(({ role }) => role !== 'system' && number(5) > 0);
    if (logged.length > 1) logged.push(...logged.splice(number(logged.length), 1 + number(2)));
    for (let index = number(4); index < logged.length; index += 1 + number(4)) logged.splice(index, 0, say({ role: 'assistant', depth: 1 }));
    const given = chat.filter(({ role }) => role !== 'system');
    const expected: FlujoChatMessage[] = [];
    let next = 0;
    for (const message of logged) {
      const place = given.indexOf(message);
      if (place < 0) expected.push(message);
      for (; next <= place; next++) expected.push(given[next]);
    }
    expected.push(...given.slice(next));
    expect(shown(logged, chat)).toEqual(expected);
  }
});

test('a chat shows its messages in order, with nested steps between them and without those only the AI gets', () => {
  const [one, two, three] = [say({ role: 'user' }), say({ role: 'assistant' }), say({ role: 'user' })];
  const nested = say({ role: 'assistant', depth: 1 }), system = say({ role: 'system' });
  expect(shown([one, nested, two], [system, one, two, system, three])).toEqual([one, nested, two, three]);
  expect(shown([one, two, nested], [one, system, two])).toEqual([one, two, nested]);
  expect(shown([three, one], [one, two, three])).toEqual([one, two, three]);
});
