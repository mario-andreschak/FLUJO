/** @jest-environment ./jest.environment.jsdom.cjs */

import '@testing-library/jest-dom';
import { act, fireEvent, screen } from '@testing-library/react';
import type { ConversationListItem } from '@/shared/types/chatPage';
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

async function openLongList(...more: Array<Parameters<StandInServer['addChat']>[0]>) {
  const server = new StandInServer();
  for (let index = 0; index < 300; index += 1) {
    server.addChat({ id: `Chat ${index}`, title: `Chat ${index}`, updatedAt: hoursAgo(1) - index, source: 'chat' });
  }
  more.forEach(chat => server.addChat({ title: chat.id, ...chat }));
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

const placeOnScreen = (name: string) => {
  const row = document.querySelector<HTMLElement>(`[data-chat="${name}"]`)!;
  return Number.parseFloat(row.style.top) + Number.parseFloat(row.closest('section')!.style.top) - scroller().scrollTop;
};

async function openListWithHelpers() {
  const { server } = await openLongList(...[1, 2, 3].map(number => (
    { id: `Helper ${number}`, parentConversationId: 'Chat 102' })));
  server.changeRow('Chat 102', { helpers: { working: 0, total: 3, waiting: 0 } });
  await pass();
  expect(placeOnScreen('Chat 102')).toBeGreaterThan(0);
  return server;
}

const opener = () => document.querySelector('[data-chat="Chat 102"] [data-part="helpers"]')!;

it('a chat stands still under the pointer when its helpers open and close, and a deleted one leaves its place to the next', async () => {
  await openListWithHelpers();
  const place = placeOnScreen('Chat 102');
  fireEvent.pointerMove(opener());
  for (const isOpen of ['true', 'false']) {
    fireEvent.click(opener());
    await pass();
    expect(opener()).toHaveAttribute('aria-expanded', isOpen);
    expect(placeOnScreen('Chat 102')).toBe(place);
  }
  act(() => document.querySelector<HTMLElement>('[data-chat="Chat 102"] a')!.focus());
  fireEvent.keyDown(document.activeElement!, { key: 'Delete' });
  await pass();
  expect(placeOnScreen('Chat 103')).toBe(place);
});

it('what is looked at stands still when a chat above it gets one more helper', async () => {
  const server = await openListWithHelpers();
  fireEvent.click(opener());
  await pass();
  await scrollTo(110 * ROW);
  const place = placeOnScreen('Chat 110');
  server.addChat({ id: 'Helper 4', title: 'Helper 4', parentConversationId: 'Chat 102' });
  server.changeRow('Chat 102', { helpers: { working: 0, total: 4, waiting: 0 } });
  await pass();
  expect(placeOnScreen('Chat 110')).toBe(place);
  expect(scroller().scrollTop).toBe(111 * ROW);
});

/** Whether all of a chat's row is seen. */
function isSeen(chat: string) {
  const row = document.querySelector<HTMLElement>(`[data-chat="${chat}"]`);
  if (!row) return false;
  const top = Number.parseFloat(row.style.top) + Number.parseFloat(row.closest('section')!.style.top);
  return top >= scroller().scrollTop && top + Number.parseFloat(row.style.height) <= scroller().scrollTop + 10 * ROW;
}
const failed = (index: number, more: Partial<ConversationListItem> = {}) => (
  { id: `Failed ${index}`, title: `Failed ${index}`, status: 'error' as const, source: 'chat' as const, createdAt: hoursAgo(1), finishedAt: hoursAgo(1) - index, ...more });

it('the link to the failures opens "Needs you" and shows the first of them, behind all questions', async () => {
  window.history.replaceState(null, '', '/?list=failed');
  const server = new StandInServer();
  for (let index = 0; index < 30; index += 1) {
    server.addChat({ id: `Asks ${index}`, title: `Asks ${index}`, waitingFor: 'question', waitingSince: hoursAgo(1) - index });
    server.addChat(failed(index));
  }
  await openPage(server);
  await pass(1_000);
  fireEvent.scroll(scroller());
  await pass();
  expect(isSeen('Asks 0')).toBe(false);
  expect(isSeen('Failed 0')).toBe(true);
});

it('the chat that is opened comes into view once, and what changes afterwards moves nothing', async () => {
  const { server } = await openLongList();
  act(() => window.history.pushState(null, '', '/chat?conversation=Chat%20200'));
  await pass(1_000);
  fireEvent.scroll(scroller());
  await pass();
  expect(isSeen('Chat 200')).toBe(true);
  await scrollTo(50 * ROW);
  act(() => server.changeRow('Chat 200', { title: 'Another name' }));
  await pass(1_000);
  expect(scroller().scrollTop).toBe(50 * ROW);
});

it('a failure that is opened stays in view when it goes to its date, unless the person has scrolled on', async () => {
  for (const scrollsOn of [false, true]) {
    const server = new StandInServer();
    for (let index = 0; index < 100; index += 1) server.addChat({ id: `Chat ${index}`, title: `Chat ${index}`, updatedAt: hoursAgo(1) - index, source: 'chat' });
    server.addChat(failed(1, { createdAt: hoursAgo(1) - 60 }));
    const { view, store } = await openPage(server);
    const column = screen.getByRole('region', { name: 'Chats' });
    fireEvent.pointerMove(document.querySelector('[data-chat="Failed 1"]')!);
    fireEvent.click(document.querySelector('[data-chat="Failed 1"] a')!);
    await act(() => store.markChats(['Failed 1'], { seenAt: today }));
    await pass();
    expect(document.querySelector('h3')).toHaveTextContent('Needs you');
    if (scrollsOn) await scrollTo(90 * ROW);
    const { scrollTop } = scroller();
    fireEvent.pointerLeave(column);
    await pass(1_000);
    fireEvent.scroll(scroller());
    await pass();
    expect(document.querySelector('h3')).toHaveTextContent('Today');
    expect(isSeen('Failed 1')).toBe(!scrollsOn);
    if (scrollsOn) expect(Math.abs(scroller().scrollTop - scrollTop)).toBeLessThan(4 * ROW);
    view.unmount();
    window.history.replaceState(null, '', '/');
  }
});
