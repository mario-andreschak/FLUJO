/** @jest-environment ./jest.environment.jsdom.cjs */
import { fireEvent, screen } from '@testing-library/react';
import { chooseMore, closeBrowser, hoursAgo, menuOf, openBrowser, openPage, pass, rowOf, serverWith, shownNames } from './listPage';

jest.mock('next/navigation', () => jest.requireActual('./navigation'));

beforeEach(() => openBrowser());
afterEach(() => closeBrowser());

const chats = () => serverWith(
  { id: 'Trip', createdAt: hoursAgo(1) },
  { id: 'Launch', source: 'meeting', createdAt: hoursAgo(2), helpers: { total: 3, working: 0, waiting: 0 } },
  { id: 'Weekly', source: 'meeting', from: 'Every Monday', createdAt: hoursAgo(3) },
);

it('shows only the meetings, says how many, and says of each where it began when that was not here', async () => {
  await openPage(chats());
  expect(shownNames()).toEqual(['Trip', 'Launch', 'Weekly']);
  await chooseMore('All meetings');
  expect(shownNames()).toEqual(['Launch', 'Weekly']);
  expect(screen.getByText('Meetings · 2 chats')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'New meeting' }).getAttribute('href')).toBe('/?meeting=');
  expect(screen.getByRole('button', { name: '3 take part. Show who takes part in Launch' })).toBeTruthy();
  expect(rowOf('Weekly').textContent).toContain('From “Every Monday”');
  expect(rowOf('Launch').textContent).not.toContain('From');
  fireEvent.click(screen.getByRole('button', { name: 'Show all chats' }));
  await pass();
  expect(shownNames()).toEqual(['Trip', 'Launch', 'Weekly']);
});

it('says so when there are none yet', async () => {
  await openPage(serverWith({ id: 'Trip' }));
  await chooseMore('All meetings');
  expect(screen.getByText('No meetings yet')).toBeTruthy();
  expect(screen.queryByText('No chat fits.')).toBeNull();
});

it('offers a copy of a chat, and none of a meeting', async () => {
  await openPage(chats());
  await menuOf('Trip');
  expect(screen.getByRole('menuitem', { name: 'Duplicate' })).toBeTruthy();
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
  await pass();
  await menuOf('Launch');
  expect(screen.getByRole('menuitem', { name: 'Rename' })).toBeTruthy();
  expect(screen.queryByRole('menuitem', { name: 'Duplicate' })).toBeNull();
});

it('shows them for a link to all meetings, which then is the address of a new chat', async () => {
  window.history.replaceState(null, '', '/?list=meetings');
  await openPage(chats());
  expect(shownNames()).toEqual(['Launch', 'Weekly']);
  expect(window.location.pathname + window.location.search).toBe('/');
});

it('opens the list for such a link where it is put away', async () => {
  closeBrowser();
  openBrowser({ wide: false });
  window.history.replaceState(null, '', '/?list=meetings');
  await openPage(chats());
  expect(screen.getByRole('dialog', { name: 'Left column' })).toBeTruthy();
  expect(shownNames()).toEqual(['Launch', 'Weekly']);
});
