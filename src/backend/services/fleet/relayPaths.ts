import { FleetError } from './errors';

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

export function relayPath(machineId: string, route: RelayRoute): string | null {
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

export function relayMcpPath(server: string): string {
  if (!server || server.length > 128 || /[\u0000-\u001f/\\]/.test(server)) {
    throw FleetError.of('INVALID_REQUEST', 'That is not an app name.');
  }
  return `/mcp-proxy/${encodeURIComponent(server)}`;
}
