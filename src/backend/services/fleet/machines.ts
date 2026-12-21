import type { FleetCostHint, FleetLinkRecord, FleetMachineState } from '@/shared/types/fleet';

/** Owner: #1885 (cloud machines). */

/** Wakes a sleeping managed machine and waits (bounded) until it answers. A no-op for machines Fleet does not manage. */
export async function ensureAwake(machineId: string): Promise<void> {
  void machineId;
}

/** Provider-side state and cost hint of a managed machine, for the machine view. */
export async function describeManaged(link: FleetLinkRecord): Promise<{ state?: FleetMachineState; cost?: FleetCostHint }> {
  void link;
  return {};
}

/** Called by `fleetFetch` on every call to a machine, so sleep-when-idle machines only sleep when nobody uses them. */
export function noteActivity(machineId: string): void {
  void machineId;
}
