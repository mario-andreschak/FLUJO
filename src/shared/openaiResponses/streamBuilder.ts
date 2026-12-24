import type { FleetAgentMark, FleetAgentStatus, FleetAgentStep } from '@/shared/fleetModels';
import type { ModelContextUsage } from '@/shared/types/model/contextUsage';
import { FleetStepItems, type FleetApprovalCall, type OpenFleetStep } from './fleetSteps';
import { messageItem, toolCallItem, type ToolCallOutputItem } from './outputItems';
import { customToolInput, type ToolBindings } from './toolBindings';
import {
  buildResponse,
  newResponseId,
  usageFromChat,
  type ChatUsage,
  type MessageOutputItem,
  type ResponseContext,
  type ResponseFailure,
  type ResponseFleetAgent,
  type ResponseObject,
  type ResponseOutputItem,
  type ResponseStatus,
} from './wire';

export interface ChatStreamChunk {
  choices?: Array<{
    delta?: {
      content?: string | null;
      tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }> | null;
    } | null;
    finish_reason?: string | null;
  }>;
  usage?: ChatUsage | null;
  error?: { message?: string; code?: string; type?: string };
  /** A Fleet run (#1954): the mark of the machine that runs it, its tool steps, approvals and how it stands. */
  flujo_fleet_agent?: FleetAgentMark;
  flujo_step?: FleetAgentStep;
  flujo_approval?: { calls?: FleetApprovalCall[] };
  flujo_status?: FleetAgentStatus;
}

export interface ResponsesStreamOptions {
  /**
   * The answer runs a model as this machine's agent for a linked machine (#1954): its tool steps become `mcp_call`
   * items, its approvals `mcp_approval_request` items, and every Response carries `flujo_fleet_agent`.
   */
  fleet?: {
    mark?: FleetAgentMark;
    openSteps?: readonly OpenFleetStep[];
    /** What the run used while this response lasted, read when it ends (a run's chunks carry no usage). */
    measure?: () => { usage?: ChatUsage; contextUsage?: ModelContextUsage } | undefined;
  };
  /** Called once with the final Response, and the Fleet steps still without a result, when the stream ends. */
  onTerminal?(response: ResponseObject, openSteps: OpenFleetStep[]): void | Promise<void>;
}

export interface ResponsesEvent {
  event: string;
  data: Record<string, unknown>;
}

interface OpenText {
  item: MessageOutputItem;
  outputIndex: number;
  text: string;
}

interface ToolSlot {
  chatIndex: number;
  callId: string | undefined;
  name: string;
  argumentsJson: string;
  sentArguments: number;
  open?: { item: ToolCallOutputItem; outputIndex: number; custom: boolean };
}

const STREAM_ENDED_EARLY: ResponseFailure = { code: 'server_error', message: 'The model stream ended before it finished.' };

/** How a Fleet run that stands at this status ends its response. */
const FLEET_ENDS: Record<FleetAgentStatus, { status: 'completed' | 'incomplete' | 'failed'; incompleteReason?: string }> = {
  completed: { status: 'completed' },
  awaiting_caller_tools: { status: 'completed' },
  awaiting_tool_approval: { status: 'completed' },
  paused: { status: 'incomplete', incompleteReason: 'paused' },
  stopped: { status: 'incomplete', incompleteReason: 'stopped' },
  error: { status: 'failed' },
};

export class ResponsesStreamBuilder {
  private sequence = 0;
  private readonly output: ResponseOutputItem[] = [];
  private text: OpenText | undefined;
  private readonly slots = new Map<number, ToolSlot>();
  private finishReason: string | null = null;
  private usage: ChatUsage | null = null;
  private terminated = false;
  private readonly fleetSteps: FleetStepItems | undefined;
  private fleetMark: FleetAgentMark | undefined;
  private fleetStatus: FleetAgentStatus | undefined;
  private fleetContext: ModelContextUsage | undefined;
  private failure: ResponseFailure | undefined;
  private pending: ResponsesEvent[] = [];
  private terminalSettled: Promise<void> = Promise.resolve();

  constructor(
    private readonly context: ResponseContext,
    private readonly bindings: ToolBindings,
    private readonly exposeToolCalls: boolean,
    private readonly options: ResponsesStreamOptions = {},
  ) {
    if (options.fleet) {
      this.fleetMark = options.fleet.mark;
      this.fleetSteps = new FleetStepItems({
        emit: (event, data) => this.pending.push(this.emit(event, data)),
        add: item => this.output.push(item) - 1,
        replace: (outputIndex, item) => { this.output[outputIndex] = item; },
      }, options.fleet.openSteps);
    }
  }

