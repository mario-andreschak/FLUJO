/**
 * The Fleet runtime gives Fleet's keys stronger protection by itself (#1936, #1937): at start and then every
 * 30 seconds it asks sealing to move keys with basic protection to a key store that appeared, until FLUJO stops.
 */

jest.mock('@/backend/services/fleet/sealing', () => ({ protectFleetKey: jest.fn(async () => 'basic') }));
jest.mock('@/backend/services/fleet/invites', () => ({ registerJoinInvite: jest.fn(async () => 'none') }));
jest.mock('@/backend/services/fleet/reach', () => ({ startReach: jest.fn(async () => undefined), stopReach: jest.fn(async () => undefined) }));
jest.mock('@/backend/services/fleet/introductions', () => ({ startIntroductions: jest.fn(), stopIntroductions: jest.fn() }));
jest.mock('@/backend/services/fleet/linkStore', () => ({ readActiveLink: jest.fn(async () => null), readAllLinks: jest.fn(async () => []) }));
jest.mock('@/backend/services/fleet/events', () => {
  const actual = jest.requireActual('@/backend/services/fleet/events');
  return { ...actual, stopFleetEvents: jest.fn(async () => undefined) };
});

import { stopFleetEvents } from '@/backend/services/fleet/events';
import { protectFleetKey } from '@/backend/services/fleet/sealing';
import { startFleetRuntime, stopFleetRuntime } from '@/backend/services/fleet/runtime';

const protect = protectFleetKey as jest.MockedFunction<typeof protectFleetKey>;

beforeEach(() => {
  jest.useFakeTimers();
  protect.mockClear();
  jest.mocked(stopFleetEvents).mockReset().mockResolvedValue(undefined);
});

afterEach(async () => {
  await stopFleetRuntime();
  jest.useRealTimers();
});

it('moves Fleet\'s keys at start and checks again every 30 seconds until FLUJO stops', async () => {
  await startFleetRuntime();
  expect(protect).toHaveBeenCalledTimes(1);

  jest.advanceTimersByTime(29_999);
  expect(protect).toHaveBeenCalledTimes(1);
  jest.advanceTimersByTime(1);
  expect(protect).toHaveBeenCalledTimes(2);
  jest.advanceTimersByTime(60_000);
  expect(protect).toHaveBeenCalledTimes(4);

  await stopFleetRuntime();
  jest.advanceTimersByTime(120_000);
  expect(protect).toHaveBeenCalledTimes(4);
});

it('waits for the final activity save when Fleet stops', async () => {
  await startFleetRuntime();
  let finish!: () => void;
  const saved = new Promise<void>(resolve => { finish = resolve; });
  jest.mocked(stopFleetEvents).mockReturnValueOnce(saved);

  let stopped = false;
  const stopping = stopFleetRuntime().then(() => { stopped = true; });
  await Promise.resolve();
  expect(stopped).toBe(false);
  finish();
  await stopping;
  expect(stopped).toBe(true);
});

it('keeps checking when a move attempt fails', async () => {
  protect.mockRejectedValueOnce(new Error('the key store went away mid-move'));
  await startFleetRuntime();
  expect(protect).toHaveBeenCalledTimes(1);
  await Promise.resolve();
  jest.advanceTimersByTime(30_000);
  expect(protect).toHaveBeenCalledTimes(2);
});
