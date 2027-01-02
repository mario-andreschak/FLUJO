/** @jest-environment ./jest.environment.jsdom.cjs */
import { fireEvent, screen } from '@testing-library/react';
import { chooseMore, closeBrowser, hoursAgo, menuOf, openBrowser, openPage, pass, rowOf, serverWith, shownNames } from './listPage';

jest.mock('next/navigation', () => jest.requireActual('./navigation'));

beforeEach(() => openBrowser());
afterEach(() => closeBrowser());

const chats = () => serverWith(
  { id: 'Trip', createdAt: hoursAgo(1) },
  { id: 'Launch', source: 'meeting', createdAt: hoursAgo(2), helpers: { total: 4, working: 0, waiting: 0, takePart: 3 } },
  { id: 'Weekly', source: 'meeting', from: 'Every Monday', createdAt: hoursAgo(3) },
);

it('shows only the meetings, says how many, and says of each where it began when that was not here', async () => {
  await openPage(chats());
  expect(shownNames()).toEqual(['Trip', 'Launch', 'Weekly']);
  await chooseMore('All meetings');
  expect(shownNames()).toEqual(['Launch', 'Weekly']);
  expect(screen.getByText('Meetings · 2 of 3 chats')).toBeTruthy();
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

describe('connected chats', () => {
  const connected = () => serverWith({ id: 'Trip' }, { id: 'Shop', helpers: { total: 2, working: 0, waiting: 0 } });

  it('are the chats with helpers: the person chooses one, and none is opened for them', async () => {
    await openPage(connected());
    await chooseMore('Connected chats');
    expect(shownNames()).toEqual(['Shop']);
    expect(window.location.pathname + window.location.search).toBe('/');
    fireEvent.click(screen.getByRole('button', { name: 'Show all chats' }));
    await pass();
    expect(shownNames()).toHaveLength(2);
  });

  it('are what the old address of their page leads to', async () => {
    window.history.replaceState(null, '', '/?list=connected');
    await openPage(connected());
    expect(shownNames()).toEqual(['Shop']);
  });

  it('are explained while there are none', async () => {
    await openPage(serverWith({ id: 'Trip' }));
    await chooseMore('Connected chats');
    expect(screen.getByText(/^No chats are connected yet/)).toBeTruthy();
    expect(screen.queryByText('No chat fits.')).toBeNull();
  });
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

it('shows working chats for the link from Start', async () => {
  window.history.replaceState(null, '', '/?list=working');
  await openPage(serverWith(
    { id: 'Done' },
    { id: 'At work', status: 'running' },
  ));
  expect(shownNames()).toEqual(['At work']);
});

it('shows automation answers for the link from Start', async () => {
  window.history.replaceState(null, '', '/?list=answers');
  await openPage(serverWith(
    { id: 'Done' },
    { id: 'Mail', source: 'schedule', plannedExecutionId: 'mail', automation: { tell: 'always', newest: 'Mail', answer: 'Sent' } },
  ));
  expect(shownNames()).toEqual(['Mail']);
});

it('opens the list for such a link where it is put away', async () => {
  closeBrowser();
  openBrowser({ wide: false });
  window.history.replaceState(null, '', '/?list=meetings');
  await openPage(chats());
  expect(screen.getByRole('dialog', { name: 'Left column' })).toBeTruthy();
  expect(shownNames()).toEqual(['Launch', 'Weekly']);
});
