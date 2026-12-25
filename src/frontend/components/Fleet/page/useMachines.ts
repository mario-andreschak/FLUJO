import { useCallback, useMemo } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FleetMachineCreationView } from '@/shared/types/fleet';
import { BUILDING_PREFIX, buildingMachine, liveCreations } from '../creations';
import { useFleetOverview } from '../useFleetOverview';
import { useMachinesInfo } from '../useMachinesInfo';

/** The machines this computer is linked with and those still being made. */
export function useMachines() {
  const { t } = useI18n();
  const fleet = useFleetOverview();
  const { overview, events } = fleet;
  const building = useMachinesInfo(Boolean(overview));
  const known = building.info?.creations;
  const why = t('fleet.map.buildingWhy');
  const creations = useMemo(
    () => liveCreations(known ?? [], events, new Set(overview?.machines.map(({ machineId }) => machineId))),
    [known, events, overview?.machines],
  );
  const machines = useMemo(
    () => [...(overview?.machines ?? []), ...creations.map((creation) => buildingMachine(creation, why))],
    [overview?.machines, creations, why],
  );
  const names = useMemo(() => new Map(overview && [overview.thisMachine, ...machines].map(({ machineId, name }) => [machineId, name])), [overview, machines]);
  const nameOf = useCallback((machineId: string) => names.get(machineId) ?? null, [names]);
  return { fleet, building, creations, machines, nameOf };
}

/** The machine a finished creation became, for an address that still names the creation. */
export function madeFrom(address: string | undefined, creations: readonly FleetMachineCreationView[] | undefined): string | undefined {
  if (!address?.startsWith(BUILDING_PREFIX)) return undefined;
  const made = creations?.find(({ creationId }) => address === `${BUILDING_PREFIX}${creationId}`);
  return made?.state === 'done' ? made.machineId : undefined;
}
