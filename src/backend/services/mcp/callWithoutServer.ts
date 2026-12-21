import type { MCPServerConfig, MCPServiceResponse } from '@/shared/types/mcp';
import { getHarnessExecution, replayHarnessTool } from '@/backend/services/harness/executionScope';
import { fleetToolRefusal, linkedMachineCaller } from '@/backend/services/fleet/fleetCaller';

/**
 * The answer to a tool call that never reaches its server, or null when the call goes on: a harness run replays the
 * recorded output, and work a linked machine started may not use this machine's fleet tools (#1894).
 */
export async function answerWithoutServer(
  serverName: string,
  toolName: string,
  args: Record<string, unknown>,
  loadConfig: () => Promise<MCPServerConfig | null>,
): Promise<MCPServiceResponse | null> {
  if (getHarnessExecution()) {
    const output = replayHarnessTool(`${serverName}::${toolName}`, args);
    try { return { success: true, data: JSON.parse(output) }; }
    catch { return { success: true, data: { content: [{ type: 'text', text: output }] } }; }
  }
  if (!linkedMachineCaller()) return null;
  const refusal = fleetToolRefusal(toolName, await loadConfig().catch(() => null));
  return refusal ? { success: false, error: refusal, statusCode: 403 } : null;
}
