export class ResponsesRequestError extends Error {
  readonly status: number;

  constructor(readonly code: string, message: string, readonly param: string | null = null, status = 400) {
    super(message);
    this.name = 'ResponsesRequestError';
    this.status = status;
  }
}

export type ResponseItemStatus = 'in_progress' | 'completed' | 'incomplete';

export interface OutputTextPart {
  type: 'output_text';
  text: string;
  annotations: [];
}

export interface MessageOutputItem {
  type: 'message';
  id: string;
  status: ResponseItemStatus;
  role: 'assistant';
  content: OutputTextPart[];
}

export interface FunctionCallOutputItem {
  type: 'function_call';
  id: string;
  call_id: string;
  name: string;
  namespace?: string;
  arguments: string;
  status: ResponseItemStatus;
}

export interface CustomToolCallOutputItem {
  type: 'custom_tool_call';
  id: string;
  call_id: string;
  name: string;
  namespace?: string;
  input: string;
  status: ResponseItemStatus;
}

export type ResponseOutputItem = MessageOutputItem | FunctionCallOutputItem | CustomToolCallOutputItem;

export interface ResponseUsage {
  input_tokens: number;
  input_tokens_details: { cached_tokens: number };
  output_tokens: number;
  output_tokens_details: { reasoning_tokens: number };
  total_tokens: number;
}

export interface ResponseEcho {
  instructions: string | null;
  parallelToolCalls: boolean;
  toolChoice: unknown;
  temperature: number | null;
  topP: number | null;
  maxOutputTokens: number | null;
  metadata: Record<string, string>;
  reasoning: { effort: string | null; summary: string | null };
  text: unknown;
  user: string | null;
}

export interface ResponseContext {
  id: string;
  model: string;
  createdAt: number;
  echo: ResponseEcho;
}

export type ResponseStatus = 'in_progress' | 'completed' | 'incomplete' | 'failed';

export interface ResponseFailure {
  code: string;
  message: string;
}

export interface ResponseObject {
  id: string;
  object: 'response';
  created_at: number;
  status: ResponseStatus;
  model: string;
  output: ResponseOutputItem[];
  output_text: string;
  usage: ResponseUsage | null;
  error: ResponseFailure | null;
  incomplete_details: { reason: string } | null;
  instructions: string | null;
  parallel_tool_calls: boolean;
  tool_choice: unknown;
  tools: [];
  temperature: number | null;
  top_p: number | null;
  max_output_tokens: number | null;
  metadata: Record<string, string>;
  reasoning: { effort: string | null; summary: string | null };
  text: unknown;
  user: string | null;
  store: false;
  background: false;
  truncation: 'disabled';
  previous_response_id: null;
}

export interface ChatUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number } | null;
  completion_tokens_details?: { reasoning_tokens?: number } | null;
}

export function newResponseId(prefix: 'resp' | 'msg' | 'fc' | 'ctc' | 'call'): string {
  return `${prefix}_${globalThis.crypto.randomUUID().replace(/-/g, '')}`;
}

export function createResponseContext(model: string, echo: ResponseEcho): ResponseContext {
  return { id: newResponseId('resp'), model, createdAt: Math.floor(Date.now() / 1000), echo };
}

export function usageFromChat(usage: ChatUsage | null | undefined): ResponseUsage | null {
  if (!usage || typeof usage !== 'object') return null;
  const input = finiteCount(usage.prompt_tokens);
  const output = finiteCount(usage.completion_tokens);
  return {
    input_tokens: input,
    input_tokens_details: { cached_tokens: finiteCount(usage.prompt_tokens_details?.cached_tokens) },
    output_tokens: output,
    output_tokens_details: { reasoning_tokens: finiteCount(usage.completion_tokens_details?.reasoning_tokens) },
    total_tokens: Number.isFinite(usage.total_tokens) ? Number(usage.total_tokens) : input + output,
  };
}

function finiteCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

export function outputTextOf(output: readonly ResponseOutputItem[]): string {
  let text = '';
  for (const item of output) {
    if (item.type === 'message') for (const part of item.content) text += part.text;
  }
  return text;
}

export function buildResponse(
  context: ResponseContext,
  status: ResponseStatus,
  output: readonly ResponseOutputItem[],
  details: { usage?: ResponseUsage | null; failure?: ResponseFailure; incompleteReason?: string } = {},
): ResponseObject {
  const { echo } = context;
  return {
    id: context.id,
    object: 'response',
    created_at: context.createdAt,
    status,
    model: context.model,
    output: [...output],
    output_text: outputTextOf(output),
    usage: details.usage ?? null,
    error: details.failure ?? null,
    incomplete_details: details.incompleteReason ? { reason: details.incompleteReason } : null,
    instructions: echo.instructions,
    parallel_tool_calls: echo.parallelToolCalls,
    tool_choice: echo.toolChoice,
    tools: [],
    temperature: echo.temperature,
    top_p: echo.topP,
    max_output_tokens: echo.maxOutputTokens,
    metadata: echo.metadata,
    reasoning: echo.reasoning,
    text: echo.text,
    user: echo.user,
    store: false,
    background: false,
    truncation: 'disabled',
    previous_response_id: null,
  };
}
