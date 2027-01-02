/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
import '../helpers/pageBesideServer';
import { playedApps } from '../helpers/playedAppPage';
import {
  boardOf, choose, goesOn, letShow, openChat, openInWindow, pagesInSight, pull, shown, sideOf, stage, views, workIn,
} from '../helpers/viewsStage';
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { stubMatchMedia } from '../helpers/scrollStub';
import { waitUntil } from '../helpers/waitFor';
import { follow, found, openApp, press } from '../helpers/wholeApp';

const notes = { serverName: 'Boards', uri: 'ui://boards/notes', name: 'Notes' };
const windowOf = (page: HTMLElement) => page.closest<HTMLElement>('section')!;
const at = (page: HTMLElement) => {
  const { style } = windowOf(page);
  return Object.fromEntries(['--x', '--y', '--width', '--height', '--rank'].map(name => [name.slice(2), Number.parseInt(style.getPropertyValue(name), 10)]));
};

describe('a view in a window', () => {
  it('goes on above every page, and its card leads to it', async () => {
    await letShow('Alpha');
    await openChat();
    await press('Open');
    const page = await boardOf('Alpha');
    workIn(page);
    await choose('In a window');
    await waitUntil(() => windowOf(page).style.getPropertyValue('--width') !== '', { waitingFor: 'the window' });
    goesOn(page);
    expect(page).toHaveTextContent('Stands pip');
    expect(screen.getByText('Shown in a window')).toBeInTheDocument();

    await press('Fold away');
    expect(pagesInSight()).toEqual([]);
    await press('Show');
    expect(pagesInSight()).toEqual([page]);

    await follow('Help');
    await found(() => screen.queryByRole('heading', { level: 1, name: 'Help' }), 'another page');
    goesOn(page);
    expect(pagesInSight()).toEqual([page]);
    await press('Close Boards');
    await waitUntil(() => playedApps.running.size === 0, { waitingFor: 'the page to go' });
  });

  it('moves and grows with the arrow keys and the pointer, and stays in sight', async () => {
    await openApp('/docs');
    openInWindow(notes);
    const page = await shown();
    const before = at(page);
    const grip = screen.getByRole('button', { name: 'Move the window Notes' });
    const corner = screen.getByRole('button', { name: 'Size of the window Notes' });
    fireEvent.keyDown(grip, { key: 'ArrowLeft' });
    fireEvent.keyDown(corner, { key: 'ArrowDown' });
    expect(at(page)).toMatchObject({ x: before.x - 24, y: before.y, width: before.width, height: before.height + 24 });
    for (let steps = 0; steps < 80; steps += 1) fireEvent.keyDown(grip, { key: 'ArrowUp' });
    expect(at(page).y).toBe(0);

    const beforePull = at(page);
    await press('More for Notes');
    pull(await found(() => screen.queryByRole('menuitem', { name: 'Close' }), 'the menu'), 90, 90);
    expect(at(page)).toEqual(beforePull);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    pull(windowOf(page).querySelector('header')!, -100, 60);
    expect(at(page)).toMatchObject({ x: beforePull.x - 100, y: 60 });
    pull(corner, 40, 30);
    const pulled = at(page);
    expect(pulled).toMatchObject({ width: beforePull.width + 40, height: beforePull.height + 30 });

    fireEvent.pointerDown(corner, { pointerId: 1, button: 0, clientX: 300, clientY: 20 });
    expect(screen.queryByTestId('pointer-drag-shield')).not.toBeNull();
    const backAfterARelease = { pointerId: 1, buttons: 0, clientX: 200, clientY: 20 };
    fireEvent.pointerMove(window, backAfterARelease);
    expect(screen.queryByTestId('pointer-drag-shield')).toBeNull();
    expect(at(page)).toEqual(pulled);
  });

  it('leaves the message box free when the browser gets smaller, until somebody pulls it there', async () => {
    const { innerHeight } = window;
    const makeBrowser = (height: number) => act(() => {
      window.innerHeight = height;
      window.dispatchEvent(new Event('resize'));
    });
    try {
      makeBrowser(1000);
      await openApp('/docs');
      openInWindow(notes);
      const page = await shown();
      const grip = screen.getByRole('button', { name: 'Move the window Notes' });
      for (let steps = 0; steps < 10; steps += 1) fireEvent.keyDown(grip, { key: 'ArrowDown' });
      const bottom = () => at(page).y + at(page).height;
      expect(bottom()).toBeGreaterThan(700);
      makeBrowser(700);
      expect(bottom()).toBe(700 - 170);
      makeBrowser(1000);
      expect(bottom()).toBeGreaterThan(700);
      for (let steps = 0; steps < 10; steps += 1) fireEvent.keyDown(grip, { key: 'ArrowDown' });
      makeBrowser(700);
      expect(bottom()).toBe(700);
    } finally {
      makeBrowser(innerHeight);
    }
  });

  it('opens once for a view, comes to the front again, and shows with the tool that was chosen for it', async () => {
    await openApp('/docs');
    openInWindow(notes);
    const first = await shown();
    workIn(first);
    openInWindow({ ...notes, uri: 'ui://boards/chart', name: 'Chart' });
    await waitUntil(() => pagesInSight().length === 2, { waitingFor: 'two windows' });
    expect(at(first).rank).toBe(0);
    openInWindow(notes);
    expect(at(first).rank).toBe(1);
    expect(screen.getAllByTestId('app')).toHaveLength(2);
    goesOn(first);
    const call = () => views().appViews.getState().views[0].shown;
    openInWindow({ ...notes, toolName: 'write_note' });
    expect(call()).toMatchObject({ toolName: 'write_note' });
    const before = call();
    openInWindow({ ...notes, toolName: 'write_note' });
    expect(call()).toBe(before);
  });

  it('shows the answer from its chat again after a reload, on another page too', async () => {
    await letShow('Alpha');
    await openChat();
    await press('Open');
    workIn(await boardOf('Alpha'));
    await choose('In a window');
    cleanup();
    await stage.flujo.restart();
    playedApps.running.clear();
    await openApp('/docs');
    expect(windowOf(await boardOf('Alpha')).style.getPropertyValue('--width')).not.toBe('');
  });

  it('comes back after a reload, where it was', async () => {
    await openApp('/docs');
    openInWindow(notes);
    await shown();
    fireEvent.keyDown(screen.getByRole('button', { name: 'Move the window Notes' }), { key: 'ArrowLeft' });
    const before = at(await shown());
    cleanup();
    await stage.flujo.restart();
    playedApps.running.clear();
    await openApp('/docs');
    expect(at(await shown())).toEqual(before);
  });

  it('rests when too many run and nobody looks at it, and begins again when somebody does', async () => {
    await openApp('/docs');
    openInWindow(notes);
    const first = await shown();
    workIn(first);
    await press('Fold away');
    const others = views().viewsKeptRunning();
    for (let number = 0; number < others; number += 1) {
      act(() => { views().openView({ serverName: 'Boards', uri: `ui://boards/${number}`, spot: 'window', window: { x: 0, y: 0, width: 300, height: 200, level: number + 2 } }); });
    }
    await waitUntil(() => pagesInSight().length === others, { waitingFor: 'all windows' });
    await waitUntil(() => playedApps.running.size === others, { waitingFor: 'the folded one to rest' });
    expect(first).not.toBeInTheDocument();
    await press('Open again');
    await waitUntil(() => playedApps.running.size === others + 1, { waitingFor: 'the folded one to begin again' });
  });
});

