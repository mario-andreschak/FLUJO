import type { FleetMachineView, FleetMachinesAction } from '@/shared/types/fleet';
import { isOlderVersion } from '../fleetText';

const FIRST_THAT_GOES_ON = '3.51.5';

/** What an update does to the chats at work there. A machine that did not say is only known to stop them when it is too old to go on. */
export function chatsAfterUpdate({ goesOnAfterRestart, flujoVersion }: FleetMachineView): 'goOn' | 'stop' | 'unknown' {
  if (goesOnAfterRestart !== undefined) return goesOnAfterRestart ? 'goOn' : 'stop';
  return isOlderVersion(flujoVersion, FIRST_THAT_GOES_ON) ? 'stop' : 'unknown';
}

/** Whether a machine can be told this now. */
export const MACHINE_CAN: Record<FleetMachinesAction, (machine: FleetMachineView, thisVersion: string | undefined) => boolean> = {
  update: ({ managed, controls, flujoVersion }, thisVersion) => Boolean(managed) && controls.update.available && isOlderVersion(flujoVersion, thisVersion),
  wake: ({ controls, state }) => controls.wake.available && state !== 'online',
  sleep: ({ controls }) => controls.sleep.available,
  disconnect: ({ controls }) => controls.unlink.available,
};
