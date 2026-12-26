import { subscribeFleetEvents } from './events';

/** Calls `goOn` as soon as this machine answers again. */
export const whenBack = (machineId: string | undefined) => (goOn: () => void): (() => void) =>
  machineId === undefined ? () => undefined : subscribeFleetEvents((event) => {
    if (event.kind === 'machine.reachable' && event.machineId === machineId) goOn();
  });