  get isTerminal(): boolean {
    return this.terminated;
  }

  begin(): ResponsesEvent[] {
    const response = this.response('in_progress');
    return [this.emit('response.created', { response }), this.emit('response.in_progress', { response })];
  }

  accept(chunk: ChatStreamChunk): ResponsesEvent[] {
    if (this.terminated) return [];
    if (chunk.error) return this.fail({ code: chunk.error.code ?? 'server_error', message: chunk.error.message ?? 'The model reported an error.' });
    if (chunk.usage) this.usage = chunk.usage;
    const events: ResponsesEvent[] = [];
    if (this.fleetSteps && chunk.flujo_fleet_agent && typeof chunk.flujo_fleet_agent === 'object') {
      this.fleetMark = { ...this.fleetMark, ...chunk.flujo_fleet_agent };
    }
    const choice = chunk.choices?.[0];
    const content = choice?.delta?.content;
    if (typeof content === 'string' && content.length > 0) this.appendText(content, events);
    if (this.exposeToolCalls) for (const part of choice?.delta?.tool_calls ?? []) this.appendToolPart(part, events);
    if (this.fleetSteps) this.acceptFleet(chunk, events);
    if (choice?.finish_reason) this.finishReason ??= choice.finish_reason;
    return events;
  }

  private acceptFleet(chunk: ChatStreamChunk, events: ResponsesEvent[]): void {
    const steps = this.fleetSteps!;
    if (chunk.flujo_step && typeof chunk.flujo_step === 'object') {
      this.closeText(events);
      this.closeTools(events);
      steps.accept(chunk.flujo_step);
    }
    if (Array.isArray(chunk.flujo_approval?.calls)) {
      this.closeText(events);
      steps.askApproval(chunk.flujo_approval.calls);
    }
    if (typeof chunk.flujo_status === 'string') this.fleetStatus = chunk.flujo_status;
    events.push(...this.pending);
    this.pending = [];
  }

  finish(): ResponsesEvent[] {
    if (this.terminated) return [];
    if (this.finishReason === null && !this.fleetStatus) return this.fail(STREAM_ENDED_EARLY);
    const fleetEnd = this.fleetStatus ? FLEET_ENDS[this.fleetStatus] : undefined;
    if (this.finishReason === 'error' && !fleetEnd) {
      return this.end('failed', { code: 'server_error', message: 'The model reported an error before it finished.' });
    }
    if (fleetEnd?.status === 'failed') {
      return this.end('failed', { code: 'server_error', message: 'The run on this machine stopped with an error before it answered.' });
    }
    if (fleetEnd) return this.end(fleetEnd.status, undefined, fleetEnd.incompleteReason);
    return this.finishReason === 'length' ? this.end('incomplete', undefined, 'max_output_tokens') : this.end('completed');
  }

  fail(failure: ResponseFailure): ResponsesEvent[] {
    if (this.terminated) return [];
    if (this.fleetSteps) this.fleetStatus = 'error';
    return this.end('failed', failure);
  }

  private end(status: Exclude<ResponseStatus, 'in_progress' | 'cancelled'>, failure?: ResponseFailure, incompleteReason?: string): ResponsesEvent[] {
    const events: ResponsesEvent[] = [];
    this.closeText(events);
    this.closeTools(events);
    const openSteps = this.fleetSteps?.closeOpen() ?? [];
    const measured = this.options.fleet?.measure?.();
    if (!this.usage && measured?.usage) this.usage = measured.usage;
    if (measured?.contextUsage) this.fleetContext = measured.contextUsage;
    events.push(...this.pending);
    this.pending = [];
    this.terminated = true;
    if (failure) this.failure = failure;
    const response = this.response(status, { usage: usageFromChat(this.usage), failure: this.failure, incompleteReason });
    events.push(this.emit(`response.${status}`, { response }));
    this.terminalSettled = Promise.resolve(this.options.onTerminal?.(response, openSteps));
    return events;
  }

  settle(): Promise<void> {
    return this.terminalSettled;
  }

  private response(status: ResponseStatus, details: Parameters<typeof buildResponse>[3] = {}): ResponseObject {
    return buildResponse(this.context, status, this.output, { ...details, ...this.fleetAgent() });
  }

  private fleetAgent(): { fleetAgent?: ResponseFleetAgent } {
    if (!this.fleetSteps || (!this.fleetMark && !this.fleetStatus)) return {};
    return { fleetAgent: {
      ...this.fleetMark,
      ...(this.fleetStatus ? { status: this.fleetStatus } : {}),
      ...(this.fleetContext ? { contextUsage: this.fleetContext } : {}),
    } };
  }

