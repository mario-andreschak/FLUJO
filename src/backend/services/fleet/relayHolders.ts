import { runWithWorkspace } from '@/utils/workspace';
import { modelService } from '@/backend/services/model';
import { mcpService } from '@/backend/services/mcp';
import { FleetError } from './errors';
import { assertRelayToken, retireRelayToken, type RelayTokenHolder } from './relayTokens';

/**
 * The relay routes' own check (#1884): a relay token works only while the model or tool server "use here" made with
 * it still exists and still points at this machine's relay, and only for the relay that item uses. A token whose
 * item was deleted or pointed elsewhere is retired, so a leaked copy stops working with it.
 */

export type RelayRoute = { kind: 'model' } | { kind: 'tool-server'; server: string };

const RELAY_ORIGIN = 'http://relay.invalid';

function pathOf(url: unknown): string | null {
  if (typeof url !== 'string') return null;
  try {
    return new URL(url, RELAY_ORIGIN).pathname.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

const machineRelay = (machineId: string) => `/api/fleet/machines/${machineId}/`;

function relayPath(machineId: string, route: RelayRoute): string | null {
  return pathOf(route.kind === 'model'
    ? `${machineRelay(machineId)}v1`
    : `${machineRelay(machineId)}mcp/${encodeURIComponent(route.server)}`);
}

/** The relay path the holder's model or tool server points at now, or null when it is gone. */
async function holderPath(holder: RelayTokenHolder): Promise<string | null> {
  return runWithWorkspace(holder.workspace, async () => {
    if (holder.kind === 'model') {
      const model = (await modelService.loadModels()).find(candidate => candidate.id === holder.id);
      return pathOf(model?.baseUrl);
    }
    const configs = await mcpService.loadServerConfigs();
    if (!Array.isArray(configs)) {
      throw FleetError.of('INTERNAL', 'FLUJO could not read its tool servers.', { detail: configs.error, action: 'Try again in a moment.' });
    }
    const config = configs.find(candidate => candidate.name === holder.id);
    return config && 'serverUrl' in config ? pathOf(config.serverUrl) : null;
  });
}

/** Throws SCOPE_DENIED unless the request's relay token belongs to a model or tool server that uses this relay. */
export async function assertRelayTokenHeld(request: Request, machineId: string, route: RelayRoute): Promise<void> {
  const { holder } = await assertRelayToken(request, machineId);
  const held = await holderPath(holder);
  if (!held?.startsWith(machineRelay(machineId))) {
    await retireRelayToken(machineId, holder);
    throw FleetError.of('SCOPE_DENIED', 'The model or tool server this relay key was made for is gone or was changed.', {
      action: 'Use the machine\'s model or tool server again from the Fleet page.',
    });
  }
  if (holder.kind !== route.kind || held !== relayPath(machineId, route)) {
    throw FleetError.of('SCOPE_DENIED', 'This relay key belongs to another model or tool server of that machine.', {
      action: 'Use the machine\'s model or tool server again from the Fleet page.',
    });
  }
}
