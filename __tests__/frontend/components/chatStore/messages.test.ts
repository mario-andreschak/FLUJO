import {
  createChatStore,
  messagesAtTheEnd,
  NEW_CHAT,
  waitingMessages,
  wordsForAddress,
  type OwnMessage,
} from '@/frontend/chat/store';
import { chatStateOf } from '@/shared/types/chatPage';
import { buildConversationTitle } from '@/utils/shared/conversationTitle';
import { aWhile, giveRoom, openWindow, settle, type ChatWindow } from '../../chat/chatWindow';
import { StandInDevice, standInSetup, StandInServer } from '../../chat/standInServer';

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

const contents = (server: StandInServer, chat = 'a') => server.talk(chat).messages.map(message => message.content);

async function chatWithRun(device?: StandInDevice) {
  const server = new StandInServer();
  server.addChat({ id: 'a' });
  server.startRun('a');
  return { server, page: await openWindow(server, { chat: 'a', device }) };
}

describe('sending', () => {
  it('shows the message at once and once, and empties the box', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    const page = await openWindow(server, { chat: 'a' });
    page.store.changeDraft('a', { text: 'Hello' });
    page.network.held = [];
    page.store.send('a', { text: 'Hello', when: 'now' });
    expect(page.own()).toEqual([['Hello', 'sending']]);
    expect(messagesAtTheEnd(page.content()!)).toHaveLength(1);
    expect(page.state().drafts.has('a')).toBe(false);
    page.network.release();
    await settle();
    expect(page.texts()).toEqual(['Hello']);
    expect(page.own()).toEqual([]);
    expect(page.device.unsent.size).toBe(0);
  });

  it('never shows it twice, also when the answer comes long before the word', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    const page = await openWindow(server, { chat: 'a' });
    const seen: number[] = [];
    page.store.subscribe(state => {
      const { pages, outbox } = state.chats.get('a')!;
      seen.push(outbox.length + pages.flatMap(({ messages }) => messages).length);
    });
    page.network.heldWords = [];
    page.store.send('a', { text: 'Hello', when: 'now' });
    await settle();
    expect(page.own()).toEqual([['Hello', 'waiting']]);
    page.network.deliver();
    await settle();
    expect(page.own()).toEqual([]);
    expect(page.texts()).toEqual(['Hello']);
    expect(new Set(seen)).toEqual(new Set([1]));
  });

  it('shows it once when the word comes before the answer', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    const page = await openWindow(server, { chat: 'a' });
    page.network.held = [];
    page.store.send('a', { text: 'Hello', when: 'now' });
    await settle();
    page.network.release();
    page.network.held = [];
    await settle();
    expect(page.texts()).toEqual(['Hello']);
    expect(page.own()).toEqual([]);
    page.network.release();
    await settle();
    expect(page.texts()).toEqual(['Hello']);
    expect(page.own()).toEqual([]);
  });

  it('two windows end with the order of the server', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    const page = await openWindow(server, { chat: 'a' });
    page.network.heldWords = [];
    server.send('a', { clientId: 'phone', text: 'From the phone', when: 'now' });
    page.store.send('a', { text: 'Mine', when: 'now' });
    await settle();
    page.network.deliver();
    await settle();
    expect(page.texts()).toEqual(['From the phone', 'Mine']);
  });

  it('goes on trying while the server is away, one message after the other', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    const page = await openWindow(server, { chat: 'a' });
    page.network.offline = true;
    server.breakStreams();
    page.store.send('a', { text: 'One', when: 'now' });
    page.store.send('a', { text: 'Two', when: 'now' });
    page.store.send('a', { text: 'Three', when: 'now' });
    await settle(aWhile);
    expect(page.own()).toEqual([['One', 'sending'], ['Two', 'sending'], ['Three', 'sending']]);
    expect(page.content()?.outbox[0].problem?.key).toBe('chat.page.notSentYet');
    page.network.offline = false;
    window.dispatchEvent(new Event('online'));
    await settle();
    expect(contents(server)).toEqual(['One', 'Two', 'Three']);
    expect(page.texts()).toEqual(['One', 'Two', 'Three']);
    expect(page.own()).toEqual([]);
  });

  it.each([408, 423, 429, 500, 502, 503])('a server that answers %i did not say no', async status => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    const page = await openWindow(server, { chat: 'a' });
    page.network.refuseNext('sendMessage', status);
    page.store.send('a', { text: 'Hello', when: 'now' });
    await settle(aWhile);
    expect(contents(server)).toEqual(['Hello']);
    expect(page.problems()).toEqual([]);
  });

  it('a lost answer does not make a second message', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    const page = await openWindow(server, { chat: 'a' });
    page.network.loseNextAnswer('sendMessage');
    page.store.send('a', { text: 'Hello', when: 'now' });
    await settle(aWhile);
    expect(page.network.count('sendMessage')).toBe(2);
    expect(contents(server)).toEqual(['Hello']);
    expect(page.texts()).toEqual(['Hello']);
  });

  it('survives a reload', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    const device = new StandInDevice();
    const before = await openWindow(server, { chat: 'a', device });
    before.network.offline = true;
    before.store.send('a', { text: 'One', when: 'now' });
    before.store.send('a', { text: 'Two', when: 'now' });
    await settle();
    before.stop();
    const after = await openWindow(server, { device });
    await settle();
    expect(contents(server)).toEqual(['One', 'Two']);
    expect(device.unsent.size).toBe(0);
    after.store.openChat('a');
    await settle();
    expect(after.texts('a')).toEqual(['One', 'Two']);
  });

  it('taken out after a reload is taken out on the server too', async () => {
    const { server, page: before } = await chatWithRun();
    const idOf = (text: string) => before.content()!.outbox.find(message => message.text === text)!.clientId;
    before.network.refuseNext('sendMessage', 400);
    before.store.send('a', { text: 'First', when: 'after' });
    await settle();
    before.network.loseNextAnswer('sendMessage');
    before.store.send('a', { text: 'Wrong', when: 'after' });
    await settle(20);
    expect(server.talk('a').outbox).toMatchObject([{ text: 'Wrong' }]);
    void before.store.tryAgain('a', idOf('First'));
    const wrong = idOf('Wrong');
    before.stop();
    before.network.offline = true;
    const after = await openWindow(server, {
      chat: 'a', device: before.device, prepare: network => network.refuseNext('sendMessage', 503),
    });
    expect(after.network.count('sendMessage')).toBe(1);
    void after.store.removeMessage('a', wrong);
    await settle();
    expect(server.talk('a').outbox).toMatchObject([{ text: 'First' }]);
    expect(after.own()).toEqual([['First', 'waiting']]);
  });

  it('taken out before the server could take it never reaches the agent', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    const page = await openWindow(server, { chat: 'a' });
    page.network.refuseNext('sendMessage', 503);
    page.store.send('a', { text: 'Wrong', when: 'now' });
    await settle(20);
    void page.store.removeMessage('a', page.content()!.outbox[0].clientId);
    await settle(aWhile);
    expect(contents(server)).toEqual([]);
    expect(page.own()).toEqual([]);
    expect(page.problems()).toEqual([]);
  });

  it('is not shown as on its way for ever when it is found on this device meanwhile', async () => {
    const device = new StandInDevice();
    device.broken = true;
    const { page } = await chatWithRun(device);
    device.broken = false;
    page.network.held = [];
    page.store.send('a', { text: 'Hello', when: 'after' });
    await settle(aWhile);
    page.network.release();
    await settle();
    expect(page.own()).toEqual([['Hello', 'waiting']]);
  });

  it('goes out although this window had to let go of its chat since', async () => {
    giveRoom(0);
    const server = new StandInServer();
    server.addChats(2);
    const page = await openWindow(server, { chat: 'chat-0' });
    page.network.refuseNext('sendMessage', 503);
    page.store.send('chat-0', { text: 'Hello', when: 'now' });
    page.store.openChat('chat-1');
    await settle();
    expect(page.content('chat-0')?.setup).toBeUndefined();
    expect(page.own('chat-0')).toEqual([['Hello', 'sending']]);
    await settle(aWhile);
    expect(contents(server, 'chat-0')).toEqual(['Hello']);
  });

  it('still sends when this device cannot keep it, and says so', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    const page = await openWindow(server, { chat: 'a' });
    page.device.broken = true;
    page.network.refuseNext('sendMessage', 503);
    page.store.send('a', { text: 'Hello', when: 'now' });
    await settle();
    expect(page.state().problems.get('device')?.key).toBe('chat.page.onlyInThisWindow');
    await settle(aWhile);
    expect(contents(server)).toEqual(['Hello']);
    expect(page.problems()).toEqual([]);
  });
});

