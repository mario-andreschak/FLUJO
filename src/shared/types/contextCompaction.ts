/** The `model:status` of an AI summary that shortens the conversation before the next model call. */
export function contextCompactionStatus(active: boolean): { kind: 'context_compaction'; state: 'compacting' | 'finished' } {
  return { kind: 'context_compaction', state: active ? 'compacting' : 'finished' };
}

export type ContextCompactionKind = 'summary' | 'visual-archive' | 'emergency-refit' | 'content-truncation';

/**
 * What one summary cost and saved, recorded with every summary (#1091), so
 * real runs measure themselves: who wrote it, how long it took, what the
 * provider billed for it, and the exact app, policy and prompt behind it.
 */
export interface ContextCompactionMeasurement {
  /** Anthropic's native compaction, or FLUJO's own summarizer. */
  engine: 'anthropic-native' | 'flujo';
  /** True when a saved summary was sent again and no summarizer ran. */
  reused: boolean;
  /** Wall-clock time spent making the summary; 0 when reused. */
  latencyMs: number;
  /** Summarizer requests made, native attempt included. */
  summarizerCalls: number;
  /** Tokens the provider reported for those requests; absent when it reported none. */
  usage?: { inputTokens: number; outputTokens: number; cachedInputTokens: number };
  /** FLUJO's size estimate of the next request without and with the summary. */
  estimatedTokensBefore: number;
  estimatedTokensAfter: number;
  /** Original user turns kept word for word after the summary. */
  retainedUserTurns: number;
  /** Exact execution receipts kept after the summary. */
  receipts: number;
  appVersion: string;
  policyVersion: string;
  /** First 16 hex digits of the SHA-256 of the summary prompt. */
  promptDigest: string;
  /** Why the native summary was not used on a route that has one. */
  nativeFallback?: string;
}

/** Durable, provider-neutral record of a late context rewrite. */
export interface ContextCompactionEvent {
  kind: ContextCompactionKind;
  /** Human-readable reason the transform ran (preflight, provider overflow, etc.). */
  reason: string;
  before?: number;
  after?: number;
  unit?: 'tokens' | 'characters' | 'messages';
  omittedMessages?: number;
  truncatedMessages?: number;
  injectedMarker?: string;
  measurement?: ContextCompactionMeasurement;
}

export interface ContextCompactionDiagnostic {
  events: ContextCompactionEvent[];
}

/** What a "/compact" right now would fold into the conversation checkpoint and keep (#1225, #1877). */
export interface ManualCompactionPreview {
  /** Rough size of the saved chat, in tokens. */
  estimatedTokens: number;
  /** Older messages, the person's included, that the fold adds to the summary. */
  summarizedMessages: number;
  /** Recent messages that stay word for word. */
  keptRecentMessages: number;
  /** Messages from the person that set a lasting rule; the checkpoint keeps them word for word. */
  standingInstructions: number;
}

/** Answer of POST /v1/chat/conversations/{id}/compact. Summaries cannot be switched off (#1449). */
export type ManualCompactionResponse = { status: 'requested'; running: boolean; preview: ManualCompactionPreview };
