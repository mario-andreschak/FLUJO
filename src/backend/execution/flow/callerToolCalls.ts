// Tool calls in a run started by another app (flujo=false, e.g. /v1/chat/completions
// without metadata.flujo): which ones FLUJO runs itself, and how the rest go back
// to that app as text.
import type OpenAI from 'openai';
import type { SharedState } from '@/backend/execution/flow/types';
import { isInternalToolName } from '@/backend/execution/flow/handlers/toolNamespace';
import { isToolSetTool } from '@/backend/execution/flow/toolSets';
import { createLogger } from '@/utils/logger';

const log = createLogger('backend/execution/flow/callerToolCalls');

type ToolCall = OpenAI.ChatCompletionMessageFunctionToolCall;

/**
 * FLUJO runs its own tools (MCP tools of the step, resources, sub-flows) and
 * every tool of a set registered by code (#1706: Ultracode's run_workflow and
 * workflow_control, an Ultrateam's team tools): the other app has no way to run
 * them (#1783). Everything else is the app's own tool. The tool-set check uses
 * the same conversation id as the dispatch, so what counts as FLUJO's here is
 * exactly what FLUJO can run.
 */
export function splitCallerToolCalls(
  calls: readonly ToolCall[],
  state: Pick<SharedState, 'toolNameMap' | 'ephemeral' | 'conversationId'>,
): { internal: ToolCall[]; external: ToolCall[] } {
  const toolSetConversationId = state.ephemeral ? undefined : state.conversationId;
  const internal: ToolCall[] = [];
  const external: ToolCall[] = [];
  for (const call of calls) {
    const ours = call.type === 'function' && (isInternalToolName(call.function.name, state.toolNameMap)
      || isToolSetTool(call.function.name, toolSetConversationId));
    log.verbose(ours ? 'tool is internal:' : 'tool is external:', call.function.name);
    (ours ? internal : external).push(call);
  }
  return { internal, external };
}

const escapeXml = (value: unknown): string => String(value)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/** The app's own calls as text, one `<tool>` block with one tag per argument each. */
export function callerToolCallsXml(calls: readonly ToolCall[], conversationId: string): string {
  const blocks: string[] = [];
  for (const call of calls) {
    if (call.type !== 'function') continue;
    const name = call.function.name;
    try {
      const args = JSON.parse(call.function.arguments || '{}');
      let paramsXml = '';
      for (const key in args) paramsXml += `\n<${key}>${escapeXml(args[key])}</${key}>`;
      blocks.push(`<${name}>${paramsXml}\n</${name}>`);
    } catch (parseError) {
      log.error(`[flujo=false] Failed to parse arguments for external tool ${name}`, { args: call.function.arguments, error: parseError, convId: conversationId });
      blocks.push(`<${name}>\n<error>Failed to parse arguments: ${parseError instanceof Error ? parseError.message : String(parseError)}</error>\n</${name}>`);
    }
  }
  return blocks.join('\n\n');
}
