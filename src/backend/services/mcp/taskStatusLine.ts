import { onePerProcessor, waitingLine } from '@/utils/waitingLine';
import { connectionCacheKey } from './connectionNames';

/**
 * Most of a status request is waiting for the other side, so there are more places than processors.
 * Four at once per app is about the app, not this machine: many small apps answer one request after the
 * other, and an app that lets four hang still gets the next one when nothing moves for a while.
 */
const line = waitingLine('app tasks: status requests', {
  places: () => 4 * onePerProcessor(),
  placesPerGroup: () => 4,
});

/** Asks an app how its task is doing. Any number of tasks may run; only the questions take turns, so no app is flooded. */
export function askTaskStatus<T>(serverName: string, ask: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  return line.run(ask, { group: connectionCacheKey(serverName), signal });
}
