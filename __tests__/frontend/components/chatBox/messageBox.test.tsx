import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { rememberSetup } from '@/frontend/chat/box/newChatSetup';
import type { ChatSetup } from '@/shared/types/chatPage';
import { StandInDevice, StandInServer, standInSetup } from '../../chat/standInServer';
import { answerRequests, messageField, openBox, user } from './boxWindow';

beforeAll(() => {
  window.matchMedia = jest.fn(query => ({ matches: false, media: query, addEventListener: jest.fn(), removeEventListener: jest.fn() }) as never);
  Element.prototype.scrollIntoView = jest.fn();
  URL.createObjectURL = jest.fn(() => 'blob:picture');
  URL.revokeObjectURL = jest.fn();
  global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
});
beforeEach(() => {
  window.localStorage.clear();
  answerRequests();
});

const openChat = (setup: Partial<ChatSetup> = {}, working = false) => {
  const server = new StandInServer();
  server.addChat({ id: 'a', title: 'A chat', setup: { ...standInSetup, ...setup } });
  if (working) server.startRun('a');
  return server;
};
const said = (server: StandInServer) => server.talk('a').messages.map(message => message.content);
const option = (name: RegExp) => screen.findByRole('option', { name });

describe('sending', () => {
  it('sends with Enter, empties the box and keeps the cursor in it', async () => {
    const { server } = await openBox({ server: openChat(), chat: 'a' });
    await user.type('Hello\nyou');
    await user.press('Enter');
    await waitFor(() => expect(said(server)).toEqual(['Hello\nyou']));
    expect(messageField()).toHaveValue('');
    expect(messageField()).toHaveFocus();
  });

  it('sends once when Enter is pressed twice', async () => {
    const { server } = await openBox({ server: openChat(), chat: 'a' });
    fireEvent.change(messageField(), { target: { value: 'Once' } });
    fireEvent.keyDown(messageField(), { key: 'Enter' });
    fireEvent.keyDown(messageField(), { key: 'Enter' });
    await waitFor(() => expect(said(server)).toEqual(['Once']));
  });

  it('leaves Enter to somebody who composes a word', async () => {
    const { server } = await openBox({ server: openChat(), chat: 'a' });
    fireEvent.change(messageField(), { target: { value: 'にほん' } });
    fireEvent.keyDown(messageField(), { key: 'Enter', isComposing: true });
    fireEvent.keyDown(messageField(), { key: 'Enter', keyCode: 229 });
    expect(messageField()).toHaveValue('にほん');
    expect(said(server)).toEqual([]);
  });

  it('makes a chat with the first message and remembers who answered', async () => {
    const first = await openBox();
    await screen.findByRole('button', { name: 'Who answers: Claude' });
    await user.type('Hello');
    await user.press('Enter');
    await waitFor(() => expect(first.started).toHaveLength(1));
    await waitFor(() => expect(first.talkOf().messages).toHaveLength(1));
    expect(first.talkOf().setup).toEqual({ answerer: { kind: 'ai', id: 'model-1', name: 'Claude' }, apps: [], level: 'matters' });
    first.unmount();

    await openBox();
    expect(await screen.findByRole('button', { name: 'Who answers: Claude' })).toBeInTheDocument();
  });

  it('sends while the chat is still being read', async () => {
    const server = openChat();
    const { network } = await openBox({ server, chat: 'a', prepare: ({ network: way }) => { way.held = []; } });
    await user.type('Early');
    await user.press('Enter');
    expect(messageField()).toHaveValue('');
    await act(async () => network.release());
    await waitFor(() => expect(said(server)).toEqual(['Early']));
  });

  it('does not begin a chat with an AI that is not connected any more', async () => {
    rememberSetup({ answerer: { kind: 'ai', id: 'old', name: 'Old AI' }, level: 'never' });
    await openBox();
    expect(await screen.findByRole('button', { name: 'Who answers: Claude' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'When it asks you: Don’t ask' })).toBeInTheDocument();
  });

  it('asks who answers when no AI is there, and sends nothing by itself', async () => {
    answerRequests([], { '/api/model': [] });
    const { started } = await openBox();
    await user.type('Hello');
    await user.press('Enter');
    await user.click(await option(/Sales agent/));
    expect(started).toEqual([]);
    expect(messageField()).toHaveValue('Hello');
    await waitFor(() => expect(messageField()).toHaveFocus());
    await user.press('Enter');
    await waitFor(() => expect(started).toHaveLength(1));
  });
});

