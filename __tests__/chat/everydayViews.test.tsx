/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
import '../helpers/pageBesideServer';
import { playedApps } from '../helpers/playedAppPage';
import { randomUUID } from 'node:crypto';
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { StorageKey } from '@/shared/types/storage';
import { startBoardsApp } from '../../e2e/support/boardsApp.mjs';
import { RealChatServer } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';
import { buttonOf, found, openApp, openBrowser, press } from '../helpers/wholeApp';

/** Every row works in a chat of its own. */
let chat = '';
let rows = 0;
let flujo: RealChatServer;
let boards: Awaited<ReturnType<typeof startBoardsApp>>;
/** A browser that moves a page alive has this. */
type Movable = { moveBefore?: (node: Node, before: Node | null) => void };

beforeAll(async () => {
  flujo = await RealChatServer.start();
  boards = await startBoardsApp();
  const { mcpService } = require('@/frontend/services/mcp') as typeof import('@/frontend/services/mcp');
  expect(await mcpService.createServerConfig({
    name: 'Boards', transport: 'streamable', serverUrl: boards.url, headers: {}, env: {}, disabled: false, enableMcpApps: true,
    rootPath: '', _buildCommand: '', _installCommand: '',
  })).toMatchObject({ success: true });
});
const sides = () => require('@/frontend/appViews/sides') as typeof import('@/frontend/appViews/sides');
/** The choice in the settings that no view opens by itself. */
const asksBefore = (requireAppLaunchClick: boolean) => flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend')
  .saveItem(StorageKey.SPEECH_SETTINGS, { mcp: { requireAppLaunchClick } });
beforeEach(async () => {
  await asksBefore(false);
  chat = `boards-${rows += 1}`;
  openBrowser();
  window.sessionStorage.clear();
  const { liked } = sides();
  liked.setState(liked.getInitialState(), true);
  (Element.prototype as Movable).moveBefore = function (this: Element, node, before) { this.insertBefore(node, before); };
  Object.assign(playedApps, { modes: ['inline', 'pip', 'fullscreen'], stop: async () => {} });
  flujo.ai.thinks = true;
});
afterEach(async () => {
  cleanup();
  const { appViews, closeView } = require('@/frontend/appViews/views') as typeof import('@/frontend/appViews/views');
  await Promise.all(appViews.getState().views.map(({ id }) => closeView(id)));
  appViews.setState({ sides: {} });
  expect(playedApps.running.size).toBe(0);
  flujo.ai.finishAll();
  await flujo.rest();
  const list = await flujo.api().list({});
  const chats = [...Object.values(list.groups).flat(), ...list.rows].map(({ id }) => id);
  if (chats.length) await flujo.api().deleteChats(chats);
});
afterAll(async () => {
  await boards.close();
  await flujo.close();
});

const setup = { answerer: { kind: 'ai' as const, id: 'played', name: 'played' }, apps: [{ server: 'Boards' }], level: 'never' as const };
/** The AI shows a board of this topic in the chat. */
async function letShow(topic: string, chatId = chat): Promise<void> {
  const { encodeToolName } = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>('backend/execution/flow/handlers/toolNamespace');
  const text = `Please show ${topic}`;
  await flujo.api().sendMessage(chatId, { clientId: `${chatId}-${topic}`, text, when: 'now', setup });
  await flujo.ai.goOn(text, [{ name: encodeToolName('Boards', 'show_board'), args: { topic } }]);
  await flujo.ai.goOn(`${topic}, number`, `Here is ${topic}.`);
  await flujo.rest();
}
const openChat = () => openApp(`/chat?conversation=${chat}`);
const app = (words: RegExp | string = /./) => found(
  () => screen.queryAllByTestId('app').find(page => within(page).queryByText(typeof words === 'string' ? `Shows ${words}` : words)),
  `the app that shows ${words}`,
);
const boardOf = (topic: string) => app(new RegExp(`^Shows ${topic}`));
const shown = () => found(() => screen.queryAllByTestId('app').find(page => !page.closest('[data-away], [inert]')), 'an app in sight');
const sideOf = (page: HTMLElement) => page.closest<HTMLElement>('[data-side]')?.dataset.side;
const workIn = (page: HTMLElement) => {
  fireEvent.click(within(page).getByRole('button', { name: /^Clicked/ }));
  fireEvent.change(within(page).getByLabelText('Words'), { target: { value: 'milk and bread' } });
};
const goesOn = (page: HTMLElement) => {
  expect(within(page).getByRole('button', { name: /^Clicked/ })).toHaveTextContent('Clicked 1 times');
  expect(within(page).getByLabelText('Words')).toHaveValue('milk and bread');
};
const choose = async (entry: string) => {
  const view = await shown();
  fireEvent.click(await found(
    () => within((view.closest<HTMLElement>('[data-side]') ?? view.closest<HTMLElement>('section'))!)
      .queryAllByRole('button', { name: /^More for / })[0],
    'the menu of the view',
  ));
  fireEvent.click(await found(
    () => ['menuitem', 'menuitemradio'].flatMap(role => screen.queryAllByRole(role, { name: entry }))[0],
    `the entry "${entry}"`,
  ));
};

