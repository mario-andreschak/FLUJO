import { act, render, screen, waitFor } from '@testing-library/react';
import { FrameWithChats } from '@/frontend/chat/ChatFrame';
import { ChatPage } from '@/frontend/chat/ChatPage';
import { createChatStore } from '@/frontend/chat/store';
import { ChatStoreProvider } from '@/frontend/chat/store/react';
import { StandInDevice, StandInNetwork, StandInServer } from '../../chat/standInServer';
import { stubMatchMedia } from '../../../helpers/scrollStub';
import { answerRequests, completeWindow, messageField, user } from './boxWindow';

jest.mock('next/navigation', () => jest.requireActual('../chatList/navigation'));
// These ship ESM, which Jest cannot load. The browser checks show real Markdown.
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));
jest.mock('@/frontend/components/UsageSignalNotice', () => ({ __esModule: true, default: () => 'FLUJO counts once a day' }));

beforeAll(() => {
  global.CSS = { escape: (text: string) => text } as typeof CSS;
});
beforeEach(() => {
  completeWindow();
  window.localStorage.clear();
  window.history.replaceState(null, '', '/');
  answerRequests();
});

async function openPage(chatId?: string, prepare?: (server: StandInServer, network: StandInNetwork) => void) {
  const server = new StandInServer();
  const network = new StandInNetwork(server);
  prepare?.(server, network);
  const store = createChatStore(network.api(), new StandInDevice().storage());
  if (chatId) window.history.replaceState(null, '', `/chat?conversation=${chatId}`);
  const { unmount } = render(<ChatStoreProvider create={() => store}><FrameWithChats><ChatPage /></FrameWithChats></ChatStoreProvider>);
  await act(async () => {});
  const setOnline = (isOnline: boolean) => act(async () => {
    network.offline = !isOnline;
    if (isOnline) window.dispatchEvent(new Event('online'));
  });
  const send = async (text: string) => {
    await user.type(text);
    await user.press('Enter');
  };
  return { server, network, store, setOnline, send, unmount };
}

async function openNewChat() {
  const page = await openPage();
  await screen.findByRole('button', { name: 'Who answers: Claude' });
  return page;
}

const openedChat = () => new URLSearchParams(window.location.search).get('conversation');
const newChat = () => screen.findByRole('heading', { name: 'What should we do?' });
const textsOf = (server: StandInServer) => server.wholeList().map(id => server.talk(id).messages.map(({ content }) => content));

it('the first message makes a chat that stands opened in the list, and "New chat" brings an empty box', async () => {
  stubMatchMedia(query => query.includes('min-width: 1000px'));
  const { send } = await openNewChat();
  await send('Hello');
  const row = await screen.findByRole('link', { current: 'page', name: /Hello/ });
  expect(openedChat()).not.toBeNull();
  await user.click(screen.getByRole('link', { name: 'New chat' }));
  expect(await newChat()).toBeInTheDocument();
  expect(messageField()).toHaveValue('');
  expect(openedChat()).toBeNull();
  await user.click(row);
  await waitFor(() => expect(screen.queryByRole('heading', { name: 'What should we do?' })).not.toBeInTheDocument());
});

it('tells about the counting with an answer, not before', async () => {
  const chat = (status: 'running' | 'completed') => (stand: StandInServer) => stand.addChat({
    id: 'garden', title: 'Garden', status, messages: [{ id: 'g1', role: 'user', content: 'Plan the garden', timestamp: 10 }],
  });
  const { unmount } = await openPage('garden', chat('running'));
  await screen.findByText('Plan the garden');
  expect(screen.queryByText('FLUJO counts once a day')).not.toBeInTheDocument();
  unmount();
  await openPage('garden', chat('completed'));
  expect(await screen.findByText('FLUJO counts once a day')).toBeInTheDocument();
});

describe('the first message of a new chat, before it is with the server', () => {
  it.each([
    ['Take back', ''],
    ['Edit', 'Hello'],
  ])('leaves the page of the new chat with "%s", and what is written there makes a chat', async (action, text) => {
    const { server, setOnline, send } = await openNewChat();
    await setOnline(false);
    await send('Hello');
    expect(openedChat()).not.toBeNull();
    await user.click(await screen.findByRole('button', { name: action }));
    expect(await newChat()).toBeInTheDocument();
    expect(openedChat()).toBeNull();
    expect(screen.getByRole('button', { name: 'Who answers: Claude' })).toBeInTheDocument();
    expect(messageField()).toHaveValue(text);
    await waitFor(() => expect(messageField()).toHaveFocus());
    await setOnline(true);
    act(() => messageField().setSelectionRange(0, text.length));
    await send('Second');
    await waitFor(() => expect(textsOf(server)).toEqual([['Second']]));
    expect(openedChat()).toBe(server.wholeList()[0]);
  });

  it('that the agent has already stays, and the page says so in its chat', async () => {
    const { server, network, send } = await openNewChat();
    network.loseNextAnswer('sendMessage');
    await send('Hello');
    const chatId = openedChat();
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    expect(await screen.findByText(/^The agent already has this message/)).toBeInTheDocument();
    expect(openedChat()).toBe(chatId);
    expect(messageField()).toHaveValue('');
    expect(textsOf(server)).toEqual([['Hello']]);
  });
});

