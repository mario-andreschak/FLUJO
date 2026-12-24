/** @jest-environment jsdom */
import { useEffect, useState } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { createChatStore } from '@/frontend/chat/store';
import { ChatStoreProvider } from '@/frontend/chat/store/react';
import { ChatTalk } from '@/frontend/chat/talk/ChatTalk';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { COMPACTION_SUMMARY_MARKER } from '@/shared/summaryMarker';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { Matter } from '@/shared/types/chatPage';
import type { WorkflowRunView } from '@/shared/types/workflow';
import { settle } from '../chatWindow';
import { StandInDevice, StandInNetwork, StandInServer } from '../standInServer';
import { answers, asks, calls, results, says } from './talkFixtures';

// These ship ESM, which Jest cannot load. The browser checks show real Markdown.
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));

beforeAll(() => {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = () => {};
  global.CSS = { escape: (text: string) => text } as typeof CSS;
  window.matchMedia ??= (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never;
});
beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

const wait = (milliseconds?: number) => act(() => settle(milliseconds));

/** Two windows on one server: the one that is painted, and what another one would do. */
async function openTalk(messages: FlujoChatMessage[] = [asks('1'), answers('2')], prepare?: (server: StandInServer) => void) {
  const server = new StandInServer();
  server.addChat({ id: 'chat', title: 'Shop', messages });
  prepare?.(server);
  const network = new StandInNetwork(server);
  const store = createChatStore(network.api(), new StandInDevice().storage());
  const onOpenChat = jest.fn();
  const onShow = jest.fn();
  function Page() {
    const [chat] = useState('chat');
    useEffect(() => store.openChat(chat), [chat]);
    return <ChatTalk chatId={chat} onOpenChat={onOpenChat} onShow={onShow} />;
  }
  render(<I18nProvider><ChatStoreProvider create={() => store}><Page /></ChatStoreProvider></I18nProvider>);
  await wait();
  return { server, network, store, onOpenChat, onShow };
}

const click = async (name: string | RegExp, within_: { getByRole: typeof screen.getByRole } = screen) => {
  fireEvent.click(within_.getByRole('button', { name }));
  await wait();
};
const fieldOf = (label: string | RegExp) =>
  screen.getByLabelText<HTMLInputElement | HTMLTextAreaElement>(label, { selector: 'input, textarea' });
const write = (label: string | RegExp, value: string) => fireEvent.change(fieldOf(label), { target: { value } });

async function withMatter(facts: Partial<Matter>) {
  const page = await openTalk();
  const given = jest.spyOn(page.server, 'answer');
  page.server.ask('chat', 'matter', facts);
  await wait();
  return { ...page, given: () => given.mock.calls.at(-1)?.[1] };
}

describe('what waits for the person', () => {
  it('takes one choice, or own words instead of it', async () => {
    const { given } = await withMatter({ options: [{ prompt: 'Which one?', options: ['A', 'B', 'Type your own answer'] }] });
    expect(screen.getAllByRole('radio')).toHaveLength(2);
    await click('Send');
    expect(screen.getByRole('alert').textContent).toBe('This question still needs an answer.');
    fireEvent.click(screen.getByLabelText('A'));
    write('Or in your own words', 'C');
    expect((screen.getByLabelText('A') as HTMLInputElement).checked).toBe(false);
    await click('Send');
    expect(given()).toEqual({ action: 'answer', answers: [['C']] });
    expect(screen.queryByRole('radio')).toBeNull();
  });

  it('takes several choices of several questions', async () => {
    const { given } = await withMatter({
      options: [{ prompt: 'Which?', options: ['A', 'B'], multiple: true }, { prompt: 'How?', options: ['Fast'], custom: false }],
    });
    fireEvent.click(screen.getByLabelText('B'));
    fireEvent.click(screen.getByLabelText('A'));
    write('Or in your own words', 'D');
    fireEvent.click(screen.getByLabelText('Fast'));
    await click('Send');
    expect(given()).toEqual({ action: 'answer', answers: [['A', 'B', 'D'], ['Fast']] });
  });

  it('says what a tool wants to do, all of it, and lets the person say no with a word to the AI', async () => {
    const { given } = await withMatter({
      kind: 'approval', text: 'bash__run', why: 'It deletes files.', actions: ['approve', 'reject'],
      options: { tool: 'bash__run', arguments: '{"cwd":"/shop","command":"rm -rf old"}' },
    });
    const card = screen.getByRole('region', { name: 'Run this command?' });
    expect(within(card).getByText('It deletes files.')).toBeTruthy();
    expect(card.querySelector('pre')?.textContent).toBe('rm -rf old\ncwd: /shop');
    expect(within(card).queryByRole('button', { name: 'Always allow here' })).toBeNull();
    await click('Don’t allow');
    write('What should the AI do instead?', 'Move it');
    await click('Don’t allow');
    expect(given()).toEqual({ action: 'reject', reason: 'Move it' });
  });

  it('allows once or always', async () => {
    const { given } = await withMatter({ kind: 'approval', text: 'mail__send', actions: ['approve', 'always', 'reject'] });
    expect(screen.getByRole('region', { name: 'Use send in mail?' })).toBeTruthy();
    await click('Always allow here');
    expect(given()).toEqual({ action: 'always' });
  });

  it('shows the form of an app and what is still missing in it', async () => {
    const { given } = await withMatter({
      kind: 'form', text: 'Where to?', actions: ['submit', 'decline', 'cancel'], options: { app: 'Parcels' },
      schema: {
        type: 'object', required: ['street'],
        properties: { street: { type: 'string', title: 'Street' }, gift: { type: 'boolean', title: 'Gift' } },
      },
    });
    expect(screen.getByRole('region', { name: 'Parcels needs something from you' })).toBeTruthy();
    await click('Send');
    expect(given()).toBeUndefined();
    expect(screen.getByRole('alert')).toBeTruthy();
    write(/^Street/, 'Main 1');
    fireEvent.click(screen.getByLabelText('Gift'));
    await click('Send');
    expect(given()).toEqual({ action: 'submit', content: { street: 'Main 1', gift: true } });
  });

  it('opens the page an app asks for only after a click, and then waits until the person is finished', async () => {
    const { given } = await withMatter({
      kind: 'form', text: 'Sign in', actions: ['done', 'decline', 'cancel'], options: { app: 'Parcels', url: 'https://example.com/in' },
    });
    const link = screen.getByRole('link', { name: 'Open the page' });
    expect(link.getAttribute('href')).toBe('https://example.com/in');
    expect(screen.queryByRole('button', { name: 'I’ve finished' })).toBeNull();
    fireEvent.click(link);
    await click('I’ve finished');
    expect(given()).toEqual({ action: 'done' });
  });

  it('never offers to open an address that is not a web page', async () => {
    await withMatter({ kind: 'form', text: 'Go', actions: ['done', 'decline'], options: { app: 'X', url: 'javascript:alert(1)' } });
    expect(screen.queryByRole('link', { name: 'Open the page' })).toBeNull();
    expect(screen.getByText(/not a safe web address/)).toBeTruthy();
  });

  it('answers a step of an agent with the text the person changed', async () => {
    const { given } = await withMatter({
      kind: 'task', title: 'Check the letter', text: 'Is it right?', actions: ['submit', 'decline'], helper: 'helper',
      options: { requestId: 'r', nodeId: 'n', mode: 'edit', title: '', prompt: '', candidate: 'Dear', digest: 'd1' },
    });
    expect(screen.getByText('A helper asks')).toBeTruthy();
    write(/^You can change this text/, 'Dear Anna');
    await click('Send');
    expect(given()).toEqual({ action: 'submit', digest: 'd1', value: 'Dear Anna' });
  });

  it('says what an error means and what the person can do', async () => {
    const { given } = await withMatter({
      kind: 'decision', text: 'Failed', actions: ['retry'],
      options: { error: { message: '401 bad key', errorClass: 'authentication', httpStatus: 401 }, ai: { id: 'm 1', name: 'Claude' } },
    });
    const card = screen.getByRole('region', { name: 'The AI did not accept your sign-in' });
    expect(within(card).getByRole('link', { name: 'Open the AI' }).getAttribute('href')).toBe('/models?edit=m%201');
    expect(within(card).queryByText(/401 bad key/)).toBeNull();
    await click('Details');
    expect(within(card).getByText(/401 bad key/)).toBeTruthy();
    await click('Try again');
    expect(given()).toEqual({ action: 'retry' });
  });

  it('goes on with another AI after an error, once the server has the change', async () => {
    const { server, given } = await withMatter({
      kind: 'decision', text: 'Failed', actions: ['retry'], options: { error: { message: 'No', errorClass: 'rate_limit' } },
    });
    server.answerers = [{ kind: 'ai', id: 'model-2', name: 'Gemini' }];
    await click('Use another AI');
    fireEvent.mouseDown(screen.getByRole('combobox', { name: /Who answers from here on/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Gemini' }));
    await click('Go on');
    expect(given()).toEqual({ action: 'retry' });
    expect(server.openChat('chat', {}).setup.answerer.name).toBe('Gemini');
  });

  it('is one thing everywhere: answered in another window it goes, and the answer that was too late says so', async () => {
    const { server, network } = await withMatter({ kind: 'approval', text: 'bash__run', actions: ['approve', 'reject'] });
    network.held = [];
    await click('Allow');
    server.answer('matter', { action: 'reject' });
    act(() => network.release());
    network.held = undefined;
    await wait(1000);
    expect(screen.queryByRole('region', { name: /Run this command/ })).toBeNull();
    expect(screen.getByText('This was already answered in another window. That answer counts.')).toBeTruthy();
    await click('Close');
    expect(screen.queryByText(/already answered/)).toBeNull();
  });

  it('keeps what was typed when the server says no, and says that it did', async () => {
    const { network } = await withMatter({ options: [{ prompt: 'Which one?', options: [] }] });
    write('Your answer', 'The blue one');
    network.refuseNext('answerMatter', 400);
    await click('Send');
    expect(screen.getByRole('alert').textContent).toMatch(/^Your answer was not taken/);
    expect(fieldOf('Your answer').value).toBe('The blue one');
  });

  it('gives the focus back to the talk when an answered card goes', async () => {
    await withMatter({ kind: 'approval', text: 'bash__run', actions: ['approve', 'reject'] });
    act(() => screen.getByRole('button', { name: 'Allow' }).focus());
    await click('Allow');
    expect(document.activeElement).toBe(screen.getByTestId('talk-scroller'));
  });
});

describe('what is finished', () => {
  const question = calls('2', 'q', 'question', { questions: [{ prompt: 'Which one?', options: ['A', 'B'] }] });

  it('says what the person answered, and shows the question on demand', async () => {
    await openTalk([
      asks('1'), question,
      results('3', 'q', 'User has answered your questions: "Which one?" = "A, "the big one"". You can now continue with the user\'s answers in mind.'),
      answers('4'),
    ]);
    expect(screen.queryByText('Which one?')).toBeNull();
    await click('You answered: A, "the big one"');
    expect(screen.getByText('Which one?')).toBeTruthy();
  });

  it('says what the person did not allow', async () => {
    await openTalk([asks('1'), calls('2', 'd', 'bash__run', { command: 'rm -rf old' }), results('3', 'd', 'tool denied'), answers('4')]);
    expect(screen.getByRole('button', { name: 'You did not allow: rm -rf old' })).toBeTruthy();
  });

  it('keeps one to-do list in its newest state', async () => {
    const list = (id: string, status: string) => calls(id, `t${id}`, 'TodoWrite', { todos: [{ content: 'Read', status: 'completed' }, { content: 'Write', status }] });
    await openTalk([asks('1'), list('2', 'pending'), results('3', 't2'), list('4', 'in_progress'), results('5', 't4'), answers('6')]);
    await click('1 of 2 done: Write');
    expect(within(screen.getByRole('list', { name: 'Tasks' })).getAllByRole('listitem').map(item => item.textContent))
      .toEqual(['Readdone', 'Writein progress']);
  });

  it('lists the files of the turn and opens one beside the talk', async () => {
    const files = Array.from({ length: 8 }, (_, index) => ({ path: `f${index}.ts`, status: index ? 'M' : 'A' }));
    const { onShow } = await openTalk([asks('1'), answers('2', 'Done', { changedFiles: files })]);
    expect(within(screen.getByRole('list', { name: '8 files changed' })).getAllByRole('button')).toHaveLength(6);
    await click('Show 2 more files');
    await click('f7.ts');
    expect(onShow).toHaveBeenCalledWith({ kind: 'file', path: 'f7.ts' });
    expect(screen.getByRole('button', { name: 'f0.ts New' })).toBeTruthy();
  });

  it('stands for older messages with one line, and says when the setup changed', async () => {
    await openTalk([
      answers('1', `${COMPACTION_SUMMARY_MARKER}\n\nThe shop has two servers.`), asks('2'), answers('3'),
      { ...says('user', '4', ''), role: 'system', setupChange: { answerer: { name: 'Gemini' }, folder: null, apps: ['Mail', 'Files'] } } as FlujoChatMessage,
    ]);
    expect(screen.getByText('From here on: Gemini answers · no folder · apps: Mail and Files')).toBeTruthy();
    await click('Older messages were summarized for the AI');
    expect(screen.getByText('The shop has two servers.')).toBeTruthy();
  });

  const run = (facts: Partial<WorkflowRunView>): WorkflowRunView => ({
    runId: 'wf', conversationId: 'chat', name: 'Check', phases: [], enteredPhases: [], status: 'running', helperCount: 2,
    helpers: [{ position: 1, kind: 'agent', state: 'completed', label: 'Look' }, { position: 2, kind: 'agent', state: 'running' }],
    usage: { inputTokens: 0, outputTokens: 0 }, logs: [], createdAt: 2000, updatedAt: 2000, ...facts,
  });
  const started = [asks('1'), calls('2', 'w', 'run_workflow'), results('3', 'w', '{"runId":"wf"}'), answers('4')];

  it('follows a workflow while it works, and stops asking when it is over', async () => {
    const { server, network, onShow } = await openTalk(started, on => on.workflows.set('chat', [run({})]));
    await click(/^Workflow: Check Working · 1 of 2 helpers finished/);
    expect(screen.getByText('Helper 2')).toBeTruthy();
    await click('Pause');
    expect(server.workflows.get('chat')![0].status).toBe('paused');
    expect(screen.getByRole('button', { name: /Paused/ })).toBeTruthy();
    await click('Go on');
    expect(server.workflows.get('chat')![0].status).toBe('running');
    await click('Show everything');
    expect(onShow).toHaveBeenCalledWith({ kind: 'workflow', runId: 'wf' });
    server.workflows.set('chat', [run({ status: 'completed' })]);
    await wait(4000);
    expect(screen.getByRole('button', { name: /Finished · 1 of 2/ })).toBeTruthy();
    const asked = network.count('workflows');
    await wait(60_000);
    expect(network.count('workflows')).toBe(asked);
  });

  it('shows the last known state of a workflow while the server does not answer', async () => {
    const { network } = await openTalk(started, on => on.workflows.set('chat', [run({})]));
    network.refuseNext('workflows', 503);
    await wait(4000);
    expect(screen.getByText('Workflow: Check')).toBeTruthy();
    const asked = network.count('workflows');
    await wait(4000);
    expect(network.count('workflows')).toBeGreaterThan(asked);
  });
});

describe('a place in the talk', () => {
  const long = Array.from({ length: 200 }, (_, index) =>
    index % 2 ? answers(`${index}`, `Answer ${index}`) : asks(`${index}`, `Question ${index}`));

  const actionsOf = async (id: string) => {
    const message = document.querySelector<HTMLElement>(`[data-message="${id}"]`)!;
    fireEvent.pointerEnter(message);
    await wait();
    return within(message);
  };

  it('is found in the whole chat, also where it is not loaded', async () => {
    await openTalk(long);
    expect(document.querySelector('[data-message="3"]')).toBeNull();
    fireEvent.keyDown(document, { key: 'f', ctrlKey: true });
    await wait(300);
    const panel = within(screen.getByRole('search'));
    expect(panel.getByRole('status').textContent).toBe('100 messages');
    expect(panel.getAllByRole('listitem')[0].textContent).toMatch(/^Question 198/);
    expect(panel.getAllByRole('listitem')).toHaveLength(50);
    fireEvent.scroll(panel.getByRole('list'));
    expect(panel.getAllByRole('listitem')).toHaveLength(100);
    write('Find in this chat', 'answer 3');
    await wait(300);
    expect(panel.getByRole('status').textContent).toBe('6 messages');
    const field = fieldOf('Find in this chat');
    fireEvent.keyDown(field, { key: 'Enter', shiftKey: true });
    await wait(300);
    expect(panel.getByRole('status').textContent).toBe('6 of 6');
    expect(document.querySelector('[data-message="3"]')).toBeTruthy();
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(screen.queryByRole('search')).toBeNull();
    expect(document.activeElement).toBe(document.querySelector('[data-message="3"]'));
  });

  it('leaves Ctrl+F to the browser when the whole talk is here, and the second time', async () => {
    await openTalk();
    expect(fireEvent.keyDown(document, { key: 'f', ctrlKey: true })).toBe(true);
    expect(screen.queryByRole('search')).toBeNull();
  });

  it('is looked for beside a menu that stays in the page while it is closed, not from inside an open dialog', async () => {
    await openTalk(long);
    const dialog = document.body.appendChild(document.createElement('div'));
    dialog.setAttribute('aria-modal', 'true');
    const button = dialog.appendChild(document.createElement('button'));
    button.focus();
    fireEvent.keyDown(button, { key: 'f', ctrlKey: true });
    expect(screen.queryByRole('search')).toBeNull();
    button.blur();
    fireEvent.keyDown(document, { key: 'f', ctrlKey: true });
    expect(screen.getByRole('search')).toBeTruthy();
    dialog.remove();
  });

  it('is found among the loaded messages while the server cannot search', async () => {
    const { network } = await openTalk(long);
    network.refuseNext('findInChat', 404);
    network.refuseNext('findInChat', 404);
    fireEvent.keyDown(document, { key: 'f', ctrlKey: true });
    write('Find in this chat', 'answer 19');
    await wait(300);
    expect(screen.getByText(/Older messages are still being read/)).toBeTruthy();
    await wait(4000);
    expect(screen.getByText('6 messages')).toBeTruthy();
    expect(screen.queryByText(/Older messages are still being read/)).toBeNull();
  });

  it('is where the person goes back to: files are named first, the words return into the box, and all of it can be undone', async () => {
    const { server, store } = await openTalk([asks('1', 'First'), answers('2'), asks('3', 'Second'), answers('4')], on => {
      on.changedFiles = [{ path: 'new.ts', status: 'A' }, { path: 'gone.ts', status: 'D' }, { path: 'same.ts', status: 'M' }];
    });
    await click('Go back to here', await actionsOf('3'));
    const sheet = within(screen.getByRole('dialog'));
    expect(sheet.getAllByRole('listitem').map(item => item.textContent)).toEqual([
      'new.tswill be deleted, it did not exist then', 'gone.tscomes back', 'same.tsbecomes as it was then',
    ]);
    expect(sheet.getByText(/^2 messages go out of the chat\. Your message goes back into the message box\./)).toBeTruthy();
    await click('Go back', sheet);
    expect(server.talk('chat').messages.map(({ id }) => id)).toEqual(['1', '2']);
    expect(store.getState().drafts.get('chat')?.text).toBe('Second');
    await click('Undo');
    expect(server.talk('chat').messages.map(({ id }) => id)).toEqual(['1', '2', '3', '4']);
    expect(store.getState().drafts.get('chat')).toBeUndefined();
  });

  it('keeps the answer the person goes back to, and only takes out what came after it', async () => {
    const { server } = await openTalk([asks('1'), answers('2'), asks('3'), answers('4')]);
    await click('Go back to here', await actionsOf('2'));
    expect(screen.getByText(/No snapshotted file changes/)).toBeTruthy();
    await click('Go back', within(screen.getByRole('dialog')));
    expect(server.talk('chat').messages.map(({ id }) => id)).toEqual(['1', '2']);
  });

  it('is where another chat begins, with another AI when the person wants', async () => {
    const { server, onOpenChat } = await openTalk([asks('1'), answers('2'), asks('3'), answers('4')], on => {
      on.answerers = [{ kind: 'ai', id: 'model-2', name: 'Gemini' }];
    });
    await click('Branch from here', await actionsOf('2'));
    fireEvent.mouseDown(screen.getByRole('combobox', { name: /Who answers there/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Gemini' }));
    await click('Start the new chat');
    const [branch] = onOpenChat.mock.calls.at(-1)!;
    expect(server.openChat(branch, {}).messages.map(({ id }) => id)).toEqual(['1', '2']);
    expect(server.openChat(branch, {}).setup.answerer.name).toBe('Gemini');
    expect(server.row(branch).title).toBe('Split from Shop');
    expect(server.talk('chat').messages).toHaveLength(4);
  });

  it('is changed in a chat of its own', async () => {
    const { server, onOpenChat } = await openTalk([asks('1', 'First'), answers('2'), asks('3', 'Second'), answers('4')]);
    await click('Edit', await actionsOf('3'));
    write('Change your message', 'Better');
    expect(screen.getByText(/answered in a new chat/)).toBeTruthy();
    await click('Send');
    const [branch] = onOpenChat.mock.calls.at(-1)!;
    expect(server.talk(branch).messages.map(({ content }) => content)).toEqual(['First', 'Done', 'Better']);
    expect(server.talk('chat').messages.map(({ content }) => content)).toEqual(['First', 'Done', 'Second', 'Done']);
  });

  it('is read by another AI: the talk says so until it has answered', async () => {
    const { server } = await openTalk();
    await click('More', await actionsOf('2'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Ask another AI about this' }));
    await wait();
    expect(screen.getByText('Asking Gemini')).toBeTruthy();
    server.opinions.set('chat', []);
    server.addMessage('chat', { id: '9', role: 'user', content: 'I agree.', agentMessage: { senderName: 'Gemini', senderConversationId: 'g', recipientConversationId: 'chat', kind: 'message' } });
    await wait(4000);
    expect(screen.queryByText('Asking Gemini')).toBeNull();
    expect(screen.getByText('I agree.')).toBeTruthy();
  });

  it('is left out for the AI and says when that was not saved', async () => {
    const { server, network } = await openTalk();
    await click('More', await actionsOf('2'));
    network.refuseNext('leaveOut', 400);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Leave out for the AI' }));
    await wait();
    expect(screen.getByText('This change was not saved. Everything is as it was before.')).toBeTruthy();
    expect(server.talk('chat').messages[1].disabled).toBeFalsy();
    await click('Close');
    for (const [id, action] of [['1', 'Leave out for the AI'], ['2', 'Leave out for the AI'], ['2', 'Show to the AI again']]) {
      await click('More', await actionsOf(id));
      fireEvent.click(screen.getByRole('menuitem', { name: action }));
      await wait();
    }
    expect(server.talk('chat').messages.map(({ disabled }) => Boolean(disabled))).toEqual([true, false]);
    expect((await actionsOf('1')).getByText('The AI does not see this message')).toBeTruthy();
    expect(screen.getAllByText('The AI does not see this message')).toHaveLength(1);
  });

  it('is copied and read aloud', async () => {
    const said: string[] = [];
    const writeText = jest.fn(async () => undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    Object.assign(globalThis, {
      SpeechSynthesisUtterance: class { constructor(readonly text: string) {} },
      speechSynthesis: { speak: ({ text }: { text: string }) => said.push(text), cancel: jest.fn() },
    });
    await openTalk([asks('1'), answers('2', '**All** is [well](https://example.com).')]);
    const message = await actionsOf('2');
    await click('Copy', message);
    expect(writeText).toHaveBeenCalledWith('**All** is [well](https://example.com).');
    expect(message.getByRole('status').textContent).toBe('Copied');
    await click('More', message);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Read aloud' }));
    await wait();
    expect(said).toEqual(['All is well.']);
    await click('More', message);
    expect(screen.getByRole('menuitem', { name: 'Stop reading aloud' })).toBeTruthy();
  });
});

describe('a plan that is used up', () => {
  it('says when the chat goes on by itself', async () => {
    const { server } = await openTalk(undefined, on => on.changeRow('chat', { resumesAt: Date.now() + 3 * 24 * 3600_000 }));
    const card = within(screen.getByRole('region', { name: 'The plan of Claude is used up for now' }));
    expect(card.getByText(/^The chat goes on by itself: \w+day, /)).toBeTruthy();
    expect(card.getByRole('button', { name: 'Use another AI' })).toBeTruthy();
    server.changeRow('chat', { resumesAt: undefined });
    await wait();
    expect(screen.queryByRole('region', { name: /plan of Claude/ })).toBeNull();
  });
});