describe('a view around the chat', () => {
  it('goes on with what the person did in it wherever they put it, and its card says where it is', async () => {
    await letShow('Alpha');
    await openChat();
    await press('Open');
    const page = await boardOf('Alpha');
    workIn(page);
    expect(page).toHaveTextContent('Stands inline');
    for (const [entry, side] of [['On the right', 'right'], ['Below the talk', 'bottom'], ['On the left', 'left'], ['Above the talk', 'top']]) {
      await choose(entry);
      await waitUntil(() => sideOf(page) === side, { waitingFor: `the view to stand ${entry}` });
      goesOn(page);
      expect(page).toHaveTextContent('Stands pip');
    }
    expect(screen.getByText('Shown beside the chat')).toBeInTheDocument();
    await choose('In the talk');
    await waitUntil(() => sideOf(page) === undefined, { waitingFor: 'the view to be back in the talk' });
    goesOn(page);
    expect(screen.queryByText('Shown beside the chat')).toBeNull();
  });

  it('comes by itself with an answer, and waits for a click when the person wants to be asked', async () => {
    await letShow('Alpha');
    await openChat();
    expect(await buttonOf('Open')).toBeVisible();
    expect(screen.queryByTestId('app')).toBeNull();
    playedApps.modes = ['inline'];
    await letShow('Beta');
    expect(sideOf(await boardOf('Beta'))).toBeUndefined();

    await press('Hide');
    await waitUntil(() => screen.queryAllByTestId('app').length === 0, { waitingFor: 'the view to close' });
    await asksBefore(true);
    await openChat();
    await letShow('Gamma');
    await waitUntil(() => screen.queryAllByRole('button', { name: 'Open' }).length === 3, { waitingFor: 'three cards that can be opened' });
    expect(screen.queryByTestId('app')).toBeNull();
  });

  it('goes beside the chat by itself when its app knows that place, until the person brings one back', async () => {
    await letShow('Alpha');
    await openChat();
    await letShow('Beta');
    const page = await boardOf('Beta');
    await waitUntil(() => sideOf(page) === 'right', { waitingFor: 'the view to stand beside the chat' });
    await choose('In the talk');
    await waitUntil(() => sideOf(page) === undefined, { waitingFor: 'the view to be back in the talk' });
    await letShow('Gamma');
    expect(sideOf(await boardOf('Gamma'))).toBeUndefined();
  });

  it('shows what is newest in its chat, but leaves the person who works in it alone', async () => {
    await letShow('Alpha');
    await openChat();
    await press('Open');
    await choose('On the right');
    const page = await boardOf('Alpha');
    workIn(page);
    await letShow('Beta');
    expect(await boardOf('Beta')).toBe(page);
    goesOn(page);
    expect(screen.getAllByTestId('app')).toHaveLength(1);

    within(page).getByLabelText('Words').focus();
    await letShow('Gamma');
    await press('Show it');
    expect(await boardOf('Gamma')).toBe(page);
    goesOn(page);
    expect(screen.queryByText('There is something newer.')).toBeNull();
  });

  it('goes back with its chat', async () => {
    await letShow('Alpha');
    await letShow('Beta');
    await openChat();
    fireEvent.click((await found(() => screen.queryAllByRole('button', { name: 'Open' })[1], 'the second card')));
    await choose('On the right');
    const page = await boardOf('Beta');
    const { previewId } = await flujo.api().previewGoBack(chat, `${chat}-Beta`);
    await flujo.api().goBack(chat, `${chat}-Beta`, previewId, 'chat-only', randomUUID());
    expect(await boardOf('Alpha')).toBe(page);
  });

  it('says things in its chat and to its AI, and leaves what the person writes where it is', async () => {
    await letShow('Alpha');
    await openChat();
    await press('Open');
    await choose('On the right');
    const box = await found(() => screen.queryByRole('textbox', { name: 'Message' }), 'the box for messages');
    fireEvent.change(box, { target: { value: 'Half of a long question' } });
    const page = await shown();
    workIn(page);
    fireEvent.click(within(page).getByRole('button', { name: 'Tell it' }));
    fireEvent.click(within(page).getByRole('button', { name: 'Say it' }));
    await waitUntil(() => flujo.ai.isThinkingAbout('board says: milk and bread'), { waitingFor: 'the AI to hear the app' });
    expect(flujo.ai.told.at(-1)).toContain('board knows: milk and bread');
    expect(box).toHaveValue('Half of a long question');
  });

  it('is not painted again for the words the AI writes', async () => {
    await letShow('Alpha');
    await openChat();
    await press('Open');
    await shown();
    await flujo.api().sendMessage(chat, { clientId: 'long', text: 'Write a lot', when: 'now' });
    await flujo.ai.begin('Write a lot', 'The first word ');
    await found(() => screen.queryByText(/The first word/), 'the first word');
    const before = playedApps.painted;
    for (const word of ['two', 'three', 'four']) {
      await flujo.ai.begin('Write a lot', `${word} `);
      await found(() => screen.queryByText(new RegExp(word)), word);
    }
    expect(playedApps.painted).toBe(before);
  });
});

