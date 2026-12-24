/**
 * The Fleet page's picture of the fleet (#1894): a change saved while a read is on its way shows once that read is
 * done, because the page reads once more after it instead of keeping the older answer.
 */
import React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useFleetOverview } from '@/frontend/components/Fleet/useFleetOverview';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import type { FleetProviderAccountView } from '@/shared/types/fleet';
import { fleetFixture } from '../../../fixtures/fleet/fleetFixture';

const realFetch = global.fetch;
const held: Array<() => void> = [];
let reads: string[] = [];
let name = 'Home server';
let holdReads = false;
let accounts: FleetProviderAccountView[] | null = null;
let failReads = false;

function overviewNow() {
  const { overview } = fleetFixture();
  return { ...overview, ...(accounts ? { accounts } : {}), machines: overview.machines.map((machine, index) => (index === 0 ? { ...machine, name } : machine)) };
}

beforeEach(() => {
  reads = [];
  name = 'Home server';
  holdReads = false;
  accounts = null;
  failReads = false;
  held.length = 0;
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    reads.push(String(input));
    const answer = JSON.stringify(overviewNow());
    if (holdReads) await new Promise<void>((resolve) => { held.push(resolve); });
    if (failReads) return { ok: false, status: 503, text: async () => '{}', json: async () => ({}) } as Response;
    return { ok: true, status: 200, text: async () => answer, json: async () => JSON.parse(answer) } as Response;
  }) as typeof fetch;
});

afterEach(() => {
  global.fetch = realFetch;
});

const wrapper = ({ children }: { children: React.ReactNode }) => <I18nProvider>{children}</I18nProvider>;
const firstName = (overview: ReturnType<typeof useFleetOverview>['overview']) => overview?.machines[0]?.name;

it('reads once more after a read that started before a change, so the change shows', async () => {
  const { result } = renderHook(() => useFleetOverview(), { wrapper });
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(firstName(result.current.overview)).toBe('Home server');

  holdReads = true;
  let slow!: Promise<void>;
  act(() => { slow = result.current.refresh(); });
  await waitFor(() => expect(held).toHaveLength(1));

  name = 'Renamed server';
  holdReads = false;
  let afterChange!: Promise<void>;
  act(() => { afterChange = result.current.refresh(); });
  await act(async () => {
    held.splice(0).forEach((resolve) => resolve());
    await slow;
    await afterChange;
  });

  expect(reads).toHaveLength(3);
  expect(firstName(result.current.overview)).toBe('Renamed server');
});

it('asks for one more read however often it is called meanwhile, and keeps a fresh read fresh', async () => {
  const { result } = renderHook(() => useFleetOverview(), { wrapper });
  await waitFor(() => expect(result.current.loading).toBe(false));

  holdReads = true;
  act(() => { void result.current.refresh(); });
  await waitFor(() => expect(held).toHaveLength(1));
  let last!: Promise<void>;
  act(() => {
    void result.current.refresh();
    void result.current.refresh({ fresh: true });
    last = result.current.refresh();
  });
  holdReads = false;
  await act(async () => {
    held.splice(0).forEach((resolve) => resolve());
    await last;
  });

  expect(reads.slice(1)).toEqual(['/api/fleet', '/api/fleet?refresh=1']);
});

it('reads again after a few seconds while a provider account is being read, and stops once the reading is in (#1976)', async () => {
  const runpod: FleetProviderAccountView = { accountId: 'acct_1', provider: 'runpod', label: 'RunPod', status: 'linked', balanceUsd: 0.69, reading: true };
  accounts = [runpod];
  jest.useFakeTimers();
  try {
    const { result } = renderHook(() => useFleetOverview(), { wrapper });
    await act(async () => { await jest.advanceTimersByTimeAsync(0); });
    expect(result.current.overview?.accounts[0]).toMatchObject({ balanceUsd: 0.69, reading: true });
    const before = reads.length;

    accounts = [{ ...runpod, balanceUsd: 10.53, reading: undefined }];
    await act(async () => { await jest.advanceTimersByTimeAsync(5_000); });
    expect(reads.length).toBe(before + 1);
    expect(result.current.overview?.accounts[0]).toMatchObject({ balanceUsd: 10.53 });

    await act(async () => { await jest.advanceTimersByTimeAsync(20_000); });
    expect(reads.length).toBe(before + 1);
  } finally {
    jest.useRealTimers();
  }
});

it('keeps reading every few seconds after one read of the overview fails while an account is being read (#1976)', async () => {
  const runpod: FleetProviderAccountView = { accountId: 'acct_1', provider: 'runpod', label: 'RunPod', status: 'linked', balanceUsd: 0.69, reading: true };
  accounts = [runpod];
  jest.useFakeTimers();
  try {
    const { result } = renderHook(() => useFleetOverview(), { wrapper });
    await act(async () => { await jest.advanceTimersByTimeAsync(0); });
    const before = reads.length;

    failReads = true;
    await act(async () => { await jest.advanceTimersByTimeAsync(5_000); });
    expect(reads.length).toBe(before + 1);
    expect(result.current.problem).not.toBeNull();

    failReads = false;
    accounts = [{ ...runpod, balanceUsd: 10.53, reading: undefined }];
    await act(async () => { await jest.advanceTimersByTimeAsync(5_000); });
    expect(reads.length).toBe(before + 2);
    expect(result.current.overview?.accounts[0]).toMatchObject({ balanceUsd: 10.53 });
  } finally {
    jest.useRealTimers();
  }
});

it('keeps what happened on the page however many calls between machines arrive after it', async () => {
  const receivers: Array<(message: MessageEvent) => void> = [];
  const realEventSource = global.EventSource;
  global.EventSource = class {
    addEventListener(_name: string, receive: (message: MessageEvent) => void) { receivers.push(receive); }
    close() {}
  } as unknown as typeof EventSource;
  try {
    const { result } = renderHook(() => useFleetOverview(), { wrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));
    const pulses = jest.fn();
    result.current.subscribe(pulses);
    const at = (second: number) => new Date(Date.UTC(2030, 0, 1, 0, 0, second)).toISOString();
    const send = (event: object) => receivers.at(-1)!(new MessageEvent('fleet', { data: JSON.stringify(event) }));
    act(() => {
      send({ id: 'named', at: at(0), kind: 'machine.named', text: 'A machine was named.' });
      for (let index = 1; index <= 300; index += 1) send({ id: `call-${index}`, at: at(index), kind: 'rpc', text: 'A call.' });
    });
    expect(pulses).toHaveBeenCalledTimes(301);
    expect(result.current.events.at(-1)?.id).toBe('named');
  } finally {
    global.EventSource = realEventSource;
  }
});