  private emit(event: string, data: Record<string, unknown>): ResponsesEvent {
    return { event, data: { type: event, ...data, sequence_number: this.sequence++ } };
  }

  private appendText(delta: string, events: ResponsesEvent[]): void {
    this.closeTools(events);
    if (!this.text) {
      const item = messageItem('', 'in_progress');
      const outputIndex = this.output.length;
      this.output.push(item);
      this.text = { item, outputIndex, text: '' };
      events.push(
        this.emit('response.output_item.added', { output_index: outputIndex, item }),
        this.emit('response.content_part.added', {
          item_id: item.id, output_index: outputIndex, content_index: 0,
          part: { type: 'output_text', text: '', annotations: [] },
        }),
      );
    }
    this.text.text += delta;
    events.push(this.emit('response.output_text.delta', {
      item_id: this.text.item.id, output_index: this.text.outputIndex, content_index: 0, delta, logprobs: [],
    }));
  }

  private closeText(events: ResponsesEvent[]): void {
    const open = this.text;
    if (!open) return;
    this.text = undefined;
    const done = messageItem(open.text, 'completed', open.item.id);
    this.output[open.outputIndex] = done;
    events.push(
      this.emit('response.output_text.done', {
        item_id: done.id, output_index: open.outputIndex, content_index: 0, text: open.text, logprobs: [],
      }),
      this.emit('response.content_part.done', {
        item_id: done.id, output_index: open.outputIndex, content_index: 0, part: done.content[0],
      }),
      this.emit('response.output_item.done', { output_index: open.outputIndex, item: done }),
    );
  }

  private appendToolPart(
    part: { index?: number; id?: string; function?: { name?: string; arguments?: string } },
    events: ResponsesEvent[],
  ): void {
    this.closeText(events);
    const chatIndex = part.index ?? 0;
    let slot = this.slots.get(chatIndex);
    if (!slot) {
      slot = { chatIndex, callId: undefined, name: '', argumentsJson: '', sentArguments: 0 };
      this.slots.set(chatIndex, slot);
    }
    if (part.id && !slot.callId) slot.callId = part.id;
    if (part.function?.name) slot.name += part.function.name;
    const argumentsDelta = part.function?.arguments ?? '';
    slot.argumentsJson += argumentsDelta;
    if (!slot.open && slot.name && argumentsDelta.length > 0) this.openTool(slot, events);
    if (slot.open && !slot.open.custom) {
      const delta = slot.argumentsJson.slice(slot.sentArguments);
      slot.sentArguments = slot.argumentsJson.length;
      if (delta.length > 0) {
        events.push(this.emit('response.function_call_arguments.delta', {
          item_id: slot.open.item.id, output_index: slot.open.outputIndex, delta,
        }));
      }
    }
  }

  private openTool(slot: ToolSlot, events: ResponsesEvent[]): void {
    const callId = slot.callId ?? newResponseId('call');
    slot.callId = callId;
    const item = toolCallItem(this.bindings, slot.name, callId, '', 'in_progress');
    const outputIndex = this.output.length;
    this.output.push(item);
    slot.open = { item, outputIndex, custom: item.type === 'custom_tool_call' };
    events.push(this.emit('response.output_item.added', { output_index: outputIndex, item }));
  }

  private closeTools(events: ResponsesEvent[]): void {
    if (this.slots.size === 0) return;
    const slots = [...this.slots.values()].sort((a, b) => a.chatIndex - b.chatIndex);
    this.slots.clear();
    for (const slot of slots) {
      if (!slot.open && slot.name) this.openTool(slot, events);
      if (!slot.open) continue;
      const { item, outputIndex, custom } = slot.open;
      const done = toolCallItem(this.bindings, slot.name, slot.callId, slot.argumentsJson, 'completed', item.id);
      this.output[outputIndex] = done;
      if (done.type === 'custom_tool_call') {
        const input = customToolInput(slot.argumentsJson);
        if (input.length > 0 && custom) {
          events.push(this.emit('response.custom_tool_call_input.delta', { item_id: done.id, output_index: outputIndex, delta: input }));
        }
        events.push(this.emit('response.custom_tool_call_input.done', { item_id: done.id, output_index: outputIndex, input: done.input }));
      } else {
        events.push(this.emit('response.function_call_arguments.done', {
          item_id: done.id, output_index: outputIndex, name: done.name, arguments: done.arguments,
        }));
      }
      events.push(this.emit('response.output_item.done', { output_index: outputIndex, item: done }));
    }
  }
}
