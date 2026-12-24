import type { MCPServerConfig, MCPServiceResponse } from '@/shared/types/mcp';
import { answerHarnessTool, getHarnessExecution } from '@/backend/services/harness/executionScope';
import { fleetToolRefusal, linkedMachineCaller } from '@/backend/services/fleet/fleetCaller';

/**
 * The answer to a tool call that never reaches its server, or null when the call goes on: a test gives the recorded
 * or given answer unless the person lets this tool really run, and work a linked machine started may not use this machine's fleet tools (#1894).
 */
export async function answerWithoutServer(
  serverName: string,
  toolName: string,
  args: Record<string, unknown>,
  loadConfig: () => Promise<MCPServerConfig | null>,
): Promise<MCPServiceResponse | null> {
  if (getHarnessExecution()) {
    const output = answerHarnessTool(`${serverName}::${toolName}`, args);
    if (output !== null) {
      let recorded: unknown;
      try { recorded = JSON.parse(output); } catch { /* a plain text answer */ }
      return { success: true, data: recorded && typeof recorded === 'object' ? recorded : { content: [{ type: 'text', text: output }] } };
    }
  }
  if (!linkedMachineCaller()) return null;
  const refusal = fleetToolRefusal(toolName, await loadConfig().catch(() => null));
  return refusal ? { success: false, error: refusal, statusCode: 403 } : null;
}
