import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { createLogger } from '@/utils/logger';
import type { AppLease, AppUseRequest } from './appUse';
import { refusalOf, type Refusal } from '@/shared/refusal';
import { appOff } from './appRefusals';
import { foldersForToolCall, type ToolCallFolders } from './roots';

const log = createLogger('backend/services/mcp/appLists');

/** The service members these functions use. */
interface ListingApps {
  acquireServerLease(serverName: string, extension?: undefined, use?: AppUseRequest): Promise<AppLease>;
  forceReconnect(serverName: string, failed?: Client): Promise<{ success: boolean } & Partial<Refusal>>;
  getClient(serverName: string): Client | undefined;
  isServerDisabled(serverName: string): Promise<boolean>;
}

/** The folders a list for this chat may show files of; none without a chat. */
export async function foldersOfChat(config: () => Promise<MCPServerConfig | null>, conversationId: string | undefined): Promise<ToolCallFolders> {
  return conversationId ? foldersForToolCall(await config().catch(() => null), conversationId) : {};
}

/** Asks an app for one of its lists. When that fails, the app is connected again and asked once more. */
export async function listWithReconnect<T extends { error?: string }>(
  apps: ListingApps,
  serverName: string,
  lister: (client: Client | undefined, serverName: string, folders: ToolCallFolders) => Promise<T>,
  emptyResult: T,
  chatFolders: () => Promise<ToolCallFolders> = async () => ({}),
): Promise<T> {
  if (await apps.isServerDisabled(serverName)) {
    log.warn(`listWithReconnect: ${serverName} is turned off`);
    return { ...emptyResult, ...appOff(serverName) };
  }

  const listLeased = async (): Promise<{ client?: Client; result: T }> => {
    const folders = await chatFolders();
    const acquired = await apps.acquireServerLease(serverName, undefined, { chatFolders: async () => folders });
    if (!acquired.lease) return { result: { ...emptyResult, ...refusalOf(acquired, 'Server not connected') } };
    const lease = acquired.lease;
    try {
      const result = await lister(lease.client, serverName, acquired.ownFiles ? { ...folders, roots: acquired.ownFiles } : folders);
      if (lease.isStale() || apps.getClient(serverName) !== lease.client) {
        return { client: lease.client, result: { ...emptyResult, error: 'MCP connection changed during discovery. Try again.' } };
      }
      return { client: lease.client, result };
    } finally {
      lease.release();
    }
  };
  const { client, result } = await listLeased();
  if (!result.error || !client) return result;

  log.warn(`listWithReconnect: Listing for ${serverName} failed (${result.error}); forcing reconnect and retrying once`);
  const reconnect = await apps.forceReconnect(serverName, client);
  if (!reconnect.success) {
    log.warn(`listWithReconnect: Reconnect for ${serverName} failed: ${reconnect.error}`);
    return { ...emptyResult, ...refusalOf(reconnect, result.error) };
  }

  const { result: again } = await listLeased();
  if (again.error) log.warn(`listWithReconnect: Retry after reconnect still failed for ${serverName}:`, again.error);
  else log.info(`listWithReconnect: Recovered after reconnect for ${serverName}`);
  return again;
}
