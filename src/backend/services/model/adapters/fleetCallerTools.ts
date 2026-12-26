import { refusalText } from '@/backend/services/approvals/refusalText';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { resolveInvokedToolUiLink, toolCancellationReason } from '@/backend/mcpApps/toolUi';
import { mcpService } from '@/backend/services/mcp';
import { withToolCallOfRun } from '@/backend/services/mcp/toolCallsInFlight';
import { ownerScopeForRun } from '@/backend/services/mcp/ownerScope';
import { splitToolResultMedia } from '@/backend/services/runResources/toolResultMedia';
import { applyPresetArguments } from '@/backend/utils/resolveDynamicReferences';
import { assertExecutionExtensionCurrent, assertExecutionModelTool } from '@/backend/execution/extensions';
import { rethrowFlowExecutionAuthorityError } from '@/backend/execution/flow/executionAuthority';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { DEFAULT_TOOL_CALL_TIMEOUT_SECONDS } from '@/shared/types/mcp';
import { toolResultModelText } from '@/shared/toolResultModelText';
import { offeredToolWithoutWayToRun, type CompletionInput } from './types';

/**
 * The tools a Fleet model's caller offers (#1954): they travel to the machine that runs the model, its model calls
 * them there, and each call comes back here to run. This file runs one such call the way the agent SDK adapters run
 * theirs: an executor of FLUJO's own tools, a handoff of the flow, a tool server of this machine (with this chat's
 * approvals), or, for a tool FLUJO cannot run itself, whoever offered it through `clientToolRelay`.
 */

export function isHandoffName(name: string): boolean {
  return name.startsWith('handoff_to_') || name === 'handoff';
}

/** Throws before the call starts when an offered tool has no way to run here: a tool is never left out. */
export function assertEveryToolCanRun(input: Pick<CompletionInput, 'tools' | 'localToolExecutors' | 'toolNameMap' | 'clientToolRelay'>): void {
  for (const tool of input.tools ?? []) {
    if (tool.type !== 'function') continue;
    const name = tool.function.name;
    if (input.localToolExecutors?.[name] || input.toolNameMap?.[name] || isHandoffName(name) || input.clientToolRelay) continue;
    throw offeredToolWithoutWayToRun(name);
  }
}

export interface CallerToolCall {
  /** The id the other machine gave the call; the result goes back under it. */
  callId: string;
  name: string;
  arguments: string;
}

/** One part of a `function_call_output`: the tool's text, and pictures it returned. */
export type CallerToolOutputPart = { type: 'input_text'; text: string } | { type: 'input_image'; image_url: string };

export interface CallerToolOutcome {
  /** What the model on the other machine reads. */
  output: string | CallerToolOutputPart[];
  /** The tool result as this chat keeps it. */
  recorded: string;
  failed?: true;
  ui?: FlujoChatMessage['ui'];
  /** The tool server here that ran it, for the step in this chat. */
  destination?: { serverName: string; toolName: string };
  /** Set for a handoff: the flow follows it once the turn on the other machine ends. */
  handoff?: { name: string; args: Record<string, unknown> };
}

export const HANDING_OFF = 'Handing off.';

const refusal = (text: string) => ({ output: text, recorded: text, failed: true as const });

function argumentsOf(call: CallerToolCall): Record<string, unknown> | string {
  if (!call.arguments.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(call.arguments);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : 'The arguments must be a JSON object.';
  } catch {
    return 'The arguments were not valid JSON.';
  }
}

function errorText(error: unknown): string {
  return `Error: ${error instanceof Error ? error.message : String(error)}`;
}

/** The tool result for the model on the other machine: its text, and each picture as an image it can see. */
function outputOf(result: CallToolResult): Pick<CallerToolOutcome, 'output' | 'recorded' | 'failed'> {
  const { mediaItems, textResult } = splitToolResultMedia(result);
  const recorded = JSON.stringify(textResult);
  const failure = result?.isError === true ? { failed: true as const } : {};
  const text = toolResultModelText(recorded);
  const images = mediaItems.flatMap(item => (item.type === 'image' && typeof item.data === 'string' && typeof item.mimeType === 'string'
    ? [{ type: 'input_image' as const, image_url: `data:${item.mimeType};base64,${item.data}` }] : []));
  return { output: images.length ? [{ type: 'input_text', text }, ...images] : text, recorded, ...failure };
}

