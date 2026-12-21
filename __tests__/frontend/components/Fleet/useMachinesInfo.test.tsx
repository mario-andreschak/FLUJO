/**
 * The Fleet page asks how cloud machines being built are getting on (#1894): only while the tab is shown, and never
 * a second time while the first answer is still on its way.
 */
import React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useMachinesInfo } from '@/frontend/components/Fleet/useMachinesInfo';
import { I18nProvider } from '@/frontend/contexts/I18nContext';

const realFetch = global.fetch;
let reads = 0;
let holdReads = false;
const held: Array<() => void> = [];

beforeEach(() => {
  reads = 0;
  holdReads = false;
  held.length = 0;
  jest.useFakeTimers();
  global.fetch = jest.fn(async () => {
    reads += 1;
    if (holdReads) await new Promise<void>((resolve) => { held.push(resolve); });
    const text = JSON.stringify({ creations: [], sizes: {} });
    return { ok: true, status: 200, text: async () => text, json: async () => JSON.parse(text) } as Response;
  }) as typeof fetch;
});

afterEach(() => {
  global.fetch = realFetch;
  jest.useRealTimers();
  Reflect.deleteProperty(document, 'visibilityState');
});

const wrapper = ({ children }: { children: React.ReactNode }) => <I18nProvider>{children}</I18nProvider>;

it('reads again only while the tab is shown, and never twice at once', async () => {
  const { result } = renderHook(() => useMachinesInfo(true, 4_000), { wrapper });
  await waitFor(() => expect(result.current.loading).toBe(false));
  const first = reads;

  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
  await act(async () => { jest.advanceTimersByTime(20_000); });
  expect(reads).toBe(first);

  Reflect.deleteProperty(document, 'visibilityState');
  holdReads = true;
  await act(async () => { jest.advanceTimersByTime(20_000); });
  expect(reads).toBe(first + 1);
  await act(async () => { held.splice(0).forEach((resolve) => resolve()); });
  await act(async () => { jest.advanceTimersByTime(4_100); });
  expect(reads).toBe(first + 2);
});
