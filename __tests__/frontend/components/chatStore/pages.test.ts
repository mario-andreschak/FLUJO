import { createChatStore, messageOf } from '@/frontend/chat/store';
import { placeMessage } from '@/frontend/chat/store/messagePages';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { MessagePage } from '@/shared/types/chatPage';
import { aWhile, openWindow, settle, type ChatWindow } from '../../chat/chatWindow';
import { StandInDevice, StandInNetwork, StandInServer } from '../../chat/standInServer';

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

const talk = (count: number) => Array.from({ length: count }, (_, index) => ({
  id: `m-${index}`, role: index % 2 ? 'assistant' : 'user', content: `Text ${index}`, timestamp: index + 1,
}) as FlujoChatMessage);

async function longTalk(count = 300, device?: StandInDevice) {
  const server = new StandInServer();
  server.addChat({ id: 'a', messages: talk(count) });
  return { server, page: await openWindow(server, { chat: 'a', device }) };
}

const numbers = (page: ChatWindow) => page.messages('a').map(message => Number(message.id.slice(2)));
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => from + index);
const pagesOf = (page: ChatWindow) => page.content('a')!.pages;
const idsOf = (pages: readonly MessagePage[]) => new Set(pages.flatMap(({ messages }) => messages.map(({ id }) => id)));

describe('placeMessage', () => {
  it('puts the result of a tool behind its call when the person wrote something in between', () => {
    const asks = { id: 'asks', role: 'assistant', content: '', timestamp: 1, tool_calls: [{ id: 'call', type: 'function', function: { name: 'human_step', arguments: '{}' } }] } as FlujoChatMessage;
    const words = { id: 'words', role: 'user', content: 'Much shorter, please.', timestamp: 2 } as FlujoChatMessage;
    const result = { id: 'result', role: 'tool', tool_call_id: 'call', content: 'tool denied', timestamp: 3 } as FlujoChatMessage;
    const placed = (pages: MessagePage[]) => placeMessage(pages, result)?.map(({ messages }) => messages.map(({ id }) => id));
    expect(placed([{ messages: [asks, words] } as MessagePage])).toEqual([['asks', 'result', 'words']]);
    expect(placed([{ messages: [asks] } as MessagePage, { messages: [words] } as MessagePage])).toEqual([['asks', 'result'], ['words']]);
    expect(placed([{ messages: [words, asks] } as MessagePage])).toEqual([['words', 'asks', 'result']]);
  });
});

