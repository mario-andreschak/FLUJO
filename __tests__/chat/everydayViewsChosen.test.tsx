/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
import '../helpers/pageBesideServer';
import { playedApps } from '../helpers/playedAppPage';
import {
  boardOf, callsOf, choose, goesOn, letShow, openChat, pagesInSight, sideOf, stage, views, workIn,
} from '../helpers/viewsStage';
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { startBoardsApp } from '../../e2e/support/boardsApp.mjs';
import { START } from '@/frontend/utils/chatAddresses';
import { stubMatchMedia } from '../helpers/scrollStub';
import { waitUntil } from '../helpers/waitFor';
import { buttonOf, found, openApp, press } from '../helpers/wholeApp';

const chooser = () => found(() => screen.queryByRole('dialog', { name: 'Open a view' }), 'the views that can be opened');
const headings = (sheet: HTMLElement) => within(sheet).getAllByRole('heading', { level: 3 }).map(({ textContent }) => textContent);
/** Opens the chooser at the message box. */
const fromTheBox = async () => {
  await press('Add');
  fireEvent.click(await found(() => screen.queryByRole('menuitem', { name: 'Open a view' }), 'the entry of the box'));
  return chooser();
};
const pick = async (sheet: HTMLElement, name: string | RegExp) =>
  fireEvent.click(await found(() => within(sheet).queryAllByRole('button', { name })[0], `the view ${name}`));
const needs = () => found(() => screen.queryByRole('dialog', { name: 'Draw a chart' }), 'what the chart needs to know');
const fill = async (weeks: string) => {
  const sheet = await needs();
  fireEvent.change(within(sheet).getByRole('spinbutton', { name: /^weeks/ }), { target: { value: weeks } });
  fireEvent.click(within(sheet).getByRole('button', { name: 'Show' }));
};
/** As many views as it says it has stand there, each once. */
const countIn = (sheet: HTMLElement) => found(() => {
  const { length } = within(sheet).queryAllByRole('listitem');
  return within(sheet).queryByText(new RegExp(`^${length} views · \\d apps$`));
}, 'how many there are');
const reload = async () => {
  cleanup();
  await stage.flujo.restart();
  playedApps.running.clear();
  await openApp(START);
};
/** What the eyes know an app by: its picture, or its letter and its color. */
const faceIn = (part: Element) => {
  const face = part.querySelector<HTMLElement>('[data-thing]');
  return face && { picture: face.querySelector('img')?.getAttribute('src'), letter: face.textContent, turn: face.style.getPropertyValue('--turn') };
};
const mcp = () => (require('@/frontend/services/mcp') as typeof import('@/frontend/services/mcp')).mcpService;
const connect = (name: string, serverUrl: string, favorite = false) => mcp().createServerConfig({
  name, transport: 'streamable', serverUrl, headers: {}, env: {}, disabled: false, enableMcpApps: true, favorite,
  rootPath: '', _buildCommand: '', _installCommand: '',
});

