/**
 * The Fleet runtime gives Fleet's keys stronger protection by itself (#1936, #1937): at start and then again, with
 * longer and longer pauses, it asks sealing to move keys with basic protection to a key store that appeared.
 */

jest.mock('@/backend/services/fleet/sealing', () => ({ protectFleetKey: jest.fn(async () => 'basic') }));
jest.mock('@/backend/services/fleet/invites', () => ({ registerJoinInvite: jest.fn(async () => 'none') }));
jest.mock('@/backend/services/fleet/reach', () => ({ startReach: jest.fn(async () => undefined), stopReach: jest.fn(async () => undefined) }));
jest.mock('@/backend/services/fleet/introductions', () => ({ startIntroductions: jest.fn(), stopIntroductions: jest.fn() }));
jest.mock('@/backend/services/fleet/linkStore', () => ({ readActiveLink: jest.fn(async () => null), readAllLinks: jest.fn(async () => []) }));

import { protectFleetKey } from '@/backend/services/fleet/sealing';
import { startFleetRuntime, stopFleetRuntime } from '@/backend/services/fleet/runtime';

const protect = protectFleetKey as jest.MockedFunction<typeof protectFleetKey>;

beforeEach(() => {
  jest.useFakeTimers();
  protect.mockClear();
});

afterEach(() => {
  stopFleetRuntime();
  jest.useRealTimers();
});

it('moves Fleet\'s keys at start and checks again with longer and longer pauses until FLUJO stops', async () => {
  await startFleetRuntime();
  expect(protect).toHaveBeenCalledTimes(1);

  await jest.advanceTimersByTimeAsync(29_999);
  expect(protect).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(1);
  expect(protect).toHaveBeenCalledTimes(2);
  await jest.advanceTimersByTimeAsync(60_000);
  expect(protect).toHaveBeenCalledTimes(3);
  await jest.advanceTimersByTimeAsync(120_000);
  expect(protect).toHaveBeenCalledTimes(4);

  stopFleetRuntime();
  await jest.advanceTimersByTimeAsync(60 * 60_000);
  expect(protect).toHaveBeenCalledTimes(4);
});

it('does not check again once the keys are protected', async () => {
  protect.mockResolvedValue('system-key');
  await startFleetRuntime();
  await jest.advanceTimersByTimeAsync(60 * 60_000);
  expect(protect).toHaveBeenCalledTimes(2);
  protect.mockResolvedValue('basic');
});

it('keeps checking when a move attempt fails', async () => {
  protect.mockRejectedValueOnce(new Error('the key store went away mid-move'));
  await startFleetRuntime();
  expect(protect).toHaveBeenCalledTimes(1);
  await Promise.resolve();
  await jest.advanceTimersByTimeAsync(30_000);
  expect(protect).toHaveBeenCalledTimes(2);
});
