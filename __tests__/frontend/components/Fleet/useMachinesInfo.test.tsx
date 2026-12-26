/**
 * The Fleet page asks how cloud machines being built are getting on (#1894): once for all its parts, again only when
 * FLUJO says that something changed, and never a second time while the first answer is still on its way.
 */
import React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useMachinesInfo } from '@/frontend/components/Fleet/useMachinesInfo';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { installChangeStream } from '../../../helpers/changeStream';

jest.mock('@/frontend/services/reach');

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

const passTime = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });

it('reads once for every part of the page, and again only after a change and while the tab is shown', async () => {
  const stream = installChangeStream();
  const { result } = renderHook(() => [useMachinesInfo(), useMachinesInfo(), useMachinesInfo(false)], { wrapper });
  await waitFor(() => expect(result.current.map((machines) => machines.loading)).toEqual([false, false, false]));
  expect(reads).toBe(1);
  await stream.quiet(10 * 60_000, passTime);
  expect(reads).toBe(1);

  stream.changed('fleet');
  await passTime(1_000);
  expect(reads).toBe(2);

  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
  stream.changed('fleet');
  await passTime(20_000);
  expect(reads).toBe(2);
  Reflect.deleteProperty(document, 'visibilityState');
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  await passTime(1_000);
  expect(reads).toBe(3);
});

it('never reads a second time while the first answer is on its way, and reads once more after it', async () => {
  const stream = installChangeStream();
  holdReads = true;
  renderHook(() => useMachinesInfo(), { wrapper });
  await passTime(0);
  stream.changed('fleet');
  await passTime(20_000);
  expect(reads).toBe(1);
  holdReads = false;
  await act(async () => { held.splice(0).forEach((resolve) => resolve()); });
  await passTime(1_000);
  expect(reads).toBe(2);
});

it('reads once more when the page asks while an answer is on its way, so what was just saved shows', async () => {
  installChangeStream();
  holdReads = true;
  const { result } = renderHook(() => useMachinesInfo(), { wrapper });
  await passTime(0);
  act(() => { result.current.reload(); result.current.reload(); });
  await passTime(0);
  expect(reads).toBe(1);
  holdReads = false;
  await act(async () => { held.splice(0).forEach((resolve) => resolve()); });
  await passTime(0);
  expect(reads).toBe(2);
});

it('reads once more when something changed while the answer the page itself asked for was on its way', async () => {
  const stream = installChangeStream();
  const { result } = renderHook(() => useMachinesInfo(), { wrapper });
  await passTime(1_000);
  holdReads = true;
  act(() => { result.current.reload(); });
  stream.changed('fleet');
  await passTime(1_000);
  expect(reads).toBe(2);
  holdReads = false;
  await act(async () => { held.splice(0).forEach((resolve) => resolve()); });
  await passTime(1_000);
  expect(reads).toBe(3);
});
