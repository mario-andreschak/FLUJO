import type { FleetMachineView, FleetMachinesAction } from '@/shared/types/fleet';
import { isOlderVersion } from '../fleetText';

const LAST_THAT_STOPS_ITS_CHATS = '3.51.4';

/** A FLUJO goes on after an update only with chats of which it wrote down what their tools had begun. */
export const chatsGoOnAfterUpdate = ({ flujoVersion }: FleetMachineView): boolean => isOlderVersion(LAST_THAT_STOPS_ITS_CHATS, flujoVersion);

/** Whether a machine can be told this now. */
export const MACHINE_CAN: Record<FleetMachinesAction, (machine: FleetMachineView, thisVersion: string | undefined) => boolean> = {
  update: ({ managed, controls, flujoVersion }, thisVersion) => Boolean(managed) && controls.update.available && isOlderVersion(flujoVersion, thisVersion),
  wake: ({ controls, state }) => controls.wake.available && state !== 'online',
  sleep: ({ controls }) => controls.sleep.available,
  disconnect: ({ controls }) => controls.unlink.available,
};
