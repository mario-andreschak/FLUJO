import { chatStateOf, type ChatPageWord } from '@/shared/types/chatPage';
import { chatsThatAsk } from '@/frontend/chat/goesOn';
import { createChatStore, mattersOf } from '@/frontend/chat/store';
import { aWhile, giveRoom, openWindow, settle } from '../../chat/chatWindow';
import { StandInServer } from '../../chat/standInServer';
import { standInLocks, windowsWithoutLocks } from '../../../helpers/windowLocks';

beforeEach(() => {
  jest.useFakeTimers();
  standInLocks();
});
afterEach(() => jest.useRealTimers());

const without = (index: number) => (words: ChatPageWord[]) => words.filter((_word, at) => at !== index);

describe('a chat follows the server', () => {
  it('keeps an already-read chat visible while it catches up after many others', async () => {
    const server = new StandInServer();
    server.addChats(12);
    server.addMessage('chat-0', { id: 'read', content: 'Already read' });
    const page = await openWindow(server, { chat: 'chat-0' });
    expect(page.texts()).toEqual(['Already read']);
    for (let index = 1; index < 12; index += 1) {
      page.store.openChat(`chat-${index}`);
      await settle();
    }
    server.addMessage('chat-0', { id: 'new', content: 'Came meanwhile' });
    page.store.openChat('chat-0');
    expect(page.texts('chat-0')).toEqual(['Already read']);
    await settle();
    expect(page.texts('chat-0')).toEqual(['Already read', 'Came meanwhile']);
    expect(page.network.count('openChat')).toBe(12);
  });

  it('lets go of the chats opened longest ago when they fill too much, also of one that grew while it was open or still works', async () => {
    giveRoom(5_000);
    const server = new StandInServer();
    server.addChats(6);
    const words = 'word '.repeat(200);
    for (const chat of ['chat-0', 'chat-2', 'chat-3', 'chat-4', 'chat-5']) server.addMessage(chat, { id: `of-${chat}`, content: words });
    server.startRun('chat-0');
    const page = await openWindow(server, { chat: 'chat-0' });
    const visit = async (chat: string) => {
      page.store.openChat(chat);
      await settle();
    };
    const kept = () => [...page.state().chats.keys()].sort();

    await visit('chat-1');
    server.addMessage('chat-1', { id: 'long', content: words.repeat(6) });
    await settle();
    expect(kept()).toEqual(['chat-0', 'chat-1']);
    await visit('chat-2');
    expect(kept()).toEqual(['chat-2']);

    for (const chat of ['chat-3', 'chat-4', 'chat-5']) await visit(chat);
    expect(kept()).toEqual(['chat-2', 'chat-3', 'chat-4', 'chat-5']);
    await visit('chat-2');
    server.addMessage('chat-2', { id: 'more', content: words.repeat(3) });
    await settle();
    await visit('chat-0');
    expect(kept()).toEqual(['chat-0', 'chat-2']);
  });

  it('shows what the AI writes, its steps and the finished message', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    const page = await openWindow(server, { chat: 'a' });
    server.startRun('a');
    server.callTool('a', 'call-1');
    server.write('a', 'answer', 'Hello ');
    server.write('a', 'answer', 'there');
    await settle();
    expect(page.content()?.open?.content).toBe('Hello there');
    expect(page.content()?.run).toEqual(server.talk('a').run);
    server.finishTool('a', 'call-1');
    server.finishWriting('a');
    server.finishRun('a');
    await settle();
    expect(page.texts()).toEqual(['Hello there']);
    expect(page.content()).toMatchObject({ open: undefined, run: undefined });
  });

  it('keeps words that arrive while the chat is read again', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    const page = await openWindow(server, { chat: 'a' });
    page.network.heldWords = [];
    server.write('a', 'x', 'a ');
    server.write('a', 'x', 'b ');
    page.network.held = [];
    page.network.deliver(without(0));
    await settle();
    expect(page.network.count('openChat')).toBe(2);
    page.network.release();
    page.network.held = [];
    await settle();
    server.write('a', 'x', 'c ');
    server.write('a', 'x', 'd');
    await settle();
    page.network.release();
    await settle();
    expect(page.content()?.open?.content).toBe('a b c d');
    expect(page.network.count('openChat')).toBe(2);
  });

  it('does not count a word twice', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    const page = await openWindow(server, { chat: 'a' });
    page.network.heldWords = [];
    server.write('a', 'x', 'one ');
    server.write('a', 'x', 'two');
    page.network.deliver(words => [...words, ...words]);
    await settle();
    expect(page.content()?.open?.content).toBe('one two');
  });

  it('takes a server that started anew as the truth, also with lower numbers', async () => {
    const server = new StandInServer();
    server.addChats(3);
    const page = await openWindow(server, { chat: 'chat-0' });
    server.startRun('chat-0');
    for (let index = 0; index < 20; index += 1) server.write('chat-0', 'x', `${index} `);
    await settle();
    server.restart();
    server.changeRow('chat-1', { title: 'After the restart' });
    server.addMessage('chat-0', { id: 'new', content: 'New life' });
    await settle(aWhile);
    expect(page.content()?.open).toBeUndefined();
    expect(page.content()?.run).toBeUndefined();
    expect(page.texts()).toEqual(['New life']);
    expect(page.state().rows.get('chat-1')?.title).toBe('After the restart');
    server.write('chat-0', 'y', 'goes on');
    await settle();
    expect(page.content()?.open?.content).toBe('goes on');
  });

  it('reads again when the server gives numbers of the last life for something else', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    const page = await openWindow(server, { chat: 'a' });
    server.write('a', 'x', 'lost ');
    server.write('a', 'x', 'words');
    await settle();
    server.restart();
    server.write('a', 'z', 'other ');
    server.write('a', 'z', 'words ');
    server.write('a', 'z', 'now');
    await settle(aWhile);
    expect(page.content()?.open).toMatchObject({ id: 'z', content: 'other words now' });
  });

  it('shows no message before the AI has written something', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    server.startRun('a');
    const page = await openWindow(server, { chat: 'a' });
    server.write('a', 'answer', '');
    await settle();
    expect(page.content()?.open).toBeUndefined();
    server.write('a', 'answer', 'Hel');
    await settle();
    expect(page.content()?.open?.content).toBe('Hel');
  });

  it('leaves the answer alone when helpers write', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    const page = await openWindow(server, { chat: 'a' });
    server.startRun('a');
    server.write('a', 'mine', 'My answer');
    server.event('a', { type: 'subflow:start', depth: 1, laneRun: 'node-2', laneIndex: 0, laneTitle: 'Tests', laneConversationId: 'helper-1' });
    server.event('a', { type: 'model:delta', depth: 1, messageId: 'helper-message', kind: 'text', delta: 'Helper text' });
    server.event('a', { type: 'message', depth: 1, message: { id: 'helper-message', role: 'assistant', content: 'Helper text', timestamp: 5 } });
    server.event('a', { type: 'tool:call', depth: 1, toolCallId: 'helper-tool', name: 'Bash', args: '{}' });
    server.event('a', { type: 'run:done', depth: 1, status: 'completed' });
    await settle();
    expect(page.content()?.open?.content).toBe('My answer');
    expect(page.texts()).toEqual([]);
    expect(page.content()?.run?.steps).toEqual([
      expect.objectContaining({ helperChat: 'helper-1', helperName: 'Tests', state: 'working' }),
    ]);
    server.event('a', { type: 'subflow:done', depth: 1, laneRun: 'node-2', laneIndex: 0, status: 'completed' });
    await settle();
    expect(page.content()?.run?.steps).toEqual([
      expect.objectContaining({ helperChat: 'helper-1', state: 'done' }),
    ]);
  });

  it('shows a helper that is asked a second time as working again', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    const page = await openWindow(server, { chat: 'a' });
    server.startRun('a');
    const helper = { depth: 1, node: { nodeId: 'node-5', nodeName: 'Check' }, subflowId: 'check' };
    server.event('a', { type: 'subflow:start', ...helper });
    server.event('a', { type: 'subflow:done', ...helper, status: 'completed' });
    await settle();
    expect(page.content()?.run?.steps).toMatchObject([{ state: 'done' }]);
    server.event('a', { type: 'subflow:start', ...helper });
    await settle();
    expect(page.content()?.run?.steps).toMatchObject([{ state: 'working', endedAt: undefined }]);
  });

  it('keeps a message in the talk that only left the memory of the AI', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    for (const id of ['one', 'two', 'three']) server.addMessage('a', { id });
    const page = await openWindow(server, { chat: 'a' });
    server.leaveMemory('a', 1);
    server.addMessage('a', { id: 'four' });
    await settle();
    expect(page.texts()).toEqual(['one', 'two', 'three', 'four']);
    expect(page.network.count('openChat')).toBe(1);
  });

  it('takes messages out that the person took out of the chat, also when the saved log says so', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    for (const id of ['one', 'two', 'three']) server.addMessage('a', { id });
    const page = await openWindow(server, { chat: 'a' });
    server.takeOutOfChat('a', 2);
    server.addMessage('a', { id: 'other' });
    await settle();
    expect(page.texts()).toEqual(['one', 'other']);
  });

  it('says that FLUJO waits for the AI only until the run goes on', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    const page = await openWindow(server, { chat: 'a' });
    server.startRun('a');
    server.event('a', { type: 'recovery:retry', attempt: 1, retryAt: 99, failure: {} });
    await settle();
    expect(page.content()?.run?.retryAt).toBe(99);
    expect(chatStateOf(page.state().rows.get('a')!)).toBe('working');
    server.write('a', 'x', 'Back');
    await settle();
    expect(page.content()?.run?.retryAt).toBeUndefined();
    server.finishRun('a');
    await settle();
    expect(chatStateOf(page.state().rows.get('a')!)).toBe('done');
  });

  it('shows a kept chat at once and catches up with what happened meanwhile', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a', messages: [{ id: 'm', role: 'user', content: 'First', timestamp: 1 }] });
    server.addChat({ id: 'b' });
    const page = await openWindow(server, { chat: 'a' });
    page.store.openChat('b');
    await settle();
    server.startRun('a');
    server.send('a', { clientId: 'phone', text: 'From the phone', when: 'after' });
    server.changeSetup('a', { answerer: { kind: 'ai', id: 'new', name: 'New AI' }, apps: [], level: 'ask' });
    page.network.held = [];
    page.store.openChat('a');
    await settle();
    expect(page.texts('a')).toEqual(['First']);
    page.network.release();
    await settle();
    expect(page.own('a')).toEqual([['From the phone', 'waiting']]);
    expect(page.content('a')?.setup?.answerer.name).toBe('New AI');
    expect(page.network.count('openChat')).toBe(2);
  });

  it('reads a chat again that became another one', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    for (const id of ['one', 'two', 'three']) server.addMessage('a', { id });
    const page = await openWindow(server, { chat: 'a' });
    server.goBack('a', 2);
    server.addMessage('a', { id: 'other' });
    await settle();
    expect(page.texts()).toEqual(['one', 'other']);
  });

  it('does not believe an answer from before the chat became another one', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    for (const id of ['one', 'two', 'three']) server.addMessage('a', { id });
    const page = await openWindow(server, { chat: 'a' });
    page.network.heldWords = [];
    server.addMessage('a', { id: 'four' });
    server.addMessage('a', { id: 'five' });
    page.network.held = [];
    page.network.deliver(words => words.slice(1));
    await settle();
    page.network.release();
    page.network.held = [];
    await settle();
    server.goBack('a', 4);
    await settle();
    page.network.release();
    await settle();
    expect(page.texts()).toEqual(['one']);
  });

  it('notices what happened between the reading of a copy and the beginning of the stream', async () => {
    const server = new StandInServer();
    server.addChats(2);
    const page = await openWindow(server);
    const api = page.network.api();
    page.stop();
    const late = createChatStore({
      ...api,
      stream(request, handlers) {
        server.addMessage('chat-0', { id: 'between' });
        server.changeRow('chat-1', { title: 'Between' });
        server.ask('chat-1', 'between');
        return api.stream(request, handlers);
      },
    }, page.device.storage());
    late.openChat('chat-0');
    void late.start();
    await settle();
    expect(late.getState().chats.get('chat-0')?.pages.flatMap(({ messages }) => messages)).toHaveLength(1);
    expect(late.getState().rows.get('chat-1')?.title).toBe('Between');
    expect([...late.getState().matters.keys()]).toEqual(['between']);
  });

  it('notices with the next ping that a word got lost, although nothing else happens', async () => {
    const server = new StandInServer();
    server.addChats(2);
    const page = await openWindow(server, { chat: 'chat-0' });
    page.network.heldWords = [];
    server.addMessage('chat-0', { id: 'lost' });
    server.changeRow('chat-1', { title: 'Lost' });
    server.ask('chat-1', 'lost');
    page.network.deliver(() => []);
    await settle();
    expect(page.messages()).toEqual([]);
    await settle(server.pingEvery);
    expect(page.messages()).toHaveLength(1);
    expect(page.state().rows.get('chat-1')?.title).toBe('Lost');
    expect([...page.state().matters.keys()]).toEqual(['lost']);
    const asked = page.network.count('openChat') + page.network.count('list') + page.network.count('needsYou');
    await settle(server.pingEvery * 3);
    expect(page.network.count('openChat') + page.network.count('list') + page.network.count('needsYou')).toBe(asked);
  });

  it('a ping about the chat before does not make the opened chat be read twice', async () => {
    const server = new StandInServer();
    server.addChats(2);
    for (const id of ['one', 'two', 'three']) server.addMessage('chat-0', { id });
    const page = await openWindow(server, { chat: 'chat-1' });
    page.store.openChat('chat-0');
    await settle();
    page.store.openChat('chat-1');
    page.network.say({ type: 'ping', data: { now: Date.now(), from: { chat: server.openChat('chat-0', {}).at.chat } } });
    await settle();
    expect(page.network.count('openChat')).toBe(2);
  });

  it('uses one stream for the list, what needs the person and the opened chat', async () => {
    const server = new StandInServer();
    server.addChats(2);
    const page = await openWindow(server, { chat: 'chat-0' });
    expect(server.streams).toBe(1);
    page.store.openChat('chat-1');
    await settle();
    expect(server.streams).toBe(1);
    expect(page.network.lastRequests.at(-1)).toMatchObject({ list: 2, chat: 'chat-1', from: 0 });
    page.stop();
    expect(server.streams).toBe(0);
  });

  it('reads its list once, also when the browser lets it keep watch only afterwards', async () => {
    const { locks } = navigator;
    const letIn: Array<() => void> = [];
    const request = (...wish: Parameters<LockManager['request']>) =>
      new Promise(resolve => letIn.push(() => resolve(locks.request(...wish))));
    Object.defineProperty(navigator, 'locks', { configurable: true, value: { request } });
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    const page = await openWindow(server);
    for (const come of letIn) come();
    await settle();
    expect(page.state().keepsWatch).toBe(true);
    expect(page.network.count('list')).toBe(1);
  });
});

