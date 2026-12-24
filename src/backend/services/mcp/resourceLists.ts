import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { cachedMcpList } from './listCache';
import { listServerResources, listServerResourceTemplates } from './resources';
import type { ToolCallFolders } from './roots';

/** A server's resource list for a chat's folders, reused while the server promises to announce changes. */
export function resourceListFor(client: Client | undefined, serverName: string, cursor: string | undefined, folders: ToolCallFolders) {
  const load = () => listServerResources(client, serverName, cursor, folders);
  return cursor === undefined ? cachedMcpList(client, 'resources', `resources:${JSON.stringify(folders)}`, load) : load();
}

/** A server's resource templates, reused the same way. */
export function resourceTemplatesOf(client: Client | undefined, serverName: string, cursor: string | undefined) {
  const load = () => listServerResourceTemplates(client, serverName, cursor);
  return cursor === undefined ? cachedMcpList(client, 'resources', 'templates', load) : load();
}