describe('while the agent works', () => {
  it('stops only with an empty box, and not by the second click of a double click on Send', async () => {
    const { server } = await openBox({ server: openChat({}, true), chat: 'a' });
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
    await user.type('And this');
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument();
    const button = screen.getByRole('button', { name: 'Send' });
    await user.click(button);
    await user.click(button, 2);
    await waitFor(() => expect(said(server)).toEqual(['And this']));
    expect(server.talk('a').run).toBeDefined();
    await user.click(screen.getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(server.talk('a').run).toBeUndefined());
  });

  it('keeps a message until the agent is finished, and lets it be sent now', async () => {
    const { server } = await openBox({ server: openChat({}, true), chat: 'a' });
    await user.type('Later');
    await user.click(screen.getByRole('button', { name: 'When it is sent: Now' }));
    await user.click(await screen.findByRole('menuitemradio', { name: /After this is finished/ }));
    await waitFor(() => expect(messageField()).toHaveFocus());
    await user.press('Enter');
    const waiting = await screen.findByRole('list', { name: 'Waiting messages' });
    expect(within(waiting).getByText('Later')).toBeInTheDocument();
    expect(said(server)).toEqual([]);
    await user.click(within(waiting).getByRole('button', { name: 'Send now' }));
    await waitFor(() => expect(said(server)).toEqual(['Later']));
    await waitFor(() => expect(screen.queryByRole('list', { name: 'Waiting messages' })).not.toBeInTheDocument());
    expect(messageField()).toHaveFocus();
  });

  it('brings a waiting message back into the box, or takes it back', async () => {
    const { store, server } = await openBox({ server: openChat({}, true), chat: 'a' });
    act(() => {
      store.send('a', { text: 'First', when: 'after' });
      store.send('a', { text: 'Second', when: 'after' });
    });
    await waitFor(() => expect(server.talk('a').outbox).toHaveLength(2));
    await user.click(screen.getByRole('button', { name: 'Edit the message “First”' }));
    await waitFor(() => expect(messageField()).toHaveValue('First'));
    await waitFor(() => expect(messageField()).toHaveFocus());
    await user.click(screen.getByRole('button', { name: 'Take back the message “Second”' }));
    await waitFor(() => expect(server.talk('a').outbox).toEqual([]));
    expect(messageField()).toHaveFocus();
  });
});