it('"Try again" at a refused message brings the cursor back into the text', async () => {
  const { server, network, send } = await openNewChat();
  network.refuseNext('sendMessage', 400);
  await send('Hello');
  expect(await screen.findAllByRole('button', { name: 'Try again' })).toHaveLength(1);
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(textsOf(server)).toEqual([['Hello']]));
  await waitFor(() => expect(messageField()).toHaveFocus());
});

describe('a chat that is not there', () => {
  it('that nobody knows leads to a new one, and nothing offers to restore it', async () => {
    await openPage('gone');
    expect(await screen.findByText(/^This chat is not here/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Restore' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'New chat' }));
    expect(await newChat()).toBeInTheDocument();
    expect(openedChat()).toBeNull();
  });

  it('that was deleted can be restored, also when that happens in another window while it is open', async () => {
    const { server } = await openPage('garden', stand => stand.addChat({
      id: 'garden', title: 'Garden', messages: [{ id: 'g1', role: 'user', content: 'Plan the garden', timestamp: 10 }],
    }));
    expect(await screen.findByText('Plan the garden')).toBeInTheDocument();
    act(() => { server.delete(['garden']); });
    expect(await screen.findByText(/^This chat was deleted/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Restore' }));
    await waitFor(() => expect(screen.queryByText(/^This chat was deleted/)).not.toBeInTheDocument());
    expect(server.row('garden').deletedAt).toBeUndefined();
  });
});

describe('a chat that is opened by its link', () => {
  const addGarden = (server: StandInServer) => server.addChat({
    id: 'garden', title: 'Garden', messages: [{ id: 'g1', role: 'user', content: 'Plan the garden', timestamp: 10 }],
  });
  const saidIn = (server: StandInServer, chatId: string) => server.talk(chatId).messages.map(({ content }) => content);

  it('gets what is written while it still loads, never the chat that is on top of the list', async () => {
    const { server, network, send } = await openPage('garden', (stand, line) => {
      addGarden(stand);
      stand.addChat({ id: 'newest', title: 'Newest' });
      line.held = [];
    });
    await send('For the garden');
    act(() => network.release());
    await waitFor(() => expect(saidIn(server, 'garden')).toEqual(['Plan the garden', 'For the garden']));
    expect(saidIn(server, 'newest')).toEqual([]);
  });

  it('stands in the list at once, also when the list does not know it yet', async () => {
    stubMatchMedia(query => query.includes('min-width: 1000px'));
    const { server, network } = await openPage();
    expect(await screen.findByText('Your chats appear here.')).toBeInTheDocument();
    network.heldWords = [];
    addGarden(server);
    act(() => window.history.pushState(null, '', '/chat?conversation=garden'));
    expect(await screen.findByRole('link', { current: 'page', name: /Garden/ })).toBeInTheDocument();
    expect(screen.queryByText('Your chats appear here.')).not.toBeInTheDocument();
  });
});

describe('a recording that is not finished when the first message makes the chat', () => {
  beforeEach(() => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [{ stop: () => undefined }] }) },
    });
    global.MediaRecorder = class {
      static isTypeSupported = () => true;
      state = 'inactive';
      mimeType = 'audio/webm';
      stream = { getTracks: () => [] };
      ondataavailable?: (event: { data: Blob }) => void;
      onstop?: () => void;
      start() { this.state = 'recording'; }
      stop() {
        this.state = 'inactive';
        this.ondataavailable?.({ data: new Blob(['sound'], { type: this.mimeType }) });
        this.onstop?.();
      }
    } as unknown as typeof MediaRecorder;
  });

  it('comes into the box of this chat', async () => {
    const { store, send } = await openNewChat();
    await user.click(screen.getByRole('button', { name: 'Speak instead of typing' }));
    const finish = await screen.findByRole('button', { name: 'Finish recording' });
    await send('Hello');
    await user.click(finish);
    expect(await screen.findByText(/^Your recording is added as a file/)).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /^Remove / })).toBeInTheDocument();
    expect([...store.getState().drafts.keys()]).toEqual([openedChat()]);
  });
});

it('says that speaking needs a secure address, and leads to the page that explains it', async () => {
  Object.defineProperty(window, 'isSecureContext', { configurable: true, value: false });
  try {
    await openNewChat();
    await user.click(screen.getByRole('button', { name: 'Speak instead of typing' }));
    expect(await screen.findByText(/Speaking needs an address that begins with https/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Phone' })).toHaveAttribute('href', '/phone');
  } finally {
    Reflect.deleteProperty(window, 'isSecureContext');
  }
});