describe('the place of a message', () => {
  /** Where the message stood in everything the page painted. */
  function placesOf(page: ChatWindow, text: string): string[] {
    const seen: string[] = [];
    page.store.subscribe(() => {
      const content = page.content()!;
      const isIn = (messages: OwnMessage[]) => messages.some(message => message.text === text);
      const place = page.texts().includes(text) || isIn(messagesAtTheEnd(content))
        ? 'talk'
        : isIn(waitingMessages(content)) ? 'above the box' : 'nowhere';
      if (seen.at(-1) !== place) seen.push(place);
    });
    return seen;
  }

  it('is the talk from the first picture on, however long it takes until the agent begins', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    const page = await openWindow(server, { chat: 'a' });
    const seen = placesOf(page, 'Hello');
    server.isFull = true;
    page.store.send('a', { text: 'Hello', when: 'now' });
    await settle();
    expect(page.own()).toEqual([['Hello', 'waiting']]);
    server.takeMessages('a');
    await settle();
    expect(page.texts()).toEqual(['Hello']);
    expect(seen).toEqual(['talk']);
  });

  it.each([
    ['takes it', (server: StandInServer) => server.takeMessages('a')],
    ['is finished', (server: StandInServer) => server.finishRun('a')],
  ])('is above the box from the first picture on while the agent works, until it %s', async (_name, goOn) => {
    const { server, page } = await chatWithRun();
    const seen = placesOf(page, 'And this');
    server.isFull = true;
    page.store.send('a', { text: 'And this', when: 'now' });
    await settle();
    expect(page.own()).toEqual([['And this', 'waiting']]);
    goOn(server);
    await settle();
    expect(page.texts()).toEqual(['And this']);
    expect(seen).toEqual(['above the box', 'talk']);
  });

  it('is above the box as soon as it shows that the agent works, also when it was sent before the chat was read', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    server.startRun('a');
    server.isFull = true;
    const page = await openWindow(server, { chat: 'a', prepare: network => { network.held = []; } });
    page.network.refuseNext('sendMessage', 503);
    page.store.send('a', { text: 'Early', when: 'now' });
    const seen = placesOf(page, 'Early');
    page.network.release();
    await settle();
    expect(page.own()).toEqual([['Early', 'sending']]);
    await settle(aWhile);
    server.takeMessages('a');
    await settle();
    expect(seen).toEqual(['above the box', 'talk']);
  });

  it.each([
    ['the talk, as before', false, [['Hello'], []]],
    ['above the box, as before', true, [[], ['Hello']]],
  ])('is %s after a reload', async (_name, works, expected) => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    if (works) server.startRun('a');
    const before = await openWindow(server, { chat: 'a' });
    server.isFull = true;
    before.store.send('a', { text: 'Hello', when: 'now' });
    const placed = (page: ChatWindow) => [messagesAtTheEnd, waitingMessages]
      .map(place => place(page.content()!).map(message => message.text));
    expect(placed(before)).toEqual(expected);
    await settle();
    before.stop();
    expect(placed(await openWindow(server, { chat: 'a', device: before.device }))).toEqual(expected);
  });
});

