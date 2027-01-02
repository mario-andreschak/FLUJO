/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
import '../helpers/pageBesideServer';
import '../helpers/playedAppPage';
import {
  boardOf, choose, goesOn, letShow, openChat, openInWindow, pagesInSight, shown, sideOf, stage, views, workIn,
} from '../helpers/viewsStage';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { stubMatchMedia } from '../helpers/scrollStub';
import { waitUntil } from '../helpers/waitFor';
import { buttonOf, follow, found, openApp, press } from '../helpers/wholeApp';

const notes = { serverName: 'Boards', uri: 'ui://boards/notes', name: 'Notes' };
const setup = { answerer: { kind: 'ai' as const, id: 'played', name: 'played' }, apps: [], level: 'never' as const };

/** Another chat, in which somebody said something before. */
const aboutTheGarden = async (): Promise<string> => {
  const id = `${stage.chat}-other`;
  await stage.flujo.api().sendMessage(id, { clientId: `${id}-first`, text: 'What grows here?', when: 'now', setup });
  await stage.flujo.ai.goOn('What grows here?', 'Roses.');
  await stage.flujo.rest();
  await stage.flujo.api().renameChat(id, 'About the garden');
  return id;
};
/** The chat of this row, as the person calls it. */
const alphaShown = async () => {
  await letShow('Alpha');
  await stage.flujo.api().renameChat(stage.chat, 'About a board');
};
const sheet = () => found(() => screen.queryByRole('dialog', { name: /^Which chat gets / }), 'the question which chat');
const pick = async (chat: RegExp | string) => {
  const asked = await sheet();
  fireEvent.click(await found(() => within(asked).queryByRole('button', { name: chat }), `the chat ${chat}`));
  await waitUntil(() => screen.queryByRole('dialog') === null, { waitingFor: 'the question to go' });
};
const tell = (page: HTMLElement, what: 'Say it' | 'Tell it', words: string) => {
  fireEvent.change(within(page).getByLabelText('Words'), { target: { value: words } });
  fireEvent.click(within(page).getByRole('button', { name: what }));
};
const openedChat = () => new URL(window.location.href).searchParams.get('conversation') ?? undefined;
/** What the AI was told when it began to think about these words. */
const toldWith = async (words: string): Promise<string> => {
  await waitUntil(() => stage.flujo.ai.isThinkingAbout(words), { waitingFor: `the AI to hear "${words}"` });
  return stage.flujo.ai.told.at(-1)!;
};
const write = async (words: string) => {
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: words } });
  fireEvent.click(await buttonOf('Send'));
};

