/** The Fleet page rendered against recorded answers of every fleet route, for the tests that click through it. */
import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import FleetPage from '@/frontend/components/Fleet';
import { FLEET_EVENT_NAME } from '@/frontend/components/Fleet/useFleetOverview';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { translate, type Translator } from '@/frontend/i18n/core';
import { LOCALE_STORAGE_KEY } from '@/frontend/i18n/locales';
import { OWNER_ACTION_HEADERS } from '@/frontend/utils/ownerAction';
import type { FleetEvent } from '@/shared/types/fleet';
import { FIXTURE_INVITE_LINK, fleetFixture, type FleetFixture } from './fleetFixture';
import { createFleetMock, type FleetMock, type FleetMockOptions } from './fleetRoutes';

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

export function installFetch(options: FleetMockOptions = {}) {
  fixture = fleetFixture();
  mock = createFleetMock(fixture, options);
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    const answer = mock.answer(method, String(input), body, headers['X-Flujo-Owner-Action'] === OWNER_ACTION_HEADERS['X-Flujo-Owner-Action'])
      ?? { status: 404, body: { error: 'Not found' } };
    const text = JSON.stringify(answer.body);
    return { ok: answer.status >= 200 && answer.status < 300, status: answer.status, text: async () => text, json: async () => answer.body } as Response;
  }) as typeof fetch;
}

export function showPage(options: FleetMockOptions = {}) {
  installFetch(options);
  return render(
    <ThemeProvider theme={createTheme({ palette: { mode: 'dark' } })}>
      <I18nProvider><FleetPage /></I18nProvider>
    </ThemeProvider>,
  );
}

export const WORDS = /^Check words/;
export const tree = () => screen.getByRole('navigation', { name: t('fleet.tree.label') });
export const writes = (path: string) => mock.calls.filter((call) => call.path === path && call.method !== 'GET');

beforeAll(() => {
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
  global.fetch = realFetch;
  FakeEventSource.instances = [];
  window.localStorage.removeItem(LOCALE_STORAGE_KEY);
});