describe('several views on one side', () => {
  const two = async () => {
    await letShow('Alpha');
    await openChat();
    await press('Open');
    await choose('On the right');
    await choose('In the talk');
    await letShow('Beta');
    await boardOf('Beta');
    for (const { id } of viewsNow()) await sides().putBeside(id, { side: 'right' });
    await waitUntil(() => screen.queryAllByRole('tab').length === 2, { waitingFor: 'two tabs' });
  };
  const viewsNow = () => (require('@/frontend/appViews/views') as typeof import('@/frontend/appViews/views')).appViews.getState().views;
  const inSight = () => screen.getAllByTestId('app').filter(page => !page.closest('[data-away]')).map(page => page.textContent!.match(/Shows (\w+)/)![1]);

  it('are tabs that the usual keys reach, and none of them starts again', async () => {
    await two();
    expect(inSight()).toEqual(['Beta']);
    const first = screen.getByRole('tab', { name: /Boards 1$/ });
    const second = screen.getByRole('tab', { name: /Boards 2$/ });
    workIn(await boardOf('Beta'));
    fireEvent.keyDown(second, { key: 'ArrowLeft' });
    expect(first).toHaveFocus();
    expect(first).toHaveAttribute('aria-selected', 'true');
    expect(inSight()).toEqual(['Alpha']);
    fireEvent.keyDown(first, { key: 'End' });
    expect(inSight()).toEqual(['Beta']);
    goesOn(await boardOf('Beta'));
    fireEvent.keyDown(screen.getAllByRole('tab')[1], { key: 'Delete' });
    await waitUntil(() => screen.queryAllByRole('tab').length === 1, { waitingFor: 'one tab' });
    expect(inSight()).toEqual(['Alpha']);
  });

  it('stand side by side, change places, and fold away together', async () => {
    await two();
    await press('Side by side');
    expect(inSight().sort()).toEqual(['Alpha', 'Beta']);
    await press('Side by side');
    await choose('Further to the front');
    expect(viewsNow().map(({ shown: call }) => call!.content!.match(/\w+(?=, number)/)![0])).toEqual(['Beta', 'Alpha']);
    await press('Fold away');
    expect(inSight()).toEqual([]);
    expect(playedApps.running.size).toBe(2);
    await press('Open again');
    expect(inSight()).toEqual(['Beta']);
    await choose('Close all views here');
    await waitUntil(() => screen.queryAllByTestId('app').length === 0, { waitingFor: 'no view' });
  });
});

