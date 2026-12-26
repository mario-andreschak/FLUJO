/** A browser allows six connections to one address, so all windows of FLUJO hear on one what changed. */
import { installChangeStream } from '../../helpers/changeStream';

const passTime = (ms: number) => jest.advanceTimersByTimeAsync(ms);

/** One holder at a time; the next in line follows when it lets go. */
class Locks {
  private last = Promise.resolve();
  request(_name: string, { signal }: { signal: AbortSignal }, task: () => Promise<void>): Promise<void> {
    const turn = this.last.then(() => {
      signal.throwIfAborted();
      return task();
    });
    this.last = turn.catch(() => undefined);
    return turn;
  }
}

class Channel {
  static open = new Set<Channel>();
  onmessage: ((event: { data: unknown }) => void) | null = null;
  constructor(readonly name: string) { Channel.open.add(this); }
  postMessage(data: unknown): void {
    for (const other of Channel.open) if (other !== this && other.name === this.name) void Promise.resolve().then(() => { if (Channel.open.has(other)) other.onmessage?.({ data }); });
  }
  close(): void { Channel.open.delete(this); }
}

let stream: ReturnType<typeof installChangeStream>;

/** Another window: its own copy of the page's code. */
function openWindow(read: () => unknown): () => void {
  let close = () => {};
  jest.isolateModules(() => {
    const { keepUpToDate } = require('@/frontend/services/changes') as typeof import('@/frontend/services/changes');
    close = keepUpToDate(() => ['goals'], read, 2_000);
  });
  return close;
}

beforeEach(() => {
  jest.useFakeTimers();
  stream = installChangeStream();
  Channel.open.clear();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: new Locks() });
  Object.defineProperty(globalThis, 'BroadcastChannel', { configurable: true, value: Channel });
});
afterEach(() => {
  jest.useRealTimers();
  Reflect.deleteProperty(navigator, 'locks');
  Reflect.deleteProperty(globalThis, 'BroadcastChannel');
});

it('opens one connection for many windows, and each hears what changed', async () => {
  const reads = Array.from({ length: 8 }, () => jest.fn());
  const closers = reads.map(openWindow);
  await passTime(0);
  expect(stream.open()).toHaveLength(1);
  stream.open()[0].hello();
  await stream.quiet(10 * 60_000, passTime);
  for (const read of reads) expect(read).toHaveBeenCalledTimes(1);
  stream.changed('goals');
  await passTime(100);
  for (const read of reads) expect(read).toHaveBeenCalledTimes(2);
  expect(stream.open()).toHaveLength(1);
  closers.forEach((close) => close());
  await passTime(0);
  expect(stream.open()).toHaveLength(0);
  expect(Channel.open.size).toBe(0);
});

it('lets the next window take over when the one with the connection is closed', async () => {
  const second = jest.fn();
  const third = jest.fn();
  const closeFirst = openWindow(jest.fn());
  const closers = [openWindow(second), openWindow(third)];
  await passTime(0);
  const [first] = stream.open();
  first.hello();
  await passTime(5_000);
  closeFirst();
  await passTime(0);
  expect(stream.open()).toHaveLength(1);
  expect(stream.open()[0]).not.toBe(first);
  stream.open()[0].hello({ goals: 1_000 });
  await passTime(100);
  expect(second).toHaveBeenCalledTimes(2);
  expect(third).toHaveBeenCalledTimes(2);
  closers.forEach((close) => close());
});

it('tells a window that opens later what changed just before', async () => {
  const closeFirst = openWindow(jest.fn());
  await passTime(0);
  stream.open()[0].hello();
  await passTime(10_000);
  stream.changed('goals');
  await passTime(1_000);
  const read = jest.fn();
  const closeLater = openWindow(read);
  await passTime(2_000);
  expect(read).toHaveBeenCalledTimes(2);
  expect(stream.open()).toHaveLength(1);
  closeFirst();
  closeLater();
});

it('mends a connection that breaks for all windows', async () => {
  const read = jest.fn();
  const closers = [openWindow(jest.fn()), openWindow(read)];
  await passTime(0);
  const [first] = stream.open();
  first.hello();
  await stream.quiet(20_000, passTime);
  first.onerror?.();
  await passTime(0);
  expect(stream.open()).toHaveLength(1);
  stream.open()[0].hello({ goals: 500 });
  await passTime(2_000);
  expect(read).toHaveBeenCalledTimes(2);
  await passTime(5_000);
  expect(stream.open()).toHaveLength(1);
  closers.forEach((close) => close());
});