describe('the first message of a new chat', () => {
  it('makes the chat and shows it at once', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'old' });
    const page = await openWindow(server);
    page.store.changeDraft(NEW_CHAT, { text: 'Plan the week' });
    page.network.held = [];
    const chat = page.store.startChat({ text: 'Plan the week', setup: standInSetup });
    page.store.openChat(chat);
    expect(page.state().list.order).toEqual([chat, 'old']);
    expect(page.state().rows.get(chat)).toMatchObject({ title: 'Plan the week', status: 'running' });
    expect(page.own(chat)).toEqual([['Plan the week', 'sending']]);
    expect(page.state().drafts.has(NEW_CHAT)).toBe(false);
    await settle();
    page.network.release();
    await settle();
    expect(page.texts(chat)).toEqual(['Plan the week']);
    expect(page.problems()).toEqual([]);
    expect(page.state().list.order).toEqual(server.wholeList());
    server.write(chat, 'answer', 'Monday');
    await settle();
    expect(page.content(chat)?.open?.content).toBe('Monday');
  });

  it('gives the chat the first words as its name, as the server will', async () => {
    const page = await openWindow(new StandInServer());
    page.network.held = [];
    const text = 'Plan the week for the whole team,\nwith the visit on Monday and the party on Friday';
    const chat = page.store.startChat({ text, setup: standInSetup });
    expect(page.state().rows.get(chat)?.title).toBe(buildConversationTitle(text));
  });

  it('stays on the screen until it stands in the talk, however long the chat takes to load', async () => {
    const server = new StandInServer();
    const page = await openWindow(server);
    page.network.held = [];
    const chat = page.store.startChat({ text: 'Plan the week', setup: standInSetup });
    page.store.openChat(chat);
    const seen = new Set<string>();
    page.store.subscribe(() => seen.add([...page.own(chat).map(([text]) => text), ...page.texts(chat)].join()));
    while (!page.network.count('openChat')) {
      await settle();
      page.network.release();
      page.network.held = [];
      await settle();
    }
    page.network.release();
    await settle();
    expect(page.texts(chat)).toEqual(['Plan the week']);
    expect(page.own(chat)).toEqual([]);
    expect([...seen]).toEqual(['Plan the week']);
  });

  it('that is refused does not leave a chat that seems to work, also after a reload', async () => {
    const server = new StandInServer();
    const page = await openWindow(server);
    page.network.refuseNext('sendMessage', 400);
    const chat = page.store.startChat({ text: 'Hello', setup: standInSetup });
    const stateOf = ({ state }: typeof page) => [chatStateOf(state().rows.get(chat)!), state().list.working];
    expect(stateOf(page)).toEqual(['working', 1]);
    await settle();
    expect(stateOf(page)).toEqual(['failed', 0]);
    const reloaded = await openWindow(server, { chat, device: page.device });
    expect(stateOf(reloaded)).toEqual(['failed', 0]);
    void reloaded.store.tryAgain(chat, reloaded.content()!.outbox[0].clientId);
    expect(stateOf(reloaded)).toEqual(['working', 1]);
    await settle();
    expect(reloaded.texts()).toEqual(['Hello']);
  });

  it('goes out after a reload that came before the server answered', async () => {
    const server = new StandInServer();
    const device = new StandInDevice();
    const before = await openWindow(server, { device });
    before.network.offline = true;
    const chat = before.store.startChat({ text: 'Hello', setup: standInSetup });
    await settle();
    before.stop();
    const after = await openWindow(server, { chat, device, prepare: network => network.refuseNext('sendMessage', 503) });
    expect(after.own()).toEqual([['Hello', 'sending']]);
    expect(after.problems()).toEqual([]);
    await settle(aWhile);
    expect(after.texts()).toEqual(['Hello']);
  });

  it('that is refused goes back into the box of the new chat, and nothing stays behind', async () => {
    const server = new StandInServer();
    const page = await openWindow(server);
    page.network.refuseNext('sendMessage', 400);
    const chat = page.store.startChat({ text: 'Hello', setup: standInSetup });
    page.store.openChat(chat);
    await settle();
    expect(page.own(chat)).toEqual([['Hello', 'failed']]);
    const onMove = jest.fn();
    await page.store.editMessage(chat, page.content(chat)!.outbox[0].clientId, onMove);
    expect(onMove.mock.calls).toEqual([[NEW_CHAT]]);
    await settle();
    expect(page.state().drafts.get(NEW_CHAT)).toMatchObject({ text: 'Hello', setup: standInSetup });
    expect(page.state().list.order).toEqual([]);
    expect(page.state().chats.size).toBe(0);
    expect(page.device.unsent.size).toBe(0);
  });

  it('that is refused takes along what was typed in its chat since', async () => {
    const page = await openWindow(new StandInServer());
    page.network.refuseNext('sendMessage', 400);
    const chat = page.store.startChat({ text: 'Hello', setup: standInSetup });
    page.store.openChat(chat);
    page.store.changeDraft(chat, { text: 'Typed since' });
    await settle();
    await page.store.editMessage(chat, page.content(chat)!.outbox[0].clientId);
    await settle();
    expect(page.state().drafts.get(NEW_CHAT)?.text).toBe('Hello\n\nTyped since');
    expect([...page.device.drafts.keys()]).toEqual([NEW_CHAT]);
  });

  it('that is refused does not stop the next one from making the chat', async () => {
    const server = new StandInServer();
    const page = await openWindow(server);
    page.network.refuseNext('sendMessage', 400);
    const chat = page.store.startChat({ text: 'First', setup: standInSetup });
    page.store.openChat(chat);
    await settle();
    page.store.send(chat, { text: 'Second', when: 'now' });
    await settle();
    expect(page.texts(chat)).toEqual(['Second']);
    expect(page.own(chat)).toEqual([['First', 'failed']]);
  });

  const setup = { ...standInSetup, folder: { path: 'C:/work/shop', name: 'shop' } };

  it.each([
    ['is edited', 'editMessage', 'Hello\n\nTyped since'],
    ['is taken back', 'removeMessage', 'Typed since'],
  ] as const)('that %s without a connection leaves the box of the new chat, with everything in it', async (_name, way, text) => {
    const server = new StandInServer();
    const page = await openWindow(server);
    page.network.offline = true;
    const chat = page.store.startChat({ text: 'Hello', setup });
    page.store.openChat(chat);
    page.store.changeDraft(chat, { text: 'Typed since' });
    await settle();
    const onMove = jest.fn();
    void page.store[way](chat, page.content(chat)!.outbox[0].clientId, onMove);
    expect(onMove.mock.calls).toEqual([[NEW_CHAT]]);
    expect(page.state().drafts.get(NEW_CHAT)).toMatchObject({ text, setup });
    page.store.openChat(undefined);
    page.network.offline = false;
    await settle(aWhile);
    expect(onMove).toHaveBeenCalledTimes(1);
    expect(page.state().chats.size).toBe(0);
    expect(page.problems()).toEqual([]);
    expect([...page.device.drafts.keys()]).toEqual([NEW_CHAT]);
    expect(server.wholeList()).toEqual([]);
  });

  it('that is taken back leaves the chat to the message behind it', async () => {
    const server = new StandInServer();
    const page = await openWindow(server);
    page.network.offline = true;
    const chat = page.store.startChat({ text: 'First', setup });
    page.store.openChat(chat);
    page.store.send(chat, { text: 'Second', when: 'now' });
    await settle();
    const onMove = jest.fn();
    void page.store.removeMessage(chat, page.content(chat)!.outbox[0].clientId, onMove);
    page.network.offline = false;
    await settle(aWhile);
    expect(onMove).not.toHaveBeenCalled();
    expect(page.texts(chat)).toEqual(['Second']);
  });

  async function takenWithoutAnswer(isFull: boolean) {
    const server = new StandInServer();
    server.isFull = isFull;
    const page = await openWindow(server);
    page.network.loseNextAnswer('sendMessage');
    const chat = page.store.startChat({ text: 'Hello', setup });
    page.store.openChat(chat);
    await settle();
    const [{ clientId, state }] = page.content(chat)!.outbox;
    expect(state).toBe('sending');
    const boxes: string[] = [];
    const onMove = (box: string) => {
      boxes.push(box);
      page.store.openChat(box === NEW_CHAT ? undefined : box);
    };
    return { server, page, chat, clientId, boxes, onMove };
  }

  it.each([
    ['is edited', 'editMessage', undefined],
    ['is edited and written on', 'editMessage', 'Hello, please'],
    ['is taken back', 'removeMessage', undefined],
  ] as const)('that the agent has already when it %s brings the page back to its chat, and says so', async (_name, way, typed) => {
    const { page, chat, clientId, boxes, onMove } = await takenWithoutAnswer(false);
    const leaving = page.store[way](chat, clientId, onMove);
    if (typed) page.store.changeDraft(NEW_CHAT, { text: typed });
    await leaving;
    await settle();
    expect(boxes).toEqual([NEW_CHAT, chat]);
    expect(page.texts(chat)).toEqual(['Hello']);
    expect(page.state().problems.get(`message:${chat}`)?.key).toBe('chat.page.messageAlreadyDelivered');
    expect([...page.state().drafts].map(([box, { text }]) => [box, text])).toEqual(typed ? [[chat, typed]] : []);
  });

  it('that the server has and the agent has not is edited in its chat, which is there after all', async () => {
    const { server, page, chat, clientId, boxes, onMove } = await takenWithoutAnswer(true);
    await page.store.editMessage(chat, clientId, onMove);
    await settle();
    expect(boxes).toEqual([NEW_CHAT, chat]);
    expect(server.talk(chat).outbox).toEqual([]);
    expect([...page.state().drafts].map(([box, { text }]) => [box, text])).toEqual([[chat, 'Hello']]);
    expect(page.problems()).toEqual([]);
  });

  it('that is edited does not call somebody back who opened another chat meanwhile', async () => {
    const { page, chat, clientId, boxes, onMove } = await takenWithoutAnswer(false);
    const leaving = page.store.editMessage(chat, clientId, onMove);
    page.store.openChat('another');
    await leaving;
    await settle();
    expect(boxes).toEqual([NEW_CHAT]);
  });
});

