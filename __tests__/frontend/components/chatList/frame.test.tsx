/** @jest-environment ./jest.environment.jsdom.cjs */

import { fireEvent, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { usesNewFrame } from '@/frontend/chat/addresses';
import { clearNavigationGuard, setNavigationGuard } from '@/frontend/utils/navigationGuard';
import { StandInServer } from '../../chat/standInServer';
import { closeBrowser, linkOf, menuOf, choose, openBrowser, openPage, pass, shownNames } from './listPage';

jest.mock('next/navigation', () => jest.requireActual('./navigation'));

function server() {
  const stand = new StandInServer();
  stand.addChat({ id: 'One', title: 'One' });
  stand.addChat({ id: 'Two', title: 'Two', waitingFor: 'question' });
  return stand;
}

describe('the frame', () => {
  it('stands only around the pages one place names', () => {
    expect(['/chat/new', '/chat', '/', '/settings', '/chat/new/more'].map(usesNewFrame))
      .toEqual([true, false, false, false, false]);
  });
});

describe('the column beside the page', () => {
  beforeEach(() => openBrowser());
  afterEach(() => closeBrowser());

  it('has the places of FLUJO, and says which one is open', async () => {
    await openPage(server());
    const places = [...screen.getAllByRole('navigation')].map(nav =>
      within(nav).getAllByRole('link').map(link => link.textContent));
    expect(places).toEqual([
      ['Agents', 'Automations', 'Apps', 'AI models', 'Machines'],
      ['Usage', 'Settings', 'Help'],
    ]);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Open the menu/ })).not.toBeInTheDocument();
  });

  it('gets wider with the arrow keys and by its edge, stays readable, and is as wide again after a reload', async () => {
    const first = await openPage(server());
    const edge = () => screen.getByRole('separator');
    expect(edge()).toHaveAttribute('aria-valuenow', '264');
    fireEvent.keyDown(edge(), { key: 'ArrowRight' });
    expect(edge()).toHaveAttribute('aria-valuenow', '280');
    fireEvent.keyDown(edge(), { key: 'Home' });
    fireEvent.keyDown(edge(), { key: 'ArrowLeft' });
    expect(edge()).toHaveAttribute('aria-valuenow', '208');
    fireEvent.keyDown(edge(), { key: 'End' });
    expect(edge()).toHaveAttribute('aria-valuenow', '512');
    first.view.unmount();
    await openPage(server());
    expect(edge()).toHaveAttribute('aria-valuenow', '512');
    fireEvent.doubleClick(edge());
    expect(edge()).toHaveAttribute('aria-valuenow', '264');
  });

  it('gets narrow, with a name for every sign, and the search makes it wide again', async () => {
    const first = await openPage(server());
    fireEvent.click(screen.getByRole('button', { name: 'Make the column narrow' }));
    first.view.unmount();
    await openPage(server());
    expect(shownNames()).toEqual([]);
    expect(screen.getAllByRole('link').map(link => link.getAttribute('aria-label'))).toEqual([
      'New chat', 'Agents', 'Automations', 'Apps', 'AI models', 'Machines', 'Usage', 'Settings', 'Help',
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Search chats' }));
    await pass();
    expect(screen.getByRole('searchbox')).toHaveFocus();
  });

  it('asks a page with unsaved work before it leaves it', async () => {
    await openPage(server());
    const guard = jest.fn();
    setNavigationGuard(guard);
    fireEvent.click(linkOf('One'));
    fireEvent.click(screen.getByRole('link', { name: 'Settings' }));
    expect(guard).toHaveBeenCalledTimes(2);
    expect(window.location.href).toMatch(/\/chat\/new$/);
    clearNavigationGuard(guard);
  });
});

describe('the column on a phone', () => {
  beforeEach(() => openBrowser({ wide: false, touch: true }));
  afterEach(() => closeBrowser());

  const menu = () => screen.getByRole('button', { name: 'Open the menu, 1 chat needs you' });

  it('is behind the menu button, which says how many chats need you, and goes when a chat is chosen', async () => {
    await openPage(server());
    expect(shownNames()).toEqual([]);
    fireEvent.click(menu());
    expect(within(screen.getByRole('dialog')).getByRole('link', { name: 'Settings' })).toBeInTheDocument();
    expect(shownNames()).toEqual(['Two', 'One']);
    fireEvent.click(linkOf('One'));
    await pass(1_000);
    expect(window.location.search).toBe('?conversation=One');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('Escape in the search ends the search, not the column', async () => {
    await openPage(server());
    fireEvent.click(menu());
    fireEvent.click(screen.getByRole('button', { name: 'Search chats' }));
    await pass();
    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Escape' });
    await pass(1_000);
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('the search and Undo are still there when it closes and opens again', async () => {
    const { server: stand } = await openPage(server());
    fireEvent.click(menu());
    await menuOf('One');
    await choose('Delete');
    fireEvent.click(screen.getByRole('button', { name: 'Search chats' }));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'tw' } });
    fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: 'Close' })[0]);
    await pass(1_000);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await pass();
    expect(stand.row('One').deletedAt).toBeUndefined();
    fireEvent.click(menu());
    expect(screen.getByRole('searchbox')).toHaveValue('tw');
    expect(shownNames()).toEqual(['Two']);
  });
});
