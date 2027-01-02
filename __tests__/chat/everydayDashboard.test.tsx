/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
import '../helpers/pageBesideServer';
import { playedApps } from '../helpers/playedAppPage';
import {
  boardOf, callsOf, choose, goesOn, letShow, openChat, pagesInSight, pull, sideOf, stage, views, workIn,
} from '../helpers/viewsStage';
import fs from 'node:fs/promises';
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import type { Dashboard, DashboardChange } from '@/shared/types/dashboard';
import { waitUntil } from '../helpers/waitFor';
import { buttonOf, follow, found, linkOf, openApp, press } from '../helpers/wholeApp';

const ADDRESS = '/api/dashboard';
const onServer = async (change?: DashboardChange): Promise<Dashboard> => {
  const { request } = require('@/frontend/utils/request') as typeof import('@/frontend/utils/request');
  return request(ADDRESS, change ? 'PATCH' : 'GET', change);
};
const savedTiles = async () => (await onServer()).tiles;
const untilSaved = (isSo: (tiles: Dashboard['tiles']) => boolean, what: string) => waitUntil(async () => isSo(await savedTiles()), { waitingFor: what });

/** The tiles that are drawn, in the order the person sees. */
const tiles = () => [...document.querySelectorAll<HTMLElement>('[data-tile]')].sort((left, right) => Number(left.style.order) - Number(right.style.order));
const namesOfTiles = () => tiles().map(tile => within(tile).getByRole('region').getAttribute('aria-label'));
const tileOf = (page: HTMLElement) => page.closest<HTMLElement>('[data-tile]');
/** Presses a large tile with a view below the dashboard. */
const open = async (name: RegExp, app = 'Boards') => {
  const all = await found(() => screen.queryByRole('region', { name: app }), `what ${app} can show`);
  fireEvent.click(await found(() => within(all).queryAllByRole('button', { name })[0], `the view ${name}`));
};
/** The same person at another computer: nothing is known there but what the server says. */
const otherBrowser = async (address = '/dashboard') => {
  cleanup();
  views().appViews.setState({ ...views().appViews.getInitialState() }, true);
  playedApps.running.clear();
  window.sessionStorage.clear();
  await openApp(address);
};
/** An entry of the menu of this tile. */
const chooseFor = async (name: string, entry: string) => {
  fireEvent.click(await buttonOf(`More for ${name}`));
  fireEvent.click(await found(() => screen.queryByRole('menuitem', { name: entry }), entry));
};
const mcp = () => (require('@/frontend/services/mcp') as typeof import('@/frontend/services/mcp')).mcpService;

afterEach(async () => {
  const { tiles: left } = await onServer();
  if (left.length) await onServer({ removed: left.map(({ id }) => id) });
});