describe.each([
  ['with the locks of the browser', standInLocks],
  ['at an address that is not encrypted', windowsWithoutLocks],
])('a page nobody sees, %s', (_, prepare) => {
  beforeEach(prepare);
  afterEach(() => jest.restoreAllMocks());

  it('still knows what comes, also when it was hidden while the AI wrote', async () => {
    const visibility = jest.spyOn(document, 'visibilityState', 'get');
    const paint = jest.spyOn(window, 'requestAnimationFrame');
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    server.startRun('a');
    const page = await openWindow(server, { chat: 'a' });
    await settle(1_000);
    paint.mockReturnValue(1);
    server.write('a', 'answer', 'one ');
    await settle();
    expect(page.content()?.open).toBeUndefined();
    visibility.mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    server.write('a', 'answer', 'two');
    server.finishWriting('a');
    server.ask('a', 'question');
    await settle();
    expect(page.texts()).toEqual(['one two']);
    expect([...page.state().matters.keys()]).toEqual(['question']);
    expect(page.state().list.needsYou).toBe(1);
  });

  it('leaves the few connections of the browser to the windows somebody looks at, and knows everything when it is seen again', async () => {
    const visibility = jest.spyOn(document, 'visibilityState', 'get');
    const showWindows = (state: DocumentVisibilityState) => {
      visibility.mockReturnValue(state);
      document.dispatchEvent(new Event('visibilitychange'));
      return settle();
    };
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    const pages = [];
    for (let opened = 0; opened < 8; opened += 1) pages.push(await openWindow(server, { chat: 'a' }));
    await settle(1_000);
    expect(server.streams).toBe(8);
    await showWindows('hidden');
    expect(server.streams).toBe(1);
    expect(pages.map(page => page.state().keepsWatch)).toEqual([true, ...Array(7).fill(false)]);
    server.ask('a', 'question');
    await settle();
    expect(pages.map(page => page.state().list.needsYou)).toEqual([1, ...Array(7).fill(0)]);
    await showWindows('visible');
    expect(server.streams).toBe(8);
    expect(pages.map(page => page.state().list.needsYou)).toEqual(Array(8).fill(1));
  });

  it('another window keeps watch when the one that did is closed, and it knows what happened until then', async () => {
    const visibility = jest.spyOn(document, 'visibilityState', 'get');
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    const first = await openWindow(server);
    await settle(1_000);
    const second = await openWindow(server);
    visibility.mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    server.ask('a', 'question');
    await settle();
    expect(second.state().list.needsYou).toBe(0);
    const learned: number[] = [];
    second.store.subscribe(() => { if (second.state().keepsWatch) learned.push(second.state().list.needsYou); });
    first.stop();
    await settle(1_000);
    expect(second.state().keepsWatch).toBe(true);
    expect(learned[0]).toBe(1);
    expect(server.streams).toBe(1);
  });
});

