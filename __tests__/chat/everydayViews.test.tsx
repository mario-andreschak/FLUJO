/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
import '../helpers/pageBesideServer';
import { playedApps } from '../helpers/playedAppPage';
import {
  asksBefore, boardOf, cannotMoveAlive, choose, goesOn, letShow, noPages, openChat, pagesInSight, shown, sideOf, sides, stage, views, workIn,
} from '../helpers/viewsStage';
import { randomUUID } from 'node:crypto';
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { waitUntil } from '../helpers/waitFor';
import { buttonOf, follow, found, press } from '../helpers/wholeApp';

describe('a view around the chat', () => {
  it('goes on with what the person did in it wherever they put it, and its card says where it is', async () => {
    await letShow('Alpha');
    await openChat();
    await press('Open');
    const page = await boardOf('Alpha');
    workIn(page);
    expect(page).toHaveTextContent('Stands inline');
    for (const [entry, side] of [['On the right', 'right'], ['Below the chat', 'bottom'], ['On the left', 'left'], ['Above the chat', 'top']]) {
      await choose(entry);
      await waitUntil(() => sideOf(page) === side, { waitingFor: `the view to stand ${entry}` });
      goesOn(page);
      expect(page).toHaveTextContent('Stands pip');
    }
    expect(screen.getByText('Shown beside the chat')).toBeInTheDocument();
    await choose('In the chat');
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
    await noPages();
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
    await choose('In the chat');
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
    const { previewId } = await stage.flujo.api().previewGoBack(stage.chat, `${stage.chat}-Beta`);
    await stage.flujo.api().goBack(stage.chat, `${stage.chat}-Beta`, previewId, 'chat-only', randomUUID());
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
    await waitUntil(() => stage.flujo.ai.isThinkingAbout('board says: milk and bread'), { waitingFor: 'the AI to hear the app' });
    expect(stage.flujo.ai.told.at(-1)).toContain('board knows: milk and bread');
    expect(box).toHaveValue('Half of a long question');
  });

  it('is not painted again for the words the AI writes', async () => {
    await letShow('Alpha');
    await openChat();
    await press('Open');
    await shown();
    await stage.flujo.api().sendMessage(stage.chat, { clientId: 'long', text: 'Write a lot', when: 'now' });
    await stage.flujo.ai.begin('Write a lot', 'The first word ');
    await found(() => screen.queryByText(/The first word/), 'the first word');
    const before = playedApps.painted;
    for (const word of ['two', 'three', 'four']) {
      await stage.flujo.ai.begin('Write a lot', `${word} `);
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
    await choose('In the chat');
    await letShow('Beta');
    await boardOf('Beta');
    for (const { id } of viewsNow()) await sides().putBeside(id, { side: 'right' });
    await waitUntil(() => screen.queryAllByRole('tab').length === 2, { waitingFor: 'two tabs' });
  };
  const viewsNow = () => views().appViews.getState().views;
  const inSight = () => pagesInSight().map(page => page.textContent!.match(/Shows (\w+)/)![1]);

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
    await noPages();
  });
});

describe('what stays and what goes', () => {
  it('another chat has its own views, and the first ones go on meanwhile', async () => {
    await letShow('Alpha');
    await letShow('Elsewhere', `${stage.chat}-other`);
    await openChat();
    await press('Open');
    await choose('On the right');
    const page = await boardOf('Alpha');
    workIn(page);
    fireEvent.click(await found(() => document.querySelector<HTMLElement>(`[data-chat="${stage.chat}-other"] a`), 'the other chat in the list'));
    await found(() => screen.queryByText('Here is Elsewhere.'), 'the other chat');
    expect(screen.queryByRole('tab')).toBeNull();
    expect(playedApps.running.size).toBe(1);
    fireEvent.click(await found(() => document.querySelector<HTMLElement>(`[data-chat="${stage.chat}"] a`), 'the first chat in the list'));
    await found(() => screen.queryByRole('tab'), 'the tab of the view');
    expect(await boardOf('Alpha')).toBe(page);
    goesOn(page);
  });

  it('a reload brings back the views around the chats, as large as they were', async () => {
    await letShow('Alpha');
    await openChat();
    await press('Open');
    await choose('Below the chat');
    const edge = await found(() => screen.queryByRole('separator', { name: 'Size: Views below the chat' }), 'the edge of the side');
    const before = Number(edge.getAttribute('aria-valuenow'));
    fireEvent.keyDown(edge, { key: 'ArrowUp' });
    await waitUntil(() => Number(edge.getAttribute('aria-valuenow')) === before + 24, { waitingFor: 'the side to grow' });
    cleanup();
    await stage.flujo.restart();
    playedApps.running.clear();
    await openChat();
    expect(sideOf(await boardOf('Alpha'))).toBe('bottom');
    const now = await found(() => screen.queryByRole('separator', { name: 'Size: Views below the chat' }), 'the edge of the side');
    expect(Number(now.getAttribute('aria-valuenow'))).toBe(before + 24);
  });

  it('rests while its chat is deleted, and begins again with what it showed when the chat is back', async () => {
    await letShow('Alpha');
    await openChat();
    await press('Open');
    await choose('On the right');
    workIn(await boardOf('Alpha'));
    await follow('Help');
    await waitUntil(() => pagesInSight().length === 0, { waitingFor: 'the other page' });
    expect(playedApps.running.size).toBe(1);
    await stage.flujo.api().deleteChats([stage.chat]);
    await waitUntil(() => playedApps.running.size === 0, { waitingFor: 'the view to rest' });
    await stage.flujo.api().restoreChats([stage.chat]);
    await openChat();
    expect(sideOf(await boardOf('Alpha'))).toBe('right');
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
    cannotMoveAlive();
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