describe('the dashboard', () => {
  it('offers every view of every app, keeps the one somebody chose, and another browser shows it too', async () => {
    await openApp('/docs');
    await follow('Dashboard');
    expect(await found(() => screen.queryByRole('heading', { name: 'Keep views of your apps here' }), 'what it is for')).toBeInTheDocument();
    await found(() => screen.queryByText(/^\d+ views · \d apps$/), 'how many there are');
    await open(/^Board/);
    const page = await boardOf('everything');
    expect(page).toHaveTextContent('Stands pip');
    workIn(page);
    await untilSaved(saved => saved.length === 1 && saved[0].ask?.toolName === 'show_board', 'the tile on the server');

    await follow('Help');
    await waitUntil(() => tiles().length === 0, { waitingFor: 'the other page' });
    await follow('Dashboard');
    await waitUntil(() => tileOf(page) !== null, { waitingFor: 'the tile' });
    goesOn(page);

    await otherBrowser();
    const there = await boardOf('everything');
    expect(there).not.toBe(page);
    expect(tileOf(there)).not.toBeNull();
    expect(callsOf('show_board')).toEqual([{}, {}]);
  });

  it('is put in order and made larger with the keys, the menu and the pointer', async () => {
    await openApp('/dashboard');
    for (const name of [/^Board/, /^Notes/]) await open(name);
    await waitUntil(() => namesOfTiles().join() === 'Board,Notes', { waitingFor: 'two tiles' });
    const page = await boardOf('everything');
    workIn(page);
    const steady = [...document.querySelectorAll('[data-tile]')];

    fireEvent.keyDown(await buttonOf('Move Notes'), { key: 'ArrowLeft' });
    expect(namesOfTiles()).toEqual(['Notes', 'Board']);
    await chooseFor('Notes', 'Further to the back');
    expect(namesOfTiles()).toEqual(['Board', 'Notes']);
    expect([...document.querySelectorAll('[data-tile]')]).toEqual(steady);

    const size = () => ({ columns: tileOf(page)!.style.getPropertyValue('--columns'), rows: tileOf(page)!.style.getPropertyValue('--rows') });
    expect(size()).toEqual({ columns: '2', rows: '4' });
    fireEvent.keyDown(await buttonOf('Size of Board'), { key: 'ArrowRight' });
    fireEvent.keyDown(await buttonOf('Size of Board'), { key: 'ArrowDown' });
    expect(size()).toEqual({ columns: '3', rows: '5' });
    for (const entry of ['Narrower', 'Lower']) await chooseFor('Board', entry);
    expect(size()).toEqual({ columns: '2', rows: '4' });
    jest.spyOn(tileOf(page)!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 460, 404));
    pull(await buttonOf('Size of Board'), 0, 700);
    expect(size()).toEqual({ columns: '1', rows: '7' });
    goesOn(page);

    await untilSaved(([first, second]) => first?.name === 'Board' && first.height === 7 && second?.name === 'Notes', 'their order and size');
    await otherBrowser();
    await waitUntil(() => namesOfTiles().join() === 'Board,Notes', { waitingFor: 'the same order' });
    expect(tiles()[0].style.getPropertyValue('--rows')).toBe('7');
  });

  it('runs the tools that feed a view right there', async () => {
    await openApp('/dashboard');
    await open(/^Notes/);
    await open(/^Chart/);
    const asked = await found(() => screen.queryByRole('dialog', { name: 'Draw a chart' }), 'what the chart needs to know');
    fireEvent.change(within(asked).getByRole('spinbutton', { name: /^weeks/ }), { target: { value: '4' } });
    fireEvent.click(within(asked).getByRole('button', { name: 'Show' }));
    const page = await boardOf('4 weeks');
    fireEvent.click(await found(() => within(tileOf(page)!).queryByRole('button', { name: 'Draw a chart' }), 'the tool in the tile'));
    fireEvent.change(await found(() => screen.queryByRole('spinbutton', { name: /^weeks/ }), 'the field'), { target: { value: '12' } });
    await press('Show');
    await boardOf('12 weeks');
    expect(callsOf('draw_chart')).toEqual([{ weeks: 4 }, { weeks: 12 }]);
    await untilSaved(saved => saved.some(({ ask }) => ask?.args.weeks === 12), 'what it shows now');
  });

  it('takes a view out of the talk, gives it back, and its card leads there', async () => {
    await letShow('Alpha');
    await openChat();
    await press('Open');
    const page = await boardOf('Alpha');
    workIn(page);
    await choose('On the dashboard');
    expect(await found(() => screen.queryByText('Boards is on the dashboard now.'), 'where it went')).toBeInTheDocument();
    await press('Undo');
    await waitUntil(() => pagesInSight()[0] === page, { waitingFor: 'the view in the talk' });
    goesOn(page);

    await choose('On the dashboard');
    expect(await found(() => screen.queryByText('Shown on the dashboard'), 'its card')).toBeInTheDocument();
    await press('Show');
    await waitUntil(() => tileOf(page) !== null, { waitingFor: 'the tile' });
    goesOn(page);
    await untilSaved(saved => saved[0]?.result?.chatId === stage.chat, 'the tile on the server');

    await otherBrowser();
    const there = await boardOf('Alpha');
    expect(tileOf(there)).not.toBeNull();
    expect(callsOf('show_board')).toHaveLength(1);
    await choose('On the right');
    await waitUntil(() => sideOf(there) === 'right', { waitingFor: 'the view beside its chat' });
    await untilSaved(saved => saved.length === 0, 'the dashboard without it');
  });

  it('lets somebody take a tile off and have it back where it was', async () => {
    await openApp('/dashboard');
    for (const name of [/^Board/, /^Notes/]) await open(name);
    await waitUntil(() => namesOfTiles().join() === 'Board,Notes', { waitingFor: 'two tiles' });
    await boardOf('everything');
    await press('Close Board');
    await waitUntil(() => namesOfTiles().join() === 'Notes', { waitingFor: 'the tile to go' });
    await untilSaved(saved => saved.length === 1, 'one tile on the server');
    await press('Undo');
    await waitUntil(() => namesOfTiles().join() === 'Board,Notes', { waitingFor: 'the tile in its place' });
    await boardOf('everything');
    expect(callsOf('show_board')).toHaveLength(1);
    await untilSaved(saved => saved.map(({ name }) => name).join() === 'Board,Notes', 'both in their order');
  });

  it('shows at once what the person changes in another browser', async () => {
    await openApp('/dashboard');
    await open(/^Board/);
    const page = await boardOf('everything');
    await untilSaved(saved => saved.length === 1, 'the tile on the server');
    const [board] = await savedTiles();
    await onServer({ added: [{ ...board, id: 'from-there', name: 'Notes', uri: 'ui://boards/notes', ask: undefined, number: 1 }], changed: [{ ...board, height: 6 }], order: ['from-there', board.id] });
    await waitUntil(() => namesOfTiles().join() === 'Notes,Board', { waitingFor: 'the tile from the other browser in front' });
    expect(tileOf(page)!.style.getPropertyValue('--rows')).toBe('6');
    await onServer({ removed: [board.id] });
    await waitUntil(() => namesOfTiles().join() === 'Notes', { waitingFor: 'the tile to go here too' });
    expect(screen.queryByText('Board is off the dashboard.')).toBeNull();
  });

  it('says in the tile why its app shows nothing, and goes on when that is put right', async () => {
    await openApp('/dashboard');
    await open(/^Board/);
    await boardOf('everything');
    await untilSaved(saved => saved[0]?.ask !== undefined, 'the tile on the server');
    await mcp().updateServerConfig('Boards', { disabled: true });
    try {
      await otherBrowser();
      expect(await found(() => tiles()[0] && within(tiles()[0]).queryByText('Boards is switched off.'), 'why it shows nothing')).toBeInTheDocument();
      expect(await linkOf('Go to the app')).toHaveAttribute('href', '/mcp?server=Boards');
      expect(screen.queryByTestId('app')).toBeNull();
    } finally {
      await mcp().updateServerConfig('Boards', { disabled: false });
    }
    await boardOf('everything');
  });

  it('keeps trying while FLUJO cannot save it, and says so', async () => {
    await openApp('/dashboard');
    await found(() => screen.queryByText(/^\d+ views · \d apps$/), 'how many there are');
    const file = stage.flujo.inDb('dashboards.json');
    await fs.rm(file, { force: true });
    await fs.mkdir(file);
    await open(/^Notes/);
    expect(await found(() => screen.queryByText(/^The dashboard could not be saved yet/), 'the notice')).toBeInTheDocument();
    await fs.rmdir(file);
    await press('Try again');
    await untilSaved(saved => saved.length === 1, 'the tile on the server');
    await waitUntil(() => screen.queryByText(/^The dashboard could not be saved yet/) === null, { waitingFor: 'the notice to go' });
  });
});
