/** The page Machines rendered against recorded answers of every fleet route, for the tests that click through it. */
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import MachinesPage from '@/frontend/components/Fleet';
import { FLEET_EVENT_NAME } from '@/frontend/components/Fleet/useFleetOverview';
import { createChatStore } from '@/frontend/chat/store';
import { ChatStoreProvider } from '@/frontend/chat/store/react';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import type { Translator } from '@/frontend/i18n/core';
import { translate } from '@/frontend/i18n/messages';
import { LOCALE_STORAGE_KEY, type SupportedLocale } from '@/frontend/i18n/locales';
import { OWNER_ACTION_HEADERS } from '@/frontend/utils/ownerAction';
import type { ConversationListItem } from '@/shared/types/chatPage';
import type { FleetEvent } from '@/shared/types/fleet';
import { encodeNdjsonLine } from '@/shared/utils/ndjson';
import { FIXTURE_INVITE_LINK, fleetFixture, type FleetFixture } from './fleetFixture';
import { createFleetMock, type FleetMock, type FleetMockAnswer, type FleetMockOptions } from './fleetRoutes';

jest.mock('next/navigation', () => jest.requireActual('../../frontend/navigationOfTheWindow').navigationOfTheWindow());
/** Nothing has a size in jsdom, and the small map never ends with that. */
jest.mock('@xyflow/react', () => ({ ...jest.requireActual('@xyflow/react'), MiniMap: () => null }));

export const t: Translator = (key, values) => translate('en', key, values);

type Listener = (message: { data: string }) => void;

export class FakeEventSource {
  static instances: FakeEventSource[] = [];
  onopen: (() => void) | null = null;
  onmessage: Listener | null = null;
  onerror: (() => void) | null = null;
  private listeners = new Map<string, Listener[]>();
  closed = false;

  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
    void Promise.resolve().then(() => this.onopen?.());
  }

  addEventListener(name: string, listener: Listener) {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener]);
  }

  close() { this.closed = true; }

  emit(name: string, data: unknown) {
    for (const listener of this.listeners.get(name) ?? []) listener({ data: JSON.stringify(data) });
  }

  static push(event: FleetEvent) {
    act(() => {
      for (const source of FakeEventSource.instances.filter((entry) => !entry.closed)) source.emit(FLEET_EVENT_NAME, event);
    });
  }

  static fleetChanged() {
    act(() => {
      for (const source of FakeEventSource.instances.filter((entry) => !entry.closed)) source.emit('changed', { topics: ['fleet'] });
    });
  }
}

class Observer {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const realFetch = global.fetch;
export let fixture: FleetFixture;
export let mock: FleetMock;

const instead = new Map<string, () => FleetMockAnswer | undefined>();
/** What the page sent to such a route, whoever answered it. */
export const sentTo = (route: string) => jest.mocked(global.fetch).mock.calls
  .flatMap(([url, init]) => (`${init?.method ?? 'GET'} ${withoutWorkspace(String(url))}` === route ? [JSON.parse(String(init?.body))] : []));
/** What a route such as `POST /api/a2a/peers` answers instead: these one after the other, then the recorded one again. */
export function answerOnce(route: string, ...answers: FleetMockAnswer[]) { instead.set(route, () => answers.shift()); }
export function answerAlways(route: string, answer: () => FleetMockAnswer) { instead.set(route, answer); }
const held = new Map<string, Promise<void>>();
/** Lets a route wait with its answer until the returned function is called. */
export function hold(route: string): () => void {
  const { promise, resolve } = Promise.withResolvers<void>();
  held.set(route, promise);
  return resolve;
}
const withoutWorkspace = (url: string) => url.replace(/[?&]workspace=[^&]*/, '');

export function installFetch(options: FleetMockOptions = {}) {
  fixture = fleetFixture();
  mock = createFleetMock(fixture, options);
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    const route = `${method} ${withoutWorkspace(String(input))}`;
    if (held.has(route)) await held.get(route);
    const answer = instead.get(route)?.()
      ?? mock.answer(method, String(input), body, headers['X-Flujo-Owner-Action'] === OWNER_ACTION_HEADERS['X-Flujo-Owner-Action'])
      ?? { status: 404, body: { error: 'Not found' } };
    const text = JSON.stringify(answer.body);
    if (answer.lines) return { ok: true, status: answer.status, body: answer.lines } as Response;
    return { ok: answer.status >= 200 && answer.status < 300, status: answer.status, text: async () => text, json: async () => answer.body } as Response;
  }) as typeof fetch;
}

