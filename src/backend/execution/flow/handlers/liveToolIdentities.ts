import { mcpService } from '@/backend/services/mcp';
import { createSessionToolIdentities, type DecodedTool, type SessionToolIdentities } from './toolNamespace';

/**
 * Tool identities for a session that keeps its tools for a whole turn or run
 * (agent CLIs, `call_tool`, Ultracode workflows), re-listing a reconnected
 * server through the MCP service. A protected execution never re-binds.
 */
export function liveSessionToolIdentities(
  toolNameMap: Readonly<Record<string, DecodedTool>> | undefined,
  protectedExecution = false,
): SessionToolIdentities {
  return createSessionToolIdentities(toolNameMap, mcpService, async (server) =>
    protectedExecution ? undefined : (await mcpService.listServerTools(server, 'model')).tools);
}