describe('a refused message', () => {
  async function refused(status = 400) {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    const page = await openWindow(server, { chat: 'a' });
    const reference = server.upload({ id: 'f', name: 'plan.pdf', type: 'application/pdf' }, 5);
    const file = { id: 'f', name: 'plan.pdf', type: 'application/pdf', size: 5, reference };
    page.network.refuseNext('sendMessage', status, 'Too long');
    page.store.send('a', { text: 'First thought', when: 'now', files: [file] });
    page.store.changeDraft('a', { text: 'My next long text' });
    await settle();
    return { server, page, file, clientId: page.content()!.outbox[0].clientId };
  }

  it('stays in the talk with its sentence and does not touch the box', async () => {
    const { page } = await refused();
    expect(page.own()).toEqual([['First thought', 'failed']]);
    expect(page.content()?.outbox[0].problem).toEqual({ key: 'chat.page.messageRefused', detail: 'Too long' });
    expect(page.state().drafts.get('a')?.text).toBe('My next long text');
    const reloaded = await openWindow(page.network.server, { chat: 'a', device: page.device });
    expect(reloaded.own()).toEqual([['First thought', 'failed']]);
  });

  it('can be tried again', async () => {
    const { server, page, clientId } = await refused();
    await page.store.tryAgain('a', clientId);
    await settle();
    expect(contents(server)).toEqual(['First thought']);
    expect(page.own()).toEqual([]);
  });

  it('can be edited: it stands in front of what is in the box, with its files', async () => {
    const { page, file, clientId } = await refused();
    const onMove = jest.fn();
    await page.store.editMessage('a', clientId, onMove);
    expect(onMove).not.toHaveBeenCalled();
    await settle();
    expect(page.own()).toEqual([]);
    expect(page.state().drafts.get('a')).toMatchObject({
      text: 'First thought\n\nMy next long text',
      files: [file],
    });
    expect(page.device.unsent.size).toBe(0);
  });

  it('can be taken out', async () => {
    const { server, page, clientId } = await refused();
    await page.store.removeMessage('a', clientId);
    await settle();
    expect(page.own()).toEqual([]);
    expect(contents(server)).toEqual([]);
  });

  it('because the chat was deleted goes out after the chat is restored', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    const page = await openWindow(server, { chat: 'a' });
    server.delete(['a']);
    page.store.send('a', { text: 'Too late', when: 'now' });
    await settle();
    const [message] = page.content()!.outbox;
    expect(message.problem?.key).toBe('chat.page.messageToDeletedChat');
    void page.store.restoreChats(['a']);
    void page.store.tryAgain('a', message.clientId);
    await settle();
    expect(contents(server)).toEqual(['Too late']);
    expect(page.texts()).toEqual(['Too late']);
  });

  it('that another window took out is gone here too', async () => {
    const { server, page, clientId } = await refused();
    const other = await openWindow(server, { chat: 'a', device: page.device });
    expect(other.own()).toEqual([['First thought', 'failed']]);
    await page.store.removeMessage('a', clientId);
    await settle();
    expect(other.own()).toEqual([]);
  });
});

