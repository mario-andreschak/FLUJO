import type { FleetCostNote, FleetMachineSize, FleetMachineStorage } from '@/shared/types/fleet';
import type { SizeChoice } from '../cloudSteps';

/** Where a RunPod machine keeps its data: on its own disk only with a GPU, else (or when chosen) on a network volume. */
export function runpodStorage(size: FleetMachineSize | null, chosen: FleetMachineStorage | null): FleetMachineStorage {
  if (!size?.gpu) return 'network-volume';
  return chosen ?? 'machine-disk';
}

const ASLEEP_NOTES: Record<FleetMachineStorage, FleetCostNote['code']> = { 'machine-disk': 'asleep-disk-double', 'network-volume': 'asleep-volume' };

/**
 * RunPod prices each size for the storage that size gets when none is chosen. A size whose storage the person changed
 * keeps its running price and says how its data is billed asleep, without the monthly amount worked out for the other
 * storage.
 */
export function runpodSizesFor(sizes: SizeChoice[], chosen: FleetMachineStorage | null): SizeChoice[] {
  return sizes.map((preset) => {
    const storage = runpodStorage(preset.size, chosen);
    if (!preset.cost || storage === runpodStorage(preset.size, null)) return preset;
    const { perHourUsd, notes = [] } = preset.cost;
    const asleep = notes.map((note) => (note.code.startsWith('asleep-') ? { ...note, code: ASLEEP_NOTES[storage] } : note));
    return { ...preset, cost: { ...(perHourUsd === undefined ? {} : { perHourUsd }), notes: asleep } };
  });
}
