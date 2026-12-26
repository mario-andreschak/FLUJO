import { mcpService } from '@/backend/services/mcp';
import { modelService } from '@/backend/services/model';
import { asFleetModel, isFleetModel } from '@/shared/fleetModels';
import type { FleetUsedHere } from '@/shared/types/fleet';
import { serverRelayOf } from './relayHolders';
import { shownAppNames } from './shownServerName';

/** What the selected workspace uses of each other machine. */
export async function usedHere(): Promise<Map<string, FleetUsedHere[]>> {
  const [models, loaded, shown] = await Promise.all([modelService.loadModels(), mcpService.loadServerConfigs(), shownAppNames()]);
  const configs = Array.isArray(loaded) ? loaded : [];
  const used = [
    ...models.filter(isFleetModel).map(asFleetModel).flatMap(({ id, name, displayName, fleet }) => (fleet
      ? [{ machineId: fleet.machineId, kind: fleet.kind, id: fleet.callAs, offered: fleet.offered, localId: id, name: displayName?.trim() || name }] : [])),
    ...configs.flatMap((config) => {
      const app = 'serverUrl' in config ? serverRelayOf(config.serverUrl) : null;
      return app ? [{ machineId: app.machineId, kind: 'tool-server' as const, id: app.server, offered: app.server, localId: config.name, name: shown.get(config.name) ?? config.name }] : [];
    }),
  ];
  return new Map([...Map.groupBy(used, ({ machineId }) => machineId)].map(([machineId, items]) => [machineId, items.map(({ machineId: _, ...item }) => item)]));
}
