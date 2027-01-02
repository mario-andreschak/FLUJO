/** @jest-environment ./jest.environment.jsdom.cjs */
import { act, fireEvent, screen, within } from '@testing-library/react';
import { chatService } from '@/frontend/services/chat';
import { DEFAULT_WORKSPACE, setSelectedWorkspace } from '@/frontend/utils/workspaceSelection';
import { actionsOf, choose, chooseAction, click, fieldOf, messageWith, openTalk, wait, write } from './openTalk';
import { aWhile } from '../chatWindow';
import { standInSetup } from '../standInServer';
import { answers, asks } from './talkFixtures';
import { changedFile } from '../../../helpers/changedFile';
import { stubMatchMedia } from '../../../helpers/scrollStub';

describe('a place in the talk', () => {
  const talkWith = (length: number) => Array.from({ length }, (_, index) =>
    index % 2 ? answers(`${index}`, `Answer ${index}`) : asks(`${index}`, `Question ${index}`));
  const long = talkWith(200);

  it('is found in the whole chat, also where it is not loaded', async () => {
    await openTalk(talkWith(2000));
    expect(document.querySelector('[data-message="3"]')).toBeNull();
    fireEvent.keyDown(document, { key: 'f', ctrlKey: true });
    await wait(300);
    const panel = within(screen.getByRole('search'));
    expect(panel.getByRole('status').textContent).toBe('1,000 messages');
    expect(panel.getAllByRole('listitem')[0].textContent).toMatch(/^Question 1998/);
    expect(panel.getAllByRole('listitem')).toHaveLength(50);
    fireEvent.scroll(panel.getByRole('list'));
    expect(panel.getAllByRole('listitem')).toHaveLength(100);
    write('Find in this chat', 'answer 3');
    await wait(300);
    expect(panel.getByRole('status').textContent).toBe('56 messages');
    const field = fieldOf('Find in this chat');
    fireEvent.keyDown(field, { key: 'Enter', shiftKey: true });
    await wait(300);
    expect(panel.getByRole('status').textContent).toBe('56 of 56');
    expect(document.querySelector('[data-message="3"]')).toBeTruthy();
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(screen.queryByRole('search')).toBeNull();
    expect(document.activeElement).toBe(document.querySelector('[data-message="3"]'));
  });

  it('leads to the first message of a long chat, with only the places around it in the list', async () => {
    await openTalk(talkWith(2000));
    fireEvent.keyDown(document, { key: 'f', ctrlKey: true });
    await wait(300);
    const panel = within(screen.getByRole('search'));
    fireEvent.keyDown(fieldOf('Find in this chat'), { key: 'Enter', shiftKey: true });
    await wait(300);
    const [place, count] = panel.getByRole('status').textContent!.split(' of ');
    expect(place).toBe(count);
    expect(document.querySelector('[data-message="0"]')).toBeTruthy();
    const listed = () => panel.getAllByRole('listitem');
    expect(listed()).toHaveLength(51);
    expect(listed().at(-1)!.querySelector('[aria-current]')).toBeTruthy();
    fireEvent.scroll(panel.getByRole('list'));
    expect(listed()).toHaveLength(101);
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
    await wait(300);
    expect(screen.getByRole('search')).toBeTruthy();
    dialog.remove();
  });

  const find = async (words: string) => {
    fireEvent.keyDown(document, { key: 'f', ctrlKey: true });
    if (words) write('Find in this chat', words);
    await wait(300);
    return within(screen.getByRole('search'));
  };

  it('is gone to by Enter right behind the words, as soon as it is found', async () => {
    const { network } = await openTalk(long);
    const panel = await find('');
    network.held = [];
    write('Find in this chat', 'question 76');
    fireEvent.keyDown(fieldOf('Find in this chat'), { key: 'Enter' });
    await wait(1000);
    expect(panel.getAllByRole('status')[0].textContent).toBe('Searching');
    expect(document.querySelector('[aria-current]')).toBeNull();
    act(() => network.release());
    await wait(300);
    expect(panel.getByRole('status').textContent).toBe('1 of 1');
    expect(messageWith('76')).toBeTruthy();
  });

  it('is found by a server that needs long, without asking it twice at once', async () => {
    const { server, network } = await openTalk(long);
    const [place] = server.findInChat('chat', 'question 76').hits;
    const search = jest.spyOn(server, 'findInChat').mockReturnValue({ hits: [place], indexed: 0.5 } as never);
    network.held = [];
    const panel = await find('question 7');
    write('Find in this chat', 'question 76');
    await wait(300);
    expect(network.searches.slice(-2).map(signal => signal?.aborted)).toEqual([true, false]);
    network.calls.findInChat = 0;
    await wait(14_000);
    expect(network.count('findInChat')).toBe(0);
    act(() => network.release());
    await wait(100);
    expect(panel.getByText('1 message')).toBeTruthy();
    expect(panel.getByText(/Older messages are still being read/)).toBeTruthy();
    network.refuseNext('findInChat', 503);
    await wait(3000);
    expect(panel.getByText('1 message')).toBeTruthy();
    expect(panel.getByText(/FLUJO does not answer right now. There may be more places/)).toBeTruthy();
  });

  it('is found among the loaded messages while the server cannot search', async () => {
    const { network } = await openTalk(long);
    network.refuseNext('findInChat', 503);
    network.refuseNext('findInChat', 503);
    fireEvent.keyDown(document, { key: 'f', ctrlKey: true });
    write('Find in this chat', 'answer 19');
    await wait(300);
    expect(screen.getByText(/Only the messages loaded here were searched so far/)).toBeTruthy();
    await wait(4000);
    expect(screen.getByText('6 messages')).toBeTruthy();
    expect(screen.queryByText(/Only the messages loaded here/)).toBeNull();
  });

  it('is asked for less and less often while the server fails, and not any more once it says no', async () => {
    const { network } = await openTalk(long);
    await find('');
    for (const status of [503, 503, 503, 404]) network.refuseNext('findInChat', status);
    write('Find in this chat', 'answer 19');
    await wait(300);
    network.calls.findInChat = 0;
    const askedAfter = async (time: number) => {
      await wait(time);
      return network.count('findInChat');
    };
    expect([await askedAfter(3_000), await askedAfter(3_500), await askedAfter(3_000), await askedAfter(13_000)]).toEqual([1, 1, 2, 3]);
    expect(await askedAfter(300_000)).toBe(3);
  });

  it('is where the person goes back to: files are named first, the words return into the box, and all of it can be undone', async () => {
    const { server, store } = await openTalk([asks('1', 'First'), answers('2'), asks('3', 'Second'), answers('4')], on => {
      on.changedFiles = [
        changedFile('new.ts', { kind: 'new' }), changedFile('gone.ts', { kind: 'deleted', isThere: false }), changedFile('same.ts'),
        changedFile('here.ts', { kind: 'moved', from: 'there.ts' }), changedFile('mine.ts', { isChangedSince: true }),
        changedFile('maybe-mine.ts', { isUnsure: true }), changedFile('lost.ts', { canComeBack: false }),
      ];
      on.isElsewhere = true;
    });
    await click('Go back to here', await actionsOf('3'));
    const sheet = within(screen.getByRole('dialog'));
    expect(sheet.getAllByRole('listitem').map(item => item.textContent)).toEqual([
      'new.tswill be deleted, it did not exist then', 'gone.tscomes back', 'same.tsbecomes as it was then',
      'here.tsgoes back to there.ts', 'mine.tschanged since: stays, and the earlier one is put next to it',
      'maybe-mine.tsstays as it is, because you may have changed it yourself', 'lost.tsstays as it is, because FLUJO does not keep how it was',
    ]);
    expect(sheet.getByText(/^Commands may have changed other files too\./)).toBeTruthy();
    expect(sheet.getByText(/^This goes out of the chat: your message and the answer\. Your message goes back into the message box\./)).toBeTruthy();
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
    expect(screen.getByText('FLUJO knows of no file that changed after this message. Only the chat goes back.')).toBeTruthy();
    await click('Go back', within(screen.getByRole('dialog')));
    expect(server.talk('chat').messages.map(({ id }) => id)).toEqual(['1', '2']);
  });

  it('is where another chat begins, with another AI when the person wants', async () => {
    const { server, onOpenChat } = await openTalk([asks('1'), answers('2'), asks('3'), answers('4')], on => {
      on.answerers = [{ kind: 'ai', id: 'model-2', name: 'Gemini' }];
    });
    await click('Branch from here', await actionsOf('2'));
    choose(/Who answers there/, 'Gemini');
    await click('Start the new chat');
    const [branch] = onOpenChat.mock.calls.at(-1)!;
    expect(server.openChat(branch, {}).messages.map(({ id }) => id)).toEqual(['1', '2']);
    expect(server.openChat(branch, {}).setup.answerer.name).toBe('Gemini');
    expect(server.row(branch).title).toBe('Shop 2');
    expect(server.talk('chat').messages).toHaveLength(4);
  });

  it('is where another chat begins that has only what comes from here on', async () => {
    const { server, onOpenChat } = await openTalk([asks('1'), answers('2'), asks('3'), answers('4')]);
    await click('Branch from here', await actionsOf('3'));
    expect(screen.getByText(/^A new chat begins with everything up to this message\./)).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Only what comes from here on'));
    expect(screen.getByText(/^A new chat begins with this message and everything after it\./)).toBeTruthy();
    await click('Start the new chat');
    const [branch] = onOpenChat.mock.calls.at(-1)!;
    expect(server.openChat(branch, {}).messages.map(({ id }) => id)).toEqual(['3', '4']);
    expect(server.talk('chat').messages).toHaveLength(4);
  });

  it('is changed as often as the person wants, and arrows at it lead to every version', async () => {
    const { server, onOpenChat, showChat } = await openTalk([asks('1', 'First'), answers('2'), asks('3', 'Second'), answers('4')]);
    let message = '3';
    for (const text of ['Better', 'Best']) {
      await click('Edit', await actionsOf(message));
      write('Change your message', text);
      await click('Send');
      const [version] = onOpenChat.mock.calls.at(-1)!;
      await showChat(version);
      message = server.talk(version).messages.at(-1)!.id;
    }
    const saidIn = (chat: string) => server.talk(chat).messages.map(({ content }) => content);
    const [last] = onOpenChat.mock.calls.at(-1)!;
    expect(saidIn(last)).toEqual(['First', 'Done', 'Best']);
    expect(saidIn('chat')).toEqual(['First', 'Done', 'Second', 'Done']);
    const versions = () => within(screen.getByRole('group', { name: 'Versions of this message' }));
    expect(versions().getByText('3 of 3')).toBeTruthy();
    expect(versions().getByRole<HTMLButtonElement>('button', { name: 'Next version' }).disabled).toBe(true);
    for (const [place, said] of [['2 of 3', 'Better'], ['1 of 3', 'Second']]) {
      await click('Version before', versions());
      const [chat, at] = onOpenChat.mock.calls.at(-1)!;
      expect(server.talk(chat).messages.find(({ id }) => id === at)!.content).toBe(said);
      await showChat(chat);
      expect(versions().getByText(place)).toBeTruthy();
    }
    expect(server.wholeList().filter(id => id === last || saidIn(id)[0] === 'First')).toEqual([last]);
  });

  it('is answered again as often as the person wants, also by another AI, and arrows lead to every answer', async () => {
    const { server, onOpenChat, showChat } = await openTalk([asks('1', 'First'), answers('2'), asks('3', 'Second'), answers('4')], on => {
      on.answerers = [{ kind: 'ai', id: 'model-2', name: 'Gemini' }];
    });
    const opened = () => onOpenChat.mock.calls.at(-1)![0] as string;
    const answer = async (id: string) => {
      server.addMessage(opened(), answers(id));
      server.finishRun(opened());
      await showChat(opened());
    };
    await click('Answer again', await actionsOf('4'));
    await answer('5');
    await click('Answer again with another AI', await actionsOf('5'));
    expect(within(screen.getByRole('dialog')).getByRole<HTMLButtonElement>('button', { name: 'Answer again' }).disabled).toBe(true);
    choose(/Who answers now/, 'Gemini');
    await click('Answer again', within(screen.getByRole('dialog')));
    await showChat(opened());
    const arrows = () => within(screen.getByRole('group', { name: 'Answers to this message' }));
    expect(arrows().getByText('3 of 3')).toBeTruthy();
    await answer('6');
    expect(server.openChat(opened(), {}).setup.answerer.name).toBe('Gemini');
    expect(server.talk(opened()).messages.map(({ content }) => content)).toEqual(['First', 'Done', 'Second', 'Done']);
    expect(screen.queryByRole('group', { name: 'Versions of this message' })).toBeNull();
    for (const place of ['2 of 3', '1 of 3']) {
      await click('Answer before', arrows());
      await showChat(opened());
      expect(arrows().getByText(place)).toBeTruthy();
    }
    expect(opened()).toBe('chat');
  });

  it('shows the other answer where the one before it stood, not the question above it', async () => {
    const { server, onOpenChat, showChat } = await openTalk([asks('1', 'First'), answers('2'), asks('3', 'Second'), answers('4')]);
    await click('Answer again', await actionsOf('4'));
    const other = onOpenChat.mock.calls.at(-1)![0] as string;
    server.addMessage(other, answers('5'));
    server.finishRun(other);
    await showChat(other);
    const tops: Record<string, number> = { 3: 40, 4: 300, 5: 120 };
    const layout = jest.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function rect(this: Element) {
      const { message } = (this as HTMLElement).dataset;
      return new DOMRect(0, message ? tops[message] ?? 0 : 0, 600, 20);
    });
    await click('Answer before', within(screen.getByRole('group', { name: 'Answers to this message' })));
    expect(onOpenChat.mock.calls.at(-1)).toEqual(['chat']);
    await showChat('chat');
    expect(screen.getByTestId('talk-scroller').scrollTop).toBe(300 - 120);
    layout.mockRestore();
  });

  it('shows that another answer is on its way for as long as the server needs, and takes no second wish meanwhile', async () => {
    const { network, onOpenChat } = await openTalk([asks('1', 'First'), answers('2'), asks('3', 'Second'), answers('4')]);
    const at = (id: string, name: string) => within(messageWith(id)).getByRole('button', { name });
    network.held = [];
    await click('Answer again', await actionsOf('4'));
    const other = await actionsOf('2');
    expect(at('4', 'Answer again').getAttribute('aria-busy')).toBe('true');
    expect(within(messageWith('4')).getByRole('status').textContent).toBe('Asking for another answer');
    for (const button of [at('4', 'Answer again'), at('4', 'Answer again with another AI'), other.getByRole('button', { name: 'Answer again' })]) {
      expect(button.getAttribute('aria-disabled')).toBe('true');
      fireEvent.click(button);
    }
    await wait();
    expect(network.count('correctMessage')).toBe(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    act(() => network.release());
    await wait();
    expect(onOpenChat).toHaveBeenCalledTimes(1);
  });

  it('in the run of an automation is answered again in a new chat, and says so', async () => {
    await openTalk([asks('1', 'First'), answers('2')], on => on.changeRow('chat', { source: 'schedule', automation: { tell: 'always', newest: 'chat' } }));
    await click('Answer again with another AI', await actionsOf('2'));
    expect(screen.getByText('Your message is answered again in a new chat. This chat stays as it is.')).toBeTruthy();
  });

  it.each([
    ['stays in the chat', {}, /^The chat goes on from the changed message/, 'Shop'],
    ['in the run of an automation begins a new chat, and says so', { source: 'schedule', automation: { tell: 'always', newest: 'chat' } } as const,
      /^The changed message is answered in a new chat/, 'Shop 2'],
  ])('that is changed %s', async (_what, row, says, title) => {
    const { server, onOpenChat } = await openTalk([asks('1', 'First'), answers('2')], on => on.changeRow('chat', row));
    await click('Edit', await actionsOf('1'));
    expect(screen.getByText(says)).toBeTruthy();
    write('Change your message', 'Better');
    await click('Send');
    expect(server.row(onOpenChat.mock.calls.at(-1)![0]).title).toBe(title);
    expect(server.wholeList().includes('chat')).toBe(title !== 'Shop');
  });

  it.each([
    ['Enter sends it', false, {}, true],
    ['Enter that ends a word that is put together does not', false, { keyCode: 229 }, false],
    ['Enter held down does not', false, { repeat: true }, false],
    ['on a phone Enter begins a new line', true, {}, false],
    ['on a phone Enter with Ctrl sends it', true, { ctrlKey: true }, true],
  ])('is changed with the keys of the message box: %s', async (_what, isTouch, how, isSent) => {
    const giveBack = stubMatchMedia(query => isTouch && query.includes('coarse'));
    const { onOpenChat } = await openTalk([asks('1', 'First'), answers('2'), asks('3', 'Second'), answers('4')]);
    await click('Edit', await actionsOf('3'));
    write('Change your message', 'Better');
    const isNewLine = fireEvent.keyDown(fieldOf('Change your message'), { key: 'Enter', ...how });
    await wait();
    expect(onOpenChat).toHaveBeenCalledTimes(isSent ? 1 : 0);
    expect(isNewLine).toBe(!isSent && !('repeat' in how));
    giveBack();
  });

  it('is read by another AI: the talk says so until it has answered', async () => {
    const { server } = await openTalk();
    await chooseAction('2', 'Ask another AI about this');
    await click('Ask');
    expect(server.askedForOpinion).toEqual([['2', { answerers: [], question: '' }]]);
    expect(screen.getByText('Asking Gemini')).toBeTruthy();
    server.setWork('chat', { opinions: [] });
    const between = { senderConversationId: 'g', recipientConversationId: 'chat' };
    server.addMessage('chat', { id: '8', role: 'user', content: '[The person asked Gemini for a second opinion]\nIs it right?', agentMessage: { ...between, kind: 'asked', asked: ['Gemini'] } });
    server.addMessage('chat', { id: '9', role: 'user', content: '[Second opinion from Gemini]\nI agree.', agentMessage: { ...between, senderName: 'Gemini', kind: 'opinion' } });
    server.addMessage('chat', { id: '10', role: 'user', content: '[The person asked Gemini and Claude for a second opinion]\n', agentMessage: { ...between, kind: 'asked', asked: ['Gemini', 'Claude'] } });
    await wait(4000);
    expect(screen.queryByText('Asking Gemini')).toBeNull();
    const [question, opinion, noWords] = ['8', '9', '10'].map(id => document.querySelector(`[data-message="${id}"]`)!);
    expect(question.textContent).toContain('You asked Gemini for an opinion');
    expect(question.textContent).toContain('Is it right?');
    expect(opinion.className).toContain('voice');
    expect(opinion.textContent).toContain('I agree.');
    expect(noWords.textContent).toContain('You asked Gemini and Claude for an opinion');
    expect(noWords.querySelector('.body')).toBeNull();
    expect(screen.queryByText(/second opinion/)).toBeNull();
    expect((await actionsOf('9')).getByRole('button', { name: 'Copy' })).toBeTruthy();
  });

  it('is left out for the AI and says when that was not saved', async () => {
    const { server, network } = await openTalk();
    network.refuseNext('leaveOut', 400);
    await chooseAction('2', 'Leave out for the AI');
    expect(screen.getByText('This change was not saved. Everything is as it was before.')).toBeTruthy();
    expect(server.talk('chat').messages[1].disabled).toBeFalsy();
    await click('Close');
    for (const [id, action] of [['1', 'Leave out for the AI'], ['2', 'Leave out for the AI'], ['2', 'Show to the AI again']]) {
      await chooseAction(id, action);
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
    fireEvent.mouseOver(message.getByRole('button', { name: 'More' }));
    expect((await screen.findByRole('tooltip')).classList.contains('MuiTooltip-popperInteractive')).toBe(false);
    expect(writeText).toHaveBeenCalledWith('**All** is [well](https://example.com).');
    expect(message.getByRole('status').textContent).toBe('Copied');
    await click('More', message);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Read aloud' }));
    await wait();
    expect(said).toEqual(['All is well.']);
    await click('More', message);
    expect(screen.getByRole('menuitem', { name: 'Stop reading aloud' })).toBeTruthy();
  });

  const four = [asks('1', 'First'), answers('2'), asks('3', 'Second'), answers('4')];
  const goBackTo = async (id: string) => {
    await click('Go back to here', await actionsOf(id));
    return within(screen.getByRole('dialog'));
  };

  it('is gone back to once, also when the answer of the server is lost, and the same with the undoing', async () => {
    const { server, network, store } = await openTalk(four);
    network.loseNextAnswer('goBack');
    await click('Go back', await goBackTo('3'));
    await wait(1000);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(server.talk('chat').messages).toHaveLength(2);
    expect(store.getState().drafts.get('chat')?.text).toBe('Second');
    network.offline = true;
    await click('Undo');
    expect(screen.getByText('Not saved yet. FLUJO keeps trying.')).toBeTruthy();
    network.offline = false;
    network.loseNextAnswer('undoGoBack');
    await wait(aWhile);
    expect(server.talk('chat').messages.map(({ id }) => id)).toEqual(['1', '2', '3', '4']);
    expect(store.getState().drafts.get('chat')).toBeUndefined();
    expect(screen.queryByText('You went back.')).toBeNull();
  });

  const messagesOn = (server: Awaited<ReturnType<typeof openTalk>>['server']) =>
    server.talk('chat').messages.map(({ content }) => content);

  it('is not gone back to when the person cancels while there is no connection', async () => {
    const { server, network, store } = await openTalk(four);
    const sheet = await goBackTo('3');
    network.offline = true;
    await click('Go back', sheet);
    expect(sheet.getByText('FLUJO does not answer yet. It keeps trying.')).toBeTruthy();
    expect(store.getState().drafts.get('chat')?.text).toBe('Second');
    await click('Cancel', sheet);
    expect(store.getState().drafts.get('chat')).toBeUndefined();
    network.offline = false;
    await wait(aWhile);
    expect(network.count('goBack')).toBe(1);
    expect(messagesOn(server)).toEqual(['First', 'Done', 'Second', 'Done']);
    expect(screen.queryByText('You went back.')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows the first files of many, the buttons in the same place, and what it undoes in each one', async () => {
    const { server } = await openTalk(four);
    server.changedFiles = Array.from({ length: 60 }, (_, index) => changedFile(`Datei ${index}.txt`));
    const lines = jest.spyOn(chatService, 'previewRevertOfFile').mockResolvedValue({ lines: [{ kind: 'removed', text: 'alte Zeile', number: 1 }] });
    const sheet = await goBackTo('3');
    const list = sheet.getByRole('list', { name: 'What happens to 60 files' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(50);
    expect(sheet.getByRole('button', { name: 'Show more (10)' })).toBeTruthy();
    await click(/^Datei 3\.txt/, sheet);
    expect(lines).toHaveBeenCalledWith('chat', '3', '/work/Datei 3.txt');
    expect(sheet.getByRole('group', { name: 'Differences' }).textContent).toContain('alte Zeile');
  });

  it.each(['Cancel', 'Escape'])('is left again when the person cancels while the server does it (%s), before anything they write meanwhile', async way => {
    const { server, network, store } = await openTalk(four);
    const sheet = await goBackTo('3');
    network.held = [];
    await click('Go back', sheet);
    if (way === 'Cancel') await click('Cancel', sheet);
    else fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await wait();
    expect(store.getState().drafts.get('chat')).toBeUndefined();
    act(() => store.send('chat', { text: 'Something else', when: 'now' }));
    await wait();
    act(() => network.release());
    await wait(1000);
    expect(messagesOn(server)).toEqual(['First', 'Done', 'Second', 'Done', 'Something else']);
    expect(screen.queryByText('You went back.')).toBeNull();
  });

  it('is left again when the person cancels after the answer of the server was lost, and offers the Undo when that did not work', async () => {
    const { server, network } = await openTalk(four);
    const sheet = await goBackTo('3');
    network.loseNextAnswer('goBack');
    network.refuseNext('undoGoBack', 500, 'Disk full');
    fireEvent.click(sheet.getByRole('button', { name: 'Go back' }));
    await wait(100);
    expect(messagesOn(server)).toEqual(['First', 'Done']);
    await click('Cancel', sheet);
    expect(screen.getByText('That did not work. Try again.')).toBeTruthy();
    await click('Undo');
    expect(messagesOn(server)).toEqual(['First', 'Done', 'Second', 'Done']);
    expect(screen.queryByText('That did not work. Try again.')).toBeNull();
  });

  it('says that going back cannot be undone any more once the chat went on, and offers it no longer', async () => {
    const { server, store } = await openTalk(four);
    await click('Go back', await goBackTo('3'));
    server.addMessage('chat', asks('5', 'More'));
    await wait();
    await click('Undo');
    expect(screen.getByText('This chat went on in the meantime, so going back can no longer be undone.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    expect(store.getState().drafts.get('chat')?.text).toBe('Second');
  });

  it('can still be undone from another chat, and says when that did not work', async () => {
    const { network, showChat } = await openTalk(four, on => on.addChat({ id: 'other', title: 'Other' }));
    await click('Go back', await goBackTo('3'));
    await showChat('other');
    network.refuseNext('undoGoBack', 500, 'Disk full');
    await click('Undo');
    expect(screen.getByText('That did not work. Try again.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy();
  });

  it('names the files another program holds, and "Try again" does only these', async () => {
    const { server, network } = await openTalk(four, on => {
      on.changedFiles = [changedFile('plan.docx'), changedFile('notes.md')];
      on.heldFiles = ['plan.docx'];
    });
    await click('Go back', await goBackTo('3'));
    const said = 'These files could not be put back: plan.docx. Another program has them open, or they are write-protected.';
    expect(screen.getByText(said)).toBeTruthy();
    expect(screen.getByText('You went back.')).toBeTruthy();
    await click('Try again');
    expect(screen.getByText(said)).toBeTruthy();
    network.refuseNext('putFilesBack', 500, 'Disk full');
    await click('Try again');
    expect(screen.getByText('That did not work. Try again.')).toBeTruthy();
    server.heldFiles = [];
    await click('Try again');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(server.filesTriedAgain).toEqual([['plan.docx'], ['plan.docx']]);
  });

  it('shows pictures the person sent small and side by side with the files in a row below, and those of an answer large', async () => {
    const picture = (name: string) => ({ type: 'image' as const, url: `data:image/png;base64,${name}`, name: `${name}.png`, mimeType: 'image/png' });
    const file = (name: string) => ({ type: 'file' as const, url: `data:text/csv;base64,${name}`, name: `${name}.csv`, mimeType: 'text/csv' });
    await openTalk([
      asks('1', 'Look at these', { media: [picture('AAAA'), file('BBBB'), picture('CCCC'), file('DDDD')] }),
      answers('2', 'Here is mine', { media: [picture('EEEE')] }),
    ]);
    const [first, second, answer] = screen.getAllByRole('img');
    expect([first, second].map(image => image.className)).toEqual(['tile', 'tile']);
    expect(first.closest('.sent')).toBe(second.closest('.sent'));
    expect(answer.className).toBe('picture');
    expect([...document.querySelectorAll('.sent')].map(row => [...row.querySelectorAll('img, a')].map(item => item.getAttribute('alt') ?? item.textContent)))
      .toEqual([['AAAA.png', 'CCCC.png'], ['BBBB.csv', 'DDDD.csv']]);
    fireEvent.click(screen.getByRole('button', { name: /CCCC\.png/ }));
    expect(screen.getByRole('dialog', { name: 'CCCC.png' })).toBeTruthy();
  });

  it('points stored pictures and files to the workspace the page has open', async () => {
    setSelectedWorkspace('second-harbour');
    try {
      await openTalk([
        asks('1', 'Look', {
          media: [
            { type: 'image', url: '/v1/chat/conversations/c1/resources/r1/content', name: 'chart.png', mimeType: 'image/png' },
            { type: 'file', url: '/v1/chat/conversations/c1/resources/r2/content', name: 'invoice.pdf', mimeType: 'application/pdf' },
          ],
        }),
      ]);
      expect(screen.getByRole('img', { name: 'chart.png' }).getAttribute('src')).toContain('workspace=second-harbour');
      expect(screen.getByRole('link', { name: 'invoice.pdf' }).getAttribute('href')).toContain('workspace=second-harbour');
    } finally {
      setSelectedWorkspace(DEFAULT_WORKSPACE);
    }
  });

  it('gives back the files of a message as well, and takes exactly them out again', async () => {
    const image = 'data:image/png;base64,AAAA';
    const { store } = await openTalk([
      asks('1'), answers('2'), asks('3', 'Look at this', { media: [{ type: 'image', url: image, name: 'plan.png', mimeType: 'image/png' }] }), answers('4'),
    ]);
    const files = () => (store.getState().drafts.get('chat')?.files ?? []).map(({ name, reference }) => [name, reference?.uri]);
    await click('Go back', await goBackTo('3'));
    expect(files()).toEqual([['plan.png', image]]);
    act(() => store.changeDraft('chat', { text: 'Look at this\n\nAnd something new' }));
    await click('Undo');
    expect(files()).toEqual([]);
    expect(store.getState().drafts.get('chat')?.text).toBe('And something new');
    await click('Go back', await goBackTo('3'));
    act(() => store.changeDraft('chat', { text: 'Look at this too' }));
    await click('Undo');
    expect(store.getState().drafts.get('chat')?.text).toBe('Look at this too');
    expect(files()).toEqual([['plan.png', image]]);
  });

  it('shows the name of what a message points to, and sends the whole of it again', async () => {
    const words = 'Read [@Shop plan](/chat?conversation=plan) first';
    const { store, server, onOpenChat } = await openTalk([asks('1'), answers('2'), asks('3', words), answers('4')]);
    await click('Edit', await actionsOf('3'));
    expect(fieldOf('Change your message').value).toBe('Read @Shop plan first');
    write('Change your message', 'Read @Shop plan now');
    await click('Send');
    expect(server.talk(onOpenChat.mock.calls[0][0]).messages.at(-1)?.content).toBe('Read [@Shop plan](/chat?conversation=plan) now');
    await click('Go back', await goBackTo('3'));
    expect(store.getState().drafts.get('chat')?.text).toBe('Read @Shop plan first');
  });

  it('is gone back to while the agent works: the person stops it first', async () => {
    const { server } = await openTalk(four, on => on.startRun('chat'));
    const sheet = await goBackTo('3');
    expect(sheet.getByText(/The agent is still working/)).toBeTruthy();
    expect(sheet.queryByRole('button', { name: 'Go back' })).toBeNull();
    await click('Stop the agent', sheet);
    await click('Go back', sheet);
    expect(server.talk('chat').messages.map(({ id }) => id)).toEqual(['1', '2']);
  });

  it('says in plain words why going back did not work, and tries again', async () => {
    const { network } = await openTalk(four);
    network.refuseNext('previewGoBack', 502, 'Bad gateway');
    const sheet = await goBackTo('3');
    expect(sheet.getByRole('alert').textContent).toContain('FLUJO does not answer right now. Try again.');
    expect(sheet.queryByText('Bad gateway')).toBeNull();
    await click('Details');
    expect(sheet.getByText('Bad gateway')).toBeTruthy();
    await click('Try again', sheet);
    expect(sheet.getByRole('button', { name: 'Go back' })).toBeTruthy();
  });

  it('begins one other chat, also when the answer is lost, and none when the person cancels', async () => {
    const { server, network, onOpenChat } = await openTalk(four);
    const before = server.wholeList().length;
    network.loseNextAnswer('branchChat');
    await click('Branch from here', await actionsOf('2'));
    await click('Start the new chat');
    await wait(1000);
    expect(onOpenChat).toHaveBeenCalledTimes(1);
    expect(server.wholeList()).toHaveLength(before + 1);
    await click('Branch from here', await actionsOf('2'));
    network.held = [];
    await click('Start the new chat');
    await click('Cancel');
    act(() => network.release());
    await wait(1000);
    expect(onOpenChat).toHaveBeenCalledTimes(1);
    expect(server.wholeList()).toHaveLength(before + 1);
  });

  it('goes on with the AI of before when the other one was refused, and says so there', async () => {
    const { server, network, onOpenChat, showChat } = await openTalk(four, on => {
      on.answerers = [{ kind: 'ai', id: 'model-2', name: 'Gemini' }];
    });
    await click('Branch from here', await actionsOf('2'));
    choose(/Who answers there/, 'Gemini');
    network.refuseNext('changeSetup', 400);
    await click('Start the new chat');
    const [branch] = onOpenChat.mock.calls.at(-1)!;
    await showChat(branch);
    expect(screen.getByRole('region', { name: /^This chat still has the AI of the chat before/ })).toBeTruthy();
    const card = within(screen.getByRole('region', { name: /^This chat still has the AI of the chat before/ }));
    await click('Use another AI');
    expect(card.queryByRole('alert')).toBeNull();
    choose(/Who answers from here on/, 'Gemini');
    network.offline = true;
    await click('Go on');
    expect(card.getByRole('alert').textContent).toMatch(/^Not saved yet/);
    network.offline = false;
    network.refuseNext('changeSetup', 400);
    await wait(aWhile);
    expect(card.getByRole('alert').textContent).toMatch(/^This chat still has the AI of the chat before/);
    expect(server.openChat(branch, {}).setup.answerer.name).toBe('Claude');
    await click('Go on');
    expect(server.openChat(branch, {}).setup.answerer.name).toBe('Gemini');
    expect(screen.queryByText(/^This chat still has the AI of the chat before/)).toBeNull();
  });

  it('keeps a changed message until it is sent, gives the focus back, and does not take the person away from another chat', async () => {
    const page = await openTalk(four, on => on.addChat({ id: 'other', title: 'Other' }));
    await click('Edit', await actionsOf('3'));
    write('Change your message', 'Better');
    fireEvent.keyDown(fieldOf('Change your message'), { key: 'Escape' });
    await wait();
    expect(document.activeElement).toBe(messageWith('3'));
    const { server, network, onOpenChat, showChat, device } = await page.reload();
    await click('Edit', await actionsOf('3'));
    expect(fieldOf('Change your message').value).toBe('Better');
    network.held = [];
    await click('Send');
    await showChat('other');
    act(() => network.release());
    await wait(3000);
    expect(onOpenChat).not.toHaveBeenCalled();
    const versions = server.wholeList().filter(id => id !== 'other');
    expect(versions.map(id => server.talk(id).messages.at(-1)!.content)).toEqual(['Better']);
    expect([...device.drafts]).toEqual([]);
  });

  it('leads to the new chat with the words when the first message of a chat was refused and is edited', async () => {
    const { network, store, onOpenChat, showChat } = await openTalk();
    network.refuseNext('sendMessage', 400);
    let chat = '';
    act(() => { chat = store.startChat({ text: 'Hello', setup: standInSetup }); });
    await showChat(chat);
    await click('Edit');
    expect(onOpenChat).toHaveBeenCalledWith(undefined);
    expect(store.getState().drafts.get('new')?.text).toBe('Hello');
  });

  it('is only read in a chat with an agent with memory', async () => {
    await openTalk(undefined, on => on.addChat({
      id: 'chat', title: 'Anna', messages: four, setup: { ...standInSetup, answerer: { kind: 'memory', id: 'anna', name: 'Anna' } },
    }));
    const actions = await actionsOf('1');
    expect(actions.getByRole('button', { name: 'Copy' })).toBeTruthy();
    for (const name of ['Edit', 'Go back to here', 'Branch from here']) expect(actions.queryByRole('button', { name })).toBeNull();
    await click('More', actions);
    expect(screen.queryByRole('menuitem', { name: 'Leave out for the AI' })).toBeNull();
  });

  it('is read by the AIs the person chooses, with a question of their own', async () => {
    const { server, network } = await openTalk(undefined, on => {
      on.answerers = [{ kind: 'ai', id: 'model-2', name: 'Gemini Flash' }, { kind: 'agent', id: 'reader', name: 'Reader' }];
    });
    await chooseAction('2', 'Ask another AI about this');
    choose(/^Who to ask/, 'Gemini Flash');
    choose(/^Also ask/, 'Reader');
    write('Your question (optional)', ' Is this right? ');
    network.refuseNext('askAnotherAi', 403, 'Forbidden');
    await click('Ask');
    expect(screen.getByRole('alert').textContent).toContain('That did not work. Try again.');
    await click('Ask');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(server.askedForOpinion).toEqual([
      ['2', {
        answerers: [{ kind: 'ai', id: 'model-2', name: 'Gemini Flash' }, { kind: 'agent', id: 'reader', name: 'Reader' }],
        question: 'Is this right?',
      }],
    ]);
    expect(screen.getByText('Asking Gemini Flash and Reader')).toBeTruthy();
  });
});
