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
  type ResponseOutputItem,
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

export class ResponsesStreamBuilder {
  private sequence = 0;
  private readonly output: ResponseOutputItem[] = [];
  private text: OpenText | undefined;
  private readonly slots = new Map<number, ToolSlot>();
  private finishReason: string | null = null;
  private usage: ChatUsage | null = null;
  private terminated = false;

  constructor(
    private readonly context: ResponseContext,
    private readonly bindings: ToolBindings,
    private readonly exposeToolCalls: boolean,
  ) {}

  get isTerminal(): boolean {
    return this.terminated;
  }

  begin(): ResponsesEvent[] {
    const response = buildResponse(this.context, 'in_progress', []);
    return [this.emit('response.created', { response }), this.emit('response.in_progress', { response })];
  }

  accept(chunk: ChatStreamChunk): ResponsesEvent[] {
    if (this.terminated) return [];
    if (chunk.error) return this.fail({ code: chunk.error.code ?? 'server_error', message: chunk.error.message ?? 'The model reported an error.' });
    if (chunk.usage) this.usage = chunk.usage;
    const events: ResponsesEvent[] = [];
    const choice = chunk.choices?.[0];
    const content = choice?.delta?.content;
    if (typeof content === 'string' && content.length > 0) this.appendText(content, events);
    if (this.exposeToolCalls) for (const part of choice?.delta?.tool_calls ?? []) this.appendToolPart(part, events);
    if (choice?.finish_reason) this.finishReason ??= choice.finish_reason;
    return events;
  }

  finish(): ResponsesEvent[] {
    if (this.terminated) return [];
    if (this.finishReason === null) return this.fail(STREAM_ENDED_EARLY);
    const events: ResponsesEvent[] = [];
    this.closeText(events);
    this.closeTools(events);
    this.terminated = true;
    const usage = usageFromChat(this.usage);
    if (this.finishReason === 'error') {
      events.push(this.emit('response.failed', {
        response: buildResponse(this.context, 'failed', this.output, {
          usage, failure: { code: 'server_error', message: 'The model reported an error before it finished.' },
        }),
      }));
    } else if (this.finishReason === 'length') {
      events.push(this.emit('response.incomplete', {
        response: buildResponse(this.context, 'incomplete', this.output, { usage, incompleteReason: 'max_output_tokens' }),
      }));
    } else {
      events.push(this.emit('response.completed', { response: buildResponse(this.context, 'completed', this.output, { usage }) }));
    }
    return events;
  }

  fail(failure: ResponseFailure): ResponsesEvent[] {
    if (this.terminated) return [];
    const events: ResponsesEvent[] = [];
    this.closeText(events);
    this.closeTools(events);
    this.terminated = true;
    events.push(this.emit('response.failed', {
      response: buildResponse(this.context, 'failed', this.output, { usage: usageFromChat(this.usage), failure }),
    }));
    return events;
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
