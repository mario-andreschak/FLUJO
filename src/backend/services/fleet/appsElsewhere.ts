import { mcpService } from '@/backend/services/mcp';
import { createLogger } from '@/utils/logger';
import { linkName, listLinks } from './links';
import { serverRelayOf } from './relayHolders';

const log = createLogger('backend/services/fleet/appsElsewhere');

/** Where each of these apps runs that is an app of a linked machine, by its saved key. */
async function placesElsewhere(servers: ReadonlySet<string>): Promise<ReadonlyMap<string, string>> {
  const [configs, links] = await Promise.all([mcpService.loadServerConfigs(), listLinks()]);
  if (!Array.isArray(configs)) throw new Error(configs.error);
  return new Map(configs.flatMap((config): Array<[string, string]> => {
    const relay = servers.has(config.name) && 'serverUrl' in config ? serverRelayOf(config.serverUrl) : null;
    const link = relay && links.find(({ machineId }) => machineId === relay.machineId);
    return link ? [[config.name, `Runs on ${linkName(link)}, in its app "${relay.server}".`]] : [];
  }));
}

type OfferedTool = { type: string; function: { name: string; description?: string } };

/** Tells an AI which tools run on another machine. `here` is said of all others, for an AI that is not on this one. */
export async function sayWhereToolsRun<Tool extends OfferedTool>(
  tools: Tool[], toolNameMap: Readonly<Record<string, { server: string }>> = {}, here?: string,
): Promise<Tool[]> {
  const appOf = ({ function: { name } }: Tool) => toolNameMap[name]?.server;
  const apps = new Set(tools.flatMap(tool => appOf(tool) ?? []));
  const elsewhere = apps.size ? await placesElsewhere(apps).catch(error => {
    log.warn('Could not look up on which machine the apps of a chat run', error);
    return undefined;
  }) : new Map<string, string>();
  return tools.map(tool => {
    const app = appOf(tool);
    const place = app ? elsewhere && (elsewhere.get(app) ?? here) : here;
    return place ? { ...tool, function: { ...tool.function, description: [tool.function.description?.trim(), place].filter(Boolean).join(' ') } } : tool;
  });
}
