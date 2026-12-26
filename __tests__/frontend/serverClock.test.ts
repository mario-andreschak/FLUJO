import { serverNow, serverSaysItIs } from '@/frontend/services/serverClock';

const PING_EVERY = 15_000;

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it('goes by the word that came fastest, and turns back only when two say so', () => {
  const minute = 60_000;
  const aheadOfDevice = () => serverNow() - Date.now();
  serverSaysItIs(Date.now() + 5 * minute);
  expect(aheadOfDevice()).toBe(5 * minute);

  const asleep = 10 * PING_EVERY;
  const sentWhileAsleep = Array.from({ length: 10 }, (_, at) => Date.now() + 5 * minute + at * PING_EVERY);
  jest.advanceTimersByTime(asleep);
  for (const word of sentWhileAsleep) {
    serverSaysItIs(word);
    expect(aheadOfDevice()).toBe(5 * minute);
  }

  for (const expected of [5 * minute, -minute]) {
    jest.advanceTimersByTime(PING_EVERY);
    serverSaysItIs(Date.now() - minute);
    expect(aheadOfDevice()).toBe(expected);
  }
});
