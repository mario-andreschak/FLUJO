import { isUnread } from '@/shared/types/chatPage';
import { aWhile, openWindow, settle } from '../../chat/chatWindow';
import { StandInDevice, standInSetup, StandInServer } from '../../chat/standInServer';

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

const newSetup = { ...standInSetup, answerer: { kind: 'ai' as const, id: 'other', name: 'Other AI' } };

describe('a change of the person', () => {
  it('shows at once and stays while the server says other things', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a', title: 'Before' });
    const page = await openWindow(server, { chat: 'a' });
    page.network.held = [];
    void page.store.renameChat('a', 'After');
    expect(page.state().rows.get('a')?.title).toBe('After');
    server.changeRow('a', { activity: 'Reading' });
    await settle();
    expect(page.state().rows.get('a')).toMatchObject({ title: 'After', activity: 'Reading' });
    page.network.release();
    await settle();
    expect(page.state().rows.get('a')).toEqual(server.row('a'));
    expect(server.row('a').title).toBe('After');
  });

  it('that is refused gives way to what the server says by then', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a', title: 'Before' });
    const page = await openWindow(server, { chat: 'a' });
    page.network.refuseNext('renameChat', 409);
    page.network.refuseNext('renameChat', 409);
    page.network.held = [];
    void page.store.renameChat('a', 'One');
    void page.store.renameChat('a', 'Two');
    server.ask('a', 'question');
    page.network.release();
    await settle();
    expect(page.state().rows.get('a')).toEqual(server.row('a'));
    expect(page.state().problems.get('rename:a')).toEqual({ key: 'chat.page.nameNotSaved', detail: 'No' });
    void page.store.renameChat('a', 'Three');
    await settle();
    expect(page.problems()).toEqual([]);
    expect(server.row('a').title).toBe('Three');
  });

  it.each([
    ['renameChat', 'rename:a', (page: Awaited<ReturnType<typeof openWindow>>) => page.store.renameChat('a', 'New')],
    ['changeSetup', 'setup:a', (page: Awaited<ReturnType<typeof openWindow>>) => page.store.changeSetup('a', newSetup)],
    ['markChats', 'marks:a', (page: Awaited<ReturnType<typeof openWindow>>) => page.store.markChats(['a'], { pinned: true })],
    ['deleteChats', 'delete:a', (page: Awaited<ReturnType<typeof openWindow>>) => page.store.deleteChats(['a'])],
    ['stopChat', 'stop:a', (page: Awaited<ReturnType<typeof openWindow>>) => page.store.stopChat('a')],
    ['answerMatter', 'matter:q', (page: Awaited<ReturnType<typeof openWindow>>) => page.store.answerMatter('q', { action: 'answer' })],
  ] as const)('%s whose answer is lost, or that finds a restarting server, is asked again and ends right', async (route, problem, act) => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    server.ask('a', 'q');
    const page = await openWindow(server, { chat: 'a' });
    page.network.loseNextAnswer(route);
    page.network.refuseNext(route, 503);
    void act(page);
    await settle();
    expect(page.problems()).toEqual([problem]);
    await settle(aWhile);
    expect(page.network.count(route)).toBe(3);
    expect(page.problems()).toEqual([]);
    expect(page.state().rows.get('a')).toEqual(server.row('a'));
    expect(page.content()?.setup).toEqual(server.talk('a').setup);
    expect([...page.state().matters.keys()]).toEqual(server.openMatters());
  });

  it('stays until the copy of this window has it, without a flash of the old value', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a', title: 'Before' });
    const page = await openWindow(server, { chat: 'a' });
    const seen: Array<string | undefined> = [];
    page.store.subscribe(state => seen.push(state.rows.get('a')?.title));
    page.network.heldWords = [];
    await page.store.renameChat('a', 'After');
    await settle();
    page.network.deliver();
    await settle();
    expect(new Set(seen)).toEqual(new Set(['After']));
  });

  it('is given up as soon as a server that started anew has the last word', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a', title: 'Before' });
    const page = await openWindow(server, { chat: 'a' });
    page.network.heldWords = [];
    for (let index = 0; index < 10; index += 1) server.changeRow('a', { activity: `${index}` });
    await page.store.renameChat('a', 'Mine');
    server.restart();
    server.changeRow('a', { title: 'Of another window' });
    page.network.heldWords = undefined;
    await settle(aWhile);
    expect(page.state().rows.get('a')?.title).toBe('Of another window');
  });

  it('several chats can be marked, and read', async () => {
    const server = new StandInServer();
    server.addChats(3);
    server.changeRow('chat-0', { finishedAt: server.now() });
    const page = await openWindow(server);
    expect(isUnread(page.state().rows.get('chat-0')!)).toBe(true);
    void page.store.markSeen('chat-0');
    void page.store.markChats(['chat-0', 'chat-1'], { pinned: true });
    expect(isUnread(page.state().rows.get('chat-0')!)).toBe(false);
    void page.store.markChats(['chat-2'], { pinned: null });
    expect(page.state().rows.get('chat-2')).toEqual(server.row('chat-2'));
    await settle();
    void page.store.markSeen('chat-0');
    expect(page.network.count('markChats')).toBe(3);
    await page.store.markChats(['chat-1'], { pinned: null });
    await settle();
    expect(server.row('chat-0').pinned).toBe(true);
    expect(server.row('chat-1').pinned).toBeUndefined();
    expect([...page.state().rows.values()]).toEqual(expect.arrayContaining([server.row('chat-0'), server.row('chat-1')]));
  });
});

