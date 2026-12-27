import type { ChatUsage as ResponsesChatUsage } from '../openaiResponses/wire';

export class MessagesRequestError extends Error {
  readonly status: number = 400;
  /** Anthropic's own code for the reason, by which its SDKs decide how to go on. */
  readonly errorCode?: string;

  constructor(message: string, readonly param: string | null = null) {
    super(message);
    this.name = 'MessagesRequestError';
  }
}

/** The app sent only its new messages. Its SDK answers this error by sending the whole conversation. */
export class ThreadNotKeptError extends MessagesRequestError {
  readonly status = 404;
  readonly errorCode = 'thread_not_found';

  constructor() {
    super('thread: FLUJO keeps no message threads. Send the whole conversation in messages, with system and tools, in every request.', 'thread');
    this.name = 'ThreadNotKeptError';
  }
}

export type ChatUsage = ResponsesChatUsage & {
  prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number } | null;
};

export interface MessagesUsage {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens: number;
  cache_read_input_tokens: number;
}

export type StopReason = 'end_turn' | 'max_tokens' | 'tool_use' | 'stop_sequence' | 'pause_turn' | 'refusal';

export interface TextBlock {
  type: 'text';
  text: string;
}

export interface ToolUseBlock {
  type: 'tool_use';
  id: string;
  name: string;
  /** The client toolset the tool belongs to (`computer` or `browser`); a client finds the tool by both names. */
  toolset_name?: string;
  input: Record<string, unknown>;
}

export type MessageContentBlock = TextBlock | ToolUseBlock;

export interface MessageObject {
  id: string;
  type: 'message';
  role: 'assistant';
  model: string;
  content: MessageContentBlock[];
  stop_reason: StopReason | null;
  stop_sequence: string | null;
  usage: MessagesUsage;
}

export interface MessagesErrorBody {
  type: 'error';
  error: { type: string; message: string; details?: { error_code: string } };
}

export function newMessageId(prefix: 'msg' | 'toolu'): string {
  return `${prefix}_${globalThis.crypto.randomUUID().replace(/-/g, '')}`;
}

export function anthropicErrorType(status: number): string {
  switch (status) {
    case 400: return 'invalid_request_error';
    case 401: return 'authentication_error';
    case 403: return 'permission_error';
    case 404: return 'not_found_error';
    case 413: return 'request_too_large';
    case 429: return 'rate_limit_error';
    case 503:
    case 529: return 'overloaded_error';
    default: return 'api_error';
  }
}

export function errorBody(status: number, message: string, errorCode?: string): MessagesErrorBody {
  return { type: 'error', error: { type: anthropicErrorType(status), message, ...(errorCode ? { details: { error_code: errorCode } } : {}) } };
}

function finiteCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

export function usageFromChat(usage: ChatUsage | null | undefined): MessagesUsage {
  const prompt = finiteCount(usage?.prompt_tokens);
  const cacheRead = finiteCount(usage?.prompt_tokens_details?.cached_tokens);
  const cacheWrite = finiteCount(usage?.prompt_tokens_details?.cache_write_tokens);
  return {
    input_tokens: Math.max(0, prompt - cacheRead - cacheWrite),
    output_tokens: finiteCount(usage?.completion_tokens),
    cache_creation_input_tokens: cacheWrite,
    cache_read_input_tokens: cacheRead,
  };
}

export function stopReason(finishReason: string | null | undefined, hasToolUse: boolean): StopReason {
  if (finishReason === 'length') return 'max_tokens';
  if (finishReason === 'content_filter') return 'refusal';
  if (hasToolUse || finishReason === 'tool_calls') return 'tool_use';
  return 'end_turn';
}

/** How the app knows the tool the model called. */
export function toolUseName({ name, namespace }: { name: string; namespace?: string }): Pick<ToolUseBlock, 'name' | 'toolset_name'> {
  return namespace ? { name, toolset_name: namespace } : { name };
}

export function toolInput(argumentsJson: string | undefined): Record<string, unknown> {
  if (!argumentsJson) return {};
  try {
    const parsed: unknown = JSON.parse(argumentsJson);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : { value: parsed };
  } catch {
    return { input: argumentsJson };
  }
}
