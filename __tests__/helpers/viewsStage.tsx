/**
 * FLUJO with the app "Boards", whose views are played pages. Every row works in a chat of its own, and afterwards nothing of a
 * view may be left. Import it after `pageBesideServer` and `playedAppPage`.
 */
import 'fake-indexeddb/auto';
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { StorageKey } from '@/shared/types/storage';
import { startBoardsApp } from '../../e2e/support/boardsApp.mjs';
import { playedApps } from './playedAppPage';
import { RealChatServer } from './realChatServer';
import { waitUntil } from './waitFor';
import { found, openApp, openBrowser } from './wholeApp';

/** A browser that moves a page alive has this. */
type Movable = { moveBefore?: (node: Node, before: Node | null) => void };

interface Stage {
  flujo: RealChatServer;
  boards: Awaited<ReturnType<typeof startBoardsApp>>;
  /** The chat of this row. */
  chat: string;
  /** How many calls the app had before this row. */
  before: number;
}

export const stage = {} as Stage;

/** Safari, which has no way to move a page alive. */
export const cannotMoveAlive = (): void => { delete (Element.prototype as Movable).moveBefore; };

export const sides = () => require('@/frontend/appViews/sides') as typeof import('@/frontend/appViews/sides');
export const views = () => require('@/frontend/appViews/views') as typeof import('@/frontend/appViews/views');

/** jsdom with the parts of a server has no events of pointers. */
class PointerMoves extends MouseEvent {
  readonly pointerId: number;

  constructor(type: string, options: PointerEventInit) {
    super(type, options);
    this.pointerId = options.pointerId ?? 0;
  }
}

/** Pulls something with the pointer, `x` and `y` far. */
export const pull = (element: Element, x: number, y: number) => {
  fireEvent.pointerDown(element, { pointerId: 1, button: 0, clientX: 300, clientY: 20 });
  fireEvent.pointerMove(window, { pointerId: 1, buttons: 1, clientX: 300 + x, clientY: 20 + y });
  fireEvent.pointerUp(window, { pointerId: 1, clientX: 300 + x, clientY: 20 + y });
};

/** What the World and the setup of an agent do. */
export const openInWindow = (app: { serverName: string; uri: string; name: string; toolName?: string }) => act(() => {
  const windows = require('@/frontend/appViews/windowPlace') as typeof import('@/frontend/appViews/windowPlace');
  windows.openInWindow(app);
});

/** What the app was asked to do in this row. */
export const callsOf = (tool: string) => stage.boards.calls.slice(stage.before).filter(({ name }) => name === tool).map(({ arguments: args }) => args);

/** The choice in the settings that no view opens by itself. */
export const asksBefore = (requireAppLaunchClick: boolean) => stage.flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend')
  .saveItem(StorageKey.SPEECH_SETTINGS, { mcp: { requireAppLaunchClick } });

let rows = 0;

