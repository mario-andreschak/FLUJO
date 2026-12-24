import type { FleetLinkRecord } from '@/shared/types/fleet';
import type { MCPServerConfig } from '@/shared/types/mcp';

type FleetServerConfig = Pick<MCPServerConfig, 'name' | 'fleet'> & { serverUrl?: unknown };

export interface FleetServerRelay {
  machineId: string;
  server: string;
}

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
}

export function fleetServerKey(server: string, machineName: string): string {
  return `${slug(server) || 'tools'}-${slug(machineName) || 'machine'}`.slice(0, 64);
}

export function fleetServerRelay(config: FleetServerConfig): FleetServerRelay | null {
  if (typeof config.serverUrl !== 'string') return null;
  let pathname: string;
  try {
    pathname = new URL(config.serverUrl, 'http://localhost').pathname;
  } catch {
    return null;
  }
  const match = /\/api\/fleet\/machines\/([^/]+)\/mcp\/([^/]+)$/.exec(pathname);
  if (!match) return null;
  try {
    return { machineId: decodeURIComponent(match[1]), server: decodeURIComponent(match[2]) };
  } catch {
    return null;
  }
}

export function hasAutomaticFleetServerName(config: FleetServerConfig, relay = fleetServerRelay(config)): boolean {
  if (!relay) return false;
  if (config.fleet) {
    return config.fleet.machineId === relay.machineId
      && config.fleet.offered === relay.server
      && config.fleet.savedAs === config.name;
  }
  const legacyPrefix = `${slug(relay.server) || 'tools'}-on-`.slice(0, 64);
  return config.name.toLowerCase().startsWith(legacyPrefix.toLowerCase());
}

export function shownServerName(config: FleetServerConfig, links: readonly FleetLinkRecord[]): string {
  const relay = fleetServerRelay(config);
  if (!relay || !hasAutomaticFleetServerName(config, relay)) return config.name;
  const link = links.find(candidate => candidate.machineId === relay.machineId && !candidate.revokedAt);
  if (!link) return config.name;
  const machineName = link.localName || link.card.name || link.machineId;
  return `${relay.server} · ${machineName}`;
}