async function refusalOf(input: CompletionInput, call: CallerToolCall, args: Record<string, unknown>): Promise<string | undefined> {
  const decision = await input.requestToolApproval?.({ id: call.callId, name: call.name, offeredAs: call.name, args });
  return decision && !decision.approved ? refusalText(decision.said) : undefined;
}

async function runServerTool(input: CompletionInput, call: CallerToolCall, args: Record<string, unknown>, signal: AbortSignal): Promise<CallerToolOutcome> {
  const decoded = input.toolNameMap![call.name];
  const { server, tool, timeout, nodeId: callerNodeId, uiResourceUri, presetArgs, context } = decoded;
  const destination = { serverName: server, toolName: tool };
  if (input.executionExtensionContext) await assertExecutionModelTool(input.executionExtensionContext, call.name, decoded);
  const refused = await refusalOf(input, call, args);
  if (refused) {
    const link = await resolveInvokedToolUiLink(server, tool, uiResourceUri, undefined, args);
    return { ...refusal(refused), destination, ...(link ? { ui: { ...link, cancelledReason: refused, isError: true } } : {}) };
  }
  const effectiveArgs = await applyPresetArguments(args, presetArgs, context);
  signal.throwIfAborted();
  await input.beforeToolDispatch?.(call.callId);
  await input.authorizePersonaCoreMcp?.(server, callerNodeId);
  const result = await withToolCallOfRun({ toolCallId: call.callId, conversationId: input.conversationId, runId: input.runId }, () => mcpService.callTool(
    server, tool, effectiveArgs, timeout ?? DEFAULT_TOOL_CALL_TIMEOUT_SECONDS,
    input.onToolProgress
      ? progress => input.onToolProgress!({ toolCallId: call.callId, name: call.name, progress: progress.progress, total: progress.total, message: progress.message })
      : undefined,
    callerNodeId, signal, 'model', ownerScopeForRun({ runId: input.runId, conversationId: input.conversationId }),
    input.conversationId ? { conversationId: input.conversationId } : undefined,
    ...(input.executionExtensionContext ? [input.executionExtensionContext] as const : [] as const),
  ));
  if (input.executionExtensionContext) {
    await assertExecutionExtensionCurrent(input.executionExtensionContext, { conversationId: input.conversationId, runId: input.runId });
  }
  await input.afterToolDispatch?.();
  const outcome = result.success
    ? outputOf(result.data as CallToolResult)
    : refusal(`Error: ${result.error ?? 'Unknown error'}`);
  const link = await resolveInvokedToolUiLink(server, tool, result.errorType === 'not-allowed' ? undefined : uiResourceUri, result.data, args);
  const cancelledReason = toolCancellationReason(result);
  const ui = link ? { ...link, ...(!result.success ? { isError: true } : {}), ...(cancelledReason ? { cancelledReason } : {}) } : undefined;
  return { ...outcome, destination, ...(ui ? { ui } : {}) };
}

/** Runs one call the model on the other machine made to a tool this machine's caller offered. */
export async function runCallerTool(input: CompletionInput, call: CallerToolCall, signal: AbortSignal): Promise<CallerToolOutcome> {
  const args = argumentsOf(call);
  const executor = input.localToolExecutors?.[call.name];
  const ownTool = executor || isHandoffName(call.name) || input.toolNameMap?.[call.name];
  if (ownTool && typeof args === 'string') return refusal(`Error: ${args}`);
  const parsed = args as Record<string, unknown>;
  if (executor) {
    const refused = await refusalOf(input, call, parsed);
    if (refused) return refusal(refused);
    signal.throwIfAborted();
    await input.beforeToolDispatch?.(call.callId);
    try {
      const result = await executor(parsed, { signal, toolCallId: call.callId });
      await input.afterToolDispatch?.();
      return outputOf(result as CallToolResult);
    } catch (error) {
      rethrowFlowExecutionAuthorityError(error);
      signal.throwIfAborted();
      return refusal(errorText(error));
    }
  }
  if (isHandoffName(call.name)) {
    const refused = await refusalOf(input, call, parsed);
    if (refused) return refusal(refused);
    await input.beforeToolDispatch?.();
    return { output: HANDING_OFF, recorded: HANDING_OFF, handoff: { name: call.name, args: parsed } };
  }
  if (input.toolNameMap?.[call.name]) return runServerTool(input, call, parsed, signal);
  if (!input.clientToolRelay) throw offeredToolWithoutWayToRun(call.name);
  const result = await input.clientToolRelay.call({ name: call.name, arguments: call.arguments, providerCallId: call.callId }, signal);
  return outputOf(result);
}