describe('deleting', () => {
  it('takes chats out of the list at once, and Undo brings them back with the draft', async () => {
    const server = new StandInServer();
    server.addChats(3);
    const device = new StandInDevice();
    const page = await openWindow(server, { chat: 'chat-1', device });
    page.store.changeDraft('chat-1', { text: 'Half a thought' });
    await settle();
    void page.store.deleteChats(['chat-0', 'chat-1']);
    expect(page.state().list.order).toEqual(['chat-2']);
    await settle();
    expect(device.drafts.size).toBe(0);
    expect(server.wholeList()).toEqual(['chat-2']);
    void page.store.restoreChats(['chat-0', 'chat-1']);
    expect(page.state().list.order).toEqual(['chat-2', 'chat-1', 'chat-0']);
    await settle();
    expect(page.state().list.order).toEqual(server.wholeList());
    expect(page.state().drafts.get('chat-1')?.text).toBe('Half a thought');
    expect(device.drafts.get('chat-1')?.text).toBe('Half a thought');
  });

  it('a message sent right after Undo goes out when the chat is back', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    const page = await openWindow(server, { chat: 'a' });
    await page.store.deleteChats(['a']);
    await settle();
    page.network.refuseNext('restoreChats', 503);
    void page.store.restoreChats(['a']);
    page.store.send('a', { text: 'Still here', when: 'now' });
    await settle(20);
    expect(page.network.count('sendMessage')).toBe(0);
    await settle(aWhile);
    expect(page.texts()).toEqual(['Still here']);
    expect(page.own()).toEqual([]);
  });

  it('that is refused leaves the chat open and in the list', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a', messages: [{ id: 'm', role: 'user', content: 'Hello', timestamp: 1 }] });
    const page = await openWindow(server, { chat: 'a' });
    page.network.refuseNext('deleteChats', 409);
    await page.store.deleteChats(['a']);
    await settle();
    expect(page.state()).toMatchObject({ openedChat: 'a', list: { order: ['a'] } });
    expect(page.texts()).toEqual(['Hello']);
    expect(page.problems()).toEqual(['delete:a']);
  });

  it.each([
    ['', (server: StandInServer) => { server.delete(['a']); }],
    [' for good', (server: StandInServer) => { server.purge('a'); }],
  ])('in another window%s keeps the talk on the screen and says so', async (_name, remove) => {
    const server = new StandInServer();
    server.addChat({ id: 'a', messages: [{ id: 'm', role: 'user', content: 'Hello', timestamp: 1 }] });
    server.addChat({ id: 'b' });
    const page = await openWindow(server, { chat: 'a' });
    remove(server);
    await settle();
    expect(page.state().list.order).toEqual(['b']);
    expect(page.texts()).toEqual(['Hello']);
    expect(page.state().rows.get('a')?.deletedAt).toBeDefined();
  });

  it('while this window was away keeps the talk on the screen and says so', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a', messages: [{ id: 'm', role: 'user', content: 'Hello', timestamp: 1 }] });
    const page = await openWindow(server, { chat: 'a' });
    page.network.offline = true;
    server.breakStreams();
    server.purge('a');
    server.forgetWords();
    page.network.offline = false;
    await settle(aWhile);
    expect(page.texts()).toEqual(['Hello']);
    expect(page.state().rows.get('a')?.deletedAt).toBeDefined();
    expect(page.state().list.order).toEqual([]);
  });

  it('a chat that is not there says that it was deleted', async () => {
    const page = await openWindow(new StandInServer(), { chat: 'gone' });
    expect(page.state().problems.get('chat:gone')?.key).toBe('chat.page.chatDeleted');
  });
});

