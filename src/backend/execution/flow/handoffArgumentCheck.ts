/**
 * A hand-off or sub-agent call whose required brief is empty is refused at run time
 * (#1701). The tool texts used to shout "You MUST pass a prompt" because nothing
 * checked: a target with no instruction of its own then started with nothing and the
 * chain stalled. Now the call is answered with a plain tool error and the model tries
 * again, so the texts can state the fact once.
 */
import type { ToolDefinition } from './types';

export const BRIEF_ARGUMENTS = ['prompt', 'task', 'body'] as const;
export type BriefArgument = typeof BRIEF_ARGUMENTS[number];

const TOOL_PREFIXES = /^(handoff_to_|call_subflow_|start_subflow_)/;

/** What the model reads when it left a required brief empty. */
export function emptyBriefError(argument: BriefArgument, toolName: string): string {
  const target = toolName.replace(TOOL_PREFIXES, '') || toolName;
  return `The "${argument}" argument is empty; ${target} has no instruction of its own. Call again with the brief.`;
}

/** The brief argument the tool's schema requires and the call left empty, if any. */
export function emptyRequiredBrief(schema: Record<string, unknown> | undefined, args: Record<string, unknown>): BriefArgument | undefined {
  const required = Array.isArray(schema?.required) ? schema.required : [];
  return BRIEF_ARGUMENTS.find((argument) => required.includes(argument)
    && !(typeof args[argument] === 'string' && (args[argument] as string).trim()));
}

/** Hand-off calls of this turn whose required brief is empty, each with the error that answers it. */
export function refusedHandoffCalls(
  calls: ReadonlyArray<{ id: string; name: string; args: Record<string, unknown> }> | undefined,
  tools: readonly ToolDefinition[] | undefined,
): Record<string, string> | undefined {
  const refused: Record<string, string> = {};
  for (const call of calls ?? []) {
    if (!call.name.startsWith('handoff_to_')) continue;
    const missing = emptyRequiredBrief(tools?.find((tool) => tool.name === call.name)?.inputSchema, call.args ?? {});
    if (missing) refused[call.id] = emptyBriefError(missing, call.name);
  }
  return Object.keys(refused).length ? refused : undefined;
}
