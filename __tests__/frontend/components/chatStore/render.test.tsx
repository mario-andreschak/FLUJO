import React, { useEffect } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { createChatStore, messageOf, NEW_CHAT, type ChatStore } from '@/frontend/chat/store';
import { ChatStoreProvider, useChatActions, useChatStore } from '@/frontend/chat/store/react';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { compareChats } from '@/shared/types/chatPage';
import { settle } from '../../chat/chatWindow';
import { StandInDevice, StandInNetwork, StandInServer } from '../../chat/standInServer';

jest.mock('@/shared/types/chatPage', () => {
  const agreement = jest.requireActual<typeof import('@/shared/types/chatPage')>('@/shared/types/chatPage');
  return { ...agreement, compareChats: jest.fn(agreement.compareChats) };
});

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

const talk = (count: number) => Array.from({ length: count }, (_, index) => ({
  id: `m-${index}`, role: 'assistant', content: `Text ${index}`, timestamp: index + 1,
}) as FlujoChatMessage);

function setUp(server: StandInServer) {
  const renders: Record<string, number> = {};
  const counted = (name: string) => { renders[name] = (renders[name] ?? 0) + 1; };
  let store: ChatStore | undefined;
  const create = () => store ??= createChatStore(new StandInNetwork(server).api(), new StandInDevice().storage());

  function Open({ chat }: { chat: string }) {
    const { openChat } = useChatActions();
    useEffect(() => openChat(chat), [openChat, chat]);
    return null;
  }
  function Message({ chat, id }: { chat: string; id: string }) {
    const message = useChatStore(state => messageOf(state, chat, id));
    counted(id);
    return <p data-testid={id}>{typeof message?.content === 'string' ? message.content : ''}</p>;
  }
  const Row = React.memo(function Row({ id }: { id: string }) {
    const row = useChatStore(state => state.rows.get(id));
    counted(id);
    return <li data-testid={id}>{row?.title}</li>;
  });
  function List() {
    const order = useChatStore(state => state.list.order);
    counted('list');
    return <ul>{order.map(id => <Row key={id} id={id} />)}</ul>;
  }
  return { renders, create, Open, Message, List };
}

