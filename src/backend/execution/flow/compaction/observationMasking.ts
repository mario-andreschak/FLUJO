import type { FlujoChatMessage } from '@/shared/types/chat';
import { RUN_RESOURCE_SCHEME } from '@/shared/types/runResources';
import { splitHistoryForCompaction } from '../handlers/summarizingCompaction';

/**
 * Stage 1 of the staged context condenser: deterministic observation masking.
 *
 * Environment observations (`role: "tool"`) account for 80-93% of tokens in
 * long coding conversations. Masking stale bulky tool outputs into compact,
 * resource-backed dual-form pointers before invoking LLM summarization:
 *  - cuts wire size dramatically in milliseconds with zero LLM calls;
 *  - keeps every user turn, system/developer instruction, assistant decision
 *    and recent hot tail verbatim;
 *  - preserves exact failure signals (errors keep larger head + tail excerpts);
 *  - advances in coarse message epochs so provider KV prefix caches stay warm;
 *  - is strictly lossless: an output is only masked when its exact full bytes
 *    are stored at a dereferenceable `flujo://run/...` URI.
 */

export const OBSERVATION_MASK_MARKER = '[masked tool output:';
/** Minimum tool result length worth masking (shorter outputs stay inline). */
export const DEFAULT_MASK_MIN_CHARS = 1_600;
/** Head preview kept for normal masked tool outputs. */
const NORMAL_HEAD_CHARS = 360;
/** Head/tail preview kept for error tool outputs so failure signals survive. */
const ERROR_HEAD_CHARS = 700;
const ERROR_TAIL_CHARS = 300;
/** Coarse epoch step so the masked prefix stays byte-stable between epochs. */
const DEFAULT_MASK_EPOCH_MESSAGES = 16;

export interface ObservationMaskingOptions {
  /** Recent-tail budget kept completely verbatim (tokens). */
  keepTokens: number;
  /** Minimum character length before a stale tool result is masked. */
  minChars?: number;
  /** Coarse message epoch for prefix-cache stability (0 disables snapping). */
  epochMessages?: number;
}

export interface ObservationMaskingDeps {
  /**
   * Ensure exact bytes of a stale tool result are persisted as a run resource
   * and return its `flujo://run/...` URI. Returning `undefined` leaves that
   * tool result inline so data is never silently lost.
   */
  resolveResourceUri: (input: {
    toolCallId: string;
    toolName: string;
    content: string;
  }) => Promise<string | undefined>;
}

export interface ObservationMaskingResult {
  wireMessages: FlujoChatMessage[];
  maskedCount: number;
  maskedMessageIds: string[];
  savedChars: number;
}

function isErrorToolOutput(content: string): boolean {
  const head = content.slice(0, 600);
  if (/^\s*Error:/i.test(head)) return true;
  if (/"isError"\s*:\s*true/i.test(head)) return true;
  const exitMatch = /"exitCode"\s*:\s*(-?\d+)/.exec(head);
  if (exitMatch && Number.parseInt(exitMatch[1], 10) !== 0) return true;
  return false;
}

function cleanSliceHead(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const raw = text.slice(0, maxChars);
  const lastNewline = raw.lastIndexOf('\n');
  return lastNewline > Math.floor(maxChars * 0.6) ? raw.slice(0, lastNewline) : raw;
}

function cleanSliceTail(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const raw = text.slice(-maxChars);
  const firstNewline = raw.indexOf('\n');
  return firstNewline >= 0 && firstNewline < Math.floor(maxChars * 0.4)
    ? raw.slice(firstNewline + 1)
    : raw;
}

function formatMaskedToolOutput(toolName: string, content: string, uri: string): string {
  const isError = isErrorToolOutput(content);
  if (isError && content.length > ERROR_HEAD_CHARS + ERROR_TAIL_CHARS + 120) {
    const head = cleanSliceHead(content, ERROR_HEAD_CHARS);
    const tail = cleanSliceTail(content, ERROR_TAIL_CHARS);
    return [
      `${OBSERVATION_MASK_MARKER} ${toolName} | error | ${content.length} chars]`,
      head,
      `… [${content.length - head.length - tail.length} chars omitted] …`,
      tail,
      `[full output stored at ${uri} — call read_resource with this uri to inspect]`,
    ].join('\n');
  }
  const head = cleanSliceHead(content, isError ? ERROR_HEAD_CHARS : NORMAL_HEAD_CHARS);
  return [
    `${OBSERVATION_MASK_MARKER} ${toolName}${isError ? ' | error' : ''} | ${content.length} chars]`,
    head,
    '…',
    `[full output stored at ${uri} — call read_resource with this uri to inspect]`,
  ].join('\n');
}