describe('a view and the chats', () => {
  it('is given to another chat: it goes on there, and what it says and tells the AI goes there and no longer to the old one', async () => {
    const other = await aboutTheGarden();
    await alphaShown();
    await openChat();
    await press('Open');
    const page = await boardOf('Alpha');
    await choose('On the left');
    workIn(page);
    tell(page, 'Tell it', 'milk and bread');
    await choose('Give it to another chat…');
    const asked = await sheet();
    expect(within(asked).queryByRole('button', { name: /^About a board/ })).toBeNull();
    await pick(/^About the garden/);

    await waitUntil(() => openedChat() === other, { waitingFor: 'the other chat' });
    await waitUntil(() => pagesInSight()[0] === page, { waitingFor: 'the view beside it' });
    expect(sideOf(page)).toBe('left');
    goesOn(page);
    await write('What do we need?');
    expect(await toldWith('What do we need?')).toContain('board knows: milk and bread');
    await stage.flujo.ai.goOn('What do we need?', 'Milk.');
    tell(page, 'Say it', 'and eggs');
    await toldWith('board says: and eggs');
    await stage.flujo.ai.goOn('board says: and eggs', 'And eggs.');

    await follow(/^About a board/);
    expect(await found(() => screen.queryByText('Shown beside another chat'), 'its card')).toBeInTheDocument();
    await write('And here?');
    const told = await toldWith('And here?');
    expect(told).not.toContain('milk and bread');
    expect(told).not.toContain('and eggs');
    await press('Show');
    await waitUntil(() => openedChat() === other && pagesInSight()[0] === page, { waitingFor: 'the way to the view' });
  });

  it('begins a new chat with what it says, and the words the person began there stay', async () => {
    await alphaShown();
    await openApp('/');
    fireEvent.change(await found(() => screen.queryByRole('textbox', { name: 'Message' }), 'the box'), { target: { value: 'Half of a question' } });
    openInWindow(notes);
    const page = await shown();
    workIn(page);
    tell(page, 'Tell it', 'a list');
    tell(page, 'Say it', 'write me a list');
    expect(await sheet()).toHaveTextContent('notes says: write me a list');
    await pick('A new chat');
    expect(await toldWith('notes says: write me a list')).toContain('notes knows: a list');
    await waitUntil(() => openedChat() !== undefined, { waitingFor: 'the new chat' });
    const [view] = views().appViews.getState().views;
    expect(view).toMatchObject({ spot: 'window', chatId: openedChat() });
    expect(pagesInSight()).toEqual([page]);
    await follow('New chat');
    await waitUntil(() => (screen.queryByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement | null)?.value === 'Half of a question', { waitingFor: 'what was written before' });
  });

  it('belongs to no chat after it was taken out, and asks who hears it when it says something', async () => {
    const other = await aboutTheGarden();
    await alphaShown();
    await openChat();
    await press('Open');
    const page = await boardOf('Alpha');
    workIn(page);
    tell(page, 'Tell it', 'milk and bread');
    await choose('Take it out of this chat');
    expect(await found(() => screen.queryByText('Shown on the dashboard'), 'its card')).toBeInTheDocument();
    await write('And here?');
    expect(await toldWith('And here?')).not.toContain('milk and bread');
    await stage.flujo.ai.goOn('And here?', 'Nothing.');

    await follow('Dashboard');
    await waitUntil(() => pagesInSight()[0] === page, { waitingFor: 'the tile' });
    goesOn(page);
    tell(page, 'Say it', 'who hears me');
    fireEvent.keyDown(await sheet(), { key: 'Escape' });
    await waitUntil(() => screen.queryByRole('dialog') === null, { waitingFor: 'the question to go' });
    expect(stage.flujo.ai.told.some(told => told.includes('who hears me'))).toBe(false);

    tell(page, 'Say it', 'hear me');
    await pick(/^About the garden/);
    await waitUntil(() => openedChat() === other, { waitingFor: 'the chat that hears it' });
    await toldWith('board says: hear me');
    await stage.flujo.ai.goOn('board says: hear me', 'I do.');
    await follow('Dashboard');
    fireEvent.click(await found(() => screen.queryByRole('button', { name: 'Chat: About the garden' }), 'the name of its chat'));
  });

  it('finds the chat by a word of it, and a view without a chat can go beside one', async () => {
    const other = await aboutTheGarden();
    await alphaShown();
    await openApp('/docs');
    openInWindow(notes);
    const page = await shown();
    workIn(page);
    await choose('Beside a chat…');
    const asked = await sheet();
    fireEvent.change(within(asked).getByRole('searchbox'), { target: { value: 'garden' } });
    await waitUntil(() => within(asked).queryByRole('button', { name: /^About a board/ }) === null, { waitingFor: 'only what fits' });
    await pick(/^About the garden/);
    await waitUntil(() => openedChat() === other && sideOf(page) === 'right', { waitingFor: 'the view beside the chat' });
    goesOn(page);
  });

  it('on a phone its chat is read after it said something, and its menu leads to its chat', async () => {
    const other = await aboutTheGarden();
    stubMatchMedia(query => query.includes('max-width') && query.includes('599'));
    await openApp('/docs');
    openInWindow(notes);
    const page = await shown();
    tell(page, 'Say it', 'hear me');
    await pick(/^About the garden/);
    await waitUntil(() => openedChat() === other && pagesInSight().length === 0, { waitingFor: 'the chat' });
    await toldWith('notes says: hear me');
    await stage.flujo.ai.goOn('notes says: hear me', 'I do.');
    await openApp('/docs');
    await press('1 view open');
    await choose('Chat: About the garden');
    await waitUntil(() => openedChat() === other, { waitingFor: 'the chat of the view' });
  });
});
