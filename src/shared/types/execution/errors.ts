import type { FleetErrorText } from '@/shared/fleetModels';
import type { ModelProvider } from '@/shared/types/model/provider';
import type { StatisticsErrorClass } from '@/shared/types/statistics';

/** Starts the message of a step whose AI model failed; the model's own reason follows it. */
export const MODEL_FAILURE_PREFIX = 'Model execution failed: ';

/** What went wrong, without the words that every program it passes puts before it again. */
export function reasonOf(message: string, status: number): string {
  const said = message.replace(MODEL_FAILURE_PREFIX, '');
  return said.startsWith(`${status} `) ? said.slice(`${status} `.length) : said;
}

/** Why an agent cannot have one of its apps. `agentId` is the agent whose step has it: the one that was started, or a helper of it. */
export interface AppProblem {
  kind: 'app-missing' | 'app-off' | 'app-signed-out' | 'app-silent';
  app: string;
  agentId?: string;
}

/**
 * UI-facing normalized chat/run error (issue #383).
 *
 * This is the single shape that the SSE `error` event, the terminal
 * `run:done` event, the persisted `SharedState.lastError` / compact
 * `ConversationSummary.lastError`, and the non-streaming chat-completions
 * error envelope all share, so the message/code shown to the user cannot
 * drift between a live run, a reload, and the OpenAI-compatible API.
 *
 * Every field except `message` is optional so older persisted conversations
 * (and any consumer built against the pre-#383 event shape) keep working
 * unchanged.
 */
export interface NormalizedChatError {
  /** Human-readable message, already including any upstream/provider detail. */
  message: string;
  /** Provider/flow error code, e.g. 'rate_limit_exceeded', 'api_error'. */
  code?: string;
  /** Provider HTTP status, e.g. 429. */
  httpStatus?: number;
  /** Provider-reported 'type', e.g. 'rate_limit_error'. */
  providerType?: string;
  /** Whose AI it was, for "No credit left at OpenRouter". */
  provider?: ModelProvider;
  /** Coarse classification reusing the existing 11-value statistics enum. */
  errorClass?: StatisticsErrorClass;
  /** Node the error occurred on/near, when known. */
  nodeId?: string;
  nodeName?: string;
  /** Retry hint, seconds as a string (already stringified upstream). */
  retryAfter?: string;
  /** Epoch ms when the error was normalized. */
  occurredAt?: number;
  /** Why a model of another machine could not answer, for the person's language (#1967). */
  fleet?: FleetErrorText;
  /** Which app of the step could not be used, for the person's language. */
  app?: AppProblem;
  /** REDACTED provider body, for the collapsed "Details" expander. Never
   *  contains auth headers or key fragments — see normalizeError.ts. */
  details?: Record<string, unknown>;
}