describe('what stays and what goes', () => {
  it('another chat has its own views, and the first ones go on meanwhile', async () => {
    await letShow('Alpha');
    await letShow('Elsewhere', `${chat}-other`);
    await openChat();
    await press('Open');
    await choose('On the right');
    const page = await boardOf('Alpha');
    workIn(page);
    fireEvent.click(await found(() => document.querySelector<HTMLElement>(`[data-chat="${chat}-other"] a`), 'the other chat in the list'));
    await found(() => screen.queryByText('Here is Elsewhere.'), 'the other chat');
    expect(screen.queryByRole('tab')).toBeNull();
    expect(playedApps.running.size).toBe(1);
    fireEvent.click(await found(() => document.querySelector<HTMLElement>(`[data-chat="${chat}"] a`), 'the first chat in the list'));
    await found(() => screen.queryByRole('tab'), 'the tab of the view');
    expect(await boardOf('Alpha')).toBe(page);
    goesOn(page);
  });

  it('a reload brings back the views around the chats, as large as they were', async () => {
    await letShow('Alpha');
    await openChat();
    await press('Open');
    await choose('Below the talk');
    const edge = await found(() => screen.queryByRole('separator', { name: 'Size: Views below the talk' }), 'the edge of the side');
    const before = Number(edge.getAttribute('aria-valuenow'));
    fireEvent.keyDown(edge, { key: 'ArrowUp' });
    await waitUntil(() => Number(edge.getAttribute('aria-valuenow')) === before + 24, { waitingFor: 'the side to grow' });
    cleanup();
    await flujo.restart();
    playedApps.running.clear();
    await openChat();
    expect(sideOf(await boardOf('Alpha'))).toBe('bottom');
    const now = await found(() => screen.queryByRole('separator', { name: 'Size: Views below the talk' }), 'the edge of the side');
    expect(Number(now.getAttribute('aria-valuenow'))).toBe(before + 24);
  });

  it('a closed view is gone at once, also when its app cannot put away its work', async () => {
    await letShow('Alpha');
    await openChat();
    await press('Open');
    await choose('On the right');
    await boardOf('Alpha');
    let isDone!: () => void;
    playedApps.stop = () => new Promise(resolve => { isDone = resolve; });
    await choose('Close');
    await waitUntil(() => !screen.queryByRole('tab'), { waitingFor: 'the tab to go' });
    expect(playedApps.running.size).toBe(1);
    isDone();
    await waitUntil(() => playedApps.running.size === 0, { waitingFor: 'the page to go' });
    expect(document.querySelector('[data-testid="app"]')).toBeNull();
  });

  it('in a browser that cannot move a page alive the app puts away its work, and begins again with the same result', async () => {
    delete (Element.prototype as Movable).moveBefore;
    await letShow('Alpha');
    await openChat();
    await press('Open');
    workIn(await boardOf('Alpha'));
    const stop = jest.fn(async () => {});
    playedApps.stop = stop;
    await choose('On the right');
    await waitUntil(async () => sideOf(await boardOf('Alpha')) === 'right', { waitingFor: 'the view to stand on the right' });
    expect(stop).toHaveBeenCalledTimes(1);
    expect(within(await boardOf('Alpha')).getByText('Clicked 0 times')).toBeVisible();
  });
});
