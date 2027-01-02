import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { ThemeProvider } from '@mui/material/styles';
import { FrameWithChats } from '@/frontend/chat/ChatFrame';
import { createChatStore, type ChatStore } from '@/frontend/chat/store';
import { ChatStoreProvider } from '@/frontend/chat/store/react';
import { createAppTheme } from '@/frontend/utils/muiTheme';
import { settle } from '../../chat/chatWindow';
import { letTheBrowserMeasure } from '../../../helpers/browserParts';
import { StandInDevice, StandInNetwork, StandInServer } from '../../chat/standInServer';
import { stubMatchMedia } from '../../../helpers/scrollStub';

const HOUR = 60 * 60 * 1000;
export const today = new Date(2026, 11, 23, 12).getTime();
export const hoursAgo = (hours: number) => today - hours * HOUR;

/** Longer than a person stops between two letters of a search. */
export const aMoment = 200;

export function serverWith(...chats: Array<Parameters<StandInServer['addChat']>[0]>) {
  const server = new StandInServer();
  for (const chat of chats) {
    server.addChat({ title: chat.id, source: 'chat', updatedAt: chat.createdAt ?? hoursAgo(1), ...chat });
  }
  return server;
}

export const threeChats = () => serverWith(
  { id: 'First', createdAt: hoursAgo(1) },
  { id: 'Second', createdAt: hoursAgo(2) },
  { id: 'Third', createdAt: hoursAgo(3) },
);

let restoreMedia: () => void;

/** For `beforeEach`: a quiet clock and a window that is wide enough for the column. */
export function openBrowser({ wide = true, touch = false } = {}) {
  jest.useFakeTimers({ now: today });
  window.localStorage.clear();
  window.history.replaceState(null, '', '/');
  letTheBrowserMeasure();
  global.fetch = jest.fn(async () => ({ ok: false, status: 404, json: async () => ({}) }) as Response);
  restoreMedia = stubMatchMedia(query =>
    (query.includes('min-width: 1000px') && wide) || (query.includes('coarse') && touch));
}

export function closeBrowser() {
  restoreMedia();
  jest.useRealTimers();
}

export const pass = (milliseconds?: number) => act(() => settle(milliseconds));

/** The whole left column with its page, against the stand-in server. */
export async function openPage(server: StandInServer, { device = new StandInDevice(), page = <p>The page</p>, prepare }: {
  device?: StandInDevice;
  page?: React.ReactNode;
  prepare?: (network: StandInNetwork) => void;
} = {}) {
  const network = new StandInNetwork(server);
  prepare?.(network);
  let store: ChatStore | undefined;
  const create = () => store ??= createChatStore(network.api(), device.storage());
  const view = render(
    <ThemeProvider theme={createAppTheme('light')}>
      <ChatStoreProvider create={create}>
        <FrameWithChats>{page}</FrameWithChats>
      </ChatStoreProvider>
    </ThemeProvider>,
  );
  const shownFirst = shownNames();
  await pass();
  return { server, network, device, view, store: store!, shownFirst };
}

/** What stands in the list, from top to bottom: every heading with the names of its chats. One that folds is called by its name alone. */
export function shownGroups(): Record<string, string[]> {
  return Object.fromEntries([...document.querySelectorAll('section section:not([aria-labelledby="chat-list-also"])')].map(section => [
    (section.querySelector('h3 button > :first-child') ?? section.querySelector('h3')!).textContent,
    [...section.querySelectorAll('[data-part="title"]')].map(title => title.textContent),
  ]));
}

/** The heading of a group with its number, which opens and closes it. */
export const headingOf = (name: string) => screen.getAllByRole('heading', { level: 3 })
  .flatMap(heading => within(heading).queryAllByRole('button')).find(button => button.firstElementChild?.textContent === name)!;

export async function press(element: HTMLElement) {
  fireEvent.click(element);
  await pass();
}

export function shownNames(): string[] {
  return Object.values(shownGroups()).flat();
}

export const rowOf = (name: string) => screen.getByText(name, { selector: '[data-part="title"]' }).closest('li')!;
export const linkOf = (name: string) => within(rowOf(name)).getAllByRole('link')[0];

export async function choose(menuItem: string | RegExp) {
  fireEvent.click(screen.getByRole('menuitem', { name: menuItem }));
  await pass();
}

export async function chooseMore(menuItem: string) {
  fireEvent.click(screen.getByRole('button', { name: 'More for the chat list' }));
  await choose(menuItem);
}

export async function searchFor(text: string) {
  if (!screen.queryByRole('searchbox')) fireEvent.click(screen.getByRole('button', { name: 'Search chats' }));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: text } });
  await pass(aMoment);
}

export async function menuOf(name: string) {
  fireEvent.contextMenu(rowOf(name));
  await pass();
}
