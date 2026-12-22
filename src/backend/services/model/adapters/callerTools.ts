import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { offeredToolWithoutWayToRun, type CompletionInput } from './types';

/**
 * Which offered tools belong to whoever asked (docs/features/caller-tools.md).
 * A self-orchestrating adapter offers every entry of `tools`: one with an
 * executor, a `toolNameMap` entry or a handoff name runs in FLUJO; any other
 * runs through `clientToolRelay`. None is ever left out.
 */

/**
 * How long a CLI lets one tool call it sends to FLUJO run before it gives up:
 * a week, so it never cuts a call short. FLUJO's own bounds end every call
 * earlier (a tool's time limit, a 30-minute approval or caller wait, Stop).
 */
export const BRIDGED_TOOL_TIMEOUT_SECONDS = 7 * 24 * 60 * 60;

export function isHandoffToolName(name: string): boolean {
  return name.startsWith('handoff_to_') || name === 'handoff';
}

type ToolWays = Pick<CompletionInput, 'tools' | 'toolNameMap' | 'localToolExecutors' | 'clientToolRelay'>;

export function isCallerTool(name: string, input: ToolWays): boolean {
  return !isHandoffToolName(name) && !input.toolNameMap?.[name] && !input.localToolExecutors?.[name];
}

/** The names of the offered tools that run through the relay. Throws before anything starts when one has no way to run. */
export function callerToolNames(input: ToolWays): Set<string> {
  const names = new Set<string>();
  for (const tool of input.tools ?? []) {
    if (tool.type !== 'function' || !isCallerTool(tool.function.name, input)) continue;
    if (!input.clientToolRelay) throw offeredToolWithoutWayToRun(tool.function.name);
    names.add(tool.function.name);
  }
  return names;
}

/** The text a caller's tool result shows in the transcript. */
export function callerToolResultText(result: CallToolResult): string {
  const texts = result.content.flatMap(part => (part.type === 'text' ? [part.text] : []));
  const text = texts.join('\n');
  return result.isError ? `Error: ${text}` : text;
}
