import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { fleetToolsEnabled, flujoRequest, withFleetCaller } from './client.js';
import { callFleetTool, isFleetTool } from './fleetTools.js';

/** One `tools/call` of this server: a fleet tool here, every other tool in FLUJO, each as the work its `_meta` names. */
export function answerToolCall(params: { name: string; arguments?: Record<string, unknown>; _meta?: unknown }): Promise<CallToolResult> {
  const args = params.arguments ?? {};
  return withFleetCaller(params._meta, () => isFleetTool(params.name) && fleetToolsEnabled()
    ? callFleetTool(params.name, args)
    : flujoRequest<CallToolResult>('callTool', { name: params.name, args }));
}
