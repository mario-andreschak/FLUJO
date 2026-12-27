import { nameWithDetail } from '@/shared/apiNames';
import type { FleetLinkRecord } from '@/shared/types/fleet';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { fleetModelName } from '@/shared/fleetModels';
import { linkName } from './links';
import { serverRelayOf } from './relayHolders';

type NamedServer = Pick<MCPServerConfig, 'name' | 'givenName' | 'fleet'> & { serverUrl?: unknown };
type NamedLink = Pick<FleetLinkRecord, 'machineId' | 'localName' | 'card'>;

const MAX_KEY_LENGTH = 64;

function serverKey(server: string, separator: string, machineName: string): string {
  const slug = (value: string) => value.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return `${slug(server) || 'tools'}${separator}${slug(machineName) || 'machine'}`.slice(0, MAX_KEY_LENGTH);
}

export function freeServerKey(server: string, link: NamedLink, configs: readonly NamedServer[]): string {
  const taken = new Set(configs.map(config => config.name.toLowerCase()));
  const key = serverKey(server, '-', linkName(link));
  let free = key;
  for (let attempt = 1; taken.has(free.toLowerCase()); attempt += 1) {
    const suffix = `-${shortMachineId(link.machineId)}${attempt > 1 ? `-${attempt}` : ''}`;
    free = `${key.slice(0, MAX_KEY_LENGTH - suffix.length)}${suffix}`;
  }
  return free;
}

function shortMachineId(machineId: string): string {
  return machineId.slice(2, 8);
}

export function hasAutomaticServerName(config: NamedServer, link: NamedLink): boolean {
  const relay = serverRelayOf(config.serverUrl);
  if (relay?.machineId !== link.machineId) return false;
  if (config.fleet) return config.fleet.savedAs === config.name;
  return [link.localName, link.card.name].some(machine => machine && config.name === serverKey(relay.server, '-on-', machine));
}

export interface ShownServerName {
  shownAs: string;
  baseName?: string;
}

export function shownServerNames(configs: readonly NamedServer[], links: readonly NamedLink[]): Map<string, string> {
  const entries = configs.map(config => {
    const link = links.find(candidate => hasAutomaticServerName(config, candidate));
    const relay = serverRelayOf(config.serverUrl);
    if (!link || !relay) {
      const names = config.givenName ? [config.givenName, nameWithDetail(config.givenName, config.name)] : [config.name];
      return { key: config.name, names };
    }
    const name = fleetModelName(relay.server, linkName(link));
    return { key: config.name, names: [name, `${name} (${shortMachineId(link.machineId)})`, config.name] };
  });
  for (;;) {
    const shown = entries.map(entry => entry.names[0].toLowerCase());
    const alike = entries.filter((entry, index) => entry.names.length > 1 && shown.indexOf(shown[index]) !== shown.lastIndexOf(shown[index]));
    if (alike.length === 0) return new Map(entries.map(entry => [entry.key, entry.names[0]]));
    for (const entry of alike) entry.names.shift();
  }
}

/** The listed name and the original app identity, kept apart so each can be translated correctly. */
export function shownServerDetails(configs: readonly NamedServer[], links: readonly NamedLink[]): Map<string, ShownServerName> {
  const names = shownServerNames(configs, links);
  return new Map(configs.map(config => {
    const relay = serverRelayOf(config.serverUrl);
    const linked = relay && links.some(link => hasAutomaticServerName(config, link));
    return [config.name, {
      shownAs: names.get(config.name) ?? config.name,
      ...(linked && relay ? { baseName: relay.server } : {}),
    }];
  }));
}
