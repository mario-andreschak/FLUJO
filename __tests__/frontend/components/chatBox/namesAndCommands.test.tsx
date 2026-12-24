import { act, screen, waitFor } from '@testing-library/react';
import { answerRequests, completeWindow, messageField, openBox, openedChat, option, said, user } from './boxWindow';

beforeAll(completeWindow);
beforeEach(() => {
  window.localStorage.clear();
  answerRequests();
});
afterEach(() => { jest.useRealTimers(); });

describe('names and commands', () => {
  it('a chosen name stands in the box, and the AI gets where it leads', async () => {
    const server = openedChat({ folder: { path: 'C:/work/shop', name: 'shop' } });
    server.addChat({ id: 'other', title: 'Sales report' });
    await openBox({ server, chat: 'a' });
    await user.type('Ask @sal');
    await option(/Sales report/);
    expect(screen.getAllByRole('option').map(item => item.textContent)).toEqual(['Sales agentWrites offers', 'Sales report']);
    await user.press('ArrowDown');
    await user.press('Enter');
    expect(messageField()).toHaveValue('Ask @Sales report ');
    await user.type('@cart');
    await option(/src\/cart\.ts/);
    await user.press('Tab');
    expect(messageField()).toHaveValue('Ask @Sales report @src/cart.ts ');
    await user.press('Enter');
    await waitFor(() => expect(said(server)).toEqual(['Ask [@Sales report](/chat?conversation=other&workspace=default-workspace) `src/cart.ts`']));
  });

  it('an app named in a chat with an AI is there for it', async () => {
    const server = openedChat();
    await openBox({ server, chat: 'a' });
    await user.type('@cal');
    await user.click(await option(/calendar/));
    await waitFor(() => expect(server.talk('a').setup.apps).toEqual([{ server: 'calendar' }]));
  });

  it('shows the files found so far, and then all of them', async () => {
    await openBox({ server: openedChat({ folder: { path: 'C:/work/shop', name: 'shop' } }), chat: 'a' });
    let goOn!: () => void;
    answerRequests([], { '/api/reference-search/files': new Promise<void>(resolve => { goOn = resolve; }) });
    const names = () => screen.getAllByRole('option').map(item => item.textContent);
    await user.type('@cart');
    await option(/src\/cart\.ts/);
    expect(names()).toEqual(['src/cart.ts']);
    goOn();
    await option(/docs\/cart\.md/);
    expect(names()).toEqual(['src/cart.ts', 'docs/cart.md']);
  });

  it('an "@" that is no name leaves the sentence and Enter alone', async () => {
    jest.useFakeTimers();
    const server = openedChat({ folder: { path: 'C:/work/shop', name: 'shop' } });
    server.addChat({ id: 'other', title: 'Top 5 ideas' });
    const { network } = await openBox({ server, chat: 'a' });
    await user.type('Meet me @');
    await user.type(' 5');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    await user.press('Enter');
    await waitFor(() => expect(said(server)).toEqual(['Meet me @ 5']));

    await user.type('Use @media');
    await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument());
    const asked = network.count('list');
    for (const letter of ' rules in the page') {
      await user.type(letter);
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    }
    await act(() => jest.advanceTimersByTimeAsync(1_000));
    expect(network.count('list')).toBe(asked);
    await user.press('Enter');
    await waitFor(() => expect(said(server)[1]).toBe('Use @media rules in the page'));
  });

  it('finds apps and chats when the agents cannot be read', async () => {
    answerRequests([], { '/api/flow': new Error('away'), '/v1/personas': new Error('away') });
    await openBox({ server: openedChat(), chat: 'a' });
    await user.type('@cal');
    await option(/calendar/);
  });

  it('takes the "/" away again when nothing was chosen from the list of commands', async () => {
    await openBox({ server: openedChat(), chat: 'a' });
    await user.type('Fix the shop');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    await user.click(await screen.findByRole('menuitem', { name: 'All commands' }));
    expect(messageField()).toHaveValue('/Fix the shop');
    await waitFor(() => expect(messageField()).toHaveFocus());
    await user.press('Escape');
    expect(messageField()).toHaveValue('Fix the shop');
  });

  it('Enter never sends while the list still searches', async () => {
    const { network, server } = await openBox({ server: openedChat({ folder: { path: 'C:/work/shop', name: 'shop' } }), chat: 'a' });
    network.held = [];
    await user.type('Look at @zzz');
    expect(await screen.findByText('Searching…')).toBeInTheDocument();
    await user.press('Enter');
    expect(messageField()).toHaveValue('Look at @zzz');
    expect(screen.queryByText('Searching…')).not.toBeInTheDocument();
    network.release();
    await user.press('Enter');
    await waitFor(() => expect(said(server)).toEqual(['Look at @zzz']));
  });

  it('a command does its work and is not sent to the AI', async () => {
    const asked: Array<{ path: string; body: unknown }> = [];
    answerRequests(asked, { '/v1/chat/conversations/a/goal': { goal: { text: 'All tests pass', state: 'active', rounds: 0 } } });
    const { server } = await openBox({ server: openedChat(), chat: 'a' });
    await user.type('/go');
    await user.click(await option(/^\/goal/));
    expect(messageField()).toHaveValue('/goal ');
    await user.type('All tests pass');
    await user.press('Enter');
    await waitFor(() => expect(asked).toEqual([
      { path: '/v1/chat/conversations/a/goal', body: expect.objectContaining({ text: 'All tests pass' }) },
    ]));
    expect(messageField()).toHaveValue('');
    expect(said(server)).toEqual([]);
  });

  it('a command that did not work gives its text back', async () => {
    await openBox({ server: openedChat(), chat: 'a' });
    await user.type('/goal All tests pass');
    await user.press('Enter');
    await waitFor(() => expect(messageField()).toHaveValue('/goal All tests pass'));
  });

  it('text that only looks like a command goes to the AI', async () => {
    const { server } = await openBox({ server: openedChat(), chat: 'a' });
    await user.type('/usr/bin is full');
    await user.press('Enter');
    await user.type('//goal is a word');
    await user.press('Enter');
    await waitFor(() => expect(said(server)).toEqual(['/usr/bin is full', '/goal is a word']));
  });

  it('a goal in a new chat makes the chat and is its goal', async () => {
    const asked: Array<{ path: string; body: unknown }> = [];
    answerRequests(asked, { '/goal': { goal: { text: 'Ship it', state: 'active', rounds: 0 } } });
    const { started, talkOf } = await openBox();
    await screen.findByRole('button', { name: 'Who answers: Claude' });
    await user.type('/goal Ship it');
    await user.press('Enter');
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0].path).toBe(`/v1/chat/conversations/${started[0]}/goal`);
    expect(talkOf().messages.map(message => message.content)).toEqual(['Ship it']);
  });

  it('a goal nobody can work on yet stays in the box', async () => {
    answerRequests([], { '/api/model': [] });
    const { started } = await openBox();
    await user.type('/goal Ship it');
    await user.press('Enter');
    await option(/Sales agent/);
    await user.press('Escape');
    await waitFor(() => expect(messageField()).toHaveValue('/goal Ship it'));
    expect(started).toEqual([]);
  });

  it('a word that ends a goal begins no chat', async () => {
    const { started } = await openBox();
    await screen.findByRole('button', { name: 'Who answers: Claude' });
    await user.type('/goal clear');
    await user.press('Enter');
    await waitFor(() => expect(messageField()).toHaveValue('/goal clear'));
    expect(started).toEqual([]);
  });
});
