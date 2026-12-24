import { lookRegularly, type Found } from '@/backend/services/fleet/regularLook';
import { noteFleetWrite } from '@/backend/services/fleet/store';

const MINUTE = 60_000;
let timer: ReturnType<typeof setInterval>;

const lookThatFinds = (found: Found) => {
  const look = jest.fn(async () => found);
  timer = lookRegularly(MINUTE, look);
  return look;
};

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  clearInterval(timer);
  jest.useRealTimers();
});

it('looks every time while there is something to look after', async () => {
  const look = lookThatFinds('something');
  await jest.advanceTimersByTimeAsync(10 * MINUTE);
  expect(look).toHaveBeenCalledTimes(10);
});

it('looks once when there is nothing, and again after a Fleet file changed', async () => {
  const look = lookThatFinds('nothing');
  await jest.advanceTimersByTimeAsync(24 * 60 * MINUTE);
  expect(look).toHaveBeenCalledTimes(1);
  noteFleetWrite();
  await jest.advanceTimersByTimeAsync(10 * MINUTE);
  expect(look).toHaveBeenCalledTimes(2);
});

it('looks again when a file changed while it was looking', async () => {
  const look = jest.fn(async (): Promise<Found> => {
    if (look.mock.calls.length === 1) noteFleetWrite();
    return 'nothing';
  });
  timer = lookRegularly(MINUTE, look);
  await jest.advanceTimersByTimeAsync(10 * MINUTE);
  expect(look).toHaveBeenCalledTimes(2);
});

it('waits longer and longer for what only the computer can change, an hour at most', async () => {
  const look = lookThatFinds('some-day');
  await jest.advanceTimersByTimeAsync(31 * MINUTE);
  expect(look).toHaveBeenCalledTimes(5);
  await jest.advanceTimersByTimeAsync(24 * 60 * MINUTE);
  expect(look.mock.calls.length).toBeGreaterThanOrEqual(5 + 23);
  expect(look.mock.calls.length).toBeLessThanOrEqual(5 + 25);
});

it('tries again the next time after a look failed', async () => {
  const look = jest.fn(async (): Promise<Found> => { throw new Error('busy'); });
  timer = lookRegularly(MINUTE, look);
  await jest.advanceTimersByTimeAsync(5 * MINUTE);
  expect(look).toHaveBeenCalledTimes(5);
});
