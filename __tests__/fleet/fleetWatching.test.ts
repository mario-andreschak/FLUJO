/**
 * How linked machines and provider accounts are asked while Fleet pages are open: once for all pages, with longer and
 * longer pauses, and not at all when nobody looks or nobody is there to ask.
 */
const links = jest.fn(async () => [] as unknown[]);
const accounts = jest.fn(async () => [] as unknown[]);
const machine = jest.fn(async (_link: unknown) => ({}) as Record<string, unknown>);
const told = jest.fn();
let listener: ((event: { kind: string }) => void) | undefined;
jest.mock('@/backend/services/fleet/links', () => ({ listLinks: () => links() }));
jest.mock('@/backend/services/fleet/accounts', () => ({ accountViewsKeptFresh: () => accounts() }));
jest.mock('@/backend/services/fleet/overview', () => ({ machineView: (link: unknown) => machine(link) }));
jest.mock('@/backend/services/fleet/identity', () => ({ getThisMachine: async () => ({ card: { publicKey: 'key' } }) }));
jest.mock('@/backend/services/fleet/events', () => ({
  subscribeFleetEvents: (next: typeof listener) => { listener = next; return () => { listener = undefined; }; },
}));
jest.mock('@/utils/workspaceChanges', () => ({ tellChangeEverywhere: (topic: string) => told(topic) }));

import { watchMachines } from '@/backend/services/fleet/watching';

const MINUTE = 60_000;
const ends: Array<() => void> = [];
const open = () => { const end = watchMachines(); ends.push(end); return end; };
const passTime = (ms: number) => jest.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  jest.useFakeTimers();
  for (const mock of [links, accounts, machine, told]) mock.mockClear();
  links.mockResolvedValue([{ machineId: 'm_studio' }]);
  accounts.mockResolvedValue([]);
  machine.mockImplementation(async () => ({ machineId: 'm_studio', state: 'online', lastSeenAt: String(Date.now()), routes: [{ checkedAt: Date.now() }] }));
});
afterEach(() => {
  for (const end of ends.splice(0)) end();
  jest.useRealTimers();
});

it('asks a linked machine once for four open pages, less and less often while its answer stays the same', async () => {
  for (let page = 0; page < 4; page += 1) open();
  await passTime(30_000);
  expect(machine).toHaveBeenCalledTimes(1);
  await passTime(MINUTE + 2 * MINUTE + 4 * MINUTE + 5 * MINUTE);
  expect(machine).toHaveBeenCalledTimes(5);
  await passTime(50 * MINUTE);
  expect(machine).toHaveBeenCalledTimes(15);
  expect(told).not.toHaveBeenCalled();
});

it('tells the pages when an answer is different, and then asks more often again', async () => {
  open();
  await passTime(30_000 + MINUTE);
  machine.mockResolvedValue({ machineId: 'm_studio', state: 'offline' });
  await passTime(2 * MINUTE);
  expect(told.mock.calls).toEqual([['fleet']]);
  const asked = machine.mock.calls.length;
  await passTime(30_000);
  expect(machine).toHaveBeenCalledTimes(asked + 1);
});

it('asks nobody once the last page is closed', async () => {
  const [first, second] = [open(), open()];
  first();
  first();
  await passTime(30_000);
  expect(machine).toHaveBeenCalledTimes(1);
  second();
  await passTime(60 * MINUTE);
  expect(links).toHaveBeenCalledTimes(1);
});

it('looks once when there is nobody to ask, and starts asking when a machine is linked', async () => {
  links.mockResolvedValue([]);
  open();
  await passTime(60 * MINUTE);
  expect(links).toHaveBeenCalledTimes(1);
  links.mockResolvedValue([{ machineId: 'm_new' }]);
  listener!({ kind: 'machine.linked' });
  await passTime(30_000);
  expect(machine).toHaveBeenCalledTimes(1);
});

it('goes on after the machines could not be read', async () => {
  links.mockRejectedValueOnce(new Error('busy'));
  open();
  await passTime(30_000 + MINUTE);
  expect(machine).toHaveBeenCalledTimes(1);
});
