import type { MCPServerConfig, MCPServiceResponse } from '@/shared/types/mcp';
import { getHarnessExecution, replayHarnessTool } from '@/backend/services/harness/executionScope';
import { fleetToolRefusal, isBuiltInFlujoServer, linkedMachineCaller } from '@/backend/services/fleet/fleetCaller';
import { administratorChoice, isShippedBrowser, permissionRefusal } from '@/backend/services/agentPermissions';
import type { ToolCallSource } from './appsProtocol';
import { SYSTEM_SCREENSHOT_TOOL, systemScreenshotHandler } from './systemScreenshot';

/**
 * The answer to a tool call that never reaches its server, or null when the call goes on: a harness run replays the
 * recorded output, work a linked machine started may not use this machine's fleet tools (#1894), and an agent uses the
 * browser or sees the screen only when the person allowed it.
 */
export async function answerWithoutServer(
  serverName: string,
  toolName: string,
  args: Record<string, unknown>,
  loadConfig: () => Promise<MCPServerConfig | null>,
  source: ToolCallSource = 'host',
  conversationId?: string,
  signal?: AbortSignal,
): Promise<MCPServiceResponse | null> {
  if (getHarnessExecution()) {
    const output = replayHarnessTool(`${serverName}::${toolName}`, args);
    try { return { success: true, data: JSON.parse(output) }; }
    catch { return { success: true, data: { content: [{ type: 'text', text: output }] } }; }
  }
  if (linkedMachineCaller()) {
    const refusal = fleetToolRefusal(toolName, await loadConfig().catch(() => null));
    if (refusal) return { success: false, error: refusal, statusCode: 403 };
  }
  return source === 'model' ? answerByPermission(toolName, args, loadConfig, conversationId, signal) : null;
}

/** The screen is read here and not in the tool server, which has no way to wait for the person's answer. */
async function answerByPermission(
  toolName: string,
  args: Record<string, unknown>,
  loadConfig: () => Promise<MCPServerConfig | null>,
  conversationId: string | undefined,
  signal: AbortSignal | undefined,
): Promise<MCPServiceResponse | null> {
  const screen = toolName === SYSTEM_SCREENSHOT_TOOL;
  if (!screen && !toolName.startsWith('browser_')) return null;
  const config = await loadConfig().catch(() => null);
  if (!(screen ? isBuiltInFlujoServer(config) : isShippedBrowser(config))) return null;
  let refusal: string | null;
  try {
    refusal = await permissionRefusal(screen ? 'screen' : 'browser', conversationId, signal);
    signal?.throwIfAborted();
  } catch (error) {
    if (!signal?.aborted) throw error;
    return { success: false, error: `Tool '${toolName}' call was cancelled.`, errorType: 'cancelled', toolName };
  }
  if (refusal) return { success: false, error: refusal, errorType: 'not-allowed', statusCode: 403 };
  return screen && !administratorChoice('screen')
    ? { success: true, data: await systemScreenshotHandler(args, { allowed: true }) }
    : null;
}
