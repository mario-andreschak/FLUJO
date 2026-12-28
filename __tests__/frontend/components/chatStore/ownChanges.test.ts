import { NEW_CHAT } from '@/frontend/chat/store';
import { isUnread } from '@/shared/types/chatPage';
import { aWhile, openWindow, settle, type ChatWindow } from '../../chat/chatWindow';
import { StandInDevice, standInSetup, StandInServer, type StandInNetwork } from '../../chat/standInServer';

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

describe('a mark the page sets by itself', () => {
  it('is not talked about when the server refuses it or is away', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a', finishedAt: 5 });
    const page = await openWindow(server);
    page.network.refuseNext('markChats', 503);
    page.network.refuseNext('markChats', 500);
    const said = jest.fn();
    page.store.subscribe(state => { if (state.problems.size) said(); });
    void page.store.markSeen('a');
    await settle(aWhile);
    expect(page.network.count('markChats')).toBe(2);
    expect(isUnread(page.state().rows.get('a')!)).toBe(true);
    expect(said).not.toHaveBeenCalled();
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

  it('can be undone right before the page goes away, while the deletion has no answer yet', async () => {
    const server = new StandInServer();
    server.addChats(2);
    const page = await openWindow(server);
    page.network.held = [];
    void page.store.deleteChats(['chat-0']);
    void page.store.restoreChats(['chat-0']);
    await settle();
    expect([page.network.count('deleteChats'), page.network.count('restoreChats')]).toEqual([1, 0]);
    window.dispatchEvent(new Event('pagehide'));
    expect([page.network.count('deleteChats'), page.network.count('restoreChats')]).toEqual([1, 1]);
    page.network.release();
    await settle();
    expect(server.wholeList().sort()).toEqual(['chat-0', 'chat-1']);
  });

  it('that waits for its next try is asked for once more when the page goes away', async () => {
    const server = new StandInServer();
    server.addChats(1);
    const page = await openWindow(server);
    page.network.refuseNext('deleteChats', 503);
    void page.store.deleteChats(['chat-0']);
    await settle(1);
    window.dispatchEvent(new Event('pagehide'));
    await settle(1);
    expect(server.wholeList()).toEqual([]);
    page.stop();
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

  it('brings back what the server keeps, with its draft, and says so', async () => {
    const server = new StandInServer();
    server.addChats(3);
    server.undeletable.add('chat-1');
    const page = await openWindow(server);
    for (const chat of ['chat-0', 'chat-1']) page.store.changeDraft(chat, { text: `For ${chat}` });
    await settle();
    const kept = page.store.deleteChats(['chat-0', 'chat-1']);
    expect(page.state().list.order).toEqual(['chat-2']);
    await settle();
    expect(await kept).toEqual(['chat-1']);
    expect(page.state().list.order).toEqual(['chat-2', 'chat-1']);
    expect(page.state().problems.get('delete:chat-1')).toEqual({
      key: 'chat.page.notDeleted', detail: expect.stringContaining('It is still at work.'),
    });
    expect([...page.device.drafts.keys()]).toEqual(['chat-1']);
  });

  describe('a chat whose first message is not with the server yet', () => {
    const offer = 'Send the offer to everybody';
    async function newChat(trouble: (network: StandInNetwork) => void) {
      const server = new StandInServer();
      const page = await openWindow(server);
      trouble(page.network);
      const chat = page.store.startChat({ text: offer, setup: standInSetup });
      page.store.openChat(chat);
      await settle(20);
      return { server, page, chat };
    }
    const offline = (network: StandInNetwork) => { network.offline = true; };

    it.each([
      ['offline', offline],
      ['while the server restarts', (network: StandInNetwork) => network.refuseNext('sendMessage', 503)],
      ['after the server said no', (network: StandInNetwork) => network.refuseNext('sendMessage', 400)],
    ])('%s: the message never goes out', async (_name, trouble) => {
      const { server, page, chat } = await newChat(trouble);
      void page.store.deleteChats([chat]);
      expect(page.state().list.order).toEqual([]);
      page.network.offline = false;
      await settle(aWhile);
      expect(server.gotText(offer)).toBe(false);
      expect(page.state().list.order).toEqual([]);
      expect(page.device.unsent.size).toBe(0);
      expect(page.problems()).toEqual([]);
    });

    it('never goes out after a reload either', async () => {
      const { server, page, chat } = await newChat(offline);
      void page.store.deleteChats([chat]);
      await settle();
      page.stop();
      const after = await openWindow(server, { device: page.device });
      await settle(aWhile);
      expect(server.gotText(offer)).toBe(false);
      expect(after.state().list.order).toEqual([]);
      expect(after.state().drafts.has(NEW_CHAT)).toBe(false);
    });

    it('is deleted on the server when only the answer got lost', async () => {
      const { server, page, chat } = await newChat(network => network.loseNextAnswer('sendMessage'));
      expect(server.wholeList()).toEqual([chat]);
      void page.store.deleteChats([chat]);
      await settle(aWhile);
      expect(server.wholeList()).toEqual([]);
      expect(page.state().list.order).toEqual([]);
    });

    it('comes back with the message in the talk when only the answer got lost', async () => {
      const { server, page, chat } = await newChat(network => network.loseNextAnswer('sendMessage'));
      void page.store.deleteChats([chat]);
      await settle();
      void page.store.restoreChats([chat]);
      await settle(aWhile);
      expect(server.wholeList()).toEqual([chat]);
      expect(page.texts(chat)).toEqual([offer]);
      expect(page.own(chat)).toEqual([]);
      expect(page.device.unsent.size).toBe(0);
    });

    it('stays deleted when another window deleted it before the answer came, also after a reload', async () => {
      const server = new StandInServer();
      const page = await openWindow(server);
      page.network.loseNextAnswer('sendMessage');
      const chat = page.store.startChat({ text: offer, setup: standInSetup });
      await settle(20);
      page.network.offline = true;
      server.breakStreams();
      server.delete([chat]);
      server.forgetWords();
      page.network.offline = false;
      await settle(aWhile);
      expect(page.state().list.order).toEqual([]);
      expect(page.own(chat)).toEqual([[offer, 'failed']]);
      const reloaded = await openWindow(server, { device: page.device });
      expect(reloaded.state().list.order).toEqual([]);
      expect(reloaded.own(chat)).toEqual([[offer, 'failed']]);
      reloaded.store.openChat(chat);
      void reloaded.store.restoreChats([chat]);
      await settle(aWhile);
      expect(reloaded.state().list.order).toEqual([chat]);
      expect(reloaded.texts(chat)).toEqual([offer]);
      expect(reloaded.own(chat)).toEqual([]);
    });

    it('is deleted behind the message when that is under way', async () => {
      const { server, page, chat } = await newChat(network => { network.held = []; });
      void page.store.deleteChats([chat]);
      await settle();
      expect(page.network.count('deleteChats')).toBe(0);
      page.network.release();
      await settle();
      expect(server.wholeList()).toEqual([]);
      expect(page.state().list.order).toEqual([]);
    });

    it('comes back with Undo, and its message waits for the person', async () => {
      const { server, page, chat } = await newChat(offline);
      void page.store.deleteChats([chat]);
      await settle();
      void page.store.restoreChats([chat]);
      expect(page.state().list.order).toEqual([chat]);
      page.network.offline = false;
      await settle(aWhile);
      expect(server.gotText(offer)).toBe(false);
      expect(page.problems()).toEqual([]);
      expect(page.own(chat)).toEqual([[offer, 'failed']]);
      const reloaded = await openWindow(server, { chat, device: page.device });
      expect(reloaded.own()).toEqual([[offer, 'failed']]);
      await page.store.tryAgain(chat, page.content(chat)!.outbox[0].clientId);
      await settle();
      expect(page.texts(chat)).toEqual([offer]);
      expect(page.state().list.order).toEqual(server.wholeList());
    });

    it('has the name and the marks that were given to it meanwhile', async () => {
      const { server, page, chat } = await newChat(offline);
      void page.store.renameChat(chat, 'Offer for June');
      void page.store.markChats([chat], { pinned: true });
      await settle();
      page.network.offline = false;
      await settle(aWhile);
      expect(server.row(chat)).toMatchObject({ title: 'Offer for June', pinned: true });
      expect(page.state().rows.get(chat)).toEqual(server.row(chat));
      expect(page.problems()).toEqual([]);
    });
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

  it('says of a chat whether it was deleted or never was here', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    server.delete(['a']);
    const problemOf = async (chat: string) =>
      (await openWindow(server, { chat })).state().problems.get(`chat:${chat}`)?.key;
    expect(await problemOf('a')).toBe('chat.page.chatDeleted');
    expect(await problemOf('gone')).toBe('chat.page.chatNotHere');
  });
});

describe('a page that goes away', () => {
  /** Its open requests broke off before it hears that it goes. Those it makes then overtake each other. */
  const goAway = async (page: ChatWindow) => {
    page.network.held = [];
    window.dispatchEvent(new Event('pagehide'));
    page.stop();
    page.network.release(held => held.reverse());
    await settle(1);
  };
  const withChats = () => {
    const server = new StandInServer();
    server.addChat({ id: 'a', title: 'Before', messages: [{ id: 'm', role: 'user', content: 'Hello', timestamp: 1 }] });
    server.addChats(3);
    server.addChat({ id: 'failed' });
    server.startRun('failed');
    server.failRun('failed', { message: '402' });
    server.addChat({ id: 'busy' });
    server.startRun('busy');
    server.send('busy', { clientId: 'waits', text: 'Before', when: 'after' });
    return server;
  };

  type Route = Parameters<StandInNetwork['loseNextAnswer']>[0];
  it.each<[string, Route, (store: ChatWindow['store']) => void, (server: StandInServer) => unknown, unknown]>([
    ['the Undo of a deletion', 'deleteChats', (store) => {
      void store.deleteChats(['a', 'chat-0']);
      void store.restoreChats(['a', 'chat-0']);
    }, server => [server.row('a').deletedAt, server.row('chat-0').deletedAt], [undefined, undefined]],
    ['the deletion of a chat that had come back', 'restoreChats', (store) => {
      void store.restoreChats(['a']);
      void store.deleteChats(['a']);
    }, server => server.row('a').deletedAt, expect.any(Number)],
    ['the Undo of archiving', 'markChats', (store) => {
      void store.markChats(['a', 'chat-0'], { archivedAt: 5 });
      void store.markChats(['a', 'chat-0'], { archivedAt: null });
    }, server => [server.row('a').archivedAt, server.row('chat-0').archivedAt], [undefined, undefined]],
    ['the Undo of "Try again"', 'answerMatter', store => store.beginAgain(['failed']).takeBack(['failed']),
      server => server.row('failed').status, 'error'],
    ['the second name', 'renameChat', (store) => {
      void store.renameChat('a', 'One');
      void store.renameChat('a', 'Two');
    }, server => server.row('a').title, 'Two'],
    ['the second setup', 'changeSetup', (store) => {
      void store.changeSetup('a', { ...standInSetup, instructions: 'One' });
      void store.changeSetup('a', { ...standInSetup, instructions: 'Two' });
    }, server => server.talk('a').setup.instructions, 'Two'],
    ['a message that goes to the AI again', 'leaveOut', (store) => {
      void store.leaveOut('a', 'm', true);
      void store.leaveOut('a', 'm', false);
    }, server => Boolean(server.talk('a').messages[0].disabled), false],
    ['the second wording of a message that waits', 'patchMessage', (store) => {
      void store.changeMessage('busy', 'waits', { text: 'One' });
      void store.changeMessage('busy', 'waits', { text: 'Two' });
    }, server => server.talk('busy').outbox[0].text, 'Two'],
  ])('leaves %s as the last word, whether or not the server heard of what came before', async (_name, route, act, found, expected) => {
    for (const isHeard of [true, false]) {
      const server = withChats();
      const page = await openWindow(server, { chat: 'a' });
      if (isHeard) page.network.loseNextAnswer(route);
      else page.network.refuseNext(route, 503);
      act(page.store);
      await settle(1);
      expect(page.network.count(route)).toBe(1);
      await goAway(page);
      expect(found(server)).toEqual(expected);
    }
  });

  it('asks again for the rest of a deletion of which one chat is back', async () => {
    const server = withChats();
    const page = await openWindow(server);
    page.network.refuseNext('deleteChats', 503);
    void page.store.deleteChats(['chat-0', 'chat-1', 'chat-2']);
    void page.store.restoreChats(['chat-1']);
    await settle(1);
    await goAway(page);
    expect(['chat-0', 'chat-1', 'chat-2'].filter(id => server.row(id).deletedAt === undefined)).toEqual(['chat-1']);
  });

  it('asks for both of two changes that set different things', async () => {
    const server = withChats();
    const page = await openWindow(server);
    page.network.refuseNext('markChats', 503);
    void page.store.markChats(['a'], { pinned: true });
    void page.store.markChats(['a'], { archivedAt: 5 });
    await settle(1);
    await goAway(page);
    expect(server.row('a')).toMatchObject({ pinned: true, archivedAt: 5 });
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
    await page.store.emptyTrash({ view: 'deleted' });
    await settle();
    expect(server.wholeList({ view: 'deleted' })).toEqual([]);
    expect(server.wholeList()).toHaveLength(5);
    expect(page.state().list).toMatchObject({ order: [], total: 0 });
  });

  it('of a search deletes only what the search found', async () => {
    const { server, page } = await withTrash();
    const query = { view: 'deleted', q: 'chat-1' } as const;
    page.store.showList(query);
    await settle(200);
    const others = server.wholeList({ view: 'deleted' }).filter(id => !id.startsWith('chat-1'));
    const emptied = page.store.emptyTrash(query);
    expect(page.state().list.order).toEqual([]);
    page.store.showList({ view: 'deleted' });
    await settle();
    await emptied;
    await settle();
    expect(server.wholeList({ view: 'deleted' })).toEqual(others);
    expect(page.state().list.order).toEqual(others.slice(0, page.state().list.order.length));
    expect(page.state().list.total).toBe(others.length);
  });

  it('that is refused leaves them there and says so', async () => {
    const { server, page } = await withTrash();
    page.network.refuseNext('emptyTrash', 403);
    await page.store.emptyTrash({ view: 'deleted' });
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
    const id = await page.store.copyChat('a');
    await settle();
    expect(page.state().rows.get(id!)?.title).toBe(`${page.state().rows.get('a')!.title} 2`);
    expect(server.talk(id!).messages).toEqual(server.talk('a').messages);
  });

  it('is made once, also when the first answer gets lost', async () => {
    const { server, page } = await withTalk();
    page.network.loseNextAnswer('branchChat');
    const copy = page.store.copyChat('a');
    await settle(aWhile);
    expect(page.state().rows.get((await copy)!)?.title).toBe(`${page.state().rows.get('a')!.title} 2`);
    expect(server.wholeList()).toHaveLength(2);
    expect(page.problems()).toEqual([]);
  });

  it('that the server refuses is not made, and that is said', async () => {
    const { server, page } = await withTalk();
    page.network.refuseNext('branchChat', 403);
    expect(await page.store.copyChat('a')).toBeUndefined();
    await settle();
    expect(server.wholeList()).toHaveLength(1);
    expect(page.problems()).toEqual(['copy:a']);
  });
});

describe('a copy that takes long', () => {
  it('is seen on its chat until it is there', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a', messages: [{ id: 'm', role: 'user', content: 'Hello', timestamp: 1 }] });
    const page = await openWindow(server);
    page.network.offline = true;
    const copy = page.store.copyChat('a');
    expect(page.state().doing.get('a')).toBe('copying');
    await settle(aWhile);
    expect(page.problems()).toContain('copy:a');
    expect(page.state().doing.get('a')).toBe('copying');
    page.network.offline = false;
    await settle(aWhile);
    expect(server.talk((await copy)!).messages).toHaveLength(1);
    expect(page.state().doing.size).toBe(0);
    expect(page.problems()).toEqual([]);
  });

  it('is not made of a chat without messages, and that is said in words', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    const page = await openWindow(server);
    expect(await page.store.copyChat('a')).toBeUndefined();
    await settle();
    expect(page.state().problems.get('copy:a')).toEqual({ key: 'chat.page.nothingToCopy' });
    expect(page.state().doing.size).toBe(0);
  });
});

describe('stopping', () => {
  it('is seen on a chat of the list until its work has really ended', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    server.startRun('a');
    server.stopsSlowly = true;
    const page = await openWindow(server);
    await page.store.stopChat('a');
    await settle(aWhile);
    expect(page.state().doing.get('a')).toBe('stopping');
    server.finishRun('a');
    await settle();
    expect(page.state().doing.size).toBe(0);
  });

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

  it.each([
    ['the opened chat', 'a'],
    ['a chat of the list', undefined],
  ])('%s does not end the work that began after it, however late the request is made again', async (_name, chat) => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    server.send('a', { clientId: 'first', text: 'First', when: 'now' });
    const page = await openWindow(server, { chat });
    page.network.loseNextAnswer('stopChat');
    void page.store.stopChat('a');
    await settle(20);
    expect(server.talk('a').run).toBeUndefined();
    server.send('a', { clientId: 'phone', text: 'From the phone', when: 'now' });
    await settle(20);
    expect(page.content('a')?.stopping).toBeUndefined();
    await settle(aWhile);
    expect(page.network.count('stopChat')).toBe(2);
    expect(server.talk('a').run).toBeDefined();
  });

  it('ends the work on a new message before the page has heard that it began', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    const page = await openWindow(server, { chat: 'a' });
    page.network.heldWords = [];
    page.store.send('a', { text: 'Wrong', when: 'now' });
    page.store.send('a', { text: 'And this after it', when: 'after' });
    await settle();
    expect(page.content()?.run).toBeUndefined();
    void page.store.stopChat('a');
    await settle();
    expect(server.talk('a').run).toBeUndefined();
    expect(server.talk('a').outbox).toMatchObject([{ text: 'And this after it', state: 'waiting' }]);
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
