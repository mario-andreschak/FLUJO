/** @jest-environment ./jest.environment.jsdom.cjs */

import { startTransition, useState } from 'react';
import { act, renderHook } from '@testing-library/react';
import { usePagesAhead } from '@/frontend/hooks/usePagesAhead';
import { onRouterTransitionStart } from '@/instrumentation-client';

const mockRouter = { prefetch: jest.fn() };
jest.mock('next/navigation', () => ({ useRouter: () => mockRouter }));

let tell: (entries: object[]) => void;
class StandInObserver {
  constructor(private readonly callback: (list: { getEntries(): object[] }) => void) {}
  observe() { tell = entries => act(() => this.callback({ getEntries: () => entries })); }
  disconnect() { tell = () => undefined; }
}

const file = (took: number, name = '/_next/static/chunks/1.js') => ({ name, requestStart: 1_000, responseEnd: 1_000 + took });
const wait = (milliseconds: number) => act(() => { jest.advanceTimersByTime(milliseconds); });
const asked = () => mockRouter.prefetch.mock.calls.map(([path]) => path);
const open = (...paths: string[]) => renderHook(() => {
  usePagesAhead(paths);
  return useState(0)[1];
});
const connection = (value?: object) => Object.defineProperty(navigator, 'connection', { configurable: true, value });

beforeEach(() => {
  jest.useFakeTimers();
  mockRouter.prefetch.mockClear();
  window.history.replaceState(null, '', '/');
  Object.assign(globalThis, { PerformanceObserver: StandInObserver });
});
afterEach(() => {
  connection();
  jest.useRealTimers();
});

it('fetches one page after the other, each when the line is quiet, and never the open one', () => {
  open('/', '/a', '/b');
  tell([file(100), file(400)]);
  wait(700);
  tell([file(300)]);
  wait(799);
  expect(asked()).toEqual([]);
  wait(1);
  expect(asked()).toEqual(['/a']);
  wait(60_000);
  expect(asked()).toEqual(['/a']);
  tell([file(400, '/a?_rsc=1')]);
  wait(500);
  tell([file(400)]);
  wait(799);
  expect(asked()).toEqual(['/a']);
  wait(1);
  expect(asked()).toEqual(['/a', '/b']);
  tell([file(400)]);
  wait(60_000);
  expect(asked()).toEqual(['/a', '/b']);
});

it('does not wait for answers that are not files of a page', () => {
  open('/c');
  tell([file(100)]);
  wait(150);
  tell([file(30_000, '/v1/chat/stream')]);
  wait(50);
  expect(asked()).toEqual(['/c']);
});

it('waits while the person is on the way to a page', async () => {
  const { result } = open('/d');
  tell([file(100)]);
  let arrive: () => void = () => undefined;
  await act(async () => startTransition(async () => {
    onRouterTransitionStart('/e');
    await new Promise<void>(resolve => { arrive = resolve; });
    startTransition(() => result.current(1));
  }));
  wait(60_000);
  expect(asked()).toEqual([]);
  await act(async () => arrive());
  tell([file(100)]);
  wait(200);
  expect(asked()).toEqual(['/d']);
});

it('fetches nothing for a person who saves data', () => {
  connection({ saveData: true });
  tell = () => undefined;
  open('/f');
  tell([file(100)]);
  wait(60_000);
  expect(asked()).toEqual([]);
});
