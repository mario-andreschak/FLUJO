import type OpenAI from 'openai';
import { withWordsForModel } from './requestSettings';

/** A tool of a request that FLUJO cannot offer to the model: it runs at the provider that defined it, or FLUJO does not know it. */
export interface LeftOutTool {
  type: string;
  name?: string;
}

const LEFT_OUT_TOOLS_HEADER = 'x-flujo-ignored-tools';
const LEFT_OUT_BLOCKS_HEADER = 'x-flujo-ignored-blocks';
export const IGNORED_SETTINGS_HEADER = 'x-flujo-ignored-settings';

function headerSafe(value: string): string {
  return value.replace(/[^\w.-]/g, '_').slice(0, 64);
}

export function mergeIgnoredSettings(base: readonly string[], headerValue: string | null | undefined): string[] {
  const extra = headerValue ? headerValue.split(',').map(part => part.trim()).filter(Boolean) : [];
  return [...new Set([...base, ...extra])];
}

export function leftOutToolLabels(tools: readonly LeftOutTool[]): string[] {
  return [...new Set(tools.map(({ type, name }) => headerSafe(type) + (name && !type.startsWith(name) ? ` (${headerSafe(name)})` : '')))];
}

/** Tells the app which of its tools, kinds of content blocks and settings were left out. */
export function leftOutHeaders({ tools, blocks = [], settings }: { tools: readonly string[]; blocks?: readonly string[]; settings: readonly string[] }): Record<string, string> {
  const named = [[LEFT_OUT_TOOLS_HEADER, tools], [LEFT_OUT_BLOCKS_HEADER, blocks], [IGNORED_SETTINGS_HEADER, settings.map(headerSafe)]] as const;
  return Object.fromEntries(named.filter(([, labels]) => labels.length > 0).map(([header, labels]) => [header, labels.join(', ')]));
}

/** Tells the model which tools it does not have, so it does not promise their work. */
export function withLeftOutToolsNote(messages: OpenAI.ChatCompletionMessageParam[], labels: readonly string[]): OpenAI.ChatCompletionMessageParam[] {
  if (labels.length === 0) return messages;
  const note = `The app also asked for tools that FLUJO cannot give you, because only their provider can run them or FLUJO does not know them: ${labels.join(', ')}. `
    + 'When a task needs one of them, use another tool you have, or say plainly that it is not available here.';
  return withWordsForModel(messages, [note]);
}

export function demandedToolMessage(labels: readonly string[]): string {
  return `The request demands a tool that only its provider can run or that FLUJO does not know: ${labels.join(', ')}. `
    + 'Remove tool_choice, or demand a tool your app runs itself.';
}