describe('a message that waits until the agent is finished', () => {
  it('stands above the box and moves into the talk when the agent takes it', async () => {
    const { server, page } = await chatWithRun();
    page.store.send('a', { text: 'And then this', when: 'after' });
    expect(waitingMessages(page.content()!).map(message => message.text)).toEqual(['And then this']);
    await settle();
    expect(page.own()).toEqual([['And then this', 'waiting']]);
    expect(page.texts()).toEqual([]);
    server.finishRun('a');
    await settle();
    expect(page.own()).toEqual([]);
    expect(page.texts()).toEqual(['And then this']);
  });

  it('can be changed, sent now, and taken out', async () => {
    const { server, page } = await chatWithRun();
    for (const text of ['One', 'Two', 'Three']) page.store.send('a', { text, when: 'after' });
    await settle();
    const [one, two, three] = page.content()!.outbox;
    void page.store.changeMessage('a', one.clientId, { text: 'One, but better' });
    void page.store.removeMessage('a', two.clientId);
    expect(page.own().map(([text]) => text)).toEqual(['One, but better', 'Three']);
    void page.store.changeMessage('a', three.clientId, { when: 'now' });
    await settle();
    expect(page.texts()).toEqual(['Three']);
    expect(page.own()).toEqual([['One, but better', 'waiting']]);
    server.finishRun('a');
    await settle();
    expect(contents(server)).toEqual(['Three', 'One, but better']);
    expect(page.texts()).toEqual(['Three', 'One, but better']);
  });

  it('cannot be changed any more when the agent has it, and says so', async () => {
    const { server, page } = await chatWithRun();
    page.store.send('a', { text: 'One', when: 'after' });
    await settle();
    const [{ clientId }] = page.content()!.outbox;
    page.network.heldWords = [];
    server.finishRun('a');
    await page.store.removeMessage('a', clientId);
    page.network.deliver();
    await settle();
    expect(page.texts()).toEqual(['One']);
    expect(page.state().problems.get('message:a')?.key).toBe('chat.page.messageAlreadyDelivered');
  });

  it('is in the box at once when it is edited without a connection, and only there', async () => {
    const { server, page } = await chatWithRun();
    page.store.send('a', { text: 'One', when: 'after' });
    await settle();
    page.network.offline = true;
    void page.store.editMessage('a', page.content()!.outbox[0].clientId);
    expect(page.state().drafts.get('a')?.text).toBe('One');
    page.store.changeDraft('a', { text: 'One, but better' });
    await settle();
    expect(page.own()).toEqual([]);
    expect(page.state().problems.get('message:a')?.key).toBe('chat.page.notSavedYet');
    page.network.offline = false;
    await settle(aWhile);
    expect(server.talk('a').outbox).toEqual([]);
    expect(page.state().drafts.get('a')?.text).toBe('One, but better');
    expect(page.problems()).toEqual([]);
  });

  it('leaves the box again when it is edited and the agent has it already', async () => {
    const { server, page } = await chatWithRun();
    const reference = server.upload({ id: 'f', name: 'plan.pdf', type: 'application/pdf' }, 5);
    page.store.send('a', {
      text: 'One', when: 'after', files: [{ id: 'f', name: 'plan.pdf', type: 'application/pdf', size: 5, reference }],
    });
    page.store.changeDraft('a', { text: 'My next text' });
    await settle();
    const [{ clientId }] = page.content()!.outbox;
    page.network.heldWords = [];
    server.finishRun('a');
    void page.store.editMessage('a', clientId);
    expect(page.state().drafts.get('a')).toMatchObject({ text: 'One\n\nMy next text', files: [{ id: 'f' }] });
    await settle();
    expect(page.state().drafts.get('a')).toMatchObject({ text: 'My next text', files: [] });
    expect(page.state().problems.get('message:a')?.key).toBe('chat.page.messageAlreadyDelivered');
    page.network.deliver();
    await settle();
    expect(page.texts()).toEqual(['One']);
  });

  it('takes a waiting message skill back out of the box when its edit loses a race', async () => {
    const { server, page } = await chatWithRun();
    const messageSkill = { key: 'plans', name: 'Write plans' };
    const nextSkill = { key: 'offers', name: 'Write offers' };
    page.network.loseNextAnswer('sendMessage');
    page.store.send('a', { text: 'One', when: 'after', skills: [messageSkill] });
    page.store.changeDraft('a', { text: 'My next text', skills: [nextSkill] });
    await settle();
    const [{ clientId }] = page.content()!.outbox;
    server.finishRun('a');

    void page.store.editMessage('a', clientId);
    expect(page.state().drafts.get('a')?.skills).toEqual([messageSkill, nextSkill]);
    await settle();

    expect(page.state().drafts.get('a')?.skills).toEqual([nextSkill]);
  });

  it('says that a change was not saved when the server had another reason', async () => {
    const { page } = await chatWithRun();
    page.store.send('a', { text: 'One', when: 'after' });
    await settle();
    const [{ clientId }] = page.content()!.outbox;
    page.network.refuseNext('patchMessage', 500);
    await page.store.changeMessage('a', clientId, { text: 'Two' });
    expect(page.state().problems.get('message:a')?.key).toBe('chat.page.marksNotSaved');
  });

  it('that the server could not deliver can be tried again', async () => {
    const { server, page } = await chatWithRun();
    page.store.send('a', { text: 'One', when: 'after' });
    await settle();
    server.failWaiting('a');
    await settle();
    expect(page.own()).toEqual([['One', 'failed']]);
    await page.store.tryAgain('a', page.content()!.outbox[0].clientId);
    await settle();
    expect(page.texts()).toEqual(['One']);
  });

  it('taken out while it was on its way does not come back', async () => {
    const { server, page } = await chatWithRun();
    page.network.loseNextAnswer('sendMessage');
    page.store.send('a', { text: 'Wrong', when: 'after' });
    await settle();
    void page.store.removeMessage('a', page.content()!.outbox[0].clientId);
    expect(page.own()).toEqual([]);
    await settle(aWhile);
    expect(server.talk('a').outbox).toEqual([]);
    expect(page.own()).toEqual([]);
    expect(page.problems()).toEqual([]);
  });
});

