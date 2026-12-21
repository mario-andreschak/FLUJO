/**
 * The Fleet page's picture of the fleet (#1894): a change saved while a read is on its way shows once that read is
 * done, because the page reads once more after it instead of keeping the older answer.
 */
import React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useFleetOverview } from '@/frontend/components/Fleet/useFleetOverview';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { fleetFixture } from '../../../fixtures/fleet/fleetFixture';

const realFetch = global.fetch;
const held: Array<() => void> = [];
let reads: string[] = [];
let name = 'Home server';
let holdReads = false;

function overviewNow() {
  const { overview } = fleetFixture();
  return { ...overview, machines: overview.machines.map((machine, index) => (index === 0 ? { ...machine, name } : machine)) };
}

beforeEach(() => {
  reads = [];
  name = 'Home server';
  holdReads = false;
  held.length = 0;
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    reads.push(String(input));
    const answer = JSON.stringify(overviewNow());
    if (holdReads) await new Promise<void>((resolve) => { held.push(resolve); });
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
