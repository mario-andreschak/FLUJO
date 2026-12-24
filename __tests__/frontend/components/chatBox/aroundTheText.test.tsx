import { createRef } from 'react';
import { act, screen, waitFor } from '@testing-library/react';
import type { MessageBoxHandle } from '@/frontend/chat/box/MessageBox';
import { rememberSetup } from '@/frontend/chat/store/newChatSetup';
import { installChangeStream } from '../../../helpers/changeStream';
import { answerRequests, completeWindow, messageField, openBox, openedChat, option, user } from './boxWindow';

beforeAll(completeWindow);
beforeEach(() => {
  window.localStorage.clear();
  answerRequests();
});
afterEach(() => { jest.useRealTimers(); });

describe('what is chosen below the text', () => {
  it('folder and level of a chat change in place, by keyboard too', async () => {
    const server = openedChat();
    await openBox({ server, chat: 'a' });
    await user.click(screen.getByRole('button', { name: 'When it asks you: Ask first' }));
    await user.press('ArrowDown');
    await user.press('Tab');
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    await user.press('Enter');
    await waitFor(() => expect(server.talk('a').setup.level).toBe('matters'));
    await waitFor(() => expect(messageField()).toHaveFocus());
    await user.click(screen.getByRole('button', { name: 'Folder: No folder' }));
    await user.click(await option(/shop/));
    await waitFor(() => expect(server.talk('a').setup.folder).toEqual({ path: 'C:/work/shop', name: 'shop' }));
    expect(server.talk('a').setup.level).toBe('matters');
  });

  it('the "+" button puts a beginning in front of the text and the cursor behind it', async () => {
    await openBox({ server: openedChat(), chat: 'a' });
    await user.type('Fix the shop');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Goal' }));
    expect(messageField()).toHaveValue('/goal Fix the shop');
    await waitFor(() => expect(messageField()).toHaveFocus());
    await user.click(screen.getByRole('button', { name: 'Add' }));
    await user.click(await screen.findByRole('menuitem', { name: 'AI team' }));
    expect(messageField()).toHaveValue('/ultrateam Fix the shop');
    expect(messageField().selectionStart).toBe('/ultrateam Fix the shop'.length);
    for (let count = 0; count < 2; count += 1) {
      await user.click(screen.getByRole('button', { name: 'Add' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Many helpers at once' }));
      expect(messageField()).toHaveValue('ultracode Fix the shop');
    }
  });

  it('a chosen skill stands above the text, also when nobody has read the skills yet', async () => {
    const { store } = await openBox({ server: openedChat(), chat: 'a' });
    act(() => store.changeDraft('a', { skills: [{ key: 'offers', name: 'Write offers' }] }));
    expect(screen.getByText('Write offers')).toBeInTheDocument();
    await user.click(screen.getByTestId('CancelIcon'));
    expect(screen.queryByText('Write offers')).not.toBeInTheDocument();
  });

  it('what was chosen for one chat does not hold for the next one', async () => {
    const server = openedChat({}, true);
    server.addChat({ id: 'b', title: 'Another chat' });
    server.startRun('b');
    const { switchTo } = await openBox({ server, chat: 'a' });
    await user.type('Later');
    await user.click(screen.getByRole('button', { name: 'When it is sent: Now' }));
    await user.click(await screen.findByRole('menuitemradio', { name: /After this is finished/ }));
    await switchTo('b');
    await user.type('At once');
    expect(await screen.findByRole('button', { name: 'When it is sent: Now' })).toBeInTheDocument();
  });
});

describe('who answers in a new chat', () => {
  const agent = { kind: 'agent', id: 'flow-1', name: 'Sales agent' } as const;
  const answers = (name: string) => screen.findByRole('button', { name: `Who answers: ${name}` });

  it('a folder chosen before the AIs are read leaves open who answers', async () => {
    answerRequests([], { '/api/model': new Promise(() => undefined) });
    const { store, unmount } = await openBox();
    await user.click(screen.getByRole('button', { name: 'Folder: No folder' }));
    await user.click(await option(/shop/));
    expect(store.getState().drafts.get('new')?.setup).toStrictEqual({ folder: { path: 'C:/work/shop', name: 'shop' } });
    unmount();
    answerRequests();
    await openBox();
    expect(await answers('Claude')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Folder: shop' })).toBeInTheDocument();
  });

  it.each([
    ['an AI', { kind: 'ai', id: 'removed', name: 'Old AI' } as const],
    ['an agent', { ...agent, id: 'removed' }],
    ['an agent with memory', { kind: 'memory', id: 'removed', name: 'Ada' } as const],
  ])('%s that is not there any more is replaced, also when it was chosen for this chat', async (_, answerer) => {
    rememberSetup({ answerer });
    const { store } = await openBox();
    expect(await answers('Claude')).toBeInTheDocument();
    act(() => store.changeDraft('new', { setup: { answerer } }));
    expect(await answers('Claude')).toBeInTheDocument();
  });

  it('nobody is replaced because the server is away', async () => {
    answerRequests([], { '/api/flow': new Error('away') });
    rememberSetup({ answerer: agent });
    await openBox();
    await act(async () => {});
    await user.click(await answers('Sales agent'));
    expect(await screen.findByText(/The agents could not be read/)).toBeInTheDocument();
    expect(await option(/Claude/)).toBeInTheDocument();
    answerRequests();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await option(/Sales agent/)).toBeInTheDocument();
  });
});

it('is not drawn again for every word the agent writes', async () => {
  const onRender = jest.fn();
  const server = openedChat({}, true);
  const { store } = await openBox({ server, chat: 'a', onRender });
  onRender.mockClear();
  const words = Array.from({ length: 40 }, (_, index) => `word ${index} `);
  for (const [index, word] of words.entries()) {
    await act(async () => server.write('a', 'answer', word));
    await waitFor(() => expect(store.getState().chats.get('a')?.open?.content).toBe(words.slice(0, index + 1).join('')));
  }
  expect(onRender.mock.calls.length).toBeLessThan(words.length / 2);
});

it('brings a message back from the talk into the box, and out of a chat that was never made', async () => {
  const box = createRef<MessageBoxHandle>();
  const onNewChat = jest.fn();
  const { store, started } = await openBox({ ref: box, onNewChat, prepare: ({ network }) => { network.held = []; } });
  await screen.findByRole('button', { name: 'Who answers: Claude' });
  await user.type('Hello');
  await user.press('Enter');
  const [chatId] = started;
  await act(async () => box.current!.edit(store.getState().chats.get(chatId)!.outbox[0].clientId));
  expect(onNewChat).toHaveBeenCalledTimes(1);
  expect(store.getState().drafts.get('new')?.text).toBe('Hello');
  expect(messageField()).toHaveFocus();
});

it('says above the box what goes on beyond the talk', async () => {
  answerRequests([], {
    '/v1/chat/conversations/a/goal': { goal: { text: 'All tests pass', state: 'active', rounds: 4 } },
    '/v1/chat/conversations/a/workflows': { runs: [{ status: 'running', helperCount: 12 }, { status: 'done', helperCount: 3 }] },
  });
  const onOpenDetails = jest.fn();
  await openBox({ server: openedChat(), chat: 'a', onOpenDetails });
  expect(await screen.findByRole('button', { name: '12 helpers at work' })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Goal: All tests pass · round 4' }));
  expect(onOpenDetails).toHaveBeenCalledWith('goal');
});

it('keeps what goes on while the server is away, and asks again', async () => {
  jest.useFakeTimers();
  const stream = installChangeStream();
  const broken = { status: 500 };
  const runs = { runs: [{ status: 'running', helperCount: 12 }] };
  const goal = { goal: { text: 'All tests pass', state: 'active', rounds: 4 } };
  answerRequests([], { '/a/goal': new Error('away') });
  await openBox({ server: openedChat(), chat: 'a' });
  answerRequests([], { '/a/goal': goal, '/a/workflows': new Error('away') });
  expect(await screen.findByText(/^Goal: /, {}, { timeout: 5_000 })).toBeInTheDocument();
  answerRequests([], { '/a/goal': broken, '/a/workflows': runs });
  expect(await screen.findByText('12 helpers at work', {}, { timeout: 5_000 })).toBeInTheDocument();
  expect(screen.getByText(/^Goal: /)).toBeInTheDocument();
  answerRequests([], { '/a/workflows': runs });
  await act(async () => { stream.changed('goals'); });
  await waitFor(() => expect(screen.queryByText(/^Goal: /)).not.toBeInTheDocument(), { timeout: 5_000 });
});
