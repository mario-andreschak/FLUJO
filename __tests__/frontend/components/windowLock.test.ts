import { holdLock } from '@/frontend/utils/windowLock';
import { StandInChannel, windowsWithoutLocks } from '../../helpers/windowLocks';

let holders: string[];
let closing: Array<() => void> = [];
beforeEach(() => {
  jest.useFakeTimers();
  windowsWithoutLocks();
  holders = [];
});
afterEach(() => {
  for (const close of closing) close();
  closing = [];
  jest.useRealTimers();
});

const pass = (milliseconds: number) => jest.advanceTimersByTimeAsync(milliseconds);

function openWindow(name: string) {
  const close = holdLock('watch', 'exclusive', () => {
    holders.push(name);
    return () => { holders = holders.filter(other => other !== name); };
  });
  closing.push(close);
  return { close, channel: StandInChannel.open.at(-1)! };
}

it('of three windows one holds the lock, and another one takes over when it closes', async () => {
  const first = openWindow('first');
  await pass(1_000);
  const others = { second: openWindow('second'), third: openWindow('third') };
  await pass(60_000);
  expect(holders).toEqual(['first']);
  first.close();
  await pass(1_000);
  expect(holders).toHaveLength(1);
  const [next] = holders as Array<keyof typeof others>;
  others[next === 'second' ? 'third' : 'second'].close();
  await pass(60_000);
  expect(holders).toEqual([next]);
});

it('windows that open at once agree on one', async () => {
  for (const name of ['a', 'b', 'c', 'd']) openWindow(name);
  await pass(10_000);
  expect(holders).toHaveLength(1);
});

it('another window takes over from one that sleeps, and keeps it when that one wakes up', async () => {
  const first = openWindow('first');
  await pass(1_000);
  openWindow('second');
  await pass(1_000);
  first.channel.asleep = true;
  await pass(10_000);
  expect(holders).toEqual(['first', 'second']);
  first.channel.asleep = false;
  document.dispatchEvent(new Event('visibilitychange'));
  await pass(1_000);
  expect(holders).toEqual(['second']);
});

it('a window that is left gives it up, and has it again when it is shown once more', async () => {
  openWindow('only');
  await pass(1_000);
  window.dispatchEvent(new Event('pagehide'));
  expect(holders).toEqual([]);
  await pass(10_000);
  expect(holders).toEqual(['only']);
});
