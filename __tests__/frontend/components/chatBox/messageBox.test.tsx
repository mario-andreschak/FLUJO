import { draftFileOf } from '@/frontend/chat/store/sending';
import { reach } from '@/frontend/services/reach';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { StandInDevice, StandInServer } from '../../chat/standInServer';
import { answerRequests, completeWindow, messageField, openBox, openedChat, option, said, user } from './boxWindow';

beforeAll(completeWindow);
beforeEach(() => {
  window.localStorage.clear();
  answerRequests();
});

it('has the microphone unless it was turned off in Settings', async () => {
  const { unmount } = await openBox({ server: openedChat(), chat: 'a' });
  expect(screen.getByRole('button', { name: 'Speak instead of typing' })).toBeInTheDocument();
  unmount();
  await openBox({ server: openedChat(), chat: 'a', speech: { enabled: false } });
  expect(screen.queryByRole('button', { name: 'Speak instead of typing' })).toBeNull();
});

describe('sending', () => {
  it('sends with Enter, empties the box and keeps the cursor in it', async () => {
    const { server } = await openBox({ server: openedChat(), chat: 'a' });
    await user.type('Hello\nyou');
    await user.press('Enter');
    await waitFor(() => expect(said(server)).toEqual(['Hello\nyou']));
    expect(messageField()).toHaveValue('');
    expect(messageField()).toHaveFocus();
  });

  it('sends once when Enter is pressed twice', async () => {
    const { server } = await openBox({ server: openedChat(), chat: 'a' });
    fireEvent.change(messageField(), { target: { value: 'Once' } });
    fireEvent.keyDown(messageField(), { key: 'Enter' });
    fireEvent.keyDown(messageField(), { key: 'Enter' });
    await waitFor(() => expect(said(server)).toEqual(['Once']));
  });

  it('leaves Enter to somebody who composes a word', async () => {
    const { server } = await openBox({ server: openedChat(), chat: 'a' });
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

  it('says what a message does while a step asks whether the work is right', async () => {
    const server = openedChat();
    server.ask('a', 'one', { kind: 'task', actions: ['approve', 'reject'], options: { mode: 'approval', goesBack: true } });
    await openBox({ server, chat: 'a' });
    expect(await screen.findByPlaceholderText('Say what should be different')).toBe(messageField());
  });

  it('sends while the chat is still being read', async () => {
    const server = openedChat();
    const { network } = await openBox({ server, chat: 'a', prepare: ({ network: way }) => { way.held = []; } });
    await user.type('Early');
    await user.press('Enter');
    expect(messageField()).toHaveValue('');
    await act(async () => network.release());
    await waitFor(() => expect(said(server)).toEqual(['Early']));
  });

  it('says that nobody is there who can answer, and keeps the words', async () => {
    answerRequests([], { '/v1/chat/new-chat': { answerer: { kind: 'ai', id: '', name: '' }, level: 'matters' } });
    const onNoAnswerer = jest.fn();
    const { started } = await openBox({ onNoAnswerer });
    await user.type('Hello');
    await user.press('Enter');
    expect(onNoAnswerer.mock.calls).toEqual([['before sending']]);
    await user.click(await screen.findByRole('button', { name: 'Who answers: Choose an AI' }));
    expect(onNoAnswerer).toHaveBeenLastCalledWith('before writing');
    expect(started).toEqual([]);
    expect(messageField()).toHaveValue('Hello');
  });
});

describe('while the agent works', () => {
  it('stops only with an empty box, and not by the second click of a double click on Send', async () => {
    const { server } = await openBox({ server: openedChat({}, true), chat: 'a' });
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
    const { server } = await openBox({ server: openedChat({}, true), chat: 'a' });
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

  it('does not say that a message goes to the agent before FLUJO has it', async () => {
    const isReached = jest.spyOn(reach, 'is').mockReturnValue(false);
    const { store, server, network } = await openBox({ server: openedChat({}, true), chat: 'a' });
    network.held = [];
    act(() => { store.send('a', { text: 'Quick', when: 'now' }); });
    const waiting = await screen.findByRole('list', { name: 'Waiting messages' });
    expect(waiting).toHaveTextContent(/Not with FLUJO yet\. It goes there by itself|Not sent yet\. FLUJO keeps trying/);
    expect(waiting).not.toHaveTextContent('next good moment');
    network.offline = true;
    await act(async () => network.release());
    await waitFor(() => expect(waiting).toHaveTextContent('Not sent yet. FLUJO keeps trying.'));
    expect(waiting).not.toHaveTextContent('next good moment');
    isReached.mockRestore();
    network.offline = false;
    await waitFor(() => expect([...server.talk('a').outbox.map(({ text }) => text), ...said(server)]).toContain('Quick'));
  });

  it('brings a waiting message back into the box, or takes it back', async () => {
    const { store, server } = await openBox({ server: openedChat({}, true), chat: 'a' });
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

  it('says when the agent already has the message somebody wants to take back', async () => {
    const { store, network, server } = await openBox({ server: openedChat({}, true), chat: 'a' });
    act(() => { store.send('a', { text: 'First', when: 'after' }); });
    await waitFor(() => expect(server.talk('a').outbox).toHaveLength(1));
    network.refuseNext('deleteMessage', 409);
    await user.click(screen.getByRole('button', { name: 'Take back the message “First”' }));
    expect(await screen.findByText(/^The agent already has this message/)).toBeInTheDocument();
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
    const { store } = await openBox({ server: openedChat(), chat: 'a' });
    const picture = new File(['x'], 'image.png', { type: 'image/png' });
    expect(paste({ text: '1\t2', html: '<table>', files: [picture] })).toBe(true);
    expect(store.getState().drafts.get('a')?.files ?? []).toEqual([]);
    expect(paste({ files: [picture] })).toBe(false);
    expect(await screen.findByRole('button', { name: 'Remove image.png' })).toBeInTheDocument();
  });

  it('a very long text becomes a file, and can be put back as text', async () => {
    const { server, store } = await openBox({ server: openedChat(), chat: 'a' });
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
    const { server } = await openBox({ server: openedChat(), chat: 'a' });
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
    const server = openedChat();
    server.noteOfFiles = { code: 'text-extracted', shortened: { kept: 1000 } };
    const { store } = await openBox({ server, chat: 'a' });
    act(() => { store.addDraftFiles('a', [new File(['1'], 'report.docx')]); });
    expect(await screen.findByText(/^Text extracted · .*1,000/)).toBeInTheDocument();
  });

  it('shows a picture with only a web address as sent as image instead of 0 B, even when local file storage fails', async () => {
    const device = new StandInDevice();
    const baseStorage = device.storage();
    jest.spyOn(device, 'storage').mockReturnValue({
      ...baseStorage,
      readFile: () => Promise.reject(new Error('IndexedDB unavailable')),
    });
    const { store, container } = await openBox({ server: openedChat(), chat: 'a', device });
    act(() => {
      store.changeDraft('a', {
        files: [draftFileOf({ id: 'm1:0', href: 'https://images.example.test/sunrise.png', name: '', mimeType: 'image/*' })],
      });
    });
    expect(await screen.findByText('Picture')).toBeInTheDocument();
    expect(screen.getByText('Sent as image')).toBeInTheDocument();
    expect(screen.queryByText('0 B')).toBeNull();
    await waitFor(() => expect(container.querySelector('img')?.getAttribute('src')).toBe('https://images.example.test/sunrise.png'));
    expect(screen.getByRole('button', { name: 'Remove Picture' })).toBeInTheDocument();
  });

  it('says how many there are only while some of them are out of sight', async () => {
    const watchers: Array<() => void> = [];
    global.ResizeObserver = class {
      constructor(onChange: () => void) { watchers.push(onChange); }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as never;
    try {
      const { store } = await openBox({ server: openedChat(), chat: 'a' });
      act(() => { store.addDraftFiles('a', Array.from({ length: 7 }, (_, at) => new File(['1'], `${at}.pdf`))); });
      const list = await screen.findByRole('list', { name: 'Files' });
      expect(screen.queryByText('With 7 files')).toBeNull();
      Object.defineProperties(list, { scrollHeight: { value: 230, configurable: true }, clientHeight: { value: 176, configurable: true } });
      act(() => watchers.forEach(tell => tell()));
      expect(screen.getByText('With 7 files')).toBeVisible();
      Object.defineProperty(list, 'scrollHeight', { value: 176 });
      act(() => watchers.forEach(tell => tell()));
      expect(screen.queryByText('With 7 files')).toBeNull();
    } finally {
      completeWindow();
    }
  });

  it('a refused upload says so at the file and can be tried again', async () => {
    const device = new StandInDevice();
    const { network, store, server } = await openBox({ server: openedChat(), chat: 'a', device });
    network.refuseNext('uploadFile', 413);
    act(() => { store.addDraftFiles('a', [new File(['1'], 'one.pdf')]); });
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(server.uploadedFiles()).toHaveLength(1));
    await user.click(screen.getByRole('button', { name: 'Remove one.pdf' }));
    await waitFor(() => expect(screen.queryByText('one.pdf')).not.toBeInTheDocument());
    await waitFor(() => expect(messageField()).toHaveFocus());
  });

  it('taking out a file with the finger brings up no keyboard', async () => {
    jest.mocked(window.matchMedia).mockImplementation(query => ({ matches: query.includes('coarse'), addEventListener: jest.fn(), removeEventListener: jest.fn() }) as never);
    const { store } = await openBox({ server: openedChat(), chat: 'a' });
    act(() => { store.addDraftFiles('a', [new File(['1'], 'one.pdf')]); });
    await user.click(await screen.findByRole('button', { name: 'Remove one.pdf' }));
    await waitFor(() => expect(screen.queryByText('one.pdf')).not.toBeInTheDocument());
    expect(messageField()).not.toHaveFocus();
    completeWindow();
  });
});