/** Collect call IDs belonging to any assistant tool_calls turn missing a result. */
function unresolvedCallIds(messages: readonly FlujoChatMessage[]): Set<string> {
  const answered = new Set<string>();
  for (const message of messages) {
    if (message.role === 'tool' && typeof message.tool_call_id === 'string') {
      answered.add(message.tool_call_id);
    }
  }
  const unresolved = new Set<string>();
  for (const message of messages) {
    if (message.role !== 'assistant' || !Array.isArray(message.tool_calls)) continue;
    const ids = message.tool_calls
      .filter(call => call.type === 'function')
      .map(call => call.id);
    if (ids.some(id => !answered.has(id))) {
      for (const id of ids) unresolved.add(id);
    }
  }
  return unresolved;
}

function toolNamesByCallId(messages: readonly FlujoChatMessage[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const message of messages) {
    if (message.role !== 'assistant' || !Array.isArray(message.tool_calls)) continue;
    for (const call of message.tool_calls) {
      if (call.type === 'function') names.set(call.id, call.function.name);
    }
  }
  return names;
}

function selectEligibleSlice(
  toSummarize: readonly FlujoChatMessage[],
  epochMessages: number,
  minChars: number,
): readonly FlujoChatMessage[] {
  if (epochMessages <= 1 || toSummarize.length < epochMessages) return toSummarize;
  const snappedLength = Math.floor(toSummarize.length / epochMessages) * epochMessages;
  const snapped = toSummarize.slice(0, snappedLength);
  // If snapping hid every maskable tool result (e.g. a small burst right before
  // the hot tail), fall back to the full summarizable prefix so masking helps.
  const hasMaskableInSnapped = snapped.some(
    message => message.role === 'tool' && typeof message.content === 'string' && message.content.length >= minChars,
  );
  return hasMaskableInSnapped ? snapped : toSummarize;
}

/**
 * Deterministically mask stale bulky tool outputs outside the hot tail,
 * returning a wire-only copy without mutating canonical `source`.
 */
export async function maskStaleToolOutputs(
  source: FlujoChatMessage[],
  options: ObservationMaskingOptions,
  deps: ObservationMaskingDeps,
): Promise<ObservationMaskingResult> {
  const minChars = Math.max(512, Math.floor(options.minChars ?? DEFAULT_MASK_MIN_CHARS));
  const epochMessages = Math.max(0, Math.floor(options.epochMessages ?? DEFAULT_MASK_EPOCH_MESSAGES));
  const split = splitHistoryForCompaction(source, options.keepTokens);
  if (split.toSummarize.length === 0) {
    return { wireMessages: source, maskedCount: 0, maskedMessageIds: [], savedChars: 0 };
  }

  const eligibleSlice = selectEligibleSlice(split.toSummarize, epochMessages, minChars);
  const eligibleSet = new Set<FlujoChatMessage>(eligibleSlice);
  const unresolved = unresolvedCallIds(source);
  const callNames = toolNamesByCallId(source);

  let maskedCount = 0;
  let savedChars = 0;
  const maskedMessageIds: string[] = [];
  const wireMessages: FlujoChatMessage[] = new Array(source.length);

  for (let index = 0; index < source.length; index++) {
    const message = source[index];
    if (
      !eligibleSet.has(message)
      || message.role !== 'tool'
      || (message.depth ?? 0) > 0
      || typeof message.content !== 'string'
      || message.content.length < minChars
      || message.content.includes(RUN_RESOURCE_SCHEME)
      || message.content.startsWith(OBSERVATION_MASK_MARKER)
    ) {
      wireMessages[index] = message;
      continue;
    }

    const toolCallId = typeof message.tool_call_id === 'string' ? message.tool_call_id : undefined;
    if (!toolCallId || unresolved.has(toolCallId)) {
      wireMessages[index] = message;
      continue;
    }

    const toolName = callNames.get(toolCallId) ?? 'tool';
    const uri = await deps.resolveResourceUri({
      toolCallId,
      toolName,
      content: message.content,
    });
    if (!uri || !uri.startsWith(RUN_RESOURCE_SCHEME)) {
      wireMessages[index] = message;
      continue;
    }

    const masked = formatMaskedToolOutput(toolName, message.content, uri);
    if (masked.length >= message.content.length) {
      wireMessages[index] = message;
      continue;
    }

    maskedCount += 1;
    savedChars += message.content.length - masked.length;
    if (message.id) maskedMessageIds.push(message.id);
    wireMessages[index] = { ...message, content: masked };
  }

  return {
    wireMessages: maskedCount > 0 ? wireMessages : source,
    maskedCount,
    maskedMessageIds,
    savedChars,
  };
}
