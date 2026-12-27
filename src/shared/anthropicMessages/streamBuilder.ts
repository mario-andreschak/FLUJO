import type { ChatStreamChunk, ResponsesEvent } from '../openaiResponses/streamBuilder';
import type { SseBuilder } from '../openaiResponses/sseStream';
import type { ToolBindings } from '../openaiResponses/toolBindings';
import { StopSequences } from './stopSequences';
import { newMessageId, stopReason, toolInput, toolUseName, usageFromChat, type ChatUsage } from './wire';

export const MESSAGES_PING_FRAME = 'event: ping\ndata: {"type":"ping"}\n\n';

interface ToolSlot {
  chatIndex: number;
  callId: string | undefined;
  name: string;
  argumentsJson: string;
}

const STREAM_ENDED_EARLY = 'The model stream ended before it finished.';

export class MessagesStreamBuilder implements SseBuilder {
  private readonly id = newMessageId('msg');
  private nextIndex = 0;
  private openText: number | undefined;
  private readonly slots = new Map<number, ToolSlot>();
  private toolUses = 0;
  private finishReason: string | null = null;
  private usage: ChatUsage | null = null;
  private terminated = false;
  private readonly stop: StopSequences;

  constructor(
    private readonly model: string,
    private readonly bindings: ToolBindings,
    stopSequences: readonly string[] = [],
  ) {
    this.stop = new StopSequences(stopSequences);
  }

  get isTerminal(): boolean {
    return this.terminated;
  }

  begin(): ResponsesEvent[] {
    return [this.emit('message_start', {
      message: {
        id: this.id, type: 'message', role: 'assistant', model: this.model, content: [],
        stop_reason: null, stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      },
    })];
  }

  accept(chunk: ChatStreamChunk): ResponsesEvent[] {
    if (this.terminated) return [];
    if (chunk.error) return this.fail({ code: chunk.error.code ?? 'api_error', message: chunk.error.message ?? 'The model reported an error.' });
    if (chunk.usage) this.usage = chunk.usage;
    const events: ResponsesEvent[] = [];
    const choice = chunk.choices?.[0];
    const content = choice?.delta?.content;
    if (typeof content === 'string') this.appendText(this.stop.push(content), events);
    if (this.stop.reached === null) for (const part of choice?.delta?.tool_calls ?? []) this.appendToolPart(part, events);
    if (choice?.finish_reason) this.finishReason ??= choice.finish_reason;
    return events;
  }

  finish(): ResponsesEvent[] {
    if (this.terminated) return [];
    if (this.stop.reached === null && this.finishReason === null) return this.fail({ code: 'api_error', message: STREAM_ENDED_EARLY });
    if (this.stop.reached === null && this.finishReason === 'error') return this.fail({ code: 'api_error', message: 'The model reported an error before it finished.' });
    const events: ResponsesEvent[] = [];
    this.closeText(events);
    this.closeTools(events);
    this.terminated = true;
    events.push(
      this.emit('message_delta', {
        delta: {
          stop_reason: this.stop.reached !== null ? 'stop_sequence' : stopReason(this.finishReason, this.toolUses > 0),
          stop_sequence: this.stop.reached,
        },
        usage: usageFromChat(this.usage),
      }),
      this.emit('message_stop', {}),
    );
    return events;
  }

  fail(failure: { code: string; message: string }): ResponsesEvent[] {
    if (this.terminated) return [];
    this.terminated = true;
    return [this.emit('error', { error: { type: failure.code === 'overloaded_error' ? 'overloaded_error' : 'api_error', message: failure.message } })];
  }

  private emit(event: string, data: Record<string, unknown>): ResponsesEvent {
    return { event, data: { type: event, ...data } };
  }

  private appendText(delta: string, events: ResponsesEvent[]): void {
    if (delta.length === 0) return;
    this.closeTools(events);
    if (this.openText === undefined) {
      this.openText = this.nextIndex++;
      events.push(this.emit('content_block_start', { index: this.openText, content_block: { type: 'text', text: '' } }));
    }
    events.push(this.emit('content_block_delta', { index: this.openText, delta: { type: 'text_delta', text: delta } }));
  }

  private closeText(events: ResponsesEvent[]): void {
    this.appendText(this.stop.rest(), events);
    if (this.openText === undefined) return;
    events.push(this.emit('content_block_stop', { index: this.openText }));
    this.openText = undefined;
  }

  private appendToolPart(
    part: { index?: number; id?: string; function?: { name?: string; arguments?: string } },
    events: ResponsesEvent[],
  ): void {
    this.closeText(events);
    const chatIndex = part.index ?? 0;
    let slot = this.slots.get(chatIndex);
    if (!slot) {
      slot = { chatIndex, callId: undefined, name: '', argumentsJson: '' };
      this.slots.set(chatIndex, slot);
    }
    if (part.id && !slot.callId) slot.callId = part.id;
    if (part.function?.name) slot.name += part.function.name;
    slot.argumentsJson += part.function?.arguments ?? '';
  }

  private closeTools(events: ResponsesEvent[]): void {
    if (this.slots.size === 0) return;
    const slots = [...this.slots.values()].sort((a, b) => a.chatIndex - b.chatIndex);
    this.slots.clear();
    for (const slot of slots) {
      if (!slot.name) continue;
      const index = this.nextIndex++;
      this.toolUses++;
      events.push(
        this.emit('content_block_start', {
          index,
          content_block: { type: 'tool_use', id: slot.callId || newMessageId('toolu'), ...toolUseName(this.bindings.resolve(slot.name)), input: {} },
        }),
        this.emit('content_block_delta', {
          index,
          delta: { type: 'input_json_delta', partial_json: JSON.stringify(toolInput(slot.argumentsJson)) },
        }),
        this.emit('content_block_stop', { index }),
      );
    }
  }
}
