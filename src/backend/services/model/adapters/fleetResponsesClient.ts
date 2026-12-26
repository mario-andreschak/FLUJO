import type { FleetAgentMark, FleetAgentStatus } from '@/shared/fleetModels';
import type { ModelContextUsage } from '@/shared/types/model/contextUsage';
import { KEEPALIVE_MS } from '@/shared/openaiResponses/sseStream';

/**
 * Reads what the machine that runs a Fleet model answers on `POST /v1/responses` (#1954): the answer as it is
 * written, the tool steps that machine takes with its own tools (`mcp_call` items), the calls of tools this machine
 * offered (`function_call` items), the approvals it waits for (`mcp_approval_request` items), and FLUJO's mark
 * (`flujo_fleet_agent`), which says that machine ran the model as its agent and how the run there stands.
 */

/** One tool step of the other machine, with its own tool server (`server` is empty for FLUJO's own helpers). */
export interface FleetStepCall {
  id: string;
  name: string;
  server: string;
  arguments: string;
}

export interface FleetResponseEvents {
  onText(text: string): void;
  /** Tool steps the other machine started together. */
  onStepCalls(calls: FleetStepCall[]): void;
  /** `dropped`: how many characters of the result stayed on the other machine. */
  onStepResult(id: string, output: string, failed: boolean, dropped?: number): void;
}

/** A call of a tool this machine offered. */
export interface FleetFunctionCall {
  callId: string;
  name: string;
  arguments: string;
}

export interface FleetApprovalRequest {
  id: string;
  name: string;
  server: string;
  arguments: string;
  /** The tool step that waits for this approval, when the other machine said which. */
  stepId?: string;
}

export interface FleetResponseOutcome {
  responseId?: string;
  status?: string;
  /** Present when the other machine ran the model as its agent (an older FLUJO answers without it). */
  mark?: FleetAgentMark & { status?: FleetAgentStatus; contextUsage?: ModelContextUsage };
  /** The tokens this response used, as the other machine reports them. */
  usage?: { input: number; output: number; cached: number };
  functionCalls: FleetFunctionCall[];
  approvals: FleetApprovalRequest[];
  /** `message` is empty when the other machine gave no reason. */
  failure?: { code?: string; message: string };
  /** The response reached its end (completed, incomplete, failed or cancelled). False when the connection broke first. */
  ended: boolean;
  /** Reading stopped at the start: the other machine began its answer without FLUJO's mark (`stopUnmarked`). */
  unmarked?: boolean;
}

export interface FleetReadOptions {
  /**
   * Stop at the first Response that comes without FLUJO's mark: an older machine would run the whole request
   * without the tools this chat offered, so nothing of it is worth waiting for.
   */
  stopUnmarked?: boolean;
}

type Json = Record<string, unknown>;

/** A line that says nothing for this long is dead, also when nobody closed it: a pulled cable, a machine without power. */
const SILENT_MS = 4 * KEEPALIVE_MS;

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const TERMINAL = new Set(['response.completed', 'response.incomplete', 'response.failed', 'response.cancelled']);

class FleetResponseReader {
  readonly outcome: FleetResponseOutcome = { functionCalls: [], approvals: [], ended: false };
  private pendingSteps: FleetStepCall[] = [];
  private readonly stepIds = new Set<string>();
  private readonly finished = new Set<string>();
  private streamedText = false;
  private sawResponse = false;

  constructor(private readonly events: FleetResponseEvents, private readonly options: FleetReadOptions = {}) {}

  /** Reading stops here: the answer ended, or it began without the mark that was needed. */
  get done(): boolean {
    return this.outcome.ended || this.outcome.unmarked === true;
  }

  event(data: Json): void {
    const type = text(data.type);
    if (type === 'response.output_item.added' && isObject(data.item) && data.item.type === 'mcp_call') {
      this.startStep(data.item);
      return;
    }
    if (type === 'response.mcp_call_arguments.done' || type === 'response.mcp_call.in_progress') {
      const step = this.pendingSteps.find(entry => entry.id === data.item_id);
      if (step && typeof data.arguments === 'string') step.arguments = data.arguments;
      return;
    }
    this.flushSteps();
    if (type === 'response.output_text.delta' && typeof data.delta === 'string' && data.delta) {
      this.streamedText = true;
      this.events.onText(data.delta);
    } else if (type === 'response.output_item.done' && isObject(data.item)) {
      this.item(data.item);
    } else if (type === 'error') {
      this.outcome.failure = { code: text(data.code) || undefined, message: text(data.message) };
    }
    if (isObject(data.response)) this.response(data.response, TERMINAL.has(type));
  }

