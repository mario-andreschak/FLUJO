import type { ChatPageWord } from '@/shared/types/chatPage';
import { aWhile, openWindow, settle, type ChatWindow } from '../../chat/chatWindow';
import { StandInApiError, StandInServer } from '../../chat/standInServer';

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

/** Longer than a person stops between two letters. */
const aMoment = 200;

const withoutFirst = (words: ChatPageWord[]) => words.slice(1);

/** Lets what is on its way go one leg on, to the server or back. */
async function letGoOn(page: ChatWindow) {
  page.network.release();
  page.network.held = [];
  await settle();
}

describe('the chat list', () => {
  it('has the order, the groups and the numbers of the server', async () => {
    const server = new StandInServer();
    server.addChats(5);
    server.changeRow('chat-1', { pinned: true });
    server.changeRow('chat-2', { status: 'running' });
    const page = await openWindow(server);
    server.ask('chat-3', 'question');
    server.changeRow('chat-0', { lastUserMessageAt: server.now() });
    await settle();
    expect(page.state().list).toMatchObject({
      order: ['chat-3', 'chat-2', 'chat-1', 'chat-0', 'chat-4'],
      needsYou: 1,
      working: 1,
      total: 5,
      more: false,
      loaded: true,
    });
    expect(page.state().list.order).toEqual(server.wholeList());
  });

  it('loads the next page without reading the first one again, whatever changes meanwhile', async () => {
    const server = new StandInServer();
    server.addChats(150);
    const page = await openWindow(server);
    expect(page.state().list).toMatchObject({ total: 150, more: true });
    expect(page.state().list.order).toEqual(server.wholeList().slice(0, 60));
    page.network.held = [];
    const more = page.store.showMore();
    await settle();
    server.changeRow('chat-100', { lastUserMessageAt: server.now() });
    server.changeRow('chat-70', { title: 'Newest word' });
    await settle();
    page.network.release();
    await more;
    await settle();
    expect(page.network.count('list')).toBe(2);
    expect(page.state().list.order).toEqual(server.wholeList().slice(0, page.state().list.order.length));
    expect(page.state().list.order.length).toBeGreaterThanOrEqual(120);
    expect(page.state().rows.get('chat-70')?.title).toBe('Newest word');
    await page.store.showMore();
    await settle();
    expect(page.state().list.order).toEqual(server.wholeList());
    expect(page.state().list.more).toBe(false);
  });

  it('a page that was read before a word does not take the word back', async () => {
    const server = new StandInServer();
    server.addChats(150);
    const page = await openWindow(server);
    const inNextPage = server.wholeList()[70];
    page.network.held = [];
    const more = page.store.showMore();
    await settle();
    page.network.release();
    page.network.held = [];
    await settle();
    server.changeRow(inNextPage, { title: 'Newest word' });
    await settle();
    page.network.release();
    await more;
    await settle();
    expect(page.state().list.order).toContain(inNextPage);
    expect(page.state().rows.get(inNextPage)?.title).toBe('Newest word');
  });

  it('rests when chats change that stand below what is loaded', async () => {
    const server = new StandInServer();
    server.addChats(300);
    const page = await openWindow(server);
    const { order } = page.state().list;
    const asked = page.network.count('list');
    for (let index = 200; index < 250; index += 1) server.changeRow(`chat-${index}`, { title: `Chat ${index}, at work` });
    await settle(aWhile);
    expect(page.state().list.order).toBe(order);
    expect(page.network.count('list')).toBeLessThanOrEqual(asked + 1);
  });

  it('asks once for a page that is asked for twice', async () => {
    const server = new StandInServer();
    server.addChats(150);
    const page = await openWindow(server);
    await Promise.all([page.store.showMore(), page.store.showMore()]);
    expect(page.network.count('list')).toBe(2);
  });

  it('keeps as many chats as before after a gap', async () => {
    const server = new StandInServer();
    server.addChats(200);
    const page = await openWindow(server);
    await page.store.showMore();
    await settle();
    page.network.heldWords = [];
    server.changeRow('chat-150', { title: 'Lost word' });
    server.changeRow('chat-5', { title: 'Second word' });
    page.network.deliver(withoutFirst);
    await settle();
    expect(page.network.count('list')).toBe(3);
    expect(page.state().list.order).toEqual(server.wholeList().slice(0, 120));
    await page.store.showMore();
    await settle();
    expect(page.state().list.order).toEqual(server.wholeList());
    expect(page.state().rows.get('chat-150')?.title).toBe('Lost word');
  });

  it('asks for more chats at once the more there are, so that the end of a long list is near', async () => {
    const server = new StandInServer();
    server.addChats(1_000);
    const page = await openWindow(server);
    while (page.state().list.more) await page.store.showMore();
    expect(page.state().list.order).toEqual(server.wholeList());
    expect(page.network.count('list')).toBe(6);
  });

  it('one gap asks once, and an answer that is older than a word does not win', async () => {
    const server = new StandInServer();
    server.addChats(20);
    const page = await openWindow(server);
    page.network.heldWords = [];
    server.changeRow('chat-0', { title: 'Lost' });
    server.changeRow('chat-0', { title: 'Second' });
    page.network.held = [];
    page.network.deliver(withoutFirst);
    await settle();
    page.network.release();
    page.network.held = [];
    await settle();
    for (let index = 0; index < 20; index += 1) server.changeRow(`chat-${index}`, { title: `Newest ${index}` });
    await settle();
    page.network.release();
    await settle();
    expect(page.network.count('list')).toBe(2);
    expect(page.state().rows.get('chat-7')?.title).toBe('Newest 7');
  });

  it('does not take a chat from far below into the list because it was opened', async () => {
    const server = new StandInServer();
    server.addChats(100);
    const page = await openWindow(server, { chat: 'chat-3' });
    expect(page.state().rows.get('chat-3')).toBeDefined();
    expect(page.state().list.order).not.toContain('chat-3');
    expect(page.state().list.order).toEqual(server.wholeList().slice(0, 60));
    server.changeRow('chat-3', { status: 'running' });
    await settle();
    expect(page.state().list.order[0]).toBe('chat-3');
  });

  it('knows the opened chat again after the list was read again', async () => {
    const server = new StandInServer();
    server.addChats(100);
    const page = await openWindow(server, { chat: 'chat-3' });
    page.network.offline = true;
    server.breakStreams();
    server.changeRow('chat-3', { title: 'Other name' });
    server.forgetWords();
    page.network.offline = false;
    await settle(aWhile);
    expect(page.state().rows.get('chat-3')?.title).toBe('Other name');
    expect(page.state().list.order).toEqual(server.wholeList().slice(0, 60));
  });

  it('knows the opened chat again also when another chat changes while it is read', async () => {
    const server = new StandInServer();
    server.addChats(150);
    const far = server.wholeList()[120];
    const page = await openWindow(server, { chat: far });
    const nextLeg = () => letGoOn(page);
    const opened = page.network.count('openChat');
    page.network.heldWords = [];
    server.changeRow(far, { title: 'Newest word' });
    server.changeRow('chat-1', { title: 'Another chat' });
    page.network.held = [];
    page.network.deliver(words => words.slice(1));
    await settle();
    await nextLeg();
    await nextLeg();
    await nextLeg();
    expect(page.network.count('openChat')).toBe(opened + 1);
    server.changeRow('chat-1', { title: 'And once more' });
    await settle();
    page.network.release();
    await settle();
    expect(page.state().rows.get(far)?.title).toBe('Newest word');
  });

  it('a word about the opened chat counts more than an answer that was on its way', async () => {
    const server = new StandInServer();
    server.addChats(150);
    const far = server.wholeList()[120];
    const page = await openWindow(server, { chat: far });
    page.network.heldWords = [];
    server.changeRow('chat-1', { title: 'Lost' });
    server.changeRow('chat-2', { title: 'Another chat' });
    page.network.held = [];
    page.network.deliver(words => words.slice(1));
    await settle();
    await letGoOn(page);
    await letGoOn(page);
    await letGoOn(page);
    server.changeRow(far, { title: 'Newest word' });
    await settle();
    page.network.release();
    await settle();
    expect(page.state().rows.get(far)?.title).toBe('Newest word');
  });

  it('reads the opened chat again when its answer is older than the list', async () => {
    const server = new StandInServer();
    server.addChats(150);
    const far = server.wholeList()[120];
    const page = await openWindow(server);
    page.network.held = [];
    page.store.openChat(far);
    await settle();
    await letGoOn(page);
    const [arrive] = page.network.held.splice(0, 1);
    page.network.heldWords = [];
    server.changeRow(far, { title: 'Newest word' });
    server.changeRow('chat-1', { title: 'Another chat' });
    page.network.deliver(words => words.slice(1));
    await settle();
    await letGoOn(page);
    await letGoOn(page);
    arrive();
    await settle();
    page.network.release();
    await settle();
    expect(page.state().rows.get(far)?.title).toBe('Newest word');
  });

  it('forgets a chat that is gone for good', async () => {
    const server = new StandInServer();
    server.addChats(3);
    const page = await openWindow(server);
    server.purge('chat-1');
    await settle();
    expect(page.state().list.order).toEqual(['chat-2', 'chat-0']);
    expect(page.state().list.total).toBe(2);
    expect(page.state().rows.has('chat-1')).toBe(false);
  });

  it('shows a search at once from what is known, then all of it, and the whole list again at once', async () => {
    const server = new StandInServer();
    server.addChats(100);
    server.changeRow('chat-1', { title: 'Invoice of May' });
    server.changeRow('chat-99', { title: 'Invoice of June' });
    const page = await openWindow(server);
    page.network.held = [];
    page.store.showList({ q: 'invoice' });
    await settle(aMoment);
    expect(page.state().list).toMatchObject({ order: ['chat-99'], loaded: false });
    page.network.release();
    await settle();
    expect(page.state().list).toMatchObject({ order: ['chat-99', 'chat-1'], loaded: true, total: 2, more: false });
    server.changeRow('chat-50', { title: 'Another invoice' });
    await settle();
    expect(page.state().list.order).toEqual(server.wholeList({ q: 'invoice' }));
    const asked = page.network.count('list');
    page.store.showList({});
    await settle();
    expect(page.state().list.order).toEqual(server.wholeList().slice(0, 60));
    expect(page.network.count('list')).toBe(asked);
  });

  it('a late answer to an older search does not come over the newer one', async () => {
    const server = new StandInServer();
    server.addChats(5);
    const page = await openWindow(server);
    page.network.held = [];
    page.store.showList({ q: 'chat-1' });
    await settle(aMoment);
    page.store.showList({ q: 'chat-2' });
    await settle(aMoment);
    page.network.release(held => held.reverse());
    await settle();
    expect(page.state().list).toMatchObject({ query: { q: 'chat-2' }, order: ['chat-2'] });
  });

  it('asks the server for a search when the person stops typing, not for every letter', async () => {
    const server = new StandInServer();
    server.addChats(100);
    const page = await openWindow(server);
    const asked = page.network.count('list');
    for (const q of ['c', 'ch', 'cha', 'chat-1']) {
      page.store.showList({ q });
      await settle();
    }
    await settle(aMoment);
    expect(page.network.count('list')).toBe(asked + 1);
    expect(page.state().list.order).toEqual(server.wholeList({ q: 'chat-1' }));
  });

  it.each([{ view: 'archived' }, { q: 'chat-1' }] as const)('%j stays there while the list is read again', async query => {
    const server = new StandInServer();
    server.addChats(200);
    for (let index = 0; index < 90; index += 1) server.changeRow(`chat-${index}`, { archivedAt: 5, title: `chat-1 ${index}` });
    const page = await openWindow(server);
    page.store.showList({ view: 'all', ...query });
    await settle(aMoment);
    await page.store.showMore();
    await settle();
    const before = page.state().list.order;
    expect(before.length).toBeGreaterThan(60);
    const lengths = new Set<number>();
    page.store.subscribe(state => lengths.add(state.list.order.length));
    const last = before[before.length - 1];
    server.changeRow(last, { title: 'chat-1 has another name' });
    page.network.held = [];
    server.restart();
    for (let leg = 0; leg < 12; leg += 1) await letGoOn(page);
    page.network.release();
    await settle(aWhile);
    expect(page.state().list.order).toEqual(before);
    expect(page.state().rows.get(last)?.title).toBe('chat-1 has another name');
    expect(page.network.count('list')).toBeGreaterThan(3);
    expect([...lengths]).toEqual([before.length]);
  });

  it('is read again also when the server cannot answer the search that is shown', async () => {
    const server = new StandInServer();
    server.addChats(5);
    const page = await openWindow(server);
    page.store.showList({ q: 'chat-1' });
    await settle(aMoment);
    server.changeRow('chat-0', { title: 'Other name' });
    const { list } = server;
    jest.spyOn(server, 'list').mockImplementation(query => {
      if (query.q) throw new StandInApiError('The search is broken.', 500);
      return list.call(server, query);
    });
    server.restart();
    await settle(aWhile);
    expect(page.state().rows.get('chat-0')?.title).toBe('Other name');
    page.store.showList({});
    await settle();
    expect(page.state().list.order).toEqual(server.wholeList());
  });

  it('shows archived and deleted chats with their own order', async () => {
    const server = new StandInServer();
    server.addChats(4);
    const page = await openWindow(server);
    await page.store.markChats(['chat-0', 'chat-1'], { archivedAt: 5 });
    await page.store.deleteChats(['chat-2']);
    await settle();
    expect(page.state().list.order).toEqual(['chat-3']);
    page.store.showList({ view: 'archived' });
    await settle();
    expect(page.state().list.order).toEqual(['chat-1', 'chat-0']);
    page.store.showList({ view: 'deleted' });
    await settle();
    expect(page.state().list.order).toEqual(['chat-2']);
  });

  it('keeps the same objects for everything that did not change', async () => {
    const server = new StandInServer();
    server.addChats(30);
    const page = await openWindow(server);
    const before = page.state();
    server.changeRow('chat-3', { activity: 'Reading' });
    await settle();
    const after = page.state();
    expect(after.list).toBe(before.list);
    expect(after.chats).toBe(before.chats);
    expect(after.matters).toBe(before.matters);
    expect([...after.rows].filter(([id, row]) => before.rows.get(id) !== row).map(([id]) => id)).toEqual(['chat-3']);
  });

  it('reads the helpers of a chat', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    server.addChat({ id: 'helper', parentConversationId: 'a' });
    const page = await openWindow(server);
    expect(page.state().list.order).toEqual(['a']);
    expect((await page.store.helpersOf('a'))?.map(helper => helper.id)).toEqual(['helper']);
  });

  it('says when the server refuses the helpers of a chat, until they are there', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    const page = await openWindow(server);
    page.network.refuseNext('helpers', 403, 'Not yours');
    expect(await page.store.helpersOf('a')).toBeUndefined();
    await settle();
    expect(page.state().problems.get('helpers:a')).toEqual({ key: 'chat.page.helpersNotLoaded', detail: 'Not yours' });
    await page.store.helpersOf('a');
    await settle();
    expect(page.problems()).toEqual([]);
  });
});
