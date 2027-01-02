import { createRef } from 'react';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Alongside } from '@/frontend/chat/Alongside';
import type { MessageBoxHandle } from '@/frontend/chat/box/MessageBox';
import { DetailsProvider, useDetails, type DetailsControls } from '@/frontend/chat/details/place';
import type { WorkflowRunView } from '@/shared/types/workflow';
import { knownWorkspaces } from '@/frontend/utils/knownWorkspaces';
import type { WorkspaceRight } from '@/shared/types/accounts';
import type { ChatSetup } from '@/shared/types/chatPage';
import { StandInDevice, type StandInServer } from '../../chat/standInServer';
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
    screen.getByRole('radio', { name: /^Ask first/ }).focus();
    await user.press('ArrowDown');
    fireEvent.click(screen.getByRole('radio', { name: /^Ask when it matters/ }));
    await waitFor(() => expect(server.talk('a').setup.level).toBe('matters'));
    expect(screen.getByRole('radiogroup')).toBeInTheDocument();
    await user.press('Enter');
    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument();
    await waitFor(() => expect(messageField()).toHaveFocus());
    await user.click(screen.getByRole('button', { name: 'Folder: No folder' }));
    await user.click(await screen.findByRole('button', { name: /^shop/ }));
    await waitFor(() => expect(server.talk('a').setup.folder).toEqual({ path: 'C:/work/shop', name: 'shop' }));
    expect(server.talk('a').setup.level).toBe('matters');
  });

  describe('when this computer asks in every chat', () => {
    const here = { name: 'default-workspace', color: '#6656E8', isDefault: true, roots: [] };
    afterEach(() => act(() => knownWorkspaces.set([here])));

    it('the button shows what counts, and the menu says so with the way to the setting', async () => {
      const server = openedChat({ level: 'never', atLeast: 'matters' });
      await openBox({ server, chat: 'a' });
      await user.click(screen.getByRole('button', { name: 'When it asks you: Ask when it matters' }));
      expect(screen.getByText('This computer always asks when it matters.')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Change this in Settings' })).toHaveAttribute('href', '/settings?section=approvals');
      expect(screen.getByRole('radio', { name: /^Ask when it matters/ })).toBeChecked();
      expect(screen.getByRole('radio', { name: /^Don’t ask/ })).toBeDisabled();
      fireEvent.click(screen.getByRole('radio', { name: /^Ask first/ }));
      await waitFor(() => expect(server.talk('a').setup.level).toBe('ask'));
    });

    it('somebody who may not change that reads whom to ask', async () => {
      act(() => knownWorkspaces.set([{ ...here, may: ['read', 'edit'], admins: ['Ravi', 'Sara'] }]));
      await openBox({ server: openedChat({ level: 'never', atLeast: 'ask' }), chat: 'a' });
      await user.click(screen.getByRole('button', { name: 'When it asks you: Ask first' }));
      expect(screen.getByText('This computer always asks before every tool.')).toBeInTheDocument();
      expect(screen.getByText('Ravi or Sara can change that.')).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'Change this in Settings' })).toBeNull();
    });
  });

  it('the choice of a folder closes, also when that folder has branches, and the box shows it', async () => {
    const path = 'C:/work/shop';
    const git = { branch: 'main', changes: 0, branches: ['main', 'next'], worktrees: [{ path, branch: 'main', main: true }] };
    answerRequests([], { '/api/projects': { projects: [{ path, name: 'shop', git }] } });
    const { server } = await openBox({ server: openedChat(), chat: 'a' });
    await user.click(screen.getByRole('button', { name: 'Folder: No folder' }));
    await user.click(await screen.findByRole('button', { name: /^shop/ }));
    await waitFor(() => expect(server.talk('a').setup.folder).toEqual({ path, name: 'shop', branch: 'main' }));
    expect(await screen.findByRole('button', { name: 'Folder: shop' })).toHaveAttribute('aria-expanded', 'false');
    await waitFor(() => expect(messageField()).toHaveFocus());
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

describe('a person who may only look', () => {
  const mayNow = (may?: WorkspaceRight[]) => act(() => (
    knownWorkspaces.set([{ name: 'default-workspace', color: '#6656E8', isDefault: true, roots: [], may }])
  ));
  afterEach(() => mayNow());

  it('has nothing to write in, keeps what was typed readable, and goes on writing once they may again', async () => {
    await openBox({ server: openedChat(), chat: 'a' });
    mayNow(['read']);
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    mayNow(['read', 'edit', 'run']);
    await user.type('Half a sentence');
    mayNow(['read']);
    expect(messageField()).toHaveValue('Half a sentence');
    expect(messageField()).toHaveAttribute('readonly');
    expect(screen.queryByRole('button', { name: 'Send' })).not.toBeInTheDocument();
    mayNow(['read', 'edit', 'run']);
    expect(messageField()).not.toHaveAttribute('readonly');
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled();
  });
});

describe('another AI is chosen while one works', () => {
  const claude = { kind: 'ai', id: 'model-1', name: 'Claude' } as const;
  const gpt = { kind: 'ai', id: 'model-2', name: 'GPT' } as const;
  const ada = { kind: 'memory', id: 'ada', name: 'Ada' } as const;
  const chosen = async (server: StandInServer, setup: Partial<ChatSetup>) => act(async () => {
    server.changeSetup('a', { ...server.talk('a').setup, ...setup });
  });
  const line = () => screen.queryByText(/ finishes this first/);
  const says = (text: string) => waitFor(() => expect(line()).toHaveTextContent(text));
  const saysNothing = () => waitFor(() => expect(line()).toBeNull());

  it('the box says that it takes over with the next answer, until that begins', async () => {
    const { server } = await openBox({ server: openedChat(), chat: 'a' });
    await act(async () => server.startRun('a', claude));
    await saysNothing();
    await chosen(server, { answerer: gpt });
    await says('Claude finishes this first, then GPT answers.');
    await chosen(server, { answerer: claude });
    await saysNothing();
    await chosen(server, { answerer: gpt });
    await act(async () => { server.endRun('a'); });
    await saysNothing();
    await act(async () => server.startRun('a', gpt));
    await saysNothing();
  });

  it('nothing is said when the one that works does not answer: the other one takes over at once', async () => {
    const { server } = await openBox({ server: openedChat(), chat: 'a' });
    await act(async () => server.startRun('a', claude));
    await chosen(server, { answerer: gpt });
    await act(async () => server.event('a', { type: 'recovery:retry', attempt: 2, retryAt: Date.now() + 60_000, failure: { message: 'Away' } }));
    await saysNothing();
  });

  it('an agent with memory is itself also where the chat calls it by another word', async () => {
    const { server } = await openBox({ server: openedChat({ answerer: ada }), chat: 'a' });
    await act(async () => server.startRun('a', { ...ada, id: 'word-of-this-chat' }));
    await saysNothing();
    await chosen(server, { answerer: gpt });
    await says('Ada finishes this first, then GPT answers.');
  });
});

describe('who answers in a new chat', () => {
  const agent = { kind: 'agent', id: 'flow-1', name: 'Sales agent' } as const;
  const answers = (name: string) => screen.findByRole('button', { name: `Who answers: ${name}` });

  it('a folder that was chosen leaves open who answers', async () => {
    const device = new StandInDevice();
    const { store, unmount } = await openBox({ device });
    await user.click(screen.getByRole('button', { name: 'Folder: No folder' }));
    await user.click(await screen.findByRole('button', { name: /^shop/ }));
    expect(store.getState().drafts.get('new')?.setup).toMatchObject({ folder: { path: 'C:/work/shop', name: 'shop' } });
    expect(store.getState().drafts.get('new')?.setup).not.toHaveProperty('answerer');
    unmount();
    await openBox({ device });
    expect(await screen.findByRole('button', { name: 'Folder: shop' })).toBeInTheDocument();
    expect(await answers('Claude')).toBeInTheDocument();
  });

  describe('for somebody who may only look now', () => {
    const before = knownWorkspaces.get();
    afterEach(() => act(() => knownWorkspaces.set(before)));

    it('nothing is asked that would be refused, also with a choice from before', async () => {
      const device = new StandInDevice();
      const { store, unmount } = await openBox({ device });
      act(() => store.changeDraft('new', { setup: { answerer: agent } }));
      expect(await answers('Sales agent')).toBeInTheDocument();
      unmount();
      act(() => knownWorkspaces.set([{ name: 'default-workspace', color: '#6656E8', isDefault: true, roots: [], may: ['read'] }]));
      const asked: Parameters<typeof answerRequests>[0] = [];
      answerRequests(asked);
      const later = await openBox({ device });
      await waitFor(() => expect(later.store.getState().drafts.get('new')?.setup).toMatchObject({ answerer: agent }));
      await waitFor(() => expect(global.fetch).toHaveBeenCalledWith('/v1/chat/new-chat'));
      await act(async () => {});
      expect(asked).toEqual([]);
    });
  });

  it.each([
    ['an AI', { kind: 'ai', id: 'removed', name: 'Old AI' } as const],
    ['an agent', { ...agent, id: 'removed' }],
    ['an agent with memory', { kind: 'memory', id: 'removed', name: 'Ada' } as const],
  ])('%s that is not there any more is replaced', async (_, answerer) => {
    const { store } = await openBox();
    act(() => store.changeDraft('new', { setup: { answerer } }));
    expect(await answers('Claude')).toBeInTheDocument();
  });

  it('nobody is replaced because the server is away', async () => {
    answerRequests([], { '/api/flow': new Error('away'), '/v1/chat/new-chat': { answerer: agent, level: 'matters' } });
    await openBox();
    await act(async () => {});
    await user.click(await answers('Sales agent'));
    const choices = within(screen.getByRole('dialog', { name: 'Who answers' }));
    expect(await choices.findByText(/^Your agents could not be loaded/)).toBeInTheDocument();
    expect(await choices.findByRole('button', { name: /^Claude/ })).toBeInTheDocument();
    answerRequests();
    await user.click(choices.getByRole('button', { name: 'Try again' }));
    expect(await choices.findByRole('button', { name: /^Sales agent/ })).toBeInTheDocument();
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
  const onMoved = jest.fn();
  const { store, started } = await openBox({ ref: box, onMoved, prepare: ({ network }) => { network.held = []; } });
  await screen.findByRole('button', { name: 'Who answers: Claude' });
  await user.type('Hello');
  await user.press('Enter');
  const [chatId] = started;
  await act(async () => box.current!.edit(store.getState().chats.get(chatId)!.outbox[0].clientId));
  expect(onMoved.mock.calls).toEqual([[undefined]]);
  expect(store.getState().drafts.get('new')?.text).toBe('Hello');
  expect(messageField()).toHaveFocus();
});

it('the line above the box is one stop of the Tab key, and the arrow keys go through its buttons', async () => {
  const server = openedChat();
  server.setWork('a', {
    goal: { conversationId: 'a', text: 'All tests pass', state: 'active', id: 'goal', rounds: 0, quietRounds: 0, failedRounds: 0, createdAt: 0, updatedAt: 0 },
    workflows: [{ runId: 'w1', name: 'Look for links', status: 'running', helperCount: 12, helpers: [] }] as unknown as WorkflowRunView[],
  });
  await openBox({ server, chat: 'a', alongside: <DetailsProvider chatId="a"><Alongside chatId="a" /></DetailsProvider> });
  const line = await screen.findByRole('toolbar', { name: 'Goes on in this chat' });
  const words = (button: Element | null) => button?.textContent;
  const stops = () => within(line).getAllByRole('button').filter(({ tabIndex }) => tabIndex === 0).map(words);
  const through = async (...keys: string[]) => {
    const reached: unknown[] = [];
    for (const key of keys) {
      await user.press(key);
      reached.push(words(document.activeElement));
    }
    return reached;
  };
  const [goal, , workflow] = within(line).getAllByRole('button').map(words);
  expect(stops()).toEqual([goal]);
  act(() => within(line).getAllByRole('button')[0].focus());
  expect(await through('ArrowRight', 'ArrowRight', 'End', 'ArrowRight', 'ArrowLeft', 'Home', 'ArrowRight')).toEqual(['Pause', workflow, 'Stop', goal, 'Stop', goal, 'Pause']);
  expect(stops()).toEqual(['Pause']);
  fireEvent.click(document.activeElement!);
  await waitFor(() => expect(words(document.activeElement)).toBe('Go on'));
  expect(stops()).toEqual(['Go on']);
});

it('says above the box what goes on beyond the talk', async () => {
  const server = openedChat();
  server.setWork('a', {
    goal: { conversationId: 'a', text: 'All tests pass', state: 'active', id: 'goal', rounds: 4, quietRounds: 0, failedRounds: 0, createdAt: 0, updatedAt: 0 },
    workflows: [
      { runId: 'w1', name: 'Look for links', status: 'running', helperCount: 12, helpers: [{ state: 'completed' }, { state: 'running' }] },
      { runId: 'w2', name: 'Over', status: 'completed', helperCount: 3, helpers: [] },
    ] as unknown as WorkflowRunView[],
  });
  let details: DetailsControls | undefined;
  function Place() {
    details = useDetails();
    return null;
  }
  const { store } = await openBox({
    server, chat: 'a', alongside: <DetailsProvider chatId="a"><Alongside chatId="a" /><Place /></DetailsProvider>,
  });
  const workflow = await screen.findByRole('group', { name: 'Look for links · 1 of 12 done' });
  await user.click(screen.getByRole('button', { name: 'Goal: All tests pass · round 4' }));
  expect(details).toMatchObject({ isOpen: true, part: 'progress', call: { section: 'goal' } });
  await user.click(within(workflow).getByRole('button', { name: 'Pause' }));
  const paused = await screen.findByRole('group', { name: 'Look for links · 1 of 12 done · Paused' });
  expect(within(paused).getAllByRole('button').map(button => button.textContent)).toEqual([expect.any(String), 'Go on', 'Stop']);
  await user.click(within(paused).getByRole('button', { name: 'Stop' }));
  await waitFor(() => expect(screen.queryByText(/Look for links/)).not.toBeInTheDocument());
  expect(store.getState().work.get('a')?.goal?.text).toBe('All tests pass');
});
