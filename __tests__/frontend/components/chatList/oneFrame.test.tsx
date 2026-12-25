/** @jest-environment ./jest.environment.jsdom.cjs */

import React, { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { act, fireEvent, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { columnScript } from '@/frontend/components/ui/columnWidth';
import { collectBugReportContext } from '@/frontend/utils/bugReportContext';
import { subscribeNewChatRequests } from '@/frontend/utils/quickActions';
import { StandInServer } from '../../chat/standInServer';
import { closeBrowser, linkOf, openBrowser, openPage, pass, searchFor, serverWith, shownNames, threeChats } from './listPage';

jest.mock('next/navigation', () => jest.requireActual('./navigation'));

const go = async (address: string) => {
  act(() => window.history.pushState(null, '', address));
  await pass();
};
const column = () => screen.getByRole('link', { name: 'FLUJO: start' }).parentElement!.parentElement!;
const linkTo = (name: string) => screen.getByRole('link', { name });

beforeEach(() => openBrowser());
afterEach(() => closeBrowser());

describe('one frame for all pages', () => {
  it('stays, with its list, its search and its one connection, when the page changes', async () => {
    const { server, network } = await openPage(threeChats());
    await searchFor('sec');
    const before = column();
    const row = linkOf('Second');
    const scroller = () => linkOf('Second').closest('.scroller')!;
    scroller().scrollTop = 120;
    fireEvent.scroll(scroller());
    for (const address of ['/settings', '/flows?tab=2', '/', '/chat/new?conversation=Second', '/models']) await go(address);
    expect(column()).toBe(before);
    expect(linkOf('Second')).toBe(row);
    await go('/world');
    await go('/models');
    expect(screen.getByRole('searchbox')).toHaveValue('sec');
    expect(scroller().scrollTop).toBe(120);
    expect(network.count('list')).toBeLessThanOrEqual(2);
    expect(server.streams).toBe(1);
  });

  it('does nothing in the column when only the page changes and the place stays the same', async () => {
    let drawn = 0;
    function Page() {
      const pathname = usePathname();
      useEffect(() => { drawn += 1; }, [pathname]);
      return <p>{pathname}</p>;
    }
    await openPage(threeChats(), { page: <Page /> });
    const changes: MutationRecord[] = [];
    const watcher = new MutationObserver(records => changes.push(...records));
    watcher.observe(column(), { subtree: true, childList: true, attributes: true, characterData: true });
    await go('/personas/one');
    changes.length = 0;
    const drawnBefore = drawn;
    await go('/personas/two');
    expect(drawn).toBe(drawnBefore + 1);
    expect(changes.map(({ type }) => type)).toEqual([]);
    watcher.disconnect();
  });

  it('leads to every page that has no way from another one yet, also while the chats are not in the column', async () => {
    await openPage(threeChats());
    const found = new Set<string>();
    const look = () => screen.getAllByRole('link').forEach(link => found.add(link.getAttribute('href')!));
    for (const address of ['/flows', '/automation/triggers']) {
      await go(address);
      look();
    }
    for (const address of ['/models', '/chat']) {
      await go(address);
      fireEvent.click(screen.getByRole('button', { name: 'More for the chat list' }));
      const pages = within(screen.getByRole('menu')).getAllByRole('menuitem').filter(item => item.matches('a'));
      expect(pages.map(link => link.getAttribute('href'))).toEqual(['/meetings', '/chain-chat']);
      fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
      await pass(1_000);
    }
    expect([...found]).toEqual(expect.arrayContaining([
      '/', '/flows', '/personas', '/roles', '/harness', '/packages', '/automation/triggers',
      '/mcp', '/models', '/fleet', '/statistics', '/settings', '/docs',
    ]));
  });

  it('says where one is, also at an address whose page has another name', async () => {
    await openPage(new StandInServer());
    const open = async (address: string) => {
      await go(address);
      return screen.getAllByRole('link').filter(link => link.hasAttribute('aria-current')).map(link => link.textContent);
    };
    expect(await open('/personas/anna')).toEqual(['Agents', 'With memory']);
    expect(document.title).toBe('With memory · FLUJO');
    expect(await open('/roles')).toEqual(['Agents', 'Roles']);
    expect(await open('/packages')).toEqual(['Agents', 'Packages']);
    expect(await open('/executions')).toEqual(['Automations']);
    expect(await open('/waves')).toEqual(['Automations']);
    expect(await open('/mcp?tab=installed')).toEqual(['Apps']);
    expect(await open('/statistics')).toEqual(['Usage']);
    expect(await open('/docs')).toEqual(['Help']);
    expect(await open('/')).toEqual([]);
  });
});

describe('the title of the window', () => {
  it('says how many chats need you and what is open', async () => {
    const server = serverWith({ id: 'a', title: 'Garden' }, { id: 'b', title: 'Taxes', waitingFor: 'question' });
    await openPage(server);
    expect(document.title).toBe('(1) New chat · FLUJO');
    await go('/automation/triggers');
    expect(document.title).toBe('(1) Automations · FLUJO');
    await go('/chat/new?conversation=a');
    expect(document.title).toBe('(1) Garden · FLUJO');
    await go('/chat/new?conversation=older-than-the-list');
    expect(document.title).toBe('(1) FLUJO');
    await go('/');
    expect(document.title).toBe('(1) FLUJO');
    await act(async () => { server.changeRow('b', { waitingFor: undefined }); });
    await pass();
    expect(document.title).toBe('FLUJO');
  });
});

it('a problem reported on Help names the page before it', async () => {
  await openPage(threeChats());
  await go('/mcp');
  await go('/docs');
  expect((await collectBugReportContext()).pageUrl).toBe('/mcp');
});

it('goes away over the page when the page changes, also with Back', async () => {
  closeBrowser();
  openBrowser({ wide: false });
  await openPage(threeChats());
  await go('/models');
  fireEvent.click(screen.getByRole('button', { name: 'Open the menu' }));
  await pass();
  expect(screen.getByRole('dialog', { name: 'Left column' })).toBeInTheDocument();
  await go('/chat/new');
  await pass(1_000);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

describe('beside today’s page of the chats', () => {
  it('has no list, because that page has one', async () => {
    await openPage(threeChats());
    expect(shownNames()).toEqual(['First', 'Second', 'Third']);
    await go('/chat');
    expect(shownNames()).toEqual([]);
    expect(screen.queryByRole('button', { name: 'Search chats' })).not.toBeInTheDocument();
    expect(linkTo('New chat')).toHaveAttribute('href', '/chat');
    await go('/mcp');
    expect(shownNames()).toEqual(['First', 'Second', 'Third']);
  });

  it('leads there from every other page, to a chat and to a new one', async () => {
    await openPage(threeChats());
    await go('/models');
    expect(linkOf('Second')).toHaveAttribute('href', '/chat?conversation=Second');
    fireEvent.click(linkOf('Second'));
    expect(window.location.pathname + window.location.search).toBe('/chat?conversation=Second');
    await go('/models');
    fireEvent.click(linkTo('New chat'));
    expect(window.location.pathname).toBe('/chat');
    expect(new URLSearchParams(window.location.search).get('conversation')).toBeNull();
  });

  it('leads to the next page for a chat of another machine, because today’s cannot show it', async () => {
    const studio = { id: `m_${'a'.repeat(26)}`, name: 'Studio' };
    const server = threeChats();
    server.askElsewhere(studio, 'Trip', 'day');
    await openPage(server);
    await go('/models');
    const address = `/chat/new?conversation=${encodeURIComponent(`${studio.id}~Trip`)}`;
    expect(linkOf('Trip')).toHaveAttribute('href', address);
    fireEvent.click(linkOf('Trip'));
    expect(window.location.pathname + window.location.search).toBe(address);
  });

  it('tells that page about a new chat while it is open', async () => {
    await openPage(threeChats());
    await go('/chat');
    const asked = jest.fn();
    const stop = subscribeNewChatRequests(asked);
    fireEvent.click(linkTo('New chat'));
    expect(asked).toHaveBeenCalledTimes(1);
    stop();
  });
});

describe('the World', () => {
  it('has the folded column, and remembers its own fold apart from the other pages', async () => {
    await openPage(threeChats());
    await go('/world');
    expect(shownNames()).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Make the column wide' }));
    expect(shownNames()).toEqual(['First', 'Second', 'Third']);
    await go('/models');
    fireEvent.click(screen.getByRole('button', { name: 'Make the column narrow' }));
    await go('/world');
    expect(shownNames()).toEqual(['First', 'Second', 'Third']);
  });
});

describe('before the first paint', () => {
  const widthAtStart = () => {
    window.eval(columnScript);
    return document.documentElement.style.getPropertyValue('--column-width');
  };
  const widthOfFrame = () =>
    (screen.getByRole('separator', { hidden: true }).closest('[style*="--page-left"]') as HTMLElement)
      .style.getPropertyValue('--page-left');

  it('the page that is loading keeps the room that the column takes afterwards', async () => {
    expect(widthAtStart()).toBe('clamp(208px, 264px, 100vw - 736px)');
    const { view } = await openPage(threeChats());
    expect(widthOfFrame()).toBe(widthAtStart());
    fireEvent.keyDown(screen.getByRole('separator'), { key: 'ArrowRight' });
    expect(widthAtStart()).toBe('clamp(208px, 280px, 100vw - 736px)');
    expect(widthOfFrame()).toBe(widthAtStart());
    fireEvent.click(screen.getByRole('button', { name: 'Make the column narrow' }));
    expect(widthAtStart()).toBe('57px');
    expect((view.container.querySelector('[style*="--page-left"]') as HTMLElement).style.getPropertyValue('--page-left'))
      .toBe('57px');
    act(() => window.history.replaceState(null, '', '/world'));
    expect(widthAtStart()).toBe('57px');
  });

  it('a broken memory of this device leads to the usual width', () => {
    window.localStorage.setItem('flujo-ui:frame:width', '{');
    expect(widthAtStart()).toBe('clamp(208px, 264px, 100vw - 736px)');
  });
});

it('is one landmark with a name for each part', async () => {
  await openPage(threeChats());
  const names = screen.getAllByRole('navigation').map(nav => nav.getAttribute('aria-label'));
  expect(new Set(names).size).toBe(names.length);
  expect(within(column()).getByRole('link', { name: 'FLUJO: start' })).toHaveAttribute('href', '/');
});
