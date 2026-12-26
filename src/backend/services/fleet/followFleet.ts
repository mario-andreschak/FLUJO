import type { ExecutionStreamSession } from '@/backend/execution/flow/engine/executionStream';
import type { FleetWord } from '@/shared/types/chatPage';
import { watchMachineMatters } from './askForMatters';
import { fleetEventsAfter, startFleetEvents, subscribeFleetEvents } from './events';
import { watchMachines } from './watching';

/**
 * Tells the windows on a stream what happens on the linked machines, and first what came after the events they have.
 * Meanwhile FLUJO also asks the machines how they are and what waits for the person there.
 */
export async function followFleet(after: readonly string[], session: ExecutionStreamSession): Promise<void> {
  await startFleetEvents();
  const say = (data: FleetWord['data']) => session.sendNamed('fleet' satisfies FleetWord['type'], data);
  for (const event of fleetEventsAfter(after)) say(event);
  session.onCleanup(subscribeFleetEvents(say));
  session.onCleanup(watchMachines());
  session.onCleanup(watchMachineMatters());
}
