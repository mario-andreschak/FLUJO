import { createRef } from 'react';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { MessageBoxHandle } from '@/frontend/chat/box/MessageBox';
import type { WorkflowRunView } from '@/shared/types/workflow';
import { knownWorkspaces } from '@/frontend/utils/knownWorkspaces';
import type { WorkspaceRight } from '@/shared/types/accounts';
import { StandInDevice } from '../../chat/standInServer';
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

it('says above the box what goes on beyond the talk', async () => {
  const server = openedChat();
  server.setWork('a', {
    goal: { conversationId: 'a', text: 'All tests pass', state: 'active', id: 'goal', rounds: 4, quietRounds: 0, failedRounds: 0, createdAt: 0, updatedAt: 0 },
    workflows: [{ status: 'running', helperCount: 12 }, { status: 'completed', helperCount: 3 }] as WorkflowRunView[],
  });
  const onOpenDetails = jest.fn();
  const { store } = await openBox({ server, chat: 'a', onOpenDetails });
  expect(await screen.findByRole('button', { name: '12 helpers at work' })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Goal: All tests pass · round 4' }));
  expect(onOpenDetails).toHaveBeenCalledWith('goal');
  act(() => server.setWork('a', { workflows: [] }));
  await waitFor(() => expect(screen.queryByText('12 helpers at work')).not.toBeInTheDocument());
  expect(store.getState().work.get('a')?.goal?.text).toBe('All tests pass');
});
