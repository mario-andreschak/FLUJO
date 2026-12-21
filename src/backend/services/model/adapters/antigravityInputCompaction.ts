import type OpenAI from 'openai';
import type { ToolResourceMarker } from './types';
import { normalizeMessageInput } from './messageNormalization';
import { antigravityToolGuide, frameAntigravityPrompt } from './antigravityAcpTurn';
import {
  EMERGENCY_CONTEXT_REFIT_MARKER,
  emergencyRefitMessages,
} from '@/backend/execution/flow/handlers/emergencyContextRefit';

/**
 * Antigravity CLI (`agy`) truncates oversized single `session/prompt` payloads
 * around ~256–295 KB (well below a model's 1M-token context window), silently
 * injecting `<truncated N bytes>` and dropping the tail where the latest user
 * follow-up sits. Keep each flattened ACP prompt safely below 256 KiB with
 * headroom for UTF-8 expansion, ACP JSON framing, and multi-step tool turns.
 */
export const ANTIGRAVITY_TARGET_INPUT_CHARS = 220_000;

export const ANTIGRAVITY_EMERGENCY_COMPACTION_MARKER = EMERGENCY_CONTEXT_REFIT_MARKER;

export interface AntigravityInputRefitResult {
  messages: OpenAI.ChatCompletionMessageParam[];
  /** Original input index for each returned message; undefined is the injected notice. */
  sourceMessageIndexes: Array<number | undefined>;
  compacted: boolean;
  originalCharacters: number;
  finalCharacters: number;
  omittedMessageIndexes: number[];
  truncatedMessageIndexes: number[];
  omitted: { assistant: number; tool: number; user: number; other: number };
  capacityExceeded: boolean;
}

export class AntigravityInputLimitError extends Error {
  readonly code = 'context_budget_exceeded';
  constructor(readonly inputCharacters: number) {
    super(
      `The next Antigravity CLI request contains ${inputCharacters.toLocaleString('en-US')} characters after session selection, exceeding FLUJO's ${ANTIGRAVITY_TARGET_INPUT_CHARS.toLocaleString('en-US')}-character single-prompt budget. The full conversation is saved. Shorten this request or start a new chat with the relevant context.`,
    );
    this.name = 'AntigravityInputLimitError';
  }
}

export function estimateAntigravityToolGuideCharacters(
  tools?: readonly OpenAI.ChatCompletionFunctionTool[],
): number {
  if (!tools?.length) return 0;
  return antigravityToolGuide(
    tools
      .filter((tool): tool is OpenAI.ChatCompletionFunctionTool => tool.type === 'function')
      .map(tool => ({
        name: tool.function.name,
        description: tool.function.description ?? '',
        inputSchema: tool.function.parameters as Record<string, unknown> | undefined,
      })),
  ).length;
}

/** Measure the exact framed prompt character length sent to `agy acp session/prompt`. */
export function estimateAntigravityInputCharacters(
  messages: readonly OpenAI.ChatCompletionMessageParam[],
  resourceMarkers?: Map<string, ToolResourceMarker>,
  toolGuideChars = 0,
): number {
  const normalized = normalizeMessageInput(messages, resourceMarkers);
  const body = [
    normalized.systemPrompt ? `<system_instructions>\n${normalized.systemPrompt}\n</system_instructions>` : '',
    normalized.text,
  ].filter(Boolean).join('\n\n');
  const framed = frameAntigravityPrompt(body).length;
  return framed + (toolGuideChars > 0 ? toolGuideChars + 2 : 0);
}

/** Deterministically refit an Antigravity CLI wire using the same protected-message
 * and resource-backed receipt policy as the generic wire and Codex transport cap. */
export function refitAntigravityMessagesForInputLimit(
  messages: readonly OpenAI.ChatCompletionMessageParam[],
  options: {
    resourceMarkers?: Map<string, ToolResourceMarker>;
    targetCharacters?: number;
    keepRecentMessages?: number;
    toolGuideChars?: number;
    /** Exact pre-refit history, for what the refit leaves out. */
    sourceArchiveUri?: string;
  } = {},
): AntigravityInputRefitResult {
  const target = Math.max(8_192, Math.floor(options.targetCharacters ?? ANTIGRAVITY_TARGET_INPUT_CHARS));
  const toolGuideChars = options.toolGuideChars ?? 0;
  const result = emergencyRefitMessages(messages, {
    target,
    measure: candidate => estimateAntigravityInputCharacters(candidate, options.resourceMarkers, toolGuideChars),
    keepRecentMessages: options.keepRecentMessages ?? 12,
    resourceMarkers: options.resourceMarkers,
    sourceArchiveUri: options.sourceArchiveUri,
    shedOldReceipts: true,
  });
  return {
    messages: result.messages,
    sourceMessageIndexes: result.sourceMessageIndexes,
    compacted: result.compacted,
    originalCharacters: result.before,
    finalCharacters: result.after,
    omittedMessageIndexes: result.omittedMessageIndexes,
    truncatedMessageIndexes: result.truncatedMessageIndexes,
    omitted: result.omitted,
    capacityExceeded: result.capacityExceeded,
  };
}