describe('a long talk', () => {
  it('begins at its end and is read backwards page by page', async () => {
    const { page } = await longTalk();
    expect(numbers(page)).toEqual(range(240, 299));
    await page.store.readBefore('a', pagesOf(page)[0].before!);
    await settle();
    expect(numbers(page)).toEqual(range(180, 299));
    expect(pagesOf(page).at(-1)?.after).toBeUndefined();
    while (pagesOf(page)[0].before) {
      await page.store.readBefore('a', pagesOf(page)[0].before!);
      await settle();
    }
    expect(numbers(page)).toEqual(range(0, 299));
    expect(page.network.count('messages')).toBe(4);
  });

  it('asks once for a page that is asked for twice', async () => {
    const { page } = await longTalk();
    const { before } = pagesOf(page)[0];
    await Promise.all([page.store.readBefore('a', before!), page.store.readBefore('a', before!)]);
    expect(page.network.count('messages')).toBe(1);
  });

  it('jumps to an old message, shows the gap and fills it from both sides', async () => {
    const { page } = await longTalk();
    await page.store.readAround('a', 'm-30');
    await settle();
    expect(numbers(page)).toEqual([...range(0, 59), ...range(240, 299)]);
    expect(pagesOf(page).map(({ before, after }) => [before, after])).toEqual([[undefined, 'm-59'], ['m-240', undefined]]);
    await page.store.readAfter('a', 'm-59');
    await page.store.readBefore('a', 'm-240');
    await page.store.readAfter('a', 'm-119');
    await settle();
    expect(numbers(page)).toEqual(range(0, 299));
    await page.store.readAfter('a', 'm-179');
    await settle();
    expect(numbers(page)).toEqual(range(0, 299));
    expect(pagesOf(page).some(({ before, after }) => before || after)).toBe(false);
  });

  it('lets go of far pages and marks where they were', async () => {
    const { page } = await longTalk();
    await page.store.readBefore('a', 'm-240');
    await page.store.readBefore('a', 'm-180');
    await settle();
    page.store.letGo('a', idsOf(pagesOf(page).slice(2)));
    await settle();
    expect(numbers(page)).toEqual(range(120, 239));
    expect(pagesOf(page).at(-1)?.after).toBe('m-239');
    await page.store.readAfter('a', 'm-239');
    await settle();
    expect(numbers(page)).toEqual(range(120, 299));
  });

  it('lets go of what was named and of nothing else, whatever arrived since', async () => {
    const { page } = await longTalk(400);
    await page.store.readBefore('a', 'm-340');
    await page.store.readBefore('a', 'm-280');
    await page.store.readBefore('a', 'm-220');
    const far = new Set(range(280, 339).map(number => `m-${number}`));
    await page.store.readBefore('a', 'm-160');
    page.store.letGo('a', far);
    await settle();
    expect(numbers(page)).toEqual([...range(100, 279), ...range(340, 399)]);
  });

  it('keeps the end when a message has arrived that the one who names the far ones has not seen', async () => {
    const { server, page } = await longTalk(120);
    await page.store.readBefore('a', 'm-60');
    await settle();
    const far = idsOf(pagesOf(page).slice(1));
    server.addMessage('a', { id: 'm-120' });
    await settle();
    page.store.letGo('a', far);
    await settle();
    expect(numbers(page)).toEqual([...range(0, 59), 120]);
    expect(pagesOf(page).at(-1)?.after).toBeUndefined();
  });

  it('knows how the turns go on that it cuts, and puts their beginning and their end where they belong', async () => {
    const server = new StandInServer();
    const step = (index: number) => ({
      id: `m-${index}`, role: index ? 'assistant' : 'user', content: '', timestamp: index + 1,
      ...(index ? { tool_calls: [{ id: `c-${index}`, type: 'function', function: { name: 'read', arguments: '{}' } }] } : {}),
    }) as FlujoChatMessage;
    server.addChat({ id: 'a', messages: Array.from({ length: 1000 }, (_, index) => step(index)) });
    const page = await openWindow(server, { chat: 'a' });
    expect(pagesOf(page)[0].begin).toEqual({ id: 'm-0', at: 1, steps: 939, files: [], tokens: 0 });

    await page.store.readAround('a', 'm-500');
    await settle();
    expect(pagesOf(page).map(({ begin, end }) => [begin?.steps, end])).toEqual([[469, 'm-999'], [939, undefined]]);
    await page.store.readAround('a', 'm-0');
    await settle();
    expect(numbers(page)).toEqual([...range(0, 59), ...range(470, 529), ...range(940, 999)]);

    await page.store.readAfter('a', 'm-59');
    page.store.letGo('a', new Set(range(0, 59).map(number => `m-${number}`)));
    await settle();
    expect(pagesOf(page).map(({ before, begin }) => [before, begin?.steps])).toEqual([['m-60', 59], ['m-470', 469], ['m-940', 939]]);
  });

  it('does not put new messages behind a gap', async () => {
    const { server, page } = await longTalk();
    await page.store.readAround('a', 'm-30');
    await settle();
    page.store.letGo('a', idsOf(pagesOf(page).slice(1)));
    server.addMessage('a', { id: 'm-300' });
    await settle();
    expect(numbers(page)).toEqual(range(0, 59));
    await page.store.readNewest('a');
    await settle();
    expect(numbers(page)).toEqual(range(241, 300));
  });

  it('knows that a message came while the end was being loaded', async () => {
    const { server, page } = await longTalk(100);
    await page.store.readAround('a', 'm-0');
    await settle();
    page.store.letGo('a', idsOf(pagesOf(page).slice(1)));
    await settle();
    page.network.held = [];
    const reading = page.store.readAfter('a', pagesOf(page)[0].after!);
    await settle();
    page.network.release();
    page.network.held = [];
    await settle();
    server.addMessage('a', { id: 'm-100' });
    await settle();
    page.network.release();
    await reading;
    await settle();
    expect(pagesOf(page).at(-1)?.after).toBe('m-99');
    await page.store.readAfter('a', 'm-99');
    await settle();
    expect(numbers(page)).toEqual(range(0, 100));
  });

  it('puts new messages into a page of their own when the last one is full', async () => {
    const { server, page } = await longTalk(60);
    const [first] = pagesOf(page);
    server.addMessage('a', { id: 'm-60' });
    server.addMessage('a', { id: 'm-61' });
    await settle();
    expect(numbers(page)).toEqual(range(0, 61));
    expect(pagesOf(page)).toHaveLength(2);
    expect(pagesOf(page)[0]).toBe(first);
  });

  it('keeps the loaded end open for new messages when an unloaded older message arrives', async () => {
    const { server, page } = await longTalk(300);
    expect(numbers(page)).toEqual(range(240, 299));
    server.addMessage('a', { id: 'm-old', timestamp: 1 });
    server.addMessage('a', { id: 'm-300', timestamp: 301 });
    await settle();
    expect(pagesOf(page).at(-1)?.after).toBeUndefined();
    expect(numbers(page)).toEqual(range(240, 300));
  });

  it('is still at the place where the person reads after a long sleep, with the same objects', async () => {
    const { server, page } = await longTalk();
    await page.store.readBefore('a', 'm-240');
    await settle();
    page.store.setReadingPlace('a', { messageId: 'm-200', offset: 3 });
    const before = messageOf(page.state(), 'a', 'm-200');
    page.network.offline = true;
    server.breakStreams();
    server.addMessage('a', { id: 'm-300' });
    server.forgetWords();
    page.network.offline = false;
    await settle(aWhile);
    expect(numbers(page)).toContain(200);
    expect(messageOf(page.state(), 'a', 'm-200')).toBe(before);
    expect(page.store.readingPlace('a')).toEqual({ messageId: 'm-200', offset: 3 });
  });

  it('opens at the place where the person was, also after a reload', async () => {
    const device = new StandInDevice();
    const { server, page } = await longTalk(300, device);
    page.store.setReadingPlace('a', { messageId: 'm-50', offset: 12 });
    await settle();
    page.stop();
    const again = await openWindow(server, { chat: 'a', device });
    expect(again.store.readingPlace('a')).toEqual({ messageId: 'm-50', offset: 12 });
    expect(numbers(again)).toEqual(range(20, 79));
    again.store.setReadingPlace('a', undefined);
    await settle();
    expect(device.places.size).toBe(0);
  });

  it('opens at its end when the person wrote something before it was there, and stays there after a reload', async () => {
    const device = new StandInDevice();
    const { server, page } = await longTalk(300, device);
    page.store.setReadingPlace('a', { messageId: 'm-50', offset: 12 });
    page.store.setLastSeen('a', 'm-250');
    await settle();
    page.stop();

    const again = await openWindow(server, { device });
    again.network.held = [];
    again.store.openChat('a');
    await settle();
    again.store.send('a', { text: 'Now', when: 'now' });
    expect(again.store.readingPlace('a')).toBeUndefined();
    again.network.release();
    await settle();
    expect(again.texts('a').at(-1)).toBe('Now');
    expect(pagesOf(again).at(-1)?.after).toBeUndefined();
    expect(again.messages('a')[0].id).toBe('m-240');
    expect(again.store.lastSeen('a')).toBeUndefined();
    expect(device.places.size).toBe(0);
  });

  it('opens at its end when this device does not say where the person was', async () => {
    const { server } = await longTalk();
    const store = createChatStore(new StandInNetwork(server).api(), {
      ...new StandInDevice().storage(),
      readAll: () => new Promise(() => undefined),
    });
    store.start();
    store.openChat('a');
    await settle(aWhile);
    expect(store.getState().chats.get('a')?.pages[0].messages.at(-1)?.id).toBe('m-299');
  });

  it.each([
    ['came to the page', (_page: ChatWindow) => undefined],
    ['got lost', (page: ChatWindow) => { page.network.heldWords = []; }],
  ])('a page read before the person went back is read again when the word of it %s', async (_name, lose) => {
    const { server, page } = await longTalk(150);
    page.network.held = [];
    const reading = page.store.readAround('a', 'm-20');
    await settle();
    page.network.release();
    page.network.held = [];
    await settle();
    const [answer] = page.network.held;
    page.network.held = undefined;
    lose(page);
    server.goBack('a', 100);
    server.addMessage('a', { id: 'm-other' });
    page.network.deliver(words => words.slice(1));
    await settle();
    answer();
    await reading;
    await settle();
    const real = server.talk('a').messages.map(message => message.id);
    expect(real).toHaveLength(51);
    expect(page.messages('a').map(message => message.id)).toEqual(real);
  });

  it('says when a page could not be loaded, and loads it later', async () => {
    const { page } = await longTalk();
    page.network.refuseNext('messages', 503);
    const reading = page.store.readBefore('a', 'm-240');
    await settle();
    expect(page.state().problems.get('messages:a')?.key).toBe('chat.page.messagesNotLoadedYet');
    await settle(aWhile);
    await reading;
    await settle();
    expect(page.problems()).toEqual([]);
    expect(numbers(page)).toEqual(range(180, 299));
  });

  it('remembers which parts are open', async () => {
    const { page } = await longTalk(3);
    page.store.unfold('a', 'work-1', true);
    page.store.unfold('a', 'work-2', true);
    page.store.unfold('a', 'work-1', false);
    expect([...page.state().unfolded.get('a')!]).toEqual(['work-2']);
  });
});
