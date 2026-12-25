import { FLEET_MACHINES_ACTIONS, type FleetMachinesAction, type FleetMachinesActionRequest, type FleetMachinesActionResult } from '@/shared/types/fleet';
import { FleetError, problemFrom } from './errors';
import { isMachineId } from './identity';
import { unlink } from './links';
import { startMachineAction } from './machines';
import { forgetFleetDescriptions } from './overview';

async function disconnect(machineId: string): Promise<void> {
  await unlink(machineId);
  forgetFleetDescriptions(machineId);
}

const isAction = (value: unknown): value is FleetMachinesAction => (FLEET_MACHINES_ACTIONS as readonly unknown[]).includes(value);

/** Tells several machines the same. One that cannot does not stop the others, and each goes on at its own pace after the answer. */
export async function actOnMachines(request: Partial<FleetMachinesActionRequest> | null): Promise<FleetMachinesActionResult> {
  const { machineIds, action } = request ?? {};
  if (!Array.isArray(machineIds) || machineIds.length === 0 || !machineIds.every(isMachineId)) {
    throw FleetError.of('INVALID_REQUEST', 'Name at least one machine by its id.');
  }
  if (!isAction(action)) throw FleetError.of('INVALID_REQUEST', `Pick one of: ${FLEET_MACHINES_ACTIONS.join(', ')}.`);
  const results = await Promise.all([...new Set(machineIds)].map(async (machineId) => {
    try {
      await (action === 'disconnect' ? disconnect(machineId) : startMachineAction(machineId, { action }));
      return { machineId };
    } catch (error) {
      return { machineId, problem: problemFrom(error) };
    }
  }));
  return { results };
}
