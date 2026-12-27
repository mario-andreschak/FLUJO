import type { FlujoChatMessage } from '@/shared/types/chat';
import type { FlujoFunctionToolCall } from '@/shared/types/openai';
import { classifyStandingInstruction, prohibitsOrPermits, userText } from '../compaction/standingInstructions';
import type { StandingRule } from './checkpoint';

/** A turn starts at each top-level user message: a person's message or a wake-up. */
export function isTurnStart(message: FlujoChatMessage): boolean {
  return message.role === 'user' && (message.depth ?? 0) === 0;
}

/**
 * For each index, whether history can be cut right after that message: no
 * tool call before it is still waiting for its result, and the next message is
 * not a tool result.
 */
export function cutPoints(messages: readonly FlujoChatMessage[], from: number, to: number): boolean[] {
  const safe = new Array<boolean>(messages.length).fill(false);
  const waiting = new Set<string>();
  for (let index = from; index < to; index++) {
    const message = messages[index];
    for (const call of toolCalls(message)) waiting.add(call.id);
    if (message.role === 'tool') waiting.delete(message.tool_call_id);
    safe[index] = waiting.size === 0 && messages[index + 1]?.role !== 'tool';
  }
  return safe;
}

/** The tool calls an assistant message makes. */
export function toolCalls(message: FlujoChatMessage): FlujoFunctionToolCall[] {
  return message.role === 'assistant' ? message.tool_calls ?? [] : [];
}

export function messageText(message: FlujoChatMessage): string {
  if (message.role === 'user') return userText(message);
  const content = message.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map(part => part && typeof part === 'object' && 'text' in part && typeof part.text === 'string'
    ? part.text : part && typeof part === 'object' && 'type' in part ? `[${String(part.type)}]` : '').join('\n');
}

/** The text cut to `max` characters, saying where the rest is. */
export function clip(text: string, max: number, where: string): string {
  const flat = text.trim();
  if (flat.length <= max) return flat;
  const keep = Math.max(0, max - where.length - 24);
  return `${flat.slice(0, keep)}… [${(flat.length - keep).toLocaleString('en-US')} more characters in ${where}]`;
}

/** Each stretch of white space becomes one space. A single space is left alone: a very long text has millions. */
export function oneLine(text: string): string {
  return text.replace(/ \s+|[^\S ]\s*/g, ' ').trim();
}

/** What a turn did: its last words, the tools it called and how many of them failed. */
export interface TurnTally {
  reply?: string;
  /** In the order in which each tool was first called. */
  calls: Array<[tool: string, times: number]>;
  failed: number;
}

/** Counts on from what an earlier part of the same turn did. */
export function tallyOf(messages: readonly FlujoChatMessage[], before?: TurnTally): TurnTally {
  const calls = new Map(before?.calls);
  let failed = before?.failed ?? 0;
  let final: FlujoChatMessage | undefined;
  for (const message of messages) {
    if (message.role === 'assistant' && !toolCalls(message).length && messageText(message).trim()) final = message;
    for (const call of toolCalls(message)) calls.set(call.function.name, (calls.get(call.function.name) ?? 0) + 1);
    if (message.role === 'tool' && /^\s*(?:error|failed|\{"error")/i.test(messageText(message).slice(0, 64))) failed++;
  }
  const reply = final ? clip(oneLine(messageText(final)), 1_200, 'the archive') : before?.reply;
  return { ...(reply ? { reply } : {}), calls: [...calls], failed };
}

/** One completed turn, without any AI: what was asked, what was answered, what ran. */
export function turnEntry(request: FlujoChatMessage | undefined, { reply, calls, failed }: TurnTally, ordinal: number): string {
  const at = request?.timestamp ? new Date(request.timestamp).toISOString().slice(0, 16).replace('T', ' ') : '';
  const tools = [...calls].sort((left, right) => right[1] - left[1]).slice(0, 6)
    .map(([name, count]) => `${name} ×${count}`).join(', ');
  const total = calls.reduce((sum, [, count]) => sum + count, 0);
  return [
    `Turn ${ordinal}${at ? ` (${at})` : ''}${request ? ` [${request.id}]` : ''}:`,
    request ? ` asked: "${clip(oneLine(messageText(request)), 600, 'the archive')}"` : '',
    reply ? ` → answered: "${reply}"` : ' → no final reply',
    total ? ` (${total} tool call${total === 1 ? '' : 's'}: ${tools}${calls.length > 6 ? ', …' : ''}${failed ? `; ${failed} failed` : ''})` : '',
  ].join('');
}

/** An exact record of a finished step inside the turn still under way. */
export function stepReceipt(step: readonly FlujoChatMessage[]): string[] {
  const call = step[0];
  if (call?.role !== 'assistant') return [];
  return toolCalls(call).map(toolCall => {
    const result = step.find(message => message.role === 'tool' && message.tool_call_id === toolCall.id);
    return JSON.stringify({
      call_id: toolCall.id,
      tool: toolCall.function.name,
      arguments: clip(toolCall.function.arguments, 300, 'the archive'),
      result: result ? clip(oneLine(messageText(result)), 300, 'the archive') : 'no result recorded',
    });
  });
}

/** The same rule however it is cased or punctuated. */
export function ruleKey(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** A standing rule, marked when it forbids or allows something. */
export function standingRule(id: string, text: string): StandingRule {
  return { id, text, ...(prohibitsOrPermits(text) ? { prohibitsOrPermits: true as const } : {}) };
}

/** A message of the person that says how to work from now on. */
export function setsLastingRule(message: FlujoChatMessage): boolean {
  return isTurnStart(message) && Boolean(classifyStandingInstruction(message));
}

/** User messages that set lasting rules, newest last, each rule once. */
export function ruleCandidates(messages: readonly FlujoChatMessage[]): StandingRule[] {
  const seen = new Set<string>();
  const rules: StandingRule[] = [];
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (!setsLastingRule(message)) continue;
    const text = clip(oneLine(messageText(message)), 4_000, 'the archive');
    const key = ruleKey(text);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    rules.push(standingRule(message.id, text));
  }
  return rules.reverse();
}
