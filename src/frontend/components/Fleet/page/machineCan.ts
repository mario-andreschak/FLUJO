import type { FleetMachineView, FleetMachinesAction } from '@/shared/types/fleet';
import { isOlderVersion } from '../fleetText';

/** Whether a machine can be told this now. */
export const MACHINE_CAN: Record<FleetMachinesAction, (machine: FleetMachineView, thisVersion: string | undefined) => boolean> = {
  update: ({ managed, controls, flujoVersion }, thisVersion) => Boolean(managed) && controls.update.available && isOlderVersion(flujoVersion, thisVersion),
  wake: ({ controls, state }) => controls.wake.available && state !== 'online',
  sleep: ({ controls }) => controls.sleep.available,
  disconnect: ({ controls }) => controls.unlink.available,
};