describe.each([['upright', 'max-width'], ['turned', 'max-height']])('on a phone, %s', (_how, small) => {
  const openPhone = () => stubMatchMedia(query => query.includes(small) && query.includes('599'));

  it('a view has the whole screen, Escape and Back fold it, and a row leads to it from every page', async () => {
    await letShow('Alpha');
    openPhone();
    await openChat();
    await press('Open');
    const page = await boardOf('Alpha');
    workIn(page);
    await choose('Beside the chat');
    await waitUntil(() => sideOf(page) === 'right', { waitingFor: 'the view to leave the talk' });
    const whole = await found(() => screen.queryByRole('dialog', { name: 'Boards' }), 'the view over the whole screen');
    expect(whole).toContainElement(page);
    expect(whole).toHaveFocus();
    expect(screen.getByRole('textbox', { name: 'Message', hidden: true }).closest('[inert]')).not.toBeNull();
    expect(page).toHaveTextContent('Stands fullscreen');
    fireEvent.keyDown(whole, { key: 'Escape' });
    await waitUntil(() => pagesInSight().length === 0, { waitingFor: 'the view to fold' });
    await press('1 view open');
    goesOn(page);
    await press('Back');
    await waitUntil(() => pagesInSight().length === 0, { waitingFor: 'the view to fold again' });

    openInWindow(notes);
    const window = await shown();
    expect(window).toHaveTextContent('Stands fullscreen');
    expect(screen.getAllByRole('tab')).toHaveLength(2);
    fireEvent.click(screen.getByRole('tab', { name: 'Boards' }));
    await waitUntil(() => pagesInSight()[0] === page, { waitingFor: 'the other view' });
    await press('Back');
    await openApp('/docs');
    await press('1 view open');
    expect(within(await shown()).getByText('Stands fullscreen')).toBeVisible();
  });

  it('closing a view shows the one before it, and closing the last one leads back to the talk', async () => {
    await letShow('Alpha');
    openPhone();
    await openChat();
    await press('Open');
    const page = await boardOf('Alpha');
    await choose('Beside the chat');
    await waitUntil(() => pagesInSight()[0] === page && sideOf(page) === 'right', { waitingFor: 'the view beside the chat' });
    openInWindow(notes);
    await waitUntil(() => pagesInSight()[0] !== page, { waitingFor: 'the second view' });
    await choose('Close');
    await waitUntil(() => pagesInSight()[0] === page, { waitingFor: 'the view before it' });
    await choose('Close');
    await waitUntil(() => screen.queryByRole('dialog', { name: 'Boards' }) === null, { waitingFor: 'the talk' });
    expect(screen.getByRole('textbox', { name: 'Message' })).toBeVisible();
  });
});
