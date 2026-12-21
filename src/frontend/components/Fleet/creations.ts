import {
  FLEET_CREATION_STEPS, type FleetControlState, type FleetCreationStep, type FleetEvent, type FleetMachineControl, type FleetMachineCreationView,
  type FleetMachineView, type FleetOverview,
} from '@/shared/types/fleet';

/** Map and list ids of machines being built start with this, so they never clash with a fleet machine id. */
export const BUILDING_PREFIX = 'creation:';

/** How long a creation that failed stays on the map, so the person sees what happened. */
export const FAILED_VISIBLE_MS = 30 * 60_000;

/** A cloud machine still being made, shown on the map and in the list before it has a fleet id. */
export type BuildingMachine = FleetMachineView & {
  creation: { creationId: string; step: FleetCreationStep; state: FleetMachineCreationView['state'] };
};

export function isBuilding(machine: FleetMachineView): machine is BuildingMachine {
  return 'creation' in machine && machine.machineId.startsWith(BUILDING_PREFIX);
}

const stepIndex = (step: FleetCreationStep | undefined) => (step ? FLEET_CREATION_STEPS.indexOf(step) : -1);

/**
 * The creations worth showing, each at the furthest step either `GET /api/fleet/machines` or the live `machine.step`
 * events have reached. Finished ones and those already on the map as real machines drop out; failed ones stay a
 * while so the person sees the problem.
 */
export function liveCreations(
  creations: readonly FleetMachineCreationView[], events: readonly FleetEvent[], machineIds: ReadonlySet<string>, now = Date.now(),
): FleetMachineCreationView[] {
  return creations.flatMap((creation) => {
    let current = creation;
    for (const event of events) {
      if (event.kind !== 'machine.step' || event.creationId !== creation.creationId) continue;
      const further = stepIndex(event.step) > stepIndex(current.step);
      current = {
        ...current,
        ...(further && event.step ? { step: event.step } : {}),
        ...(event.problem ? { state: 'failed' as const, problem: event.problem } : {}),
        ...(event.machineId ? { machineId: event.machineId } : {}),
      };
      if (!event.problem && event.step === 'done') current = { ...current, state: 'done' };
    }
    if (current.state === 'done' || current.state === 'cleaned-up') return [];
    if (current.machineId && machineIds.has(current.machineId)) return [];
    if (current.state === 'failed' && now - Date.parse(current.updatedAt) > FAILED_VISIBLE_MS) return [];
    return [current];
  });
}

const CONTROLS: FleetMachineControl[] = ['open', 'wake', 'sleep', 'restart', 'update', 'resize', 'set-power', 'copy', 'rename', 'unlink', 'delete'];

/** A creation as a machine on the map: its provider's kind, "creating" (or "failed"), no controls yet. */
export function buildingMachine(creation: FleetMachineCreationView, why: string): BuildingMachine {
  const unavailable: FleetControlState = { available: false, why };
  const failed = creation.state === 'failed' || creation.state === 'cleaning-up';
  return {
    machineId: `${BUILDING_PREFIX}${creation.creationId}`,
    name: creation.name,
    kind: creation.provider,
    isThis: false,
    state: failed ? 'failed' : 'creating',
    route: 'none',
    scopesGranted: [],
    scopesHeld: [],
    swarms: [],
    controls: Object.fromEntries(CONTROLS.map((name) => [name, unavailable])) as Record<FleetMachineControl, FleetControlState>,
    fingerprint: '',
    ...(creation.problem ? { problem: creation.problem } : {}),
    creation: { creationId: creation.creationId, step: creation.step, state: creation.state },
  };
}

/**
 * Whether the page should keep asking how creations are getting on: one is still running, or a live step names a
 * creation the last answer did not list yet.
 */
export function buildingPollNeeded(
  info: { creations: readonly FleetMachineCreationView[] } | null, events: readonly FleetEvent[], machineIds: ReadonlySet<string>, stepsSeen: ReadonlySet<string>,
): boolean {
  const reported = info?.creations ?? [];
  if ([...stepsSeen].some((creationId) => !reported.some((creation) => creation.creationId === creationId))) return true;
  return liveCreations(reported, events, machineIds).some((creation) => creation.state !== 'failed');
}

/** The overview with the machines being built added, for the map and the list. */
export function withBuilding(overview: FleetOverview, building: readonly BuildingMachine[]): FleetOverview {
  if (building.length === 0) return overview;
  return { ...overview, machines: [...overview.machines, ...building] };
}