describe('the text of a command', () => {
  it('is not in the box while it is tried, and gone when it worked', async () => {
    const page = await openWindow(new StandInServer());
    page.store.changeDraft('a', { text: '/goal Ship it' });
    let answer: (isDone: boolean) => void = () => undefined;
    const tried = page.store.tryCommand('a', '/goal Ship it', () => new Promise(resolve => { answer = resolve; }));
    expect(page.state().drafts.get('a')?.text).toBe('');
    await settle();
    answer(true);
    await tried;
    await settle();
    expect(page.state().drafts.size).toBe(0);
    expect(page.device.drafts.size).toBe(0);
  });

  it.each([
    ['did nothing', async () => false],
    ['broke off', async () => { throw new Error('No'); }],
  ])('comes back in front of what was typed since when it %s', async (_name, work) => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    const page = await openWindow(server, { chat: 'a' });
    const words = `/goal Ask ${wordsForAddress('Sales', '/flows?flow=1')}`;
    const tried = page.store.tryCommand('a', words, async () => {
      await settle();
      return work();
    }).catch(() => undefined);
    page.store.changeDraft('a', { text: 'Sent meanwhile' });
    page.store.send('a', { text: 'Sent meanwhile', when: 'now' });
    page.store.changeDraft('a', { text: 'Typed since' });
    await tried;
    expect(page.state().drafts.get('a')).toMatchObject({
      text: '/goal Ask @Sales\n\nTyped since', mentions: { Sales: expect.any(String) },
    });
  });

  it('is in the box again when the page ended while it was tried', async () => {
    const before = await openWindow(new StandInServer());
    void before.store.tryCommand('a', '/goal Ship it', () => new Promise(() => undefined));
    before.store.changeDraft('a', { text: 'Typed since' });
    await settle();
    before.stop();
    const after = await openWindow(new StandInServer(), { device: before.device });
    expect(after.state().drafts.get('a')?.text).toBe('/goal Ship it\n\nTyped since');
  });

  it('is in no box when it worked, also when another window was opened meanwhile', async () => {
    const server = new StandInServer();
    const device = new StandInDevice();
    const page = await openWindow(server, { device });
    let answer: (isDone: boolean) => void = () => undefined;
    const tried = page.store.tryCommand('a', '/compact', () => new Promise(resolve => { answer = resolve; }));
    await settle();
    const other = await openWindow(server, { device });
    other.store.changeDraft('a', { text: `${other.state().drafts.get('a')!.text}\n\nTyped since` });
    await settle();
    answer(true);
    await tried;
    await settle();
    for (const { state } of [page, other]) expect(state().drafts.get('a')?.text).toBe('Typed since');
  });
});

