import { createChatStore, messageOf } from '@/frontend/chat/store';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { aWhile, openWindow, settle, type ChatWindow } from '../../chat/chatWindow';
import { StandInDevice, StandInNetwork, StandInServer } from '../../chat/standInServer';

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

const talk = (count: number) => Array.from({ length: count }, (_, index) => ({
  id: `m-${index}`, role: 'assistant', content: `Text ${index}`, timestamp: index + 1,
}) as FlujoChatMessage);

async function longTalk(count = 300, device?: StandInDevice) {
  const server = new StandInServer();
  server.addChat({ id: 'a', messages: talk(count) });
  return { server, page: await openWindow(server, { chat: 'a', device }) };
}

const numbers = (page: ChatWindow) => page.messages('a').map(message => Number(message.id.slice(2)));
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => from + index);
const pagesOf = (page: ChatWindow) => page.content('a')!.pages;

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
    page.store.keepPages('a', pagesOf(page).slice(0, 2));
    await settle();
    expect(numbers(page)).toEqual(range(120, 239));
    expect(pagesOf(page).at(-1)?.after).toBe('m-239');
    await page.store.readAfter('a', 'm-239');
    await settle();
    expect(numbers(page)).toEqual(range(120, 299));
  });

  it('does not put new messages behind a gap', async () => {
    const { server, page } = await longTalk();
    await page.store.readAround('a', 'm-30');
    await settle();
    page.store.keepPages('a', pagesOf(page).slice(0, 1));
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
    page.store.keepPages('a', pagesOf(page).slice(0, 1));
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
