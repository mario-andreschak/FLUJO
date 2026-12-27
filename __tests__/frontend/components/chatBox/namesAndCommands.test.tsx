import { NOBODY } from '@/frontend/chat/setup/answerers';
import { createRef } from 'react';
import { act, screen, waitFor } from '@testing-library/react';
import type { MessageBoxHandle } from '@/frontend/chat/box/MessageBox';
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
    expect(screen.getAllByRole('option').map(item => item.textContent)).toEqual(['Sales agentAgent · Writes offers', 'Sales reportChat']);
    await user.press('ArrowDown');
    await user.press('Enter');
    expect(messageField()).toHaveValue('Ask @Sales report ');
    await user.type('@cart');
    await option(/src\/cart\.ts/);
    await user.press('Tab');
    expect(messageField()).toHaveValue('Ask @Sales report @cart.ts ');
    await user.press('Enter');
    await waitFor(() => expect(said(server)).toEqual(['Ask [@Sales report](/chat?conversation=other&workspace=default-workspace) `src/cart.ts`']));
  });

  it('"@" alone already names the chats', async () => {
    const server = openedChat();
    server.addChat({ id: 'other', title: 'Sales report' });
    await openBox({ server, chat: 'a' });
    await user.type('@');
    await option(/^Sales report ?Chat$/);
  });

  it('does not move Start when the list already fits in the window', async () => {
    const scroll = jest.mocked(Element.prototype.scrollIntoView);
    scroll.mockClear();
    await openBox({ server: openedChat(), chat: 'a' });
    await user.type('@');
    await option(/^Sales agent/);
    expect(scroll).not.toHaveBeenCalled();
  });

  it('an app named in a chat with an AI is there for it', async () => {
    const server = openedChat();
    await openBox({ server, chat: 'a' });
    await user.type('@cal');
    await user.click(await option(/^calendar ?App$/));
    expect(jest.mocked(global.fetch).mock.calls.flat()).toContain('/api/reference-search/apps?conversationId=a');
    await waitFor(() => expect(server.talk('a').setup.apps).toEqual([{ server: 'calendar' }]));
  });

  it('one tool and one piece of content of an app can be named, and the AI gets both', async () => {
    const server = openedChat({ apps: [{ server: 'calendar', tools: ['list_events'] }] });
    await openBox({ server, chat: 'a' });
    await user.type('Use @event');
    await user.click(await option(/^add_event ?Tool · calendar$/));
    await waitFor(() => expect(server.talk('a').setup.apps).toEqual([{ server: 'calendar', tools: ['list_events', 'add_event'] }]));
    await user.type('with @holi');
    await user.click(await option(/^Team holidays/));
    await user.press('Enter');
    await waitFor(() => expect(said(server)).toEqual([
      'Use [@add\\_event](/mcp?server=calendar&tool=add_event&workspace=default-workspace) with '
      + '[@Team holidays](/mcp?server=calendar&resource=cal%3A%2F%2Fteam&workspace=default-workspace)',
    ]));
  });

  it('the best name stands first whatever it is, a file is there once, and the AI gets its path', async () => {
    const at = (path: string) => ({ path: `C:\\work\\shop\\${path.replaceAll('/', '\\')}`, name: path.split('/').at(-1)!, isDirectory: false });
    answerRequests([], {
      parts: [
        { kind: 'resource', id: 'file:///C:/work/shop/src/checkout.ts', name: 'checkout.ts', about: 'Read by the filesystem server' },
        { kind: 'resource', id: 'file:///c%3A/work/shopping/checkout%20list.txt', name: 'checkout list.txt' },
        { kind: 'tool', id: 'pay', name: 'pay', about: 'Pays at the checkout' },
      ],
      files: [at('test/checkout.test.ts'), at('src/checkout.ts'), at('src/pages/page-0.tsx')],
    });
    const server = openedChat({ folder: { path: 'C:\\work\\shop', name: 'shop' } });
    server.addChat({ id: 'later', title: 'A fast checkout' });
    server.addChat({ id: 'other', title: 'Checkout is slow' });
    await openBox({ server, chat: 'a' });
    await user.type('Explain @checkout');
    await option(/^Checkout is slow/);
    await option(/^pay/);
    await waitFor(() => expect(screen.getAllByRole('option').map(item => item.textContent)).toEqual([
      'checkout.tssrc/checkout.ts',
      'checkout.test.tstest/checkout.test.ts',
      'checkout list.txtc:/work/shopping/checkout list.txt',
      'Checkout is slowChat',
      'A fast checkoutChat',
      'payTool · calendar',
    ]));
    await user.press('Enter');
    expect(messageField()).toHaveValue('Explain @checkout.ts ');
    await user.press('Enter');
    await waitFor(() => expect(said(server)).toEqual(['Explain `src/checkout.ts`']));
    expect(server.talk('a').setup.apps).toEqual([]);
  });

  it('finds a file at the chat folder root from a path query', async () => {
    answerRequests([], { files: [{ path: 'C:/work/shop/draft.md', name: 'draft.md', isDirectory: false }] });
    await openBox({ server: openedChat({ folder: { path: 'C:/work/shop', name: 'shop' } }), chat: 'a' });
    await user.type('@shop/draft');
    expect((await option(/draft\.md/)).textContent).toBe('draft.md');
  });

  it('finds a path but shows only its file name when a chat has no folder', async () => {
    answerRequests([], { parts: [{ kind: 'resource', id: 'file:///C:/Users/Moe/AppData/Local/FLUJO/data/draft.md', name: 'draft.md' }] });
    await openBox({ server: openedChat(), chat: 'a' });
    await user.type('@data/draft');
    expect((await option(/draft\.md/)).textContent).toBe('draft.md');
  });

  it('a saved variable is named without its value', async () => {
    const server = openedChat();
    await openBox({ server, chat: 'a', variables: { SHOP_KEY: { value: '', metadata: { isSecret: true } } } });
    await user.type('Sign in with @shop');
    await user.click(await option(/^SHOP_KEY ?Saved variable · The AI sees only the name/));
    await user.press('Enter');
    await waitFor(() => expect(said(server)).toEqual(['Sign in with `${global:SHOP_KEY}`']));
  });

  it('shows the files found so far, and then all of them', async () => {
    await openBox({ server: openedChat({ folder: { path: 'C:/work/shop', name: 'shop' } }), chat: 'a' });
    let goOn!: () => void;
    answerRequests([], { '/api/reference-search/files': new Promise<void>(resolve => { goOn = resolve; }) });
    const names = () => screen.getAllByRole('option').map(item => item.textContent);
    await user.type('@cart');
    await option(/src\/cart\.ts/);
    expect(names()).toEqual(['cart.tssrc/cart.ts']);
    goOn();
    await option(/docs\/cart\.md/);
    expect(names()).toEqual(['cart.tssrc/cart.ts', 'cart.mddocs/cart.md']);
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

  it.each([
    'What does @Injectable do?',
    'Use @media rules in the page',
  ])('Enter sends "%s" again although the first chat has these words in its name', async question => {
    const server = openedChat();
    server.addChat({ id: 'other', title: question });
    const { store } = await openBox({ server, chat: 'a' });
    await user.type(question);
    await option(/Use @media|What does/);
    expect(screen.queryByRole('option', { selected: true })).not.toBeInTheDocument();
    expect(messageField()).not.toHaveAttribute('aria-activedescendant');
    await user.press('Enter');
    await waitFor(() => expect(said(server)).toEqual([question]));

    await user.type(question);
    await option(/Use @media|What does/);
    await user.press('Tab');
    expect(store.getState().drafts.get('a')?.text).toContain(`@${question.replaceAll('@', ' ').replace(/\s+/g, ' ')}`);
  });

  it.each([
    ['begins the name', 'Ask @Sales ag', []],
    ['is chosen with the arrow keys', 'Ask @offers writes', ['ArrowDown']],
  ])('Enter picks a name with a space when what was typed %s', async (_name, text, keys) => {
    await openBox({ server: openedChat(), chat: 'a' });
    await user.type(text);
    await option(/Sales agent/);
    for (const key of keys) await user.press(key);
    await user.press('Enter');
    expect(messageField()).toHaveValue('Ask @Sales agent ');
  });

  it('finds apps and chats when the agents cannot be read', async () => {
    answerRequests([], { '/api/flow': new Error('away'), '/v1/personas': new Error('away') });
    await openBox({ server: openedChat(), chat: 'a' });
    await user.type('@cal');
    await option(/^calendar ?App$/);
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

  it('Enter runs a command whose whole name was typed', async () => {
    answerRequests([], { '/v1/chat/conversations/a/goal': { goal: null } });
    await openBox({ server: openedChat(), chat: 'a' });
    await user.type('/goal');
    await option(/^\/goal/);
    await user.press('Enter');
    expect(await screen.findByText('Goal of this chat')).toBeTruthy();
    expect(messageField()).toHaveValue('');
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
    await waitFor(() => expect(asked.at(-1)?.path).toBe(`/v1/chat/conversations/${started[0]}/goal`));
    expect(talkOf().messages.map(message => message.content)).toEqual(['Ship it']);
  });

  it('a goal whose message is edited before the chat was made stands in the box as it was typed', async () => {
    const asked: Array<{ path: string; body: unknown }> = [];
    answerRequests(asked, { '/goal': { goal: { text: 'Ship it', state: 'active', rounds: 0 } } });
    const box = createRef<MessageBoxHandle>();
    const { store, started, network } = await openBox({ ref: box, onOpenChat: jest.fn(), prepare: parts => { parts.network.offline = true; } });
    await screen.findByRole('button', { name: 'Who answers: Claude' });
    await user.type('/goal Ship it');
    await user.press('Enter');
    await waitFor(() => expect(store.getState().chats.get(started[0])?.outbox).toHaveLength(1));
    await act(async () => box.current!.edit(store.getState().chats.get(started[0])!.outbox[0].clientId));
    network.offline = false;
    await act(async () => window.dispatchEvent(new Event('online')));
    await waitFor(() => expect(network.count('deleteMessage')).toBeGreaterThan(0));
    await act(async () => {});
    expect([...store.getState().drafts].map(([chat, { text }]) => [chat, text])).toEqual([['new', '/goal Ship it']]);
    expect(asked.filter(({ path }) => path.endsWith('/goal'))).toEqual([]);
  });

  it('/new opens Start and /fork a copy of the chat, and on Start neither is offered', async () => {
    const onOpenChat = jest.fn();
    const server = openedChat();
    server.addMessage('a', { id: 'm1', content: 'Hello' });
    const { unmount } = await openBox({ server, chat: 'a', onOpenChat });
    await user.type('/new');
    await user.press('Enter');
    await waitFor(() => expect(onOpenChat).toHaveBeenLastCalledWith());
    await user.type('/fork');
    await user.press('Enter');
    await waitFor(() => expect(onOpenChat).toHaveBeenLastCalledWith(expect.any(String)));
    const [copy] = onOpenChat.mock.lastCall!;
    expect(server.row(copy).title).toBe(`${server.row('a').title} 2`);
    expect(messageField()).toHaveValue('');

    unmount();
    await openBox({ onOpenChat });
    await user.type('/');
    await option(/\/goal/);
    expect(screen.queryByRole('option', { name: /\/(new|fork)/ })).toBeNull();
  });

  it('a goal nobody can work on yet stays in the box', async () => {
    answerRequests([], { '/api/model': [], '/v1/chat/new-chat': { answerer: NOBODY, level: 'matters' } });
    const onNoAnswerer = jest.fn();
    const { started } = await openBox({ onNoAnswerer });
    await user.type('/goal Ship it');
    await user.press('Enter');
    await waitFor(() => expect(onNoAnswerer).toHaveBeenCalledWith('before sending'));
    expect(messageField()).toHaveValue('/goal Ship it');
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
