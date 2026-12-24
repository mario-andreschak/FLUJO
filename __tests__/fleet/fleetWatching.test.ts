/**
 * How linked machines and provider accounts are asked while Fleet pages are open: once for all pages, with longer and
 * longer pauses, and not at all when nobody looks or nobody is there to ask.
 */
const links = jest.fn(async () => [] as unknown[]);
const accounts = jest.fn(async () => [] as unknown[]);
const machine = jest.fn(async (_link: unknown) => ({}) as Record<string, unknown>);
jest.mock('@/backend/services/fleet/links', () => ({ listLinks: () => links() }));
jest.mock('@/backend/services/fleet/accounts', () => ({ accountViewsKeptFresh: () => accounts() }));
jest.mock('@/backend/services/fleet/overview', () => ({ machineView: (link: unknown) => machine(link) }));
jest.mock('@/backend/services/fleet/identity', () => ({ getThisMachine: async () => ({ card: { publicKey: 'key' } }) }));

import { watchMachines } from '@/backend/services/fleet/watching';
import { followWorkspaceChanges, tellChangeEverywhere } from '@/utils/workspaceChanges';

const MINUTE = 60_000;
const told = jest.fn();
const ends: Array<() => void> = [];
const open = () => { const end = watchMachines(); ends.push(end); return end; };
const passTime = (ms: number) => jest.advanceTimersByTimeAsync(ms);
const answer = (state: string) => machine.mockImplementation(async () => (
  { machineId: 'm_studio', state, lastSeenAt: String(Date.now()), routes: [{ ms: Date.now() }], problem: { code: 'PEER_UNREACHABLE', at: String(Date.now()) } }));

beforeEach(() => {
  jest.useFakeTimers();
  delete (globalThis as { __flujoFleetWatching?: unknown }).__flujoFleetWatching;
  for (const mock of [links, accounts, machine, told]) mock.mockClear();
  links.mockResolvedValue([{ machineId: 'm_studio' }]);
  accounts.mockResolvedValue([]);
  answer('online');
  ends.push(followWorkspaceChanges(told));
});
afterEach(() => {
  for (const end of ends.splice(0)) end();
  jest.useRealTimers();
});

it('asks a linked machine once for four open pages, less and less often while its answer stays the same', async () => {
  for (let page = 0; page < 4; page += 1) open();
  await passTime(0);
  expect(machine).toHaveBeenCalledTimes(1);
  expect(told.mock.calls).toEqual([['fleet']]);
  await passTime(30_000 + MINUTE + 2 * MINUTE + 4 * MINUTE + 5 * MINUTE);
  expect(machine).toHaveBeenCalledTimes(6);
  await passTime(50 * MINUTE);
  expect(machine).toHaveBeenCalledTimes(16);
  expect(told).toHaveBeenCalledTimes(1);
});

it('tells the pages when an answer is different, and then asks more often again', async () => {
  open();
  await passTime(30_000 + MINUTE);
  told.mockClear();
  answer('offline');
  await passTime(2 * MINUTE);
  expect(told.mock.calls).toEqual([['fleet']]);
  const asked = machine.mock.calls.length;
  await passTime(30_000);
  expect(machine).toHaveBeenCalledTimes(asked + 1);
});

it.each([['stopped meanwhile', 'offline', 1], ['stayed the same', 'online', 0]])(
  'asks nobody while no page is open, and at once when one is seen again after a machine %s',
  async (_what, state, times) => {
    const [first, second] = [open(), open()];
    first();
    first();
    await passTime(30_000);
    second();
    machine.mockClear();
    told.mockClear();
    answer(state);
    await passTime(2 * 60 * MINUTE);
    expect(machine).not.toHaveBeenCalled();
    open();
    await passTime(0);
    expect(machine).toHaveBeenCalledTimes(1);
    expect(told).toHaveBeenCalledTimes(times);
  },
);

it('keeps its pause when a page only renews its connection', async () => {
  const end = open();
  await passTime(30_000 + MINUTE + 2 * MINUTE + 4 * MINUTE + MINUTE);
  machine.mockClear();
  end();
  await passTime(3_000);
  open();
  await passTime(4 * MINUTE - 4_000);
  expect(machine).not.toHaveBeenCalled();
  await passTime(1_000);
  expect(machine).toHaveBeenCalledTimes(1);
});

it.each([['while a page is open', true], ['before a page is opened', false]])(
  'looks once when there is nobody to ask, and starts asking when a machine or an account is added %s',
  async (_when, stays) => {
    links.mockResolvedValue([]);
    const end = open();
    await passTime(60 * MINUTE);
    expect(links).toHaveBeenCalledTimes(1);
    if (!stays) end();
    links.mockResolvedValue([{ machineId: 'm_new' }]);
    tellChangeEverywhere('fleet');
    if (!stays) open();
    await passTime(0);
    expect(machine).toHaveBeenCalledTimes(1);
  },
);

it('goes on after the machines could not be read', async () => {
  links.mockRejectedValueOnce(new Error('busy'));
  open();
  await passTime(MINUTE);
  expect(machine).toHaveBeenCalledTimes(1);
});
