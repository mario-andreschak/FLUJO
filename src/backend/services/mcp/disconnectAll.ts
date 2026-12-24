import { createLogger } from '@/utils/logger';
import { McpRuntimeAuthorityRetirementError } from './connection';
import type { MCPServiceResponse } from '@/shared/types/mcp';
import type { MCPShutdownReceipt } from '@/shared/types/mcp/shutdown';
import { BundledFlujoWorkloadError } from '../security/bundledFlujoWorkload';
import { closeReplacedConnections } from './mcpLeasePool';

const log = createLogger('backend/services/mcp/disconnectAll');

export interface DisconnectAllHost {
  connected(): string[];
  retrying(): string[];
  forgetRetry(serverName: string): void;
  disconnectServer(serverName: string): Promise<MCPServiceResponse>;
}

export interface DisconnectAllResult {
  /** Legacy connection-disconnect outcomes; these names do not certify exit. */
  closed: string[];
  failed: string[];
  shutdownReceipts: MCPShutdownReceipt[];
}

export async function disconnectAllServers(host: DisconnectAllHost, reason: string): Promise<DisconnectAllResult> {
  const closed: string[] = [];
  const failed: string[] = [];
  const shutdownReceipts: MCPShutdownReceipt[] = [];
  const serverNames = host.connected();
  log.info(`tearing down ${serverNames.length} MCP server(s) (${reason})`);

  const outcomes = await Promise.allSettled(serverNames.map(async (serverName) => {
    // Retry timers must die first, or a pending retry fires mid-shutdown and
    // re-forks the very server we just closed.
    host.forgetRetry(serverName);
    try {
      const result = await host.disconnectServer(serverName);
      if (result.shutdownReceipt) shutdownReceipts.push(result.shutdownReceipt);
      (result.success ? closed : failed).push(serverName);
    } catch (error) {
      if (error instanceof BundledFlujoWorkloadError || error instanceof McpRuntimeAuthorityRetirementError) throw error;
      log.warn(`teardown of ${serverName} threw: ${error instanceof Error ? error.message : String(error)}`);
      failed.push(serverName);
    }
  }));
  await closeReplacedConnections();
  for (const outcome of outcomes) if (outcome.status === 'rejected') throw outcome.reason;

  // A server that was cold but scheduled to retry must be silenced too, or the
  // process cannot exit.
  for (const serverName of host.retrying()) host.forgetRetry(serverName);

  log.info(`closed=${closed.length} failed=${failed.length} (${reason})`);
  return { closed, failed, shutdownReceipts };
}
