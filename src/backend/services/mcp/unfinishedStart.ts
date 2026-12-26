import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { MCPServerConfig, MCPServiceResponse } from '@/shared/types/mcp';
import { createLogger } from '@/utils/logger';
import { BundledFlujoWorkloadError } from '../security/bundledFlujoWorkload';
import { safelyCloseClient } from './connection';

const log = createLogger('backend/services/mcp/unfinishedStart');

/** Why a start ended that another one follows. Whoever waited for the first gets the second. */
export const APP_CHANGED = 'app-changed';

export const endedStart = (name: string, { reason }: AbortSignal): MCPServiceResponse => ({
  success: false,
  error: `${name} was changed, switched off or deleted while it was starting.`,
  ...(reason === APP_CHANGED && { errorType: APP_CHANGED }),
});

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

/** A denial does not cancel the cleanup of what the attempt already started. What cannot be cleaned up is told together with it. */
export async function endDeniedStart(client: Client, transport: Transport, config: MCPServerConfig, denial: BundledFlujoWorkloadError): Promise<void> {
  const failures: unknown[] = [];
  const note = (error: unknown) => { failures.push(error); };
  await (client.transport === transport ? safelyCloseClient(client, config.name, config) : transport.close()).catch(note);
  await (transport as Transport & { __flujoRetireRuntimeAuthority?: () => Promise<void> }).__flujoRetireRuntimeAuthority?.().catch(note);
  if (failures.length) throw new BundledFlujoWorkloadError(new AggregateError([denial, ...failures], 'MCP denied startup cleanup failed'));
}