describe('when the connection breaks', () => {
  it('says so at once and does not ask in a tight loop', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    const page = await openWindow(server, { chat: 'a' });
    expect(page.state().connected).toBe(true);
    page.network.offline = true;
    server.breakStreams();
    await settle();
    expect(page.state().connected).toBe(false);
    const before = page.network.count('stream');
    await settle(aWhile);
    expect(page.network.count('stream') - before).toBeLessThan(10);
    page.network.offline = false;
    window.dispatchEvent(new Event('online'));
    await settle();
    expect(page.state().connected).toBe(true);
  });

  it('notices a stream that stays open but is silent', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    const page = await openWindow(server, { chat: 'a' });
    await settle(server.pingEvery * 5);
    expect(page.network.count('stream')).toBe(2);
    server.silent = true;
    server.write('a', 'x', 'unheard');
    await settle(server.pingEvery * 3);
    expect(page.state().connected).toBe(false);
    server.silent = false;
    await settle(aWhile);
    expect(page.content()?.open?.content).toBe('unheard');
  });

  it('goes on with a half answer at once when the device wakes up and the stream from before is dead', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    server.startRun('a');
    const page = await openWindow(server, { chat: 'a' });
    server.write('a', 'answer', 'half ');
    await settle();
    server.silent = true;
    server.write('a', 'answer', 'an answer');
    await settle(5_000);
    server.silent = false;
    expect(page.content()?.open?.content).toBe('half ');
    document.dispatchEvent(new Event('visibilitychange'));
    await settle(1_000);
    expect(page.content()?.open?.content).toBe('half an answer');
  });

  it('goes on at once when FLUJO is back after minutes, also while a try still waits for an answer', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    server.startRun('a');
    const page = await openWindow(server, { chat: 'a' });
    server.silent = true;
    server.write('a', 'answer', 'Written meanwhile');
    await settle(5 * 60_000);
    const tries = page.network.count('stream');
    while (page.network.count('stream') === tries) await settle(1_000);
    await settle(3_000);
    server.silent = false;
    window.dispatchEvent(new Event('online'));
    await settle(2_000);
    expect(page.state().connected).toBe(true);
    expect(page.content()?.open?.content).toBe('Written meanwhile');
  });

  it('fetches what happened meanwhile: messages, waiting messages, setup, questions', async () => {
    const server = new StandInServer();
    server.addChats(2);
    const page = await openWindow(server, { chat: 'chat-0' });
    page.network.offline = true;
    server.breakStreams();
    await settle();
    server.addMessage('chat-0', { id: 'm', content: 'Missed' });
    server.startRun('chat-0');
    server.send('chat-0', { clientId: 'phone', text: 'Later', when: 'after' });
    server.changeSetup('chat-0', { answerer: { kind: 'agent', id: 'x', name: 'Agent X' }, apps: [], level: 'never' });
    server.ask('chat-1', 'question');
    page.network.offline = false;
    await settle(aWhile);
    expect(page.texts()).toEqual(['Missed']);
    expect(page.own()).toEqual([['Later', 'waiting']]);
    expect(page.content()?.setup?.answerer.name).toBe('Agent X');
    expect([...page.state().matters.keys()]).toEqual(['question']);
    expect(page.problems()).toEqual([]);
  });

  it('reads everything again when the server cannot say what was missed', async () => {
    const server = new StandInServer();
    server.addChats(2);
    const page = await openWindow(server, { chat: 'chat-0' });
    page.network.offline = true;
    server.breakStreams();
    await settle();
    server.addMessage('chat-0', { id: 'm', content: 'Missed' });
    server.changeRow('chat-1', { title: 'Renamed' });
    server.ask('chat-1', 'question');
    server.forgetWords();
    page.network.offline = false;
    await settle(aWhile);
    expect(page.texts()).toEqual(['Missed']);
    expect(page.state().rows.get('chat-1')?.title).toBe('Renamed');
    expect([...page.state().matters.keys()]).toEqual(['question']);
  });

  it('asks again for everything that did not load, and takes the signs away', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    server.ask('a', 'question');
    const page = await openWindow(server, {
      chat: 'a',
      prepare(network) {
        for (const route of ['list', 'needsYou', 'openChat'] as const) network.refuseNext(route, 503);
      },
    });
    expect(page.problems().sort()).toEqual(['chat:a', 'list', 'matters']);
    await settle(aWhile);
    expect(page.problems()).toEqual([]);
    expect(page.state().list.order).toEqual(['a']);
    expect(page.content()?.setup).toBeDefined();
  });

  it('asks again for an answer that went over the broken connection', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    const page = await openWindow(server);
    page.network.held = [];
    page.store.openChat('a');
    await settle();
    page.network.held = undefined;
    server.breakStreams();
    await settle(aWhile);
    expect(page.content('a')?.setup).toBeDefined();
  });

  it('stops for good when the page is left, and can start again', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    const page = await openWindow(server, { chat: 'a' });
    page.stop();
    const stop = page.store.start();
    await settle();
    expect(server.streams).toBe(1);
    server.write('a', 'x', 'still here');
    await settle();
    expect(page.content()?.open?.content).toBe('still here');
    stop();
    await settle(aWhile);
    expect(server.streams).toBe(0);
  });
});