describe('emptying the trash', () => {
  const withTrash = async () => {
    const server = new StandInServer();
    server.addChats(80);
    for (let index = 0; index < 75; index += 1) server.changeRow(`chat-${index}`, { deletedAt: 5 });
    const page = await openWindow(server);
    page.store.showList({ view: 'deleted' });
    await settle();
    expect(page.state().list).toMatchObject({ total: 75, more: true });
    return { server, page };
  };

  it('deletes all deleted chats for good, also those further down the list, and no other', async () => {
    const { server, page } = await withTrash();
    await page.store.emptyTrash();
    await settle();
    expect(server.wholeList({ view: 'deleted' })).toEqual([]);
    expect(server.wholeList()).toHaveLength(5);
    expect(page.state().list).toMatchObject({ order: [], total: 0 });
  });

  it('that is refused leaves them there and says so', async () => {
    const { server, page } = await withTrash();
    page.network.refuseNext('emptyTrash', 403);
    await page.store.emptyTrash();
    await settle();
    expect(page.state().list.order).toEqual(server.wholeList({ view: 'deleted' }).slice(0, 60));
    expect(page.problems()).toEqual(['delete']);
  });
});

describe('a copy of a chat', () => {
  const withTalk = async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a', messages: [{ id: 'm', role: 'user', content: 'Hello', timestamp: 1 }] });
    return { server, page: await openWindow(server) };
  };

  it('has the whole talk and its own name', async () => {
    const { server, page } = await withTalk();
    expect(await page.store.copyChat('a', 'A (copy)')).toBe('a-copy');
    await settle();
    expect(page.state().rows.get('a-copy')?.title).toBe('A (copy)');
    expect(server.talk('a-copy').messages).toEqual(server.talk('a').messages);
  });

  it('is asked for once: when nobody answers it is said, not tried again', async () => {
    const { server, page } = await withTalk();
    page.network.loseNextAnswer('copyChat');
    expect(await page.store.copyChat('a', 'A (copy)')).toBeUndefined();
    await settle(aWhile);
    expect(page.network.count('copyChat')).toBe(1);
    expect(server.wholeList()).toHaveLength(2);
    expect(page.problems()).toEqual(['copy:a']);
  });
});

describe('stopping', () => {
  it('shows at once and until the work is over', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    server.startRun('a');
    const page = await openWindow(server, { chat: 'a' });
    page.network.held = [];
    void page.store.stopChat('a');
    expect(page.content()?.stopping).toBe(true);
    server.callTool('a', 'one-more-step');
    await settle();
    expect(page.content()?.stopping).toBe(true);
    page.network.release();
    await settle();
    expect(page.content()).toMatchObject({ run: undefined });
    expect(page.content()?.stopping).toBeUndefined();
  });

  it('shows until the agent has really stopped, not only until the server knows', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    server.startRun('a');
    server.stopsSlowly = true;
    const page = await openWindow(server, { chat: 'a' });
    await page.store.stopChat('a');
    await settle();
    expect(page.content()?.stopping).toBe(true);
    server.finishRun('a');
    await settle();
    expect(page.content()).toMatchObject({ run: undefined });
    expect(page.content()?.stopping).toBeUndefined();
  });

  it('does not wait for a request that is never answered', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    server.startRun('a');
    const page = await openWindow(server, { chat: 'a' });
    page.network.held = [];
    page.store.send('a', { text: 'One more thing', when: 'after' });
    await settle();
    void page.store.stopChat('a');
    await settle();
    page.network.release(([, stop]) => [stop]);
    await settle();
    expect(page.network.count('sendMessage')).toBe(1);
    expect(server.talk('a').run).toBeUndefined();
  });

  it('does not wait behind a message that is still on its way', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    server.startRun('a');
    const page = await openWindow(server, { chat: 'a' });
    page.network.refuseNext('sendMessage', 503);
    page.store.send('a', { text: 'One more thing', when: 'now' });
    await settle();
    void page.store.stopChat('a');
    await settle(20);
    expect(server.talk('a').run).toBeUndefined();
    await settle(aWhile);
    expect(server.talk('a').messages.map(message => message.content)).toEqual(['One more thing']);
    expect(server.talk('a').run).toBeUndefined();
    expect(page.content()?.run).toBeUndefined();
  });
});