describe('a view that somebody opens', () => {
  it('comes from the message box with what it usually shows, and asks the app again after a reload', async () => {
    await openApp(START);
    const sheet = await fromTheBox();
    await countIn(sheet);
    await pick(sheet, /^Board/);
    const page = await boardOf('everything');
    expect(sideOf(page)).toBe('right');
    expect(callsOf('show_board')).toEqual([{}]);
    await waitUntil(() => screen.queryByRole('dialog') === null, { waitingFor: 'the chooser to go' });
    await reload();
    expect(sideOf(await boardOf('everything'))).toBe('right');
    expect(callsOf('show_board')).toEqual([{}, {}]);
    const again = await fromTheBox();
    await countIn(again);
    expect(headings(again).slice(0, 2)).toEqual(['Opened last', 'Boards']);
  });

  it('keeps the entries of its open menu where they are while its app still says what it can show', async () => {
    await letShow('Alpha');
    await openChat();
    const list = mcp().listServerTools.bind(mcp());
    const release = Promise.withResolvers<void>();
    const asked: Promise<unknown>[] = [];
    const held = jest.spyOn(mcp(), 'listServerTools').mockImplementation(name => {
      const answer = release.promise.then(() => list(name));
      asked.push(answer);
      return answer;
    });
    try {
      await press('Open');
      const page = await boardOf('Alpha');
      await choose('On the right');
      await waitUntil(() => sideOf(page) === 'right' && asked.length > 0, { waitingFor: 'the view to ask for its tools' });
      const entries = () => ['menuitemradio', 'menuitem'].flatMap(role => screen.getAllByRole(role)).map(({ textContent }) => textContent);
      const button = await buttonOf('More for Boards');
      const standsAt = (top: number) => { button.getBoundingClientRect = () => ({ left: 40, top, bottom: top + 20 } as DOMRect); };
      const placeOfMenu = () => screen.getByRole('menu').closest<HTMLElement>('.MuiPaper-root')!.style.top;
      standsAt(280);
      fireEvent.click(button);
      const before = entries();
      expect(before).not.toContain('Show the board');
      expect(placeOfMenu()).toBe('300px');
      standsAt(100);
      await act(async () => {
        release.resolve();
        await Promise.all(asked);
      });
      expect(entries()).toEqual(before);
      expect(placeOfMenu()).toBe('300px');
      fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
      await waitUntil(() => screen.queryByRole('menu') === null, { waitingFor: 'the menu to close' });
      await press('More for Boards');
      expect(entries()).toContain('Show the board');
    } finally {
      held.mockRestore();
    }
  });

  it('comes from the left column on every page: into a window there, beside an open chat, and on a phone from the menu', async () => {
    await openApp('/docs');
    await press('Open a view');
    const sheet = await chooser();
    await countIn(sheet);
    await pick(sheet, /^Board/);
    const page = await boardOf('everything');
    expect(page.closest('[data-side], [data-tile]')).toBeNull();
    expect(page).toHaveTextContent('Stands pip');

    await letShow('Alpha');
    await openChat();
    await press('Open a view');
    await pick(await chooser(), /^Notes/);
    await waitUntil(() => pagesInSight().some(one => sideOf(one) === 'right'), { waitingFor: 'the view beside the chat' });

    stubMatchMedia(query => query.includes('max-width'));
    await openApp('/docs');
    await press(/^Open the menu/);
    await press('Open a view');
    await pick(await chooser(), /^Board/);
    expect(await found(() => screen.queryByRole('dialog', { name: /^Board/ }), 'the view over the whole screen')).toBeInTheDocument();
  });

  it('says first what it needs to know, and opens without it too', async () => {
    await openApp(START);
    await pick(await fromTheBox(), /^Chart/);
    expect(within(await needs()).getByRole('button', { name: 'Show' })).toBeDisabled();
    await fill('4');
    const page = await boardOf('4 weeks');
    workIn(page);

    await choose('Draw a chart');
    expect(await found(() => screen.queryByDisplayValue('4'), 'what it was told the last time')).toBeInTheDocument();
    await fill('8');
    await boardOf('8 weeks');
    expect(callsOf('draw_chart')).toEqual([{ weeks: 4 }, { weeks: 8 }]);

    await press('Open a view');
    await pick(await chooser(), /^Chart/);
    await press('Open without');
    await boardOf('nothing');
    expect(callsOf('draw_chart')).toHaveLength(2);
  });

  it('stands on the side whose button was pressed', async () => {
    await letShow('Alpha');
    await openChat();
    await press('Open');
    const first = await boardOf('Alpha');
    await choose('Below the chat');
    workIn(first);
    await press('Open a view');
    await pick(await chooser(), /^Notes/);
    await waitUntil(() => pagesInSight().length === 1 && pagesInSight()[0] !== first, { waitingFor: 'the new view in front' });
    expect(sideOf(pagesInSight()[0])).toBe('bottom');
    fireEvent.click(screen.getByRole('tab', { name: 'Boards' }));
    goesOn(first);
  });

  it('goes on when its app cannot do what was asked, and says why', async () => {
    await openApp(START);
    await pick(await fromTheBox(), /^Board/);
    const page = await boardOf('everything');
    workIn(page);
    const close = stage.boards.refuse('The board is locked.');
    await choose('Show the board');
    fireEvent.click(await found(() => screen.queryByRole('dialog', { name: 'Show the board' })?.querySelector<HTMLElement>('[type="submit"]'), 'what the board can be told'));
    const said = await found(() => screen.queryByRole('alert'), 'why it did not work');
    expect(said).toHaveTextContent('Boards could not do this.');
    goesOn(page);
    close();
    fireEvent.click(within(said).getByRole('button', { name: 'Try again' }));
    await waitUntil(() => screen.queryByRole('alert') === null, { waitingFor: 'the answer' });
    await boardOf('everything');
  });

  it('has the app it belongs to with the same name and the same face as on the page Apps, wherever it stands', async () => {
    const wall = await startBoardsApp();
    expect(await connect('Wall/Boards', wall.url)).toMatchObject({ success: true, data: { name: 'Wall-Boards' } });
    try {
      await openApp('/mcp');
      const inList = async (name: string) => {
        const row = await found(() => document.querySelector(`[data-app-name="${name}"]`), `the app ${name}`);
        return faceIn(row);
      };
      const [wallBoards, files] = [await inList('Wall-Boards'), await inList('filesystem')];
      expect(wallBoards).toMatchObject({ letter: 'W' });
      expect(files).toMatchObject({ picture: '/mcp-icons/filesystem.svg' });

      await openApp(START);
      const sheet = await fromTheBox();
      await countIn(sheet);
      const part = (name: string) => within(sheet).getByRole('region', { name });
      expect([part('Wall/Boards'), part('Files')].map(faceIn)).toEqual([wallBoards, files]);
      await pick(part('Wall/Boards'), /^Notes/);
      expect(faceIn(await found(() => screen.queryByRole('tab', { name: 'Notes' }), 'the view beside the chat'))).toEqual(wallBoards);
    } finally {
      await mcp().deleteServerConfig('Wall-Boards');
      await wall.close();
    }
  });

  it('says in plain words what the views of FLUJO itself are for, and opens one without asking its app for anything', async () => {
    await openApp(START);
    const sheet = await fromTheBox();
    await countIn(sheet);
    const buttonsOf = (view: RegExp) => within(within(sheet).getAllByRole('button', { name: view })[0].closest('li')!).getAllByRole('button').map(({ textContent }) => textContent);
    expect([/^Files and folders/, /^Browser window/, /^Terminal/].map(buttonsOf)).toEqual([
      ['Files and foldersGo through the folders you allow, look into files, and add or download some.'],
      ['Browser windowShows a web page live. You can click and type in it, just like your agents.'],
      ['TerminalType commands for this computer and see what they answer.'],
    ]);
    expect(buttonsOf(/^Board/).slice(1)).toEqual(['Show the board', 'Add a card']);

    const calls = jest.spyOn(mcp(), 'callTool');
    try {
      await pick(sheet, /^Browser window/);
      await found(() => screen.queryByRole('tab', { name: 'Browser window' }), 'the browser beside the chat');
      expect(calls).not.toHaveBeenCalled();
    } finally {
      calls.mockRestore();
    }
  });

  it('has the views of an app that another window adds, and of one that answers only later, without a press', async () => {
    const wall = await startBoardsApp();
    const gone = await startBoardsApp();
    await gone.close();
    await connect('Later', gone.url);
    let later: typeof gone | undefined;
    try {
      await openApp('/dashboard');
      const ofApp = (name: string) => screen.queryByRole('region', { name });
      const viewsOf = (name: string) => within(ofApp(name) ?? document.createElement('div')).queryAllByRole('listitem').length;
      expect(await found(() => ofApp('Later'), 'the app that is not there')).toHaveTextContent('This app did not answer.');
      expect(ofApp('Wall')).toBeNull();

      expect(await stage.flujo.withApps(apps => apps.updateServerConfig('Wall', { name: 'Wall', transport: 'streamable', serverUrl: wall.url, disabled: false, enableMcpApps: true }, { add: true }))).toMatchObject({ name: 'Wall' });
      await waitUntil(() => viewsOf('Wall') === 3, { waitingFor: 'the views of the app another window added' });

      later = await startBoardsApp(Number(new URL(gone.url).port));
      await stage.flujo.withApps(apps => apps.forceReconnect('Later'));
      await waitUntil(() => viewsOf('Later') === 3, { waitingFor: 'the views of the app that is there now' });
      expect(ofApp('Later')).not.toHaveTextContent('This app did not answer.');
    } finally {
      await Promise.all(['Wall', 'Later'].map(name => mcp().deleteServerConfig(name)));
      await Promise.all([wall.close(), later?.close()]);
    }
  });

  it('finds views by the words of their tools, starred apps first, and an app that does not answer says so', async () => {
    const charts = await startBoardsApp();
    expect(await connect('Charts', charts.url, true)).toMatchObject({ success: true });
    await connect('Silent', 'http://127.0.0.1:9/mcp');
    try {
      await openApp('/docs');
      views().appViews.setState({ choosing: { spot: 'window' } });
      const sheet = await chooser();
      await countIn(sheet);
      expect(headings(sheet)).toEqual(['ChartsStarred', 'Boards', 'Browser', 'Commands', 'Files', 'Silent']);
      expect(within(sheet).getByRole('region', { name: 'Silent' })).toHaveTextContent('This app did not answer.');

      fireEvent.change(within(sheet).getByRole('searchbox', { name: 'Search' }), { target: { value: 'draw' } });
      await waitUntil(() => within(sheet).queryAllByRole('listitem').length === 2, { waitingFor: 'the two charts' });
      await pick(within(sheet).getByRole('region', { name: 'Boards' }), /^Chart/);
      await fill('4');
      const page = await boardOf('4 weeks');
      expect(page.closest('section')).toHaveAttribute('aria-label', 'Chart');
      expect(await buttonOf('Move the window Chart')).toBeInTheDocument();
    } finally {
      await Promise.all(['Charts', 'Silent'].map(name => mcp().deleteServerConfig(name)));
      await charts.close();
    }
  });
});
