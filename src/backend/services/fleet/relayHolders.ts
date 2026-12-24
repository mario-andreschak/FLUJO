import { runWithWorkspace } from '@/utils/workspace';
import { loadStoredModels } from '@/backend/services/model/storedModels';
import { mcpService } from '@/backend/services/mcp';
import { FleetError } from './errors';
import { assertRelayToken, retireRelayToken, type RelayTokenHolder } from './relayTokens';

/**
 * The relay routes' own check (#1884): a relay token works only while the model or tool server "use here" made with
 * it still exists and still points at this machine's relay, and only for the relay that item uses. A tool server is
 * found by the relay it points at, so renaming it keeps its token. A token whose item was deleted or pointed
 * elsewhere is retired, so a leaked copy stops working with it; when the models or tool servers cannot be read, the
 * call fails and the token stays.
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

function relayPath(machineId: string, route: RelayRoute): string | null {
  const base = `/api/fleet/machines/${machineId}/`;
  return pathOf(route.kind === 'model' ? `${base}v1` : `${base}mcp/${encodeURIComponent(route.server)}`);
}

/** Whether `url` points at this FLUJO's relay to `route` of `machineId`, whatever address this FLUJO has. */
export function pointsAtRelay(url: unknown, machineId: string, route: RelayRoute): boolean {
  const path = pathOf(url);
  return path !== null && path === relayPath(machineId, route);
}

/** The machine and its tool server that `url` reaches through this FLUJO's relay, or null for any other address. */
export function serverRelayOf(url: unknown): { machineId: string; server: string } | null {
  const [, machineId, server] = /^\/api\/fleet\/machines\/([^/]+)\/mcp\/([^/]+)$/.exec(pathOf(url) ?? '') ?? [];
  try {
    return machineId && server ? { machineId, server: decodeURIComponent(server) } : null;
  } catch {
    return null;
  }
}

const routeOf = (holder: RelayTokenHolder): RelayRoute => (holder.kind === 'model' ? { kind: 'model' } : { kind: 'tool-server', server: holder.id });

const unreadable = (what: string, detail: string) => FleetError.of('INTERNAL', `FLUJO could not read its ${what}, so it cannot check this relay key now.`, {
  detail, action: 'Try again in a moment.',
});

/** Whether the holder's model or tool server still points at its relay of `machineId`. */
async function stillHeld(machineId: string, holder: RelayTokenHolder): Promise<boolean> {
  const route = routeOf(holder);
  return runWithWorkspace(holder.workspace, async () => {
    if (holder.kind === 'model') {
      const { models } = await loadStoredModels().catch((error: unknown) => {
        throw unreadable('models', error instanceof Error ? error.message : String(error));
      });
      return pointsAtRelay(models.find(model => model.id === holder.id)?.baseUrl, machineId, route);
    }
    const configs = await mcpService.loadServerConfigs();
    if (!Array.isArray(configs)) throw unreadable('tool servers', String(configs.error));
    return configs.some(config => 'serverUrl' in config && pointsAtRelay(config.serverUrl, machineId, route));
  });
}

/** Throws SCOPE_DENIED unless the request's relay token belongs to a model or tool server that uses this relay. */
export async function assertRelayTokenHeld(request: Request, machineId: string, route: RelayRoute): Promise<void> {
  const { holder } = await assertRelayToken(request, machineId);
  if (!await stillHeld(machineId, holder)) {
    await retireRelayToken(machineId, holder);
    throw FleetError.of('SCOPE_DENIED', 'The model or tool server this relay key was made for is gone or was changed.', {
      action: 'Use the machine\'s model or tool server again from the Fleet page.',
    });
  }
  if (relayPath(machineId, routeOf(holder)) !== relayPath(machineId, route)) {
    throw FleetError.of('SCOPE_DENIED', 'This relay key belongs to another model or tool server of that machine.', {
      action: 'Use the machine\'s model or tool server again from the Fleet page.',
    });
  }
}
