/** @jest-environment ./jest.environment.jsdom.cjs */

import { act, fireEvent, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { StandInServer, type StandInNetwork } from '../../chat/standInServer';
import {
  aMoment,
  choose,
  chooseMore,
  closeBrowser,
  headingOf,
  hoursAgo,
  linkOf,
  menuOf,
  openBrowser,
  openPage,
  pass,
  press,
  rowOf,
  searchFor,
  serverWith,
  shownGroups,
  shownNames,
  threeChats,
  today,
} from './listPage';

jest.mock('next/navigation', () => jest.requireActual('./navigation'));

beforeEach(() => openBrowser());
afterEach(() => closeBrowser());

describe('the chats in the left column', () => {
  it('stand in their groups, and the groups that matter now say how many they are', async () => {
    await openPage(serverWith(
      { id: 'Works', status: 'running' },
      { id: 'Asks', waitingFor: 'question', waitingText: 'Which one?' },
      { id: 'Kept', pinned: true, createdAt: hoursAgo(9_000) },
      { id: 'New', createdAt: hoursAgo(1) },
      { id: 'Yesterday’s', createdAt: hoursAgo(24) },
      { id: 'Old', createdAt: hoursAgo(24 * 40) },
      { id: 'Archived', archivedAt: 5 },
      { id: 'Deleted', deletedAt: 5 },
      { id: 'Helper', parentConversationId: 'Works' },
    ));
    expect(shownGroups()).toEqual({
      'Needs you· 1': ['Asks'],
      'Working· 1': ['Works'],
      Starred: ['Kept'],
      Today: ['New'],
      Yesterday: ['Yesterday’s'],
      November: ['Old'],
    });
    expect(rowOf('Asks')).toHaveTextContent('Asks: Which one?');
    expect(linkOf('Asks')).toHaveAccessibleName('Asks Needs you Asks: Which one?');
  });

  it('say what is done at this moment and for how long, until that step is over', async () => {
    const activity = { key: 'chat.step.ran' as const, values: { command: 'npm test' }, startedAt: Date.now() - 10_000 };
    const server = serverWith({ id: 'Works', status: 'running', activity });
    await openPage(server);
    expect(rowOf('Works')).toHaveTextContent(/Running npm test1\d sec/);
    server.changeRow('Works', { activity: { key: activity.key, values: activity.values } });
    await pass();
    expect(rowOf('Works')).toHaveTextContent('Running npm test');
    expect(rowOf('Works')).not.toHaveTextContent('sec');
  });

  it('stand there in the first picture, as they were at the last visit, before the server says anything', async () => {
    const server = threeChats();
    const first = await openPage(server);
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    first.view.unmount();
    server.changeRow('Second', { title: 'Second, renamed' });
    const next = await openPage(server, { device: first.device, prepare: network => { network.held = []; } });
    expect(next.shownFirst).toEqual(['First', 'Second', 'Third']);
    act(() => next.network.release());
    await pass();
    expect(shownNames()).toEqual(['First', 'Second, renamed', 'Third']);
  });

  it('are counted only once the server has said how many there are', async () => {
    const asks = (count: number) => serverWith(...Array.from({ length: count }, (_, index) => ({ id: `Asks ${index}`, waitingFor: 'question' as const, waitingSince: 1_000 + index })));
    const first = await openPage(asks(8));
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    first.view.unmount();
    const next = await openPage(asks(30), { device: first.device, prepare: network => { network.held = []; } });
    const heading = () => screen.getByRole('heading', { name: /^Needs you/ }).textContent;
    expect(heading()).toBe('Needs you');
    expect(screen.getByRole('button', { name: 'Show all' })).toBeInTheDocument();
    act(() => next.network.release());
    await pass();
    expect(heading()).toBe('Needs you· 30');
    expect(screen.getByRole('button', { name: 'Show all 30' })).toBeInTheDocument();
  });

  it('go away when the person has to sign in first', async () => {
    const server = threeChats();
    const first = await openPage(server);
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    first.view.unmount();
    const next = await openPage(server, { device: first.device, prepare: network => network.refuseNext('list', 401) });
    expect(next.shownFirst).toHaveLength(3);
    expect(next.device.list).toBeUndefined();
  });

  it('are drawn only where they are seen, however many there are', async () => {
    const server = new StandInServer();
    for (let index = 0; index < 2_000; index += 1) {
      server.addChat({ id: `Chat ${index}`, title: `Chat ${index}`, updatedAt: hoursAgo(1) - index, source: 'chat' });
    }
    await openPage(server);
    expect(shownNames()[0]).toBe('Chat 0');
    expect(shownNames().length).toBeLessThan(60);
  });

  it('open with a click, and say which one is open', async () => {
    await openPage(threeChats());
    fireEvent.click(linkOf('Second'));
    expect(window.location.search).toBe('?conversation=Second');
    expect(linkOf('Second')).toHaveAttribute('aria-current', 'page');
    fireEvent.click(screen.getByRole('link', { name: 'New chat' }));
    expect(window.location.search).toBe('');
    expect(linkOf('Second')).not.toHaveAttribute('aria-current');
  });
});

it('the full words of a chat stand beside its row and never catch the click on another one', async () => {
  await openPage(serverWith({ id: 'A long name' }, { id: 'Another' }));
  const name = rowOf('A long name').querySelector('[data-part="title"]')!;
  Object.defineProperty(name, 'scrollWidth', { value: 500 });
  fireEvent.pointerOver(name);
  await pass(1_000);
  const hint = screen.getByRole('tooltip');
  expect(hint).toHaveTextContent('A long name');
  expect(getComputedStyle(hint).pointerEvents).toBe('none');
});

describe('under the pointer', () => {
  const holdThree = async () => {
    const page = await openPage(threeChats());
    fireEvent.pointerMove(screen.getByRole('region', { name: 'Chats' }));
    page.server.changeRow('Third', { lastUserMessageAt: today });
    await pass(60_000);
    expect(shownNames()).toEqual(['First', 'Second', 'Third']);
    return page;
  };

  it('no chat changes its place, but its sign does; when the pointer leaves, all stand where they belong', async () => {
    const { server } = await openPage(threeChats());
    const list = screen.getByRole('region', { name: 'Chats' });
    fireEvent.pointerMove(list);
    server.changeRow('Third', { waitingFor: 'question', waitingText: 'Now?' });
    server.addChat({ id: 'New', title: 'New', updatedAt: today });
    server.changeRow('First', { title: 'First, renamed' });
    await pass();
    expect(shownGroups()).toEqual({ Today: ['First, renamed', 'Second', 'Third'] });
    expect(rowOf('Third')).toHaveTextContent('Needs you');
    fireEvent.pointerLeave(list);
    await pass();
    expect(shownGroups()).toEqual({ 'Needs you· 1': ['Third'], Today: ['New', 'First, renamed', 'Second'] });
  });

  it.each([
    ['writes somewhere', () => fireEvent.input(document.body)],
    ['goes to another window', () => fireEvent.blur(window)],
  ])('the chats stand still as long as the pointer rests there, until the person %s', async (_name, act) => {
    await holdThree();
    act();
    await pass();
    expect(shownNames()).toEqual(['Third', 'First', 'Second']);
  });

  it('the list goes on also when the chat that gets a new name is deleted in another window', async () => {
    const { server } = await openPage(threeChats());
    await menuOf('Second');
    await choose('Rename');
    server.changeRow('Second', { deletedAt: 5 });
    server.changeRow('Third', { lastUserMessageAt: today });
    await pass();
    expect(shownNames()).toEqual(['Third', 'First']);
    server.changeRow('Second', { deletedAt: undefined });
    await pass();
    expect(shownNames()).toEqual(['Third', 'First', 'Second']);
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('a chat that comes behind the held ones gets its own heading', async () => {
    const said = jest.spyOn(console, 'error').mockImplementation(() => {});
    const { server } = await openPage(serverWith({ id: 'New' }, { id: 'Old', createdAt: hoursAgo(24) }));
    fireEvent.pointerMove(screen.getByRole('region', { name: 'Chats' }));
    server.changeRow('Old', { deletedAt: 5 });
    server.addChat({ id: 'Next', title: 'Next', createdAt: hoursAgo(2), updatedAt: hoursAgo(2) });
    await pass();
    expect([...document.querySelectorAll('section h3 button > :first-child')].map(name => name.textContent)).toEqual(['Today', 'Yesterday', 'Today']);
    expect(said).not.toHaveBeenCalled();
    said.mockRestore();
  });

  it('the helpers of an opened chat stay where they are, and what they do shows', async () => {
    const { server } = await openPage(serverWith(
      { id: 'Boss', helpers: { working: 2, total: 2, waiting: 0 } },
      { id: 'Reader', parentConversationId: 'Boss', status: 'running' },
      { id: 'Tester', parentConversationId: 'Boss', status: 'running' },
      { id: 'Other', createdAt: hoursAgo(2) },
    ));
    const list = screen.getByRole('region', { name: 'Chats' });
    fireEvent.pointerMove(list);
    fireEvent.click(screen.getByRole('button', { name: /^2 helpers/ }));
    await pass();
    const before = ['Boss', 'Reader', 'Tester', 'Other'];
    expect(shownNames()).toEqual(before);
    const place = (name: string) => rowOf(name).style.top;
    const placeOfOther = place('Other');
    server.addChat({ id: 'Writer', title: 'Writer', parentConversationId: 'Boss' });
    server.changeRow('Reader', { waitingFor: 'question', parentConversationId: 'Boss' });
    server.changeRow('Tester', { parentConversationId: 'Reader', title: 'Second tester' });
    server.changeRow('Boss', { helpers: { working: 2, total: 3, waiting: 1 } });
    await pass();
    expect(shownNames()).toEqual(['Boss', 'Reader', 'Second tester', 'Other']);
    expect(place('Other')).toBe(placeOfOther);
    expect(rowOf('Reader')).toHaveTextContent('Needs you');
    fireEvent.pointerLeave(list);
    await pass();
    expect(shownNames()).toEqual(['Boss', 'Reader', 'Second tester', 'Writer', 'Other']);
    expect(rowOf('Second tester')).toHaveAttribute('aria-level', '3');
  });

  it('what the person did shows at once', async () => {
    await openPage(threeChats());
    fireEvent.pointerMove(screen.getByRole('region', { name: 'Chats' }));
    await menuOf('Third');
    await choose('Star');
    expect(shownGroups()).toEqual({ Starred: ['Third'], Today: ['First', 'Second'] });
  });
});

describe('what is done with a chat', () => {
  it('calls keeping a chat Star and uses plain words in its menu', async () => {
    await openPage(threeChats());
    await menuOf('First');
    const menu = screen.getByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: 'Star' })).toBeInTheDocument();
    expect(menu.querySelector('svg')).toBeNull();
  });

  it('a star is given on the row itself, and no row moves while the pointer is there', async () => {
    const { server } = await openPage(threeChats());
    fireEvent.pointerMove(screen.getByRole('region', { name: 'Chats' }));
    await press(within(rowOf('Third')).getByRole('button', { name: 'Star Third' }));
    expect(server.row('Third').pinned).toBe(true);
    expect(shownNames()).toEqual(['First', 'Second', 'Third']);
    expect(within(rowOf('Third')).getByRole('button', { name: 'Unstar Third' })).toBeInTheDocument();
    fireEvent.pointerLeave(screen.getByRole('region', { name: 'Chats' }));
    await pass();
    expect(shownGroups()).toEqual({ Starred: ['Third'], Today: ['First', 'Second'] });
  });

  it('a new name is written in the row', async () => {
    const { server } = await openPage(threeChats());
    await menuOf('Second');
    await choose('Rename');
    const field = screen.getByRole('textbox', { name: 'Name of the chat' });
    expect(field).toHaveFocus();
    fireEvent.change(field, { target: { value: '  A better name ' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(shownNames()).toEqual(['First', 'A better name', 'Third']);
    expect(linkOf('A better name')).toHaveFocus();
    await pass();
    expect(server.row('Second').title).toBe('A better name');
  });

  it('Escape keeps the old name, and an empty name is none', async () => {
    const { network } = await openPage(threeChats());
    for (const [value, key] of [['Other', 'Escape'], ['   ', 'Enter']]) {
      await menuOf('Second');
      await choose('Rename');
      const field = screen.getByRole('textbox', { name: 'Name of the chat' });
      fireEvent.change(field, { target: { value } });
      fireEvent.keyDown(field, { key });
      await pass();
      expect(shownNames()).toEqual(['First', 'Second', 'Third']);
    }
    expect(network.count('renameChat')).toBe(0);
  });

  it('it is deleted at once, without a question, and Undo brings it back', async () => {
    const { server } = await openPage(threeChats());
    fireEvent.click(linkOf('Second'));
    await menuOf('Second');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(shownNames()).toEqual(['First', 'Third']);
    expect(window.location.search).toBe('');
    await pass();
    expect(server.row('Second').deletedAt).toBeDefined();
    expect(screen.getByText('“Second” deleted')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(shownNames()).toEqual(['First', 'Second', 'Third']);
    await pass();
    expect(server.row('Second').deletedAt).toBeUndefined();
  });

  it('a chat that works can be deleted too', async () => {
    const { server } = await openPage(serverWith({ id: 'Works', status: 'running' }, { id: 'Other' }));
    await menuOf('Works');
    await choose('Delete');
    expect(shownNames()).toEqual(['Other']);
    expect(server.row('Works').deletedAt).toBeDefined();
  });

  it('it is archived with Undo, and found under “Archived chats”', async () => {
    await openPage(threeChats());
    await menuOf('First');
    await choose('Archive');
    expect(shownNames()).toEqual(['Second', 'Third']);
    expect(screen.getByText('“First” archived')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
    for (let visit = 0; visit < 2; visit += 1) {
      await chooseMore('Archived chats');
      expect(shownNames()).toEqual(['First']);
      expect(screen.getByText('Archived chats · 1 chat')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Show all chats' }));
      await pass();
      expect(shownNames()).toEqual(['Second', 'Third']);
    }
  });

  it('a copy gets its own name and opens', async () => {
    const server = serverWith({ id: 'Talk', messages: [
      { id: 'm-1', role: 'user', content: 'Hello', timestamp: 1 }, { id: 'm-2', role: 'assistant', content: 'Hi', timestamp: 2 },
    ] as never });
    await openPage(server);
    await menuOf('Talk');
    await choose('Duplicate');
    const copy = new URLSearchParams(window.location.search).get('conversation')!;
    expect(server.talk(copy).messages).toHaveLength(2);
    expect(server.row(copy).title).toBe('Talk 2');
  });

  it('what did not work is said, and the chat is as it was', async () => {
    const { network } = await openPage(threeChats());
    network.refuseNext('markChats', 500);
    network.refuseNext('markChats', 500);
    network.refuseNext('markChats', 403, 'Not yours');
    await menuOf('First');
    await choose('Star');
    await pass(60_000);
    const alert = screen.getByRole('alert');
    expect(shownGroups()).toEqual({ Today: ['First', 'Second', 'Third'] });
    fireEvent.click(within(alert).getByRole('button', { name: 'Close' }));
    await pass();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('the trash', () => {
  it('shows what was deleted, gives it back, and empties only after a question', async () => {
    const { server } = await openPage(serverWith({ id: 'Kept' }, { id: 'Gone 1', deletedAt: 5 }, { id: 'Gone 2', deletedAt: 5 }));
    const more = () => fireEvent.click(screen.getByRole('button', { name: 'More for the chat list' }));
    more();
    await choose('Deleted chats');
    expect(shownNames().sort()).toEqual(['Gone 1', 'Gone 2']);
    await menuOf('Gone 1');
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Restore', 'Delete for good']);
    await choose('Restore');
    expect(server.row('Gone 1').deletedAt).toBeUndefined();
    expect(shownNames()).toEqual(['Gone 2']);
    more();
    await choose('Delete all for good…');
    const question = screen.getByRole('dialog', { name: 'Delete 1 chat for good?' });
    expect(server.wholeList({ view: 'deleted' })).toEqual(['Gone 2']);
    fireEvent.click(within(question).getByRole('button', { name: /for good/ }));
    await pass();
    expect(server.wholeList({ view: 'deleted' })).toEqual([]);
    expect(shownNames()).toEqual([]);
    expect(screen.getByText('Nothing is deleted.')).toBeInTheDocument();
    more();
    expect(screen.getByRole('menuitem', { name: 'Delete all for good…' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('in a team says whose chats are among them, and offers only owners to delete those of others for good', async () => {
    const { server } = await openPage(serverWith({ id: 'Of Sara', deletedAt: 5, onlyOwnersDelete: true, deletedBy: 'Tom', keptUntil: 10 }, { id: 'Mine', deletedAt: 5 }));
    server.ofOthers = { count: 1, people: ['Sara'], onlyForOwners: 1 };
    await chooseMore('Deleted chats');
    expect(rowOf('Of Sara')).toHaveTextContent('Deleted by Tom');
    await menuOf('Of Sara');
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Restore']);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    await pass();
    await chooseMore('Delete all for good…');
    await pass();
    expect(screen.getByRole('dialog', { name: 'Delete 2 chats for good?' }))
      .toHaveTextContent('1 of them is from Sara. Chats that are not yours stay: only an owner of this workspace can delete them for good.');
  });

  it('with a search deletes only what is shown for good, and says how many', async () => {
    const { server } = await openPage(serverWith(
      { id: 'Invoice 1', deletedAt: 5 }, { id: 'Invoice 2', deletedAt: 5 }, { id: 'Holiday', deletedAt: 5 },
    ));
    await chooseMore('Deleted chats');
    await searchFor('invoice');
    await chooseMore('Delete all for good…');
    const question = screen.getByRole('dialog', { name: 'Delete 2 chats for good?' });
    fireEvent.click(within(question).getByRole('button', { name: /for good/ }));
    await pass();
    expect(server.wholeList({ view: 'deleted' })).toEqual(['Holiday']);
  });

  it('gives back or deletes for good only the chosen ones', async () => {
    const { server } = await openPage(serverWith(...['One', 'Two', 'Three', 'Four'].map(id => ({ id, deletedAt: 5 }))));
    await chooseMore('Deleted chats');
    const chooseTwo = (first: string, second: string) => {
      for (const name of [first, second]) fireEvent.click(linkOf(name), { ctrlKey: true });
      return within(screen.getByRole('group', { name: '2 chosen' }));
    };
    fireEvent.click(chooseTwo('One', 'Two').getByRole('button', { name: 'Restore' }));
    await pass();
    expect(server.wholeList().sort()).toEqual(['One', 'Two']);
    fireEvent.click(chooseTwo('Three', 'Four').getByRole('button', { name: 'Delete for good' }));
    expect(server.wholeList({ view: 'deleted' })).toHaveLength(2);
    await pass();
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Delete 2 chats for good?' })).getByRole('button', { name: 'Delete for good' }));
    await pass();
    expect(server.wholeList({ view: 'deleted' })).toEqual([]);
    expect(shownNames()).toEqual([]);
  });

  it('asks when a key deletes, and has no key that renames', async () => {
    const { server, network } = await openPage(serverWith({ id: 'Gone', deletedAt: 5 }));
    await chooseMore('Deleted chats');
    act(() => linkOf('Gone').focus());
    fireEvent.keyDown(linkOf('Gone'), { key: 'F2' });
    await pass();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    fireEvent.keyDown(linkOf('Gone'), { key: 'Delete' });
    expect(screen.getByRole('dialog', { name: 'Delete 1 chat for good?' })).toBeInTheDocument();
    expect(network.count('deleteChats') + network.count('deleteForGood')).toBe(0);
    expect(server.wholeList({ view: 'deleted' })).toEqual(['Gone']);
  });
});

describe('several chats at once', () => {
  const ten = () => serverWith(...Array.from({ length: 12 }, (_, index) => ({ id: `Chat ${index}`, createdAt: hoursAgo(1) - index })));
  const chosen = () => screen.getAllByRole('checkbox').filter(box => (box as HTMLInputElement).checked).length;

  it('are chosen with Ctrl and Shift, and an action is for all of them', async () => {
    const { server } = await openPage(ten());
    fireEvent.click(linkOf('Chat 2'), { ctrlKey: true });
    fireEvent.click(linkOf('Chat 5'), { shiftKey: true });
    expect(chosen()).toBe(4);
    fireEvent.click(linkOf('Chat 3'), { ctrlKey: true });
    expect(chosen()).toBe(3);
    expect(window.location.search).toBe('');
    await menuOf('Chat 4');
    await choose('Delete');
    expect(server.wholeList({ view: 'deleted' }).sort()).toEqual(['Chat 2', 'Chat 4', 'Chat 5']);
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.getByText('3 chats deleted')).toBeInTheDocument();
  });

  it('the bar offers what the menu offers: archived ones are taken out of the archive', async () => {
    const { server } = await openPage(serverWith(
      { id: 'Old 1', archivedAt: 5, pinned: true }, { id: 'Old 2', archivedAt: 5, pinned: true },
    ));
    await chooseMore('Archived chats');
    fireEvent.click(linkOf('Old 1'), { ctrlKey: true });
    fireEvent.click(linkOf('Old 2'), { ctrlKey: true });
    const bar = screen.getByRole('group', { name: '2 chosen' });
    const names = within(bar).getAllByRole('button').map(button => button.getAttribute('aria-label') ?? button.textContent);
    expect(names).toEqual(expect.arrayContaining(['Unstar', 'Take out of the archive', 'Delete']));
    expect(names).not.toContain('Archive');
    fireEvent.click(within(bar).getByRole('button', { name: 'Take out of the archive' }));
    await pass();
    expect(server.wholeList()).toHaveLength(2);
  });

  it('Undo after archiving leaves in the archive what was there before', async () => {
    const { server } = await openPage(serverWith({ id: 'Plan', archivedAt: 5 }, { id: 'Plan 2' }));
    await searchFor('plan');
    fireEvent.click(linkOf('Plan'), { ctrlKey: true });
    fireEvent.click(linkOf('Plan 2'), { ctrlKey: true });
    await menuOf('Plan');
    await choose('Archive');
    expect(server.row('Plan').archivedAt).toBe(5);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await pass();
    expect(server.row('Plan').archivedAt).toBe(5);
    expect(server.row('Plan 2').archivedAt).toBeUndefined();
  });

  it('asks about all chats at once, and lets nobody agree before it knows which and whose they are', async () => {
    const { server, network } = await openPage(ten());
    server.ofOthers = { count: 7, people: ['Ravi', 'Sara'], onlyForOwners: 7 };
    network.held = [];
    fireEvent.click(screen.getByRole('button', { name: 'More for the chat list' }));
    await choose('Delete all…');
    const question = screen.getByRole('dialog', { name: 'Delete 12 chats?' });
    const agree = () => within(question).getByRole('button', { name: /Delete 12 chats/ });
    expect(agree()).toBeDisabled();
    act(() => network.release());
    network.held = [];
    await pass();
    expect(agree()).toBeDisabled();
    act(() => network.release());
    await pass();
    expect(question).toHaveTextContent('7 of them are from Ravi and Sara.');
    expect(agree()).toBeEnabled();
  });

  it('more than ten are asked about first', async () => {
    const { server } = await openPage(ten());
    server.ofOthers = { count: 7, people: ['Ravi', 'Sara'], onlyForOwners: 7 };
    fireEvent.click(screen.getByRole('button', { name: 'More for the chat list' }));
    await choose('Delete all…');
    const question = screen.getByRole('dialog', { name: 'Delete 12 chats?' });
    await pass();
    expect(question).toHaveTextContent('7 of them are from Ravi and Sara. Chats that are working are stopped.');
    expect(shownNames()).toHaveLength(12);
    fireEvent.click(within(question).getByRole('button', { name: 'Delete 12 chats' }));
    await pass();
    expect(server.wholeList()).toEqual([]);
    expect(screen.getByText('Your chats appear here.')).toBeInTheDocument();
  });
});

describe('the search', () => {
  it('answers while the person types, and Escape shows all chats again', async () => {
    const { network } = await openPage(serverWith({ id: 'Invoice March' }, { id: 'Holiday' }, { id: 'Old invoice', archivedAt: 5 }));
    fireEvent.click(screen.getByRole('button', { name: 'Search chats' }));
    const field = screen.getByRole('searchbox', { name: 'Search chats' });
    expect(screen.queryByRole('link', { name: 'Automations' })).not.toBeInTheDocument();
    network.held = [];
    fireEvent.change(field, { target: { value: 'invoice' } });
    await pass(aMoment);
    expect(shownNames()).toEqual(['Invoice March']);
    act(() => network.release());
    await pass();
    expect(shownNames().sort()).toEqual(['Invoice March', 'Old invoice']);
    expect(rowOf('Old invoice')).toHaveTextContent('Archived');
    fireEvent.change(field, { target: { value: 'nothing like this' } });
    await pass(aMoment);
    expect(screen.getByText('No chat fits.')).toBeInTheDocument();
    fireEvent.keyDown(field, { key: 'Escape' });
    await pass();
    expect(shownNames().sort()).toEqual(['Holiday', 'Invoice March']);
    expect(screen.getByRole('button', { name: 'Search chats' })).toHaveFocus();
    expect(screen.getByRole('link', { name: 'Automations' })).toBeInTheDocument();
  });
});

describe('the search with the keyboard', () => {
  const field = () => screen.getByRole('searchbox', { name: 'Search chats' });

  it('opens the first chat with Enter, but not while a word is put together', async () => {
    await openPage(serverWith({ id: 'Invoice March' }, { id: 'Holiday' }));
    await searchFor('invoice');
    fireEvent.keyDown(field(), { key: 'Enter', keyCode: 229 });
    expect(window.location.search).toBe('');
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(window.location.search).toBe('?conversation=Invoice+March');
  });

  it('goes to the chats it found with the arrow down', async () => {
    await openPage(serverWith({ id: 'Invoice March' }, { id: 'Holiday' }));
    await searchFor('holi');
    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    expect(linkOf('Holiday')).toHaveFocus();
  });
});

describe('the search in what was said', () => {
  const said = (server: StandInServer, chat: string, content: string) => server.addMessage(chat, { id: `in ${chat}`, content });

  it('shows below the titles the chats in which somebody said it, with the sentence, and goes there', async () => {
    const server = serverWith({ id: 'Lighthouse' }, { id: 'Holiday' }, { id: 'Trip' }, { id: 'Shopping' });
    server.addChat({ id: 'Scout', title: 'Scout', parentConversationId: 'Trip' });
    said(server, 'Lighthouse', 'The lighthouse is white.');
    said(server, 'Holiday', 'We met near the lighthouse.');
    said(server, 'Scout', 'I found a lighthouse.');
    const { network } = await openPage(server);
    network.held = [];
    await searchFor('lighthouse');
    expect(shownNames()).toEqual(['Lighthouse']);
    act(() => network.release());
    await pass();
    expect(shownGroups()).toEqual({ Today: ['Lighthouse'], 'Said in the chat': ['Holiday', 'Trip'] });
    expect(rowOf('Holiday')).toHaveTextContent('We met near the lighthouse.');
    expect(screen.getByText(/^3 of \d+ chats$/)).toBeInTheDocument();
    fireEvent.click(linkOf('Trip'));
    expect(window.location.search).toBe('?conversation=Scout&message=in+Scout');

    await searchFor('');
    expect(shownNames()).toHaveLength(4);
    expect(rowOf('Holiday')).not.toHaveTextContent('We met');
  });

  it('finds chats by the name of their agent, and none that the filter leaves out', async () => {
    const server = serverWith({ id: 'Old', archivedAt: 5 }, { id: 'New', agentName: 'Bookkeeper' });
    said(server, 'Old', 'The bookkeeper was here.');
    await openPage(server);
    await searchFor('bookkeeper');
    expect(shownNames().sort()).toEqual(['New', 'Old']);
    expect(rowOf('New')).toHaveTextContent('Bookkeeper');
    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Escape' });
    await chooseMore('Archived chats');
    await searchFor('bookkeeper');
    expect(shownNames()).toEqual(['Old']);
  });

  it('says that the list is still being made, shows each chat as it comes, and says so no more when all are there', async () => {
    const server = serverWith();
    server.isReading = true;
    await openPage(server);
    expect(screen.getByText('Loading chats')).toBeInTheDocument();
    await act(async () => { server.addChat({ id: 'Newest', title: 'Newest', updatedAt: 20 }); });
    await pass(200);
    expect(shownNames()).toEqual(['Newest']);
    expect(screen.getByText(/Older chats are still being read/)).toBeInTheDocument();
    server.isReading = false;
    await act(async () => { server.addChat({ id: 'Older', title: 'Older', updatedAt: 10 }); });
    await pass(200);
    expect(shownNames()).toEqual(['Newest', 'Older']);
    expect(screen.queryByText(/still being read/)).not.toBeInTheDocument();
  });

  it('says that older chats are still being read, looks again by itself, and never says too early that nothing fits', async () => {
    const server = serverWith({ id: 'Holiday' });
    server.indexed = 0.5;
    await openPage(server);
    await searchFor('lighthouse');
    expect(screen.getByText(/still reading older chats/)).toBeInTheDocument();
    expect(screen.queryByText('No chat fits.')).not.toBeInTheDocument();
    said(server, 'Holiday', 'We met near the lighthouse.');
    server.indexed = 1;
    await pass(1_100);
    expect(shownNames()).toEqual(['Holiday']);
    expect(screen.queryByText(/still reading/)).not.toBeInTheDocument();
  });

  it('names the chat that could not be read to its end', async () => {
    const server = serverWith({ id: 'Lighthouse' }, { id: 'Holiday' });
    await openPage(server);
    await searchFor('lighthouse');
    expect(screen.queryByText(/could not be read/)).not.toBeInTheDocument();
    server.unread.add('Holiday');
    await searchFor('light');
    expect(screen.getByText('The words may also be in a chat that could not be read to its end: Holiday')).toBeInTheDocument();
  });

  it('goes on after an error of the server, and says when only the names could be searched', async () => {
    const server = serverWith({ id: 'Lighthouse' }, { id: 'Holiday' });
    said(server, 'Holiday', 'We met near the lighthouse.');
    const { network } = await openPage(server);
    network.refuseNext('searchChats', 500);
    await searchFor('lighthouse');
    expect(shownNames()).toEqual(['Lighthouse']);
    expect(screen.getByText(/Only their names were searched/)).toBeInTheDocument();
    await pass(2_000);
    expect(shownNames()).toEqual(['Lighthouse', 'Holiday']);
    expect(screen.queryByText(/Only their names were searched/)).not.toBeInTheDocument();

    network.refuseNext('searchChats', 400);
    await searchFor('light');
    expect(shownNames()).toEqual(['Lighthouse']);
    expect(screen.getByText('Looking into the chats did not work. Only their names were searched.')).toBeInTheDocument();
  });

  it('loads the next chats when somebody comes near the end, and all of them for whoever chooses all', async () => {
    const server = serverWith(...Array.from({ length: 150 }, (_, index) => ({ id: `Chat ${index}`, createdAt: hoursAgo(1) - index })));
    for (const id of server.wholeList()) said(server, id, 'A lighthouse.');
    const { network } = await openPage(server);
    await searchFor('lighthouse');
    expect(screen.getByText(/^More than \d+ chats$/)).toBeInTheDocument();
    expect(network.calls.searchChats).toBeLessThan(3);
    fireEvent.keyDown(linkOf('Chat 0'), { key: 'a', ctrlKey: true });
    expect(screen.getByText('Choosing all…')).toBeInTheDocument();
    await pass(aMoment);
    expect(screen.getByText('All 150 found are chosen')).toBeInTheDocument();
  });
});

it('a search says how many it found, also when a letter is typed and taken back', async () => {
  await openPage(serverWith({ id: 'Invoice March' }, { id: 'Invoice May' }, { id: 'Holiday' }));
  for (const [text, found] of [['invoice', '2 of 3 chats'], ['invoice mar', '1 of 3 chats'], ['invoice', '2 of 3 chats']]) {
    await searchFor(text);
    expect(screen.getByText(found)).toBeInTheDocument();
  }
});

describe('filter and groups', () => {
  it('a chat that does not say who started it counts as started by the person, in the groups and in the filter', async () => {
    await openPage(serverWith({ id: 'Old', source: null }, { id: 'Nightly', source: 'schedule' }));
    await chooseMore('Filter and group…');
    fireEvent.change(screen.getByRole('combobox', { name: 'Group by' }), { target: { value: 'source' } });
    expect(shownGroups()).toEqual({ 'Started by you': ['Old'], Automations: ['Nightly'] });
    fireEvent.change(screen.getByRole('combobox', { name: 'Started by' }), { target: { value: 'chat' } });
    await pass();
    expect(shownNames()).toEqual(['Old']);
  });

  it('shows the chats of an automation, grouped by folder, and remembers both', async () => {
    const folder = (name: string) => ({ folder: { name, path: `/work/${name}` } });
    const { view, server } = await openPage(serverWith(
      { id: 'A', ...folder('shop') }, { id: 'B', ...folder('site'), createdAt: hoursAgo(2) },
      { id: 'C', ...folder('shop'), createdAt: hoursAgo(3) }, { id: 'Nightly', source: 'schedule' },
    ));
    fireEvent.click(screen.getByRole('button', { name: 'More for the chat list' }));
    await choose('Filter and group…');
    fireEvent.change(screen.getByRole('combobox', { name: 'Group by' }), { target: { value: 'folder' } });
    expect(shownGroups()).toEqual({ shop: ['A', 'C'], site: ['B'], 'Without a folder': ['Nightly'] });
    fireEvent.change(screen.getByRole('combobox', { name: 'Started by' }), { target: { value: 'schedule' } });
    await pass();
    expect(shownGroups()).toEqual({ 'Without a folder': ['Nightly'] });
    view.unmount();
    await openPage(server);
    expect(shownGroups()).toEqual({ 'Without a folder': ['Nightly'] });
    await press(screen.getByRole('button', { name: 'Show all chats' }));
    expect(Object.keys(shownGroups())).toEqual(['shop', 'site', 'Without a folder']);
  });

  it('is one press away, also while somebody searches, and says what it lets through', async () => {
    const { view, server } = await openPage(serverWith(
      { id: 'New' }, { id: 'Fails', status: 'error' }, { id: 'Failed long ago', status: 'error', createdAt: hoursAgo(24 * 20) },
    ));
    const button = () => screen.getByRole('button', { name: 'Filter and group', hidden: true });
    expect(button()).toHaveAttribute('title', 'Filter and group');
    fireEvent.click(button());
    fireEvent.change(screen.getByRole('combobox', { name: 'State' }), { target: { value: 'failed' } });
    fireEvent.click(screen.getByRole('button', { name: '7 days' }));
    await pass();
    expect(shownNames()).toEqual(['Fails']);
    expect(screen.getByText('Failed, 7 days · 1 of 3 chats')).toBeInTheDocument();
    expect(button()).toHaveAttribute('title', 'Failed, 7 days');
    fireEvent.click(screen.getByRole('button', { name: '30 days' }));
    await pass();
    expect(shownNames()).toEqual(['Fails', 'Failed long ago']);
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-12-10' } });
    await pass();
    expect(screen.getByRole('button', { name: '30 days' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByText('Failed, Until Dec 10 · 1 of 3 chats')).toBeInTheDocument();
    view.unmount();

    await openPage(server);
    expect(shownNames()).toEqual(['Failed long ago']);
    await searchFor('fail');
    expect(button()).toBeInTheDocument();
    await press(screen.getByRole('button', { name: 'Show all chats' }));
    expect(shownNames()).toHaveLength(3);
  });

  it('days that follow the clock begin later on the next day', async () => {
    const { store } = await openPage(serverWith({ id: 'Morning', createdAt: hoursAgo(3) }));
    await press(screen.getByRole('button', { name: 'Filter and group' }));
    await press(screen.getByRole('button', { name: 'Today' }));
    expect(shownNames()).toEqual(['Morning']);
    act(() => { jest.setSystemTime(today + 24 * 60 * 60 * 1000); });
    await pass(61_000);
    expect(store.getState().list.query.from).toBe(new Date(2026, 11, 24).getTime());
    expect(shownNames()).toEqual([]);
  });

  it('the deleted chats and what a link leads to are only looked at: the next visit shows what the person filtered by', async () => {
    const { view, server } = await openPage(serverWith({ id: 'Talk' }, { id: 'Meeting', source: 'meeting' }, { id: 'Gone', deletedAt: today }));
    await chooseMore('All meetings');
    await chooseMore('Deleted chats');
    expect(shownNames()).toEqual(['Gone']);
    view.unmount();
    await openPage(server);
    expect(shownNames()).toEqual(['Meeting']);
  });

  it('the menu says how many chats there are', async () => {
    await openPage(threeChats());
    fireEvent.click(screen.getByRole('button', { name: 'More for the chat list' }));
    expect(within(screen.getByRole('menu')).getByText('3 chats')).toBeInTheDocument();
  });

  it('a chat that the filter hides has its row above the others while it is open, and is not chosen with them', async () => {
    const { store } = await openPage(serverWith({ id: 'Talk' }, { id: 'Meeting', source: 'meeting' }));
    await press(linkOf('Talk'));
    await chooseMore('All meetings');
    expect(shownGroups()).toEqual({ 'Open now': ['Talk'], Today: ['Meeting'] });
    fireEvent.keyDown(linkOf('Meeting'), { key: 'a', ctrlKey: true });
    await pass();
    expect(within(rowOf('Talk')).getByRole('checkbox')).not.toBeChecked();
    expect(within(rowOf('Meeting')).getByRole('checkbox')).toBeChecked();
    expect(store.getState().list.order).toEqual(['Meeting']);
  });

  it('that no chat fits is said also above the one that is open', async () => {
    await openPage(threeChats());
    await press(linkOf(shownNames()[0]));
    const opened = shownNames()[0];
    await chooseMore('Filter and group…');
    fireEvent.change(screen.getByRole('combobox', { name: 'State' }), { target: { value: 'paused' } });
    await pass();
    expect(shownGroups()).toEqual({ 'Open now': [opened] });
    expect(screen.getByText('No chat fits.')).toBeVisible();
  });
});

describe('the headings', () => {
  const week = () => serverWith({ id: 'A' }, { id: 'B', createdAt: hoursAgo(2) }, { id: 'C', createdAt: hoursAgo(26) }, { id: 'D', createdAt: hoursAgo(74) });

  it('say how many chats stand below them, and a press opens and closes the group, also after a reload', async () => {
    const { view, server } = await openPage(week());
    expect(headingOf('Today')).toHaveTextContent('Today· 2');
    await press(headingOf('Today'));
    expect(shownGroups()).toEqual({ Today: [], Yesterday: ['C'], 'Last 7 days': ['D'] });
    expect(headingOf('Today')).toHaveAttribute('aria-expanded', 'false');
    view.unmount();
    await openPage(server);
    expect(shownGroups()).toEqual({ Today: [], Yesterday: ['C'], 'Last 7 days': ['D'] });
    expect(headingOf('Today')).toHaveTextContent('Today· 2');
    await press(headingOf('Today'));
    expect(shownGroups()).toEqual({ Today: ['A', 'B'], Yesterday: ['C'], 'Last 7 days': ['D'] });
  });

  it('close and open all together, and the opened chat stays in sight', async () => {
    await openPage(week());
    fireEvent.click(linkOf('C'));
    await pass();
    await chooseMore('Filter and group…');
    await press(screen.getByRole('button', { name: 'Close all' }));
    expect(shownGroups()).toEqual({ Today: [], Yesterday: ['C'], 'Last 7 days': [] });
    await press(screen.getByRole('button', { name: 'Open all' }));
    expect(shownNames()).toEqual(['A', 'B', 'C', 'D']);
  });

  it('close all together also when it is pressed before the server has named them', async () => {
    await openPage(week());
    await chooseMore('Filter and group…');
    fireEvent.change(screen.getByRole('combobox', { name: 'Group by' }), { target: { value: 'source' } });
    await press(screen.getByRole('button', { name: 'Close all' }));
    expect(Object.values(shownGroups())).toEqual([[]]);
  });

  it('belong to the rows for the keyboard: left goes up to them and closes, right opens', async () => {
    await openPage(week());
    linkOf('B').focus();
    fireEvent.keyDown(linkOf('B'), { key: 'ArrowLeft' });
    expect(headingOf('Today')).toHaveFocus();
    fireEvent.keyDown(headingOf('Today'), { key: 'ArrowLeft' });
    await pass();
    expect(shownGroups()).toMatchObject({ Today: [] });
    expect(headingOf('Today')).toHaveFocus();
    fireEvent.keyDown(headingOf('Today'), { key: 'ArrowDown' });
    expect(headingOf('Yesterday')).toHaveFocus();
    fireEvent.keyDown(headingOf('Yesterday'), { key: 'ArrowUp' });
    fireEvent.keyDown(headingOf('Today'), { key: 'ArrowRight' });
    await pass();
    expect(shownGroups()).toMatchObject({ Today: ['A', 'B'] });
  });

  it('follow what happens: a number the server counted is right again when a chat comes, goes and moves', async () => {
    const { server } = await openPage(serverWith(
      ...Array.from({ length: 900 }, (_, index) => ({ id: `Chat ${index}`, createdAt: hoursAgo(1) - index })), { id: 'Old', createdAt: hoursAgo(26) },
    ));
    expect(headingOf('Today')).toHaveTextContent('Today· 900');
    server.addChat({ id: 'New', title: 'New', createdAt: today, updatedAt: today });
    await pass(1_000);
    expect(headingOf('Today')).toHaveTextContent('Today· 901');
    act(() => void server.delete(['Chat 800']));
    await pass(1_000);
    expect(headingOf('Today')).toHaveTextContent('Today· 900');
  });
});

describe('what one can filter by', () => {
  it('comes from the server, without reading the whole list', async () => {
    const chats = Array.from({ length: 400 }, (_, index) => ({ id: `Chat ${index}`, createdAt: hoursAgo(1) - index }));
    const { network } = await openPage(serverWith(
      ...chats, { id: 'Oldest', createdAt: 1, agentName: 'Gardener', folder: { name: 'shop', path: '/old/shop' } },
      { id: 'Archived', createdAt: 2, archivedAt: 3, folder: { name: 'shop', path: '/new/shop' } },
    ));
    await chooseMore('Filter and group…');
    const choicesOf = (name: string) =>
      within(screen.getByRole('combobox', { name })).getAllByRole('option').map(option => option.textContent);
    expect(choicesOf('Agent')).toEqual(['All', 'Gardener']);
    expect(choicesOf('Folder')).toEqual(['All', 'shop (/new/shop)', 'shop (/old/shop)']);
    fireEvent.change(screen.getByRole('combobox', { name: 'Agent' }), { target: { value: 'Gardener' } });
    await pass();
    expect(shownNames()).toEqual(['Oldest']);
    expect(network.count('list')).toBeLessThan(4);
  });

  it('is also whether a chat has helpers', async () => {
    await openPage(serverWith(
      { id: 'Alone' }, { id: 'Boss', helpers: { working: 0, total: 1, waiting: 0 } }, { id: 'Reader', parentConversationId: 'Boss' },
    ));
    await chooseMore('Filter and group…');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Only chats with helpers' }));
    await pass();
    expect(shownNames()).toEqual(['Boss']);
  });
});

describe('the days of the filter', () => {
  it('take a date that is typed number by number', async () => {
    const { store } = await openPage(threeChats());
    await chooseMore('Filter and group…');
    const field = screen.getByLabelText('From');
    const typeDay = async (value: string) => {
      fireEvent.change(field, { target: { value } });
      await pass();
      expect(field).toHaveValue(value);
      return store.getState().list.query.from;
    };
    const first = new Date(2026, 11, 20).getTime();
    expect(await typeDay('2026-12-20')).toBe(first);
    for (const typed of ['0002-12-20', '0020-12-20', '0202-12-20']) expect(await typeDay(typed)).toBe(first);
    expect(await typeDay('2025-12-20')).toBe(new Date(2025, 11, 20).getTime());
    await typeDay('0002-12-20');
    fireEvent.blur(field);
    expect(field).toHaveValue('2025-12-20');
    expect(await typeDay('')).toBeUndefined();
  });
});

describe('helpers', () => {
  it('stand under their chat when they are opened, with the ones of the ones, and follow the news', async () => {
    const { server } = await openPage(serverWith(
      { id: 'Boss', helpers: { working: 1, total: 2, waiting: 0 } },
      { id: 'Reader', parentConversationId: 'Boss', status: 'running' },
      { id: 'Reader’s reader', parentConversationId: 'Reader' },
      { id: 'Other', createdAt: hoursAgo(2) },
    ));
    const opener = screen.getByRole('button', { name: '2 helpers. Show the helpers of Boss' });
    fireEvent.click(opener);
    await pass();
    expect(shownNames()).toEqual(['Boss', 'Reader', 'Reader’s reader', 'Other']);
    expect(rowOf('Reader’s reader')).toHaveAttribute('aria-level', '3');
    server.addChat({ id: 'Writer', title: 'Writer', parentConversationId: 'Boss' });
    server.changeRow('Boss', { helpers: { working: 2, total: 3, waiting: 0 } });
    await pass();
    expect(shownNames()).toContain('Writer');
    fireEvent.click(linkOf('Writer'));
    expect(window.location.search).toBe('?conversation=Writer');
    fireEvent.click(opener);
    expect(shownNames()).toEqual(['Boss', 'Other']);
  });

  const twoBosses = () => serverWith(
    { id: 'Boss', helpers: { working: 1, total: 1, waiting: 0 } },
    { id: 'Reader', parentConversationId: 'Boss' },
    { id: 'Chief', helpers: { working: 1, total: 1, waiting: 0 }, createdAt: hoursAgo(2) },
    { id: 'Writer', parentConversationId: 'Chief' },
  );
  /** Lets go what is on its way now, and holds what comes after it. */
  const goOn = async (network: StandInNetwork) => {
    act(() => network.release());
    network.held = [];
    await pass();
  };
  const openerOf = (name: string) => screen.getByRole('button', { name: `1 helper. Show the helpers of ${name}` });

  it('of a busy chat are asked for one request at a time, and each answer is shown', async () => {
    const { server, network } = await openPage(twoBosses());
    network.held = [];
    fireEvent.click(openerOf('Boss'));
    expect(openerOf('Boss')).toHaveAttribute('aria-busy', 'true');
    for (let step = 0; step < 5; step += 1) {
      server.changeRow('Boss', { updatedAt: today + step });
      await pass();
    }
    expect(network.count('helpers')).toBe(1);
    await goOn(network);
    await goOn(network);
    expect(shownNames()).toContain('Reader');
    act(() => network.release());
    await pass();
    expect(network.count('helpers')).toBe(2);
    fireEvent.click(openerOf('Chief'));
    await pass();
    expect(shownNames()).toEqual(expect.arrayContaining(['Reader', 'Writer']));
    expect(network.count('helpers')).toBe(3);
  });

  it('can be stopped', async () => {
    const server = twoBosses();
    server.startRun('Reader');
    await openPage(server);
    fireEvent.click(openerOf('Boss'));
    await pass();
    await menuOf('Reader');
    await choose('Stop');
    expect(server.talk('Reader').run).toBeUndefined();
    expect(rowOf('Reader')).not.toHaveTextContent(/Working|Stopping/);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('show what they do now, also one whose chat was open before', async () => {
    const server = twoBosses();
    server.startRun('Reader');
    const { store } = await openPage(server);
    fireEvent.click(openerOf('Boss'));
    for (const chat of ['Reader', 'Chief']) {
      act(() => store.openChat(chat));
      await pass();
    }
    expect(rowOf('Reader')).toHaveTextContent('Working');
    server.finishRun('Reader');
    server.changeRow('Boss', { helpers: { working: 0, total: 1, waiting: 0 } });
    await pass();
    expect(rowOf('Reader')).not.toHaveTextContent('Working');
  });

  it('that cannot be loaded are talked about, and the next click asks again', async () => {
    const { network } = await openPage(twoBosses());
    network.refuseNext('helpers', 403);
    fireEvent.click(openerOf('Boss'));
    await pass();
    expect(screen.getByRole('alert')).toHaveTextContent('BossThe helpers could not be loaded. Try again.');
    expect(openerOf('Boss')).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(openerOf('Boss'));
    await pass();
    expect(shownNames()).toContain('Reader');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