beforeAll(async () => {
  window.PointerEvent ??= PointerMoves as typeof PointerEvent;
  stage.flujo = await RealChatServer.start();
  stage.boards = await startBoardsApp();
  const { mcpService } = require('@/frontend/services/mcp') as typeof import('@/frontend/services/mcp');
  expect(await mcpService.createServerConfig({
    name: 'Boards', transport: 'streamable', serverUrl: stage.boards.url, headers: {}, env: {}, disabled: false, enableMcpApps: true,
    rootPath: '', _buildCommand: '', _installCommand: '',
  })).toMatchObject({ success: true });
});
beforeEach(async () => {
  await asksBefore(false);
  stage.chat = `boards-${rows += 1}`;
  stage.before = stage.boards.calls.length;
  openBrowser();
  window.sessionStorage.clear();
  const { liked } = sides();
  liked.setState({ ...liked.getInitialState(), inTalk: [], opened: [] }, true);
  (Element.prototype as Movable).moveBefore = function (this: Element, node, before) { this.insertBefore(node, before); };
  Object.assign(playedApps, { modes: ['inline', 'pip', 'fullscreen'], stop: async () => {} });
  stage.flujo.ai.thinks = true;
});
afterEach(async () => {
  const { flujo } = stage;
  cleanup();
  const { appViews, closeView } = views();
  await Promise.all(appViews.getState().views.map(({ id }) => closeView(id)));
  appViews.setState({ sides: {}, onPhone: undefined, giving: undefined, choosing: undefined, filling: undefined, firstWords: undefined, dashboard: appViews.getInitialState().dashboard });
  expect(playedApps.running.size).toBe(0);
  flujo.ai.finishAll();
  await flujo.rest();
  const list = await flujo.api().list({});
  const chats = [...Object.values(list.groups).flat(), ...list.rows].map(({ id }) => id);
  if (chats.length) await flujo.api().deleteChats(chats);
});
afterAll(async () => {
  await stage.flujo.withApps(apps => apps.disconnectAll('the rows are done'));
  await stage.boards.close();
  await stage.flujo.close();
});

const setup = { answerer: { kind: 'ai' as const, id: 'played', name: 'played' }, apps: [{ server: 'Boards' }], level: 'never' as const };

/** The AI shows a board of this topic in the chat. */
export async function letShow(topic: string, chatId = stage.chat): Promise<void> {
  const { flujo } = stage;
  const { encodeToolName } = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>('backend/execution/flow/handlers/toolNamespace');
  const text = `Please show ${topic}`;
  await flujo.api().sendMessage(chatId, { clientId: `${chatId}-${topic}`, text, when: 'now', setup });
  await flujo.ai.goOn(text, [{ name: encodeToolName('Boards', 'show_board'), args: { topic } }]);
  await flujo.ai.goOn(`${topic}, number`, `Here is ${topic}.`);
  await flujo.rest();
}

export const openChat = () => openApp(`/chat?conversation=${stage.chat}`);

/** The page that shows a board of this topic. */
export const boardOf = (topic: string) => found(
  () => screen.queryAllByTestId('app').find(page => within(page).queryByText(new RegExp(`^Shows ${topic}`))),
  `the app that shows ${topic}`,
);

const isInSight = (page: HTMLElement) => !page.closest('[data-away], section[data-folded], [inert]');
export const pagesInSight = () => screen.queryAllByTestId('app').filter(isInSight);
export const shown = () => found(() => pagesInSight()[0], 'an app in sight');
export const noPages = () => waitUntil(() => screen.queryAllByTestId('app').length === 0, { waitingFor: 'no view' });

/** The side of the talk a page stands on. */
export const sideOf = (page: HTMLElement) => page.closest<HTMLElement>('[data-side]')?.dataset.side;

/** Somebody works in the page, and sees later that it is still the same. */
export const workIn = (page: HTMLElement) => {
  fireEvent.click(within(page).getByRole('button', { name: /^Clicked/ }));
  fireEvent.change(within(page).getByLabelText('Words'), { target: { value: 'milk and bread' } });
};
export const goesOn = (page: HTMLElement) => {
  expect(within(page).getByRole('button', { name: /^Clicked/ })).toHaveTextContent('Clicked 1 times');
  expect(within(page).getByLabelText('Words')).toHaveValue('milk and bread');
};

/** Chooses in the menu of the view that is in sight. */
export const choose = async (entry: string | RegExp) => {
  const page = await shown();
  const around = page.closest<HTMLElement>('[data-side]:has([role="tablist"])') ?? page.closest<HTMLElement>('section')!;
  fireEvent.click(await found(() => within(around).queryAllByRole('button', { name: /^More for / })[0], 'the menu of the view'));
  fireEvent.click(await found(
    () => ['menuitem', 'menuitemradio'].flatMap(role => screen.queryAllByRole(role, { name: entry }))[0],
    `the entry "${entry}"`,
  ));
};