it('the server gets the keys of the skills, and the box keeps their names', async () => {
  const server = new StandInServer();
  server.addChat({ id: 'a' });
  const send = jest.spyOn(server, 'send');
  const page = await openWindow(server, { chat: 'a' });
  const skills = [{ key: 'crm/offers', name: 'Offers' }];
  page.store.changeDraft('a', { text: 'Write one', skills });
  await settle();
  expect((await openWindow(server, { device: page.device })).state().drafts.get('a')?.skills).toEqual(skills);
  page.store.send('a', { text: 'Write one', skills, when: 'now' });
  await settle();
  expect(send).toHaveBeenCalledWith('a', expect.objectContaining({ skills: ['crm/offers'] }));
});

describe('drafts', () => {
  it('are on this device after every change, also when the page is left at once', async () => {
    const server = new StandInServer();
    const page = await openWindow(server);
    page.store.changeDraft('a', { text: 'H' });
    page.store.changeDraft('a', { text: 'He' });
    page.store.changeDraft('a', { text: 'Hello' });
    page.stop();
    await settle();
    const after = await openWindow(server, { device: page.device });
    expect(after.state().drafts.get('a')?.text).toBe('Hello');
  });

  it('do not come back in another window after they were sent within the same moment', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    const device = new StandInDevice();
    const [one, two] = [await openWindow(server, { device }), await openWindow(server, { device })];
    for (const text of ['O', 'Ok', 'Oka', 'Okay']) one.store.changeDraft('a', { text });
    one.store.send('a', { text: 'Okay', when: 'now' });
    for (const text of ['A', 'And']) one.store.changeDraft('a', { text });
    one.store.send('a', { text: 'And', when: 'now' });
    expect([...device.unsent.values()].length).toBeLessThanOrEqual(2);
    await settle();
    expect(contents(server)).toEqual(['Okay', 'And']);
    expect(device.drafts.size).toBe(0);
    expect(two.state().drafts.size).toBe(0);
  });

  describe('in two windows', () => {
    async function twoWindows() {
      const server = new StandInServer();
      server.addChat({ id: 'a' });
      const device = new StandInDevice();
      const windows = [await openWindow(server, { device }), await openWindow(server, { device })];
      const texts = () => [...windows.map(({ state }) => state().drafts.get('a')?.text), device.drafts.get('a')?.text];
      return { server, one: windows[0].store, two: windows[1].store, texts };
    }
    const nowhere = [undefined, undefined, undefined];

    it('stay in both when one of them sends what it knows while words are added in the other one', async () => {
      const { server, one, two, texts } = await twoWindows();
      one.changeDraft('a', { text: 'Hello' });
      await settle();
      two.changeDraft('a', { text: 'Hello, and one more thing' });
      one.send('a', { text: 'Hello', when: 'now' });
      await settle();
      expect(contents(server)).toEqual(['Hello']);
      expect(texts()).toEqual(Array(3).fill('Hello, and one more thing'));
    });

    it('are gone from both when they are emptied in the other one', async () => {
      const { one, two, texts } = await twoWindows();
      one.changeDraft('a', { text: 'Hello' });
      await settle();
      two.changeDraft('a', { text: '' });
      await settle();
      expect(texts()).toEqual(nowhere);
    });

    it('are gone from both when they are changed and sent at once in the other one', async () => {
      const { server, one, two, texts } = await twoWindows();
      one.changeDraft('a', { text: 'Hello' });
      await settle();
      two.changeDraft('a', { text: 'Hello there' });
      two.send('a', { text: 'Hello there', when: 'now' });
      await settle();
      expect(contents(server)).toEqual(['Hello there']);
      expect(texts()).toEqual(nowhere);
    });
  });

  it('do not come back after a reload when the device could not note that they were sent', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    const page = await openWindow(server, { chat: 'a' });
    page.store.changeDraft('a', { text: 'Hello' });
    await settle();
    page.device.broken = true;
    page.store.send('a', { text: 'Hello', when: 'now' });
    await settle();
    expect(contents(server)).toEqual(['Hello']);
    expect(page.problems()).toEqual([]);
    page.device.broken = false;
    await settle(aWhile);
    expect(page.device.drafts.size).toBe(0);
  });

  it('that are empty again leave nothing behind', async () => {
    const page = await openWindow(new StandInServer());
    page.store.changeDraft('a', { text: 'Hello' });
    await settle();
    page.store.changeDraft('a', { text: '' });
    await settle();
    expect(page.state().drafts.size).toBe(0);
    expect(page.device.drafts.size).toBe(0);
  });

  it('typed before the saved one was read are both there', async () => {
    const server = new StandInServer();
    const before = await openWindow(server);
    before.store.changeDraft('a', { text: 'From yesterday' });
    await settle();
    before.stop();
    const store = createChatStore(before.network.api(), before.device.storage());
    store.start();
    store.changeDraft('a', { text: 'Typed at once' });
    await settle();
    expect(store.getState().drafts.get('a')?.text).toBe('From yesterday\n\nTyped at once');
    expect(before.device.drafts.get('a')?.text).toBe('From yesterday\n\nTyped at once');
  });

  describe('that another window writes while this one opens', () => {
    async function openWhile(write: (other: ChatWindow) => void, { readsBefore = false } = {}) {
      const server = new StandInServer();
      server.addChat({ id: 'a' });
      const other = await openWindow(server);
      other.store.changeDraft('a', { text: 'Begun' });
      await settle();
      const storage = other.device.storage();
      const before = await storage.readAll();
      let read: () => void = () => undefined;
      const canRead = new Promise<void>(resolve => { read = resolve; });
      const store = createChatStore(other.network.api(), {
        ...storage, readAll: () => canRead.then(() => readsBefore ? before : storage.readAll()),
      });
      store.start();
      write(other);
      await settle();
      return { store, other, read: async () => { read(); await settle(); } };
    }

    it.each([false, true])('stand there once, as they are now (read before the change: %s)', async readsBefore => {
      const { store, read } = await openWhile(other => other.store.changeDraft('a', { text: 'Begun here' }), { readsBefore });
      await read();
      expect(store.getState().drafts.get('a')?.text).toBe('Begun here');
    });

    it('stand in front of what was typed here at once', async () => {
      const { store, other, read } = await openWhile(({ store }) => store.changeDraft('a', { text: 'Begun here' }));
      store.changeDraft('a', { text: 'Typed at once' });
      await read();
      for (const { drafts } of [store.getState(), other.state()]) expect(drafts.get('a')?.text).toBe('Begun here\n\nTyped at once');
    });

    it('are gone here too when they were sent there', async () => {
      const { store, read } = await openWhile(other => other.store.send('a', { text: 'Begun', when: 'now' }), { readsBefore: true });
      await read();
      expect(store.getState().drafts.size).toBe(0);
    });
  });

  it('do not replace a saved one that could not be read yet when the page is hidden', async () => {
    const server = new StandInServer();
    const before = await openWindow(server);
    before.store.changeDraft('a', { text: 'From yesterday' });
    await settle();
    before.stop();
    before.device.broken = true;
    const page = await openWindow(server, { device: before.device });
    page.store.changeDraft('a', { text: 'Typed at once' });
    before.device.broken = false;
    window.dispatchEvent(new Event('pagehide'));
    await settle(aWhile);
    expect(page.state().drafts.get('a')?.text).toBe('From yesterday\n\nTyped at once');
    expect(page.device.drafts.get('a')?.text).toBe('From yesterday\n\nTyped at once');
  });

  it('are handed to the device before the page goes, also while an older write is not finished', async () => {
    const server = new StandInServer();
    const page = await openWindow(server);
    page.stop();
    const written: string[] = [];
    const store = createChatStore(page.network.api(), {
      ...page.device.storage(),
      putDraft(draft) {
        written.push(draft.text);
        return new Promise(() => undefined);
      },
    });
    const stop = store.start();
    await settle();
    store.changeDraft('a', { text: 'H' });
    store.changeDraft('a', { text: 'Hello' });
    expect(written).toEqual(['H']);
    window.dispatchEvent(new Event('pagehide'));
    expect(written).toEqual(['H', 'Hello']);
    stop();
  });

  it('typed in two windows at once: the newer text wins although the older one is written later', async () => {
    const server = new StandInServer();
    const device = new StandInDevice();
    const [one, two] = [await openWindow(server, { device }), await openWindow(server, { device })];
    one.store.changeDraft('a', { text: 'Older' });
    jest.setSystemTime(Date.now() + 1);
    two.store.changeDraft('a', { text: 'Newer' });
    await settle();
    for (const { store } of [one, two]) expect(store.getState().drafts.get('a')?.text).toBe('Newer');
    expect(device.drafts.get('a')?.text).toBe('Newer');
  });

  it('are the same in two windows, and the newest one counts', async () => {
    const server = new StandInServer();
    const device = new StandInDevice();
    const [one, two] = [await openWindow(server, { device }), await openWindow(server, { device })];
    one.store.changeDraft('a', { text: 'From one' });
    await settle();
    expect(two.state().drafts.get('a')?.text).toBe('From one');
    two.store.changeDraft('a', { text: 'From two' });
    await settle();
    expect(one.state().drafts.get('a')?.text).toBe('From two');
    two.store.send('a', { text: 'From two', when: 'now' });
    await settle();
    expect(one.state().drafts.has('a')).toBe(false);
  });

  it('keep trying while the device cannot save, and say so', async () => {
    const page = await openWindow(new StandInServer());
    page.device.broken = true;
    page.store.changeDraft('a', { text: 'Hello' });
    await settle();
    expect(page.state().problems.get('draft:a')?.key).toBe('chat.draft.notSaved');
    page.device.broken = false;
    await settle(aWhile);
    expect(page.device.drafts.get('a')?.text).toBe('Hello');
    expect(page.problems()).toEqual([]);
  });

  it('that cannot be read are read later', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a' });
    const before = await openWindow(server);
    before.store.changeDraft('a', { text: 'Hello' });
    await settle();
    before.device.broken = true;
    const page = await openWindow(server, { chat: 'a', device: before.device });
    expect(page.state().problems.get('device')?.key).toBe('chat.draft.notRead');
    expect(page.content()?.setup).toBeDefined();
    before.device.broken = false;
    await settle(aWhile);
    expect(page.state().drafts.get('a')?.text).toBe('Hello');
    expect(page.problems()).toEqual([]);
  });
});
