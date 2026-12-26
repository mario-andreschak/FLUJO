import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { createLogger } from '@/utils/logger';
import { safelyCloseClient } from './connection';

const log = createLogger('backend/services/mcp/unfinishedStart');

/** The handshake, for as long as somebody wants the connection. */
export async function connectUnlessEnded(client: Client, transport: Transport, ended?: AbortSignal): Promise<void> {
  ended?.throwIfAborted();
  const connecting = client.connect(transport);
  if (!ended) return connecting;
  let end = () => {};
  try {
    await Promise.race([connecting, new Promise<never>((_resolve, reject) => {
      end = () => reject(ended.reason);
      ended.addEventListener('abort', end, { once: true });
    })]);
  } finally {
    ended.removeEventListener('abort', end);
  }
}

/** A server that has not answered its first question has nothing to finish, so it ends without the time to do so. */
export async function endUnfinishedStart(client: Client, transport: Transport, config: MCPServerConfig): Promise<void> {
  await safelyCloseClient(client, config.name, config, { gracePeriodMs: 0, killEscalationMs: 2000 });
  await transport.close().catch((error: unknown) => log.debug(`Closing the unfinished start of ${config.name} failed`, error));
}