  /** A whole Response object, as a JSON answer or the last event of a stream. */
  response(response: Json, terminal: boolean): void {
    if (typeof response.id === 'string') this.outcome.responseId = response.id;
    if (isObject(response.flujo_fleet_agent)) this.outcome.mark = { ...this.outcome.mark, ...response.flujo_fleet_agent as FleetAgentMark };
    const first = !this.sawResponse;
    this.sawResponse = true;
    if (first && this.options.stopUnmarked && !this.outcome.mark) {
      this.outcome.unmarked = true;
      return;
    }
    if (!terminal) return;
    this.outcome.ended = true;
    this.outcome.status = text(response.status) || undefined;
    if (isObject(response.usage)) {
      const count = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0);
      const details = isObject(response.usage.input_tokens_details) ? response.usage.input_tokens_details : {};
      this.outcome.usage = { input: count(response.usage.input_tokens), output: count(response.usage.output_tokens), cached: count(details.cached_tokens) };
    }
    if (isObject(response.error)) {
      this.outcome.failure = { code: text(response.error.code) || undefined, message: text(response.error.message) };
    }
    for (const item of Array.isArray(response.output) ? response.output : []) {
      if (!isObject(item)) continue;
      if (item.type === 'message' && !this.streamedText) {
        const written = (Array.isArray(item.content) ? item.content : []).map(part => (isObject(part) ? text(part.text) : '')).join('');
        if (written) this.events.onText(written);
      } else if (item.type === 'mcp_call' && !this.stepIds.has(text(item.id))) {
        this.startStep(item);
        this.flushSteps();
      }
      this.item(item);
    }
    for (const item of Array.isArray(response.output) ? response.output : []) {
      if (!isObject(item) || item.type !== 'mcp_call' || typeof item.approval_request_id !== 'string') continue;
      const request = this.outcome.approvals.find(entry => entry.id === item.approval_request_id);
      if (request) request.stepId = text(item.id);
    }
    this.streamedText = true;
  }

  close(): void {
    this.flushSteps();
  }

  private startStep(item: Json): void {
    const id = text(item.id);
    if (!id || this.stepIds.has(id)) return;
    this.stepIds.add(id);
    this.pendingSteps.push({ id, name: text(item.name), server: text(item.server_label), arguments: text(item.arguments) });
  }

  private flushSteps(): void {
    if (!this.pendingSteps.length) return;
    const calls = this.pendingSteps;
    this.pendingSteps = [];
    this.events.onStepCalls(calls);
  }

  private item(item: Json): void {
    const id = text(item.id);
    if (item.type === 'mcp_call') {
      if (!id || this.finished.has(id) || (item.status !== 'completed' && item.status !== 'failed')) return;
      this.finished.add(id);
      const error = isObject(item.error) ? text(item.error.content) || text(item.error.message) : text(item.error);
      this.events.onStepResult(id, text(item.output) || (item.status === 'failed' ? `Error: ${error || 'the tool failed.'}` : ''),
        item.status === 'failed',
        typeof item.flujo_dropped === 'number' ? item.flujo_dropped : undefined);
    } else if (item.type === 'function_call') {
      const callId = text(item.call_id);
      if (!callId || this.outcome.functionCalls.some(call => call.callId === callId)) return;
      this.outcome.functionCalls.push({ callId, name: text(item.name), arguments: text(item.arguments) || '{}' });
    } else if (item.type === 'mcp_approval_request') {
      if (!id || this.outcome.approvals.some(request => request.id === id)) return;
      this.outcome.approvals.push({ id, name: text(item.name), server: text(item.server_label), arguments: text(item.arguments) });
    }
  }
}

function dataOf(block: string): Json | undefined {
  const payload = block.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
  if (!payload || payload === '[DONE]') return undefined;
  try {
    const parsed: unknown = JSON.parse(payload);
    return isObject(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Reads one answer of the other machine, as a stream of Responses events or one JSON Response, as far as it came. When
 * that machine keeps the run, a silent line counts as broken, because the same number asks for the rest.
 */
export async function readFleetResponse(response: Response, events: FleetResponseEvents, options: FleetReadOptions = {}): Promise<FleetResponseOutcome> {
  const reader = new FleetResponseReader(events, options);
  if ((response.headers.get('content-type') ?? '').includes('application/json')) {
    const body: unknown = await response.json().catch(() => undefined);
    if (isObject(body)) reader.response(body, true);
    reader.close();
    return reader.outcome;
  }
  if (!response.body) return reader.outcome;
  const stream = response.body.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  for (;;) {
    const silence = reader.outcome.mark?.kept ? setTimeout(() => { void stream.cancel().catch(() => undefined); }, SILENT_MS) : undefined;
    const { value, done } = await stream.read().catch(() => ({ value: undefined, done: true }));
    clearTimeout(silence);
    buffered = (buffered + decoder.decode(value, { stream: !done })).replace(/\r\n/g, '\n');
    for (let end = buffered.indexOf('\n\n'); end >= 0; end = buffered.indexOf('\n\n')) {
      const data = dataOf(buffered.slice(0, end));
      buffered = buffered.slice(end + 2);
      if (data) reader.event(data);
      if (reader.done) {
        await stream.cancel().catch(() => undefined);
        reader.close();
        return reader.outcome;
      }
    }
    if (done) {
      const data = buffered.trim() ? dataOf(buffered) : undefined;
      if (data) reader.event(data);
      reader.close();
      return reader.outcome;
    }
  }
}

/** An answer that refuses the request. */
export interface Refusal {
  /** The reason given, or empty. */
  said: string;
  code?: string;
  /** The code is one of FLUJO's fleet problems. */
  fleetProblem?: boolean;
  isUndelivered?: boolean;
  clockAheadMs?: number;
}

export async function refusalOf(response: Response): Promise<Refusal> {
  const text = await response.text().catch(() => '');
  try {
    const body = JSON.parse(text) as { error?: unknown; problem?: unknown };
    const error = (body.problem ?? body.error) as { message?: unknown; code?: unknown; type?: unknown; action?: unknown; detail?: unknown; clockAheadMs?: unknown; undelivered?: unknown } | string | undefined;
    if (typeof error === 'string') return { said: error };
    if (error && typeof error.message === 'string') {
      return {
        said: [error.message, error.detail, error.action].filter(part => typeof part === 'string' && part).join(' '),
        ...(typeof error.clockAheadMs === 'number' ? { clockAheadMs: error.clockAheadMs } : {}),
        ...(typeof error.code === 'string' ? { code: error.code, fleetProblem: Boolean(body.problem) || error.type === 'fleet_error' } : {}),
        ...(error.undelivered === true ? { isUndelivered: true } : {}),
      };
    }
  } catch { /* not JSON: the text itself says what went wrong */ }
  return { said: text.trim().slice(0, 400) };
}