describe('names and commands', () => {
  it('a chosen name stands in the box, and the AI gets where it leads', async () => {
    const server = openChat({ folder: { path: 'C:/work/shop', name: 'shop' } });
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
    await user.press('Enter');
    await waitFor(() => expect(said(server)).toEqual(['Ask [@Sales report](/chat?conversation=other&workspace=default-workspace) `src/cart.ts`']));
  });

  it('an app named in a chat with an AI is there for it', async () => {
    const server = openChat();
    await openBox({ server, chat: 'a' });
    await user.type('@cal');
    await user.click(await option(/calendar/));
    await waitFor(() => expect(server.talk('a').setup.apps).toEqual([{ server: 'calendar' }]));
  });

  it('Enter never sends while the list still searches', async () => {
    const { network, server } = await openBox({ server: openChat({ folder: { path: 'C:/work/shop', name: 'shop' } }), chat: 'a' });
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
    const { server } = await openBox({ server: openChat(), chat: 'a' });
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
    await openBox({ server: openChat(), chat: 'a' });
    await user.type('/goal All tests pass');
    await user.press('Enter');
    await waitFor(() => expect(messageField()).toHaveValue('/goal All tests pass'));
  });

  it('text that only looks like a command goes to the AI', async () => {
    const { server } = await openBox({ server: openChat(), chat: 'a' });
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
});

describe('files', () => {
  const paste = (data: { text?: string; html?: string; files?: File[] }) => fireEvent.paste(messageField(), {
    clipboardData: {
      files: data.files ?? [],
      items: (data.files ?? []).map(file => ({ kind: 'file', getAsFile: () => file })),
      types: [...(data.text ? ['text/plain'] : []), ...(data.html ? ['text/html'] : [])],
      getData: () => data.text ?? '',
    },
  });

  it('a picture is pasted as a file, cells of a table as text', async () => {
    const { store } = await openBox({ server: openChat(), chat: 'a' });
    const picture = new File(['x'], 'image.png', { type: 'image/png' });
    expect(paste({ text: '1\t2', html: '<table>', files: [picture] })).toBe(true);
    expect(store.getState().drafts.get('a')?.files ?? []).toEqual([]);
    expect(paste({ files: [picture] })).toBe(false);
    expect(await screen.findByRole('button', { name: 'Remove image.png' })).toBeInTheDocument();
  });

  it('a very long text becomes a file, and can be put back as text', async () => {
    const { server, store } = await openBox({ server: openChat(), chat: 'a' });
    const long = 'word '.repeat(40_000);
    File.prototype.text ??= function text(this: File) { return Promise.resolve(this.size === long.length ? long : ''); };
    paste({ text: long });
    expect(messageField()).toHaveValue('');
    expect(await screen.findByText('Pasted text.txt')).toBeInTheDocument();
    await waitFor(() => expect(server.uploadedFiles()).toHaveLength(1));
    await user.click(screen.getByRole('button', { name: 'Put in the box as text' }));
    await waitFor(() => expect(messageField().value.trim()).toHaveLength(long.trim().length));
    expect(store.getState().drafts.get('a')?.files).toEqual([]);
  });

  it('files dropped anywhere on the page come into the box', async () => {
    const { server } = await openBox({ server: openChat(), chat: 'a' });
    const dataTransfer = {
      types: ['Files'],
      items: [
        { kind: 'file', getAsFile: () => new File(['1'], 'one.pdf'), webkitGetAsEntry: () => ({ isDirectory: false }) },
        { kind: 'file', getAsFile: () => new File([''], 'folder'), webkitGetAsEntry: () => ({ isDirectory: true }) },
      ],
    };
    fireEvent.dragOver(document.body, { dataTransfer });
    expect(await screen.findByText('Drop to add')).toBeInTheDocument();
    fireEvent.drop(document.body, { dataTransfer });
    expect(await screen.findByText('one.pdf')).toBeInTheDocument();
    expect(screen.getByText(/A folder cannot be added as a file/)).toBeInTheDocument();
    expect(screen.queryByText('Drop to add')).not.toBeInTheDocument();
    await waitFor(() => expect(server.uploadedFiles()).toHaveLength(1));
  });

  it('says at the file what the AI gets of it', async () => {
    const server = openChat();
    server.noteOfFiles = { code: 'text-extracted', shortened: { kept: 1000 } };
    const { store } = await openBox({ server, chat: 'a' });
    act(() => { store.addDraftFiles('a', [new File(['1'], 'report.docx')]); });
    expect(await screen.findByText(/^Text extracted · .*1,000/)).toBeInTheDocument();
  });

  it('a refused upload says so at the file and can be tried again', async () => {
    const device = new StandInDevice();
    const { network, store, server } = await openBox({ server: openChat(), chat: 'a', device });
    network.refuseNext('uploadFile', 413);
    act(() => { store.addDraftFiles('a', [new File(['1'], 'one.pdf')]); });
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(server.uploadedFiles()).toHaveLength(1));
    await user.click(screen.getByRole('button', { name: 'Remove one.pdf' }));
    await waitFor(() => expect(screen.queryByText('one.pdf')).not.toBeInTheDocument());
    await waitFor(() => expect(messageField()).toHaveFocus());
  });
});

describe('what is chosen below the text', () => {
  it('folder and level of a chat change in place, by keyboard too', async () => {
    const server = openChat();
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
    await openBox({ server: openChat(), chat: 'a' });
    await user.type('Fix the shop');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Goal' }));
    expect(messageField()).toHaveValue('/goal Fix the shop');
    await waitFor(() => expect(messageField()).toHaveFocus());
    await user.click(screen.getByRole('button', { name: 'Add' }));
    await user.click(await screen.findByRole('menuitem', { name: 'AI team' }));
    expect(messageField()).toHaveValue('/ultrateam Fix the shop');
    expect(messageField().selectionStart).toBe('/ultrateam Fix the shop'.length);
  });
});

it('says above the box what goes on beyond the talk', async () => {
  answerRequests([], {
    '/v1/chat/conversations/a/goal': { goal: { text: 'All tests pass', state: 'active', rounds: 4 } },
    '/v1/chat/conversations/a/workflows': { runs: [{ status: 'running', helperCount: 12 }, { status: 'done', helperCount: 3 }] },
  });
  const onOpenDetails = jest.fn();
  await openBox({ server: openChat(), chat: 'a', onOpenDetails });
  expect(await screen.findByRole('button', { name: '12 helpers at work' })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Goal: All tests pass · round 4' }));
  expect(onOpenDetails).toHaveBeenCalledWith('goal');
});