describe('what needs the person', () => {
  it('stands in the chat, also when nothing was heard of the run that asks', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    const page = await openWindow(server, { chat: 'a' });
    page.network.heldWords = [];
    server.startRun('a');
    server.ask('a', 'approval', { kind: 'approval' });
    page.network.deliver(words => words.filter(word => word.type === 'matters'));
    await settle();
    expect(mattersOf(page.state(), 'a').map(matter => matter.id)).toEqual(['approval']);
  });

  it('an older word does not bring an answered question back', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    const page = await openWindow(server, { chat: 'a' });
    page.network.heldWords = [];
    server.ask('a', 'question');
    server.answer('question', { action: 'answer' });
    page.network.deliver(words => [...words, ...words]);
    await settle();
    expect([...page.state().matters.keys()]).toEqual([]);
  });

  it('shows and answers the questions of the opened chat while the others cannot be loaded', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    server.ask('a', 'question');
    const page = await openWindow(server, {
      chat: 'a',
      prepare: network => { for (let index = 0; index < 50; index += 1) network.refuseNext('needsYou', 503); },
    });
    expect(mattersOf(page.state(), 'a').map(matter => matter.id)).toEqual(['question']);
    await page.store.answerMatter('question', { action: 'answer', answers: [['Yes']] });
    expect(server.openMatters()).toEqual([]);
  });

  it('shows a question of a helper in the chat and in the chat of the helper', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    server.addChat({ id: 'helper', parentConversationId: 'a' });
    server.ask('a', 'question', { helper: 'helper' });
    const page = await openWindow(server);
    expect(mattersOf(page.state(), 'a')).toHaveLength(1);
    expect(mattersOf(page.state(), 'helper')).toHaveLength(1);
  });

  it('has a row for each chat on a linked machine that waits, and no row when nothing waits there', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    const studio = { id: 'm_studio', name: 'Studio' };
    const page = await openWindow(server);
    server.askElsewhere(studio, 'trip', 'day', { text: 'Which day?' });
    server.askElsewhere(studio, 'trip', 'place', { kind: 'approval', text: 'book' });
    await settle();
    expect(page.state().rows.get('m_studio~trip')).toMatchObject({
      title: 'trip', waitingFor: 'question', waitingText: 'Which day?', machine: 'Studio', elsewhere: studio,
    });
    await page.store.answerMatter('m_studio~day', { action: 'answer', answers: [['Friday']] });
    expect(page.state().rows.get('m_studio~trip')).toMatchObject({ waitingFor: 'approval', waitingText: 'book' });
    server.askElsewhere(studio, 'trip', 'step', { kind: 'task', text: 'May it be sent?', options: { mode: 'approval' } });
    await page.store.answerMatter('m_studio~place', { action: 'approve' });
    await settle();
    expect(page.state().rows.get('m_studio~trip')).toMatchObject({ waitingFor: 'question', waitingText: 'May it be sent?' });
    await page.store.answerMatter('m_studio~step', { action: 'approve' });
    expect([...page.state().rows.keys()]).toEqual(['a']);
  });

  it('does not count a try of an agent on a linked machine among what needs the person', async () => {
    const server = new StandInServer();
    const studio = { id: 'm_studio', name: 'Studio' };
    const page = await openWindow(server);
    server.askElsewhere(studio, 'trip', 'day');
    server.askElsewhere(studio, 'try', 'good', { isTry: true });
    await settle();
    expect(chatsThatAsk(page.state()).map(({ chat }) => chat)).toEqual(['m_studio~trip']);
  });

  it('keeps the row of a chat whose machine is away once all is answered', async () => {
    const server = new StandInServer();
    const studio = { id: 'm_studio', name: 'Studio', knownAt: 1 };
    const page = await openWindow(server);
    server.askElsewhere(studio, 'trip', 'day', { title: 'Review', chatTitle: 'Trip' });
    await settle();
    await page.store.answerMatter('m_studio~day', { action: 'answer', answers: [['Friday']] });
    await settle();
    const row = page.state().rows.get('m_studio~trip');
    expect(row).toMatchObject({ title: 'Trip', elsewhere: { ...studio, isAnswered: true } });
    expect(row).not.toHaveProperty('waitingFor');
  });

  it('says on which machine the person answered already, also when the answer was the same', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    server.ask('a', 'question');
    const page = await openWindow(server, { chat: 'a' });
    page.network.heldWords = [];
    const yes = { action: 'answer', answers: [['Yes']] } as const;
    server.answer('question', yes as never, 'Laptop');
    await page.store.answerMatter('question', yes as never);
    await settle();
    expect(page.state().problems.get('matter:question')).toMatchObject({ key: 'chat.page.answeredOn', values: { machine: 'Laptop' } });
  });

  it('says when another window answered first', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    server.ask('a', 'question');
    const page = await openWindow(server, { chat: 'a' });
    page.network.heldWords = [];
    server.answer('question', { action: 'answer', answers: [['Blue']] });
    await page.store.answerMatter('question', { action: 'answer', answers: [['Red']] });
    await settle();
    expect(page.state().problems.get('matter:question')?.key).toBe('chat.page.answeredElsewhere');
    expect([...page.state().matters.keys()]).toEqual([]);
  });
});
