import { installState } from './store';

/**
 * When a machine's description went out of date (#1894). A copy changes what a machine has, so the description read
 * before it may no longer be kept: the Fleet page would show the old count again once the copy is done. Reads are
 * numbered as they start; a read that started before the machine changed is never kept.
 */
interface Freshness {
  tick: number;
  changedAt: Map<string, number>;
  thisChangedAt: number;
}

const shared = () => installState<Freshness>('describe-freshness', () => ({ tick: 0, changedAt: new Map(), thisChangedAt: 0 }));

/** The number of a read starting now; later reads get higher numbers. */
export function startDescribeRead(): number {
  return ++shared().tick;
}

/** Marks what a machine has as changed: `machineId` for a linked machine, nothing for this one. */
export function noteDescriptionChanged(machineId?: string): void {
  const state = shared();
  const tick = ++state.tick;
  if (machineId) state.changedAt.set(machineId, tick);
  else state.thisChangedAt = tick;
}

/** Whether a read that started at `readTick` still shows what the machine has now. */
export function isDescriptionCurrent(readTick: number, machineId?: string): boolean {
  const state = shared();
  return readTick > (machineId ? state.changedAt.get(machineId) ?? 0 : state.thisChangedAt);
}
