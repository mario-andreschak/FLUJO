/** @jest-environment ./jest.environment.jsdom.cjs */

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { ChatPage } from '@/frontend/chat/ChatPage';
import type { ConversationListItem } from '@/shared/types/chatPage';
import { installScrollStubs, type ScrollStubHandle } from '../../../helpers/scrollStub';
import { choose, chooseMore, closeBrowser, hoursAgo, linkOf, menuOf, openBrowser, openPage, pass, rowOf, serverWith, shownGroups } from './listPage';

jest.mock('next/navigation', () => jest.requireActual('./navigation'));
// These ship ESM, which Jest cannot load. The browser checks show real Markdown.
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));

let stubs: ScrollStubHandle;
beforeEach(() => {
  openBrowser();
  global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  Element.prototype.scrollIntoView = () => {};
  stubs = installScrollStubs({ clientHeight: 700 });
});
afterEach(() => {
  stubs.restore();
  closeBrowser();
});

const failure = (id: string, hours: number, more: Partial<ConversationListItem> = {}) =>
  ({ id, status: 'error' as const, createdAt: hoursAgo(hours), finishedAt: hoursAgo(hours), ...more });
const run = (id: string, hours: number, more: Partial<ConversationListItem> = {}) =>
  failure(id, hours, { source: 'schedule', plannedExecutionId: 'hourly', lastError: { message: 'x', app: { kind: 'app-silent', app: 'shop' } }, ...more });
const failures = (count: number) => Array.from({ length: count }, (_, index) => failure(`Failed ${index + 1}`, 1 + index / 100));
const needsYou = () => screen.getByRole('region', { name: /^Needs you/ });
const click = async (name: string | RegExp, place = within(document.body)) => {
  fireEvent.click(place.getByRole('button', { name }));
  await pass();
};
const undo = () => click('Undo');

it('a chat that could not finish leaves "Needs you" when it is opened, and keeps its red mark at its date', async () => {
  await openPage(serverWith(failure('Trip', 1), { id: 'Asks', waitingFor: 'question', waitingText: 'Which?' }), { page: <ChatPage /> });
  expect(shownGroups()).toMatchObject({ 'Needs you\u00b7 2': ['Asks', 'Trip'] });
  for (const name of ['Asks', 'Trip']) {
    fireEvent.click(linkOf(name));
    await pass();
  }
  fireEvent.click(linkOf('Asks'));
  await pass();
  expect(shownGroups()).toEqual({ 'Needs you\u00b7 1': ['Asks'], Today: ['Trip'] });
  expect(linkOf('Trip')).toHaveAccessibleName(/Could not finish/);
});

describe('the runs of one automation that could not finish', () => {
  const night = () => serverWith(run('Run 1', 3), run('Run 2', 2), run('Run 3', 1), failure('Trip', 4));

  it('are one row, which says how many, since when and why, and opens to the runs', async () => {
    await openPage(night());
    expect(shownGroups()).toEqual({ 'Needs you\u00b7 4': ['Trip', 'Run 3'] });
    expect(rowOf('Run 3')).toHaveTextContent(/App shop does not answer.*3 times.*since 9:00/);
    fireEvent.click(within(rowOf('Run 3')).getByRole('button', { name: 'Show the runs of Run 3' }));
    await pass();
    expect(shownGroups()).toEqual({ 'Needs you\u00b7 4': ['Trip', 'Run 3', '11:00 AM · App shop does not answer', '10:00 AM · App shop does not answer', '9:00 AM · App shop does not answer'] });
  });

  it('are put away together, and Undo brings them all back', async () => {
    const { server } = await openPage(night());
    await menuOf('Run 3');
    await choose('Put away');
    expect(shownGroups()).toEqual({ 'Needs you\u00b7 1': ['Trip'], Today: ['Run 3'] });
    expect(['Run 1', 'Run 2', 'Run 3'].map(id => server.row(id).seenAt)).toEqual(Array(3).fill(expect.any(Number)));
    await undo();
    expect(shownGroups()).toEqual({ 'Needs you\u00b7 4': ['Trip', 'Run 3'] });
  });
});

describe('a long "Needs you"', () => {
  it('shows five rows and how many there are, all of them on request, and remembers that on this device', async () => {
    const server = serverWith(...failures(12), { id: 'Now', createdAt: hoursAgo(1) });
    const { device, view } = await openPage(server);
    expect(shownGroups()).toEqual({ 'Needs you\u00b7 12': [1, 2, 3, 4, 5].map(at => `Failed ${at}`), Today: ['Now'] });
    await click('Show all 12');
    expect(within(needsYou()).getAllByRole('link')).toHaveLength(12);
    view.unmount();
    await openPage(server, { device });
    expect(within(needsYou()).getAllByRole('link')).toHaveLength(12);
    await click('Show fewer');
    expect(within(needsYou()).getAllByRole('link')).toHaveLength(5);
  });

  it('always shows the chat that is open, also when it is chosen on another page', async () => {
    await openPage(serverWith(...failures(12).map(chat => ({ ...chat, status: undefined, waitingFor: 'question' as const, waitingSince: chat.finishedAt }))));
    expect(screen.queryByText('Failed 9', { selector: '[data-part="title"]' })).toBeNull();
    act(() => window.history.pushState(null, '', '/chat?conversation=Failed%209'));
    await pass();
    expect(shownGroups()['Needs you\u00b7 12']).toEqual([1, 2, 3, 4, 5, 9].map(at => `Failed ${at}`));
  });

  it('puts away everything that failed at once, never a question, and Undo brings it back', async () => {
    await openPage(serverWith(...failures(12), { id: 'Asks', waitingFor: 'question', waitingText: 'Which?' }));
    await click('Actions for Needs you');
    await choose('Put away everything that failed');
    expect(Object.keys(shownGroups())).toEqual(['Needs you\u00b7 1', 'Today']);
    await undo();
    expect(Object.keys(shownGroups())).toEqual(['Needs you\u00b7 13']);
  });

  it('opens for the link on Start', async () => {
    window.history.replaceState(null, '', '/?list=needs-you');
    await openPage(serverWith(...failures(12)));
    await waitFor(() => expect(within(needsYou()).getAllByRole('link')).toHaveLength(12));
    expect(window.location.search).toBe('');
  });
});

