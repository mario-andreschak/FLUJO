import { onePerProcessor, waitingLine } from '@/utils/waitingLine';
import { workspaceCacheKey } from '@/utils/workspace';

/** Most of a status request is waiting for the other side, so there are more places than processors. */
const line = waitingLine('app tasks: status requests', {
  places: () => 4 * onePerProcessor(),
  placesPerGroup: () => 4,
});

/** Asks an app how its task is doing. Any number of tasks may run; only the questions take turns, so no app is flooded. */
export function askTaskStatus<T>(serverName: string, ask: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  return line.run(ask, { group: workspaceCacheKey(serverName), signal });
}
