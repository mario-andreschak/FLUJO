// The state of all apps in one answer, for the page that lists them.
import type { MCPServerConfig, MCPServiceResponse } from '@/shared/types/mcp';
import type { AppStatuses } from '@/shared/types/mcp/appStatus';
import { appsForPeople } from './appUse';
import { knownExternalAuthorizationStatus } from './externalAuthorization';
import { readServerStatus, type ServerStatusHost } from './serverStatus';
import { toolCountOf } from './toolCounts';

interface AppsHost {
  loadServerConfigs(): Promise<MCPServerConfig[] | MCPServiceResponse>;
  getClientGeneration(serverName: string): number;
  getResourceListVersion(serverName: string): number;
  listServerTools(serverName: string): Promise<unknown>;
}

/** Reads the settings once for all apps, and waits for none of them. */
export async function readAppStatuses(apps: AppsHost, statusHost: ServerStatusHost): Promise<AppStatuses> {
  const configs = await apps.loadServerConfigs();
  if (!Array.isArray(configs)) throw new Error(configs.error || 'The apps could not be read.');
  const byName = new Map(configs.map((config) => [config.name, config]));
  const host: ServerStatusHost = {
    ...statusHost,
    getServerConfig: async (name) => byName.get(name) ?? null,
    externalAuthorization: knownExternalAuthorizationStatus,
  };
  const people = await appsForPeople(configs);
  return Object.fromEntries(await Promise.all(configs.map(async ({ name }) => {
    const status = await readServerStatus(host, name);
    return [name, {
      ...status,
      ...toolCountOf(name, status.status === 'connected', apps.getClientGeneration(name), () => apps.listServerTools(name)),
      resourceListVersion: apps.getResourceListVersion(name),
      people: people.get(name),
    }] as const;
  })));
}