const listeners = new Set<() => void>();
/** The chats change while the page is open. */
export let chatsBecome: (chats: readonly ConversationListItem[], areChatsKnown?: boolean) => void;

/** The list of chats beside the page, which reads nothing by itself here. */
function chatsAre(chats: readonly ConversationListItem[], areKnown: boolean) {
  const store = createChatStore();
  const begin = store.getState();
  let state = begin;
  const say = (rows: readonly ConversationListItem[], isKnown: boolean) => {
    state = { ...begin, rows: new Map(rows.map((chat) => [chat.id, chat])), list: { ...begin.list, loaded: isKnown }, mattersLoaded: isKnown };
  };
  say(chats, areKnown);
  chatsBecome = (next, isKnown = true) => act(() => { say(next, isKnown); for (const listener of listeners) listener(); });
  const first = state;
  return {
    ...store, start: () => () => undefined, getState: () => state, getInitialState: () => first,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}

/** Opens the page at an address such as `?machine=<id>`. `prepare` changes the recorded answers before it is read. */
export function showPage({ at = '', prepare, chats = [], areChatsKnown = true, ...options }: FleetMockOptions & {
  at?: string; prepare?: (fixture: FleetFixture) => void; chats?: readonly ConversationListItem[]; areChatsKnown?: boolean;
} = {}) {
  installFetch(options);
  prepare?.(fixture);
  window.history.replaceState(null, '', `/fleet${at}`);
  return render(
    <ThemeProvider theme={createTheme({ palette: { mode: 'dark' } })}>
      <I18nProvider><ChatStoreProvider create={() => chatsAre(chats, areChatsKnown)}><MachinesPage /></ChatStoreProvider></I18nProvider>
    </ThemeProvider>,
  );
}

/** The lines a route answers with: `say` sends one, and `end` was the last. */
export function saysInLines(): { answer: FleetMockAnswer; say: (line: unknown) => Promise<void>; end: () => Promise<void> } {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  return {
    answer: { status: 200, body: null, lines: readable },
    say: (line) => act(() => writer.write(new TextEncoder().encode(encodeNdjsonLine(line)))),
    end: () => act(() => writer.close()),
  };
}

/** The page in another language; answers its words. */
export function speak(locale: SupportedLocale): Translator {
  window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  return (key, values) => translate(locale, key, values);
}

export const WORDS = /^Check words/;

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** For the name of a row, which goes on with what it is and does. */
export const startsWith = (name: string) => new RegExp(`^${escaped(name)}`);

/** The row of a machine, team or agent in the list. On a narrow page the list is away while details are open. */
export const row = (name: string) => screen.findByRole('link', { name: startsWith(name), hidden: true });
export const noRow = (name: string) => screen.queryByRole('link', { name: startsWith(name), hidden: true });
export const details = (name: string) => screen.findByRole('region', { name });

export async function openRow(name: string) {
  fireEvent.click(await row(name));
  return details(name);
}

export async function choose(part: HTMLElement, name: string, item: string) {
  fireEvent.click(within(part).getByRole('button', { name: t('machines.more', { name }) }));
  fireEvent.click(await screen.findByRole('menuitem', { name: item }));
}

/** The time to undo is over. */
export async function closeToast() {
  fireEvent.click(await screen.findByRole('button', { name: t('ui.close') }));
}

export const openedAt = () => window.location.search;
export const settled = () => waitFor(() => expect(document.querySelector('[role="progressbar"]')).toBeNull());
export const writes = (path: string) => mock.calls.filter((call) => call.path === path && call.method !== 'GET');

beforeAll(() => {
  Element.prototype.scrollIntoView = jest.fn();
  Object.assign(window, { EventSource: FakeEventSource, ResizeObserver: Observer, IntersectionObserver: Observer });
  window.matchMedia = ((query: string) => ({
    matches: false, media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false,
  })) as typeof window.matchMedia;
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: jest.fn(async () => undefined), readText: jest.fn(async () => FIXTURE_INVITE_LINK) } });
});

beforeEach(() => {
  window.open = jest.fn(() => null) as typeof window.open;
});

afterEach(() => {
  jest.useRealTimers();
  global.fetch = realFetch;
  FakeEventSource.instances = [];
  instead.clear();
  held.clear();
  window.localStorage.clear();
});