describe('parts of the page', () => {
  it('nobody goes through all chats because one part asks for them', async () => {
    const server = new StandInServer();
    for (let index = 0; index < 50; index += 1) server.addChat({ id: `chat-${index}` });
    const { create } = setUp(server);
    let looks = 0;
    let shown: ReadonlyMap<string, unknown> | undefined;
    function All() {
      const rows = useChatStore(state => {
        const entries = state.rows.entries.bind(state.rows);
        Object.assign(state.rows, { entries: () => { looks += 1; return entries(); } });
        return state.rows;
      });
      useEffect(() => { shown = rows; }, [rows]);
      return null;
    }
    render(<ChatStoreProvider create={create}><All /></ChatStoreProvider>);
    await act(() => settle());
    await act(async () => {
      server.changeRow('chat-7', { title: 'Renamed' });
      await settle();
    });
    expect(shown!.get('chat-7')).toMatchObject({ title: 'Renamed' });
    expect(looks).toBe(0);
  });

  it('what stands above the days is told by itself, and stays the same when another chat changes', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'pinned', pinned: true });
    server.addChat({ id: 'quiet' });
    const { create } = setUp(server);
    const seen: string[][] = [];
    function OnTop() {
      const onTop = useChatStore(state => state.onTop);
      useEffect(() => { seen.push([...onTop.keys()]); }, [onTop]);
      return null;
    }
    render(<ChatStoreProvider create={create}><OnTop /></ChatStoreProvider>);
    await act(() => settle());
    expect(seen.at(-1)).toEqual(['pinned']);
    const change = (id: string, more: object) => act(async () => { server.changeRow(id, more); await settle(); });
    await change('quiet', { waitingFor: 'question' });
    expect(seen.at(-1)!.sort()).toEqual(['pinned', 'quiet']);
    await change('quiet', { waitingFor: undefined });
    expect(seen.at(-1)).toEqual(['pinned']);
  });

  it('a new word paints only the message it belongs to', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a', messages: talk(2) });
    const { renders, create, Open, Message } = setUp(server);
    render(
      <React.StrictMode>
        <ChatStoreProvider create={create}>
          <Open chat="a" />
          <Message chat="a" id="m-0" />
          <Message chat="a" id="answer" />
        </ChatStoreProvider>
      </React.StrictMode>,
    );
    await act(() => settle());
    expect(screen.getByTestId('m-0')).toHaveTextContent('Text 0');
    const before = { ...renders };
    await act(async () => {
      server.write('a', 'answer', 'New');
      server.write('a', 'answer', ' word');
      await settle();
    });
    expect(screen.getByTestId('answer')).toHaveTextContent('New word');
    expect(renders['m-0']).toBe(before['m-0']);
    expect(renders.answer).toBe(before.answer + 2);
  });

  it('a part that is given another message shows that message', async () => {
    const server = new StandInServer();
    server.addChat({ id: 'a', messages: talk(2) });
    const { create, Open, Message } = setUp(server);
    const page = (id: string) => (
      <ChatStoreProvider create={create}>
        <Open chat="a" />
        <Message key="same" chat="a" id={id} />
      </ChatStoreProvider>
    );
    const view = render(page('m-0'));
    await act(() => settle());
    view.rerender(page('m-1'));
    expect(screen.getByTestId('m-1')).toHaveTextContent('Text 1');
  });

  it('a text field has every letter at once, however fast they are typed', async () => {
    const { create } = setUp(new StandInServer());
    function Box() {
      const text = useChatStore(state => state.drafts.get(NEW_CHAT)?.text ?? '');
      const { changeDraft } = useChatActions();
      return <textarea value={text} onChange={event => changeDraft(NEW_CHAT, { text: event.target.value })} />;
    }
    render(<ChatStoreProvider create={create}><Box /></ChatStoreProvider>);
    await act(() => settle());
    const box = screen.getByRole<HTMLTextAreaElement>('textbox');
    const seen = ['a', 'b', 'c'].map(letter => {
      fireEvent.change(box, { target: { value: `${box.value}${letter}` } });
      return box.value;
    });
    expect(seen).toEqual(['a', 'ab', 'abc']);
    await act(() => settle());
    expect(box).toHaveValue('abc');
  });

  it('fifty changes in one frame paint the list once and only the changed rows', async () => {
    const server = new StandInServer();
    server.addChats(60);
    const { renders, create, List } = setUp(server);
    render(<ChatStoreProvider create={create}><List /></ChatStoreProvider>);
    await act(() => settle());
    const before = { ...renders };
    await act(async () => {
      for (let index = 0; index < 50; index += 1) server.changeRow('chat-5', { lastUserMessageAt: server.now() });
      await settle();
    });
    expect(renders.list).toBe(before.list + 1);
    expect(renders['chat-5']).toBe(before['chat-5'] + 1);
    expect(Object.keys(renders).filter(name => renders[name] !== before[name]).sort()).toEqual(['chat-5', 'list']);
  });

  it('fifty changes one after the other each paint two parts, and compare few chats', async () => {
    const server = new StandInServer();
    server.addChats(60);
    const { renders, create, List } = setUp(server);
    render(<ChatStoreProvider create={create}><List /></ChatStoreProvider>);
    await act(() => settle());
    const before = { ...renders };
    const compare = jest.mocked(compareChats);
    let compared = 0;
    for (let index = 0; index < 50; index += 1) {
      server.changeRow(`chat-${index}`, { lastUserMessageAt: server.now() });
      compare.mockClear();
      await act(() => settle());
      compared += compare.mock.calls.length;
    }
    expect(renders.list).toBe(before.list + 50);
    const painted = Object.keys(renders).reduce((sum, name) => sum + renders[name] - before[name], 0);
    expect(painted).toBe(100);
    expect(compared).toBeLessThanOrEqual(50 * 10);
  });

  it('six hundred messages on the screen do not make a word expensive', async () => {
    const server = new StandInServer();
    const messages = talk(600);
    server.addChat({ id: 'a', messages });
    const network = new StandInNetwork(server);
    const store = createChatStore({
      ...network.api(),
      openChat: async id => server.openChat(id, { limit: 600 }),
    }, new StandInDevice().storage());
    store.start();
    store.openChat('a');
    await settle();
    let looked = 0;
    for (const page of store.getState().chats.get('a')!.pages) {
      for (const message of page.messages) {
        const { id } = message;
        Object.defineProperty(message, 'id', { configurable: true, enumerable: true, get: () => { looked += 1; return id; } });
      }
    }
    const frames: number[] = [];
    store.subscribe(state => {
      looked = 0;
      for (let index = 0; index < 600; index += 1) messageOf(state, 'a', `m-${index}`);
      frames.push(looked);
    });
    for (let index = 0; index < 20; index += 1) {
      server.write('a', 'answer', `${index} `);
      await settle();
    }
    expect(frames).toHaveLength(20);
    expect(Math.max(...frames.slice(1))).toBeLessThanOrEqual(600);
  });
});