describe('since the last visit', () => {
  const MONDAY = 72;
  const visitedBefore = async (hours: number, server: ReturnType<typeof serverWith>) => {
    jest.setSystemTime(hoursAgo(hours));
    const { view, device } = await openPage(server, { page: <ChatPage /> });
    view.unmount();
    jest.setSystemTime(hoursAgo(0));
    return openPage(server, { device, page: <ChatPage /> });
  };
  const weekend = () => serverWith(
    { id: 'Seen before', createdAt: hoursAgo(90), finishedAt: hoursAgo(80) },
    { id: 'Done 1', createdAt: hoursAgo(90), finishedAt: hoursAgo(50) }, { id: 'Done 2', createdAt: hoursAgo(90), finishedAt: hoursAgo(40) },
    { id: 'Asks', createdAt: hoursAgo(90), waitingFor: 'question', waitingSince: hoursAgo(30) }, failure('Trip', 20),
  );
  const line = () => screen.queryByRole('link', { name: /^Since / });

  it('Start says in one line what happened, and it leads to exactly these chats', async () => {
    await visitedBefore(MONDAY, weekend());
    expect(line()).toHaveTextContent('Since Sun, 12:00 PM: 2 finished, 1 waits for you, 1 could not go on');
    window.history.replaceState(null, '', line()!.getAttribute('href'));
    act(() => { window.dispatchEvent(new PopStateEvent('popstate')); });
    await pass();
    expect(Object.values(shownGroups()).flat().sort()).toEqual(['Asks', 'Done 1', 'Done 2', 'Trip']);
    expect(screen.getByText(/^Since Sun, 12:00 PM · 4 chats/)).toBeTruthy();
  });

  it('says nothing to somebody who was here a moment ago, on a first visit, and when all of it was seen', async () => {
    await visitedBefore(0.2, weekend());
    expect(line()).toBeNull();
    window.localStorage.clear();
    const seen = weekend();
    for (const id of ['Done 1', 'Done 2', 'Asks', 'Trip']) seen.changeRow(id, { seenAt: hoursAgo(1) });
    await visitedBefore(MONDAY, seen);
    expect(line()).toBeNull();
  });
});

it('several chosen chats are put away together', async () => {
  await openPage(serverWith(...failures(3)));
  await chooseMore('Choose several chats');
  for (const name of ['Failed 1', 'Failed 3']) {
    fireEvent.click(within(rowOf(name)).getByRole('checkbox'));
    await pass();
  }
  await click('Put away');
  expect(shownGroups()).toEqual({ 'Needs you\u00b7 1': ['Failed 2'], Today: ['Failed 1', 'Failed 3'] });
});

describe('Try again', () => {
  const error = { message: 'x' };
  async function openRuns(...more: ConversationListItem['source'][]) {
    const server = serverWith(run('Run 1', 3), run('Run 2', 2), ...more.map(source => failure('Another', 1, { source })));
    for (const id of ['Run 1', 'Run 2']) server.ask(id, `${id}~ended`, { kind: 'decision', actions: ['retry', 'put-away'], options: { error } });
    return openPage(server);
  }
  const tryAgain = async () => {
    await menuOf('Run 2');
    await choose('Try again');
  };
  const states = (server: Awaited<ReturnType<typeof openRuns>>['server']) => ['Run 1', 'Run 2'].map(id => server.row(id).status);

  it('is for all runs of the row, and Undo brings back that they could not finish, and why', async () => {
    const { server } = await openRuns();
    await tryAgain();
    expect(states(server)).toEqual(['running', 'running']);
    expect(screen.getByText('2 chats begin again')).toBeInTheDocument();
    await undo();
    expect(states(server)).toEqual(['error', 'error']);
    expect(shownGroups()).toEqual({ 'Needs you\u00b7 2': ['Run 2'] });
    expect(rowOf('Run 2')).toHaveTextContent(/App shop does not answer.*2 times/);
  });

  it('says once for all of them why the server said no, and offers no Undo for what never began', async () => {
    const { server, network } = await openRuns();
    for (let times = 0; times < 2; times += 1) network.refuseNext('answerMatter', 409, 'This agent was deleted.');
    await tryAgain();
    expect(states(server)).toEqual(['error', 'error']);
    expect(shownGroups()).toEqual({ 'Needs you\u00b7 2': ['Run 2'] });
    expect(screen.queryByText(/begin again|begins again/)).toBeNull();
    const [problem, ...others] = screen.getAllByRole('alert');
    expect(others).toEqual([]);
    expect(problem).toHaveTextContent(/^2 chatsThat did not work\. Nothing has changed\./);
    await click('What happened', within(problem));
    expect(problem).toHaveTextContent('This agent was deleted.');
    await click('Close', within(problem));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('counts only the chats that began again', async () => {
    const { network } = await openRuns();
    network.refuseNext('answerMatter', 409, 'This agent was deleted.');
    await tryAgain();
    expect(screen.getByText('The chat begins again')).toBeInTheDocument();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });

  it('is not offered for a meeting, which goes on in its own way', async () => {
    await openRuns('meeting');
    await menuOf('Another');
    expect(screen.getByRole('menuitem', { name: 'Put away' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Try again' })).toBeNull();
  });
});
