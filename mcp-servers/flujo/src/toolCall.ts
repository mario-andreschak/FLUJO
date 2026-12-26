import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { fleetToolsEnabled, flujoRequest, withFleetCaller } from './client.js';
import { callFleetTool, isFleetTool } from './fleetTools.js';
import { callA2ATool, isA2ATool } from './a2aTools.js';

/** One `tools/call` of this server: a fleet or outside-agent tool here, every other tool in FLUJO, each as the work its `_meta` names. */
export function answerToolCall(
  params: { name: string; arguments?: Record<string, unknown>; _meta?: unknown },
  signal?: AbortSignal,
): Promise<CallToolResult> {
  const args = params.arguments ?? {};
  return withFleetCaller(params._meta, () => {
    if (fleetToolsEnabled() && isFleetTool(params.name)) return callFleetTool(params.name, args, signal);
    if (fleetToolsEnabled() && isA2ATool(params.name)) return callA2ATool(params.name, args, signal);
    return flujoRequest<CallToolResult>('callTool', { name: params.name, args }, signal);
  });
}
