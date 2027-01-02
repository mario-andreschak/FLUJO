/** @jest-environment ./jest.environment.jsdom.cjs */

import { act, fireEvent, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { StandInServer } from '../../chat/standInServer';
import { closeBrowser, linkOf, menuOf, choose, openBrowser, openPage, pass, shownNames } from './listPage';

jest.mock('next/navigation', () => jest.requireActual('./navigation'));

function server() {
  const stand = new StandInServer();
  stand.addChat({ id: 'One', title: 'One', messages: [{ id: 'm-1', role: 'user', content: 'Hello', timestamp: 1 }] as never });
  stand.addChat({ id: 'Two', title: 'Two', waitingFor: 'question' });
  return stand;
}

describe('the column beside the page', () => {
  beforeEach(() => openBrowser());
  afterEach(() => closeBrowser());

  it('has the places of FLUJO, and says which one is open', async () => {
    await openPage(server());
    const places = [...screen.getAllByRole('navigation')].map(nav =>
      within(nav).getAllByRole('link').map(link => link.textContent || link.getAttribute('aria-label')));
    expect(places).toEqual([
      ['Agents', 'Automations', 'Apps', 'Dashboard', 'AI models', 'Machines'],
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
    expect(edge()).toHaveAttribute('aria-valuenow', String(window.innerWidth - 736));
    first.view.unmount();
    await openPage(server());
    expect(edge()).toHaveAttribute('aria-valuenow', String(window.innerWidth - 736));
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
      'FLUJO: start', 'New chat', 'Agents', 'Automations', 'Apps', 'Dashboard', 'AI models', 'Machines', 'Usage', 'Settings', 'Help',
    ]);
    expect(screen.getByRole('button', { name: 'Needs you, 1' })).toHaveTextContent('1');
    expect(screen.getByRole('button', { name: 'Make the column wide' })).not.toHaveAccessibleName(/needs you/i);
    fireEvent.click(screen.getByRole('button', { name: 'Search chats' }));
    await pass();
    expect(screen.getByRole('searchbox')).toHaveFocus();
  });
});

describe('the column on a phone', () => {
  beforeEach(() => openBrowser({ wide: false, touch: true }));
  afterEach(() => closeBrowser());

  const menu = () => screen.getByRole('button', { name: 'Open the menu, 1 thing needs you' });

  it('is behind the menu button, which says how many chats need you, and goes when a chat is chosen', async () => {
    await openPage(server());
    expect(shownNames()).toEqual([]);
    expect(menu()).toHaveTextContent('1');
    fireEvent.click(menu());
    expect(within(screen.getByRole('dialog')).getByRole('link', { name: 'Settings' })).toBeInTheDocument();
    expect(shownNames()).toEqual(['Two', 'One']);
    fireEvent.click(linkOf('One'));
    await pass(1_000);
    expect(window.location.search).toBe('?conversation=One');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('stays open when the open chat is deleted and brought back, and goes with the next page', async () => {
    window.history.replaceState(null, '', '/chat?conversation=One');
    await openPage(server());
    fireEvent.click(menu());
    await menuOf('One');
    await choose('Delete');
    await pass(1_000);
    expect(window.location.pathname).toBe('/');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(shownNames()).toEqual(['Two']);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await pass(1_000);
    expect(window.location.search).toBe('?conversation=One');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(shownNames()).toEqual(['Two', 'One']);
    act(() => window.history.pushState(null, '', '/settings'));
    await pass(1_000);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('makes room for a copy, which opens', async () => {
    window.history.replaceState(null, '', '/');
    await openPage(server());
    fireEvent.click(menu());
    await menuOf('One');
    await choose('Duplicate');
    await pass(1_000);
    expect(window.location.pathname).toBe('/chat');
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
