/** @jest-environment jsdom */

import { fireEvent, screen } from '@testing-library/react';
import { installScrollStubs, type ScrollStubHandle } from '../../../helpers/scrollStub';
import { StandInServer } from '../../chat/standInServer';
import { closeBrowser, hoursAgo, openBrowser, openPage, pass, searchFor, shownNames, today } from './listPage';

jest.mock('next/navigation', () => jest.requireActual('./navigation'));

const ROW = 32;
let stubs: ScrollStubHandle;

beforeEach(() => {
  openBrowser();
  stubs = installScrollStubs({ clientHeight: 10 * ROW });
  jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function rect(this: HTMLElement) {
    const scroller = this.parentElement?.closest('.scroller');
    return { ...new DOMRect(0, scroller ? -scroller.scrollTop : 0, 200, 10 * ROW).toJSON() } as DOMRect;
  });
});
afterEach(() => {
  jest.restoreAllMocks();
  stubs.restore();
  closeBrowser();
});

const scroller = () => document.querySelector('.scroller')!;

async function scrollTo(top: number) {
  scroller().scrollTop = top;
  fireEvent.scroll(scroller());
  await pass();
}

/** The chat at the upper edge of what is seen. */
function firstSeen() {
  const place = (row: Element) => Number.parseFloat((row as HTMLElement).style.top)
    + Number.parseFloat((row.closest('section') as HTMLElement).style.top);
  return [...document.querySelectorAll('[data-chat]')].find(row => place(row) >= scroller().scrollTop)?.getAttribute('data-chat');
}

async function openLongList() {
  const server = new StandInServer();
  for (let index = 0; index < 300; index += 1) {
    server.addChat({ id: `Chat ${index}`, title: `Chat ${index}`, updatedAt: hoursAgo(1) - index, source: 'chat' });
  }
  const page = await openPage(server);
  await pass(1_000);
  await scrollTo(100 * ROW);
  expect(firstSeen()).toBe('Chat 99');
  return page;
}

it('a search from far down begins with its first chat, and afterwards the list stands where it stood', async () => {
  const { server } = await openLongList();
  await searchFor('chat 2');
  expect(scroller().scrollTop).toBe(0);
  expect(shownNames()[0]).toBe('Chat 2');
  await scrollTo(5 * ROW);
  await searchFor('chat 1');
  expect(scroller().scrollTop).toBe(0);
  server.addChat({ id: 'Brand new', title: 'Brand new', updatedAt: today });
  fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Escape' });
  await pass();
  expect(scroller().scrollTop).toBe(101 * ROW);
  fireEvent.scroll(scroller());
  expect(firstSeen()).toBe('Chat 99');
});

it('what is looked at stands still when chats come above it, and at the beginning new ones are seen', async () => {
  const { server } = await openLongList();
  server.addChat({ id: 'Brand new', title: 'Brand new', updatedAt: today });
  await pass();
  expect(firstSeen()).toBe('Chat 99');
  await scrollTo(0);
  server.addChat({ id: 'Newer still', title: 'Newer still', updatedAt: today + 1 });
  await pass();
  expect(scroller().scrollTop).toBe(0);
  expect(firstSeen()).toBe('Newer still');
});
