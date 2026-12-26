import { isDeepStrictEqual } from 'node:util';
import type OpenAI from 'openai';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { FleetResultText, FleetRunInfo } from '@/shared/fleetModels';
import { extractText } from './messageUtils';
import { createRecordedAt } from './recordedAt';
import type { CompletionInput } from './types';

type ToolDestination = NonNullable<FlujoChatMessage['mcpToolCalls']>[string];

const isSame = (a: FlujoChatMessage, b: FlujoChatMessage): boolean =>
  isDeepStrictEqual([a.content, a.role === 'assistant' && a.tool_calls, a.fleetRun, a.toolFailed], [b.content, b.role === 'assistant' && b.tool_calls, b.fleetRun, b.toolFailed]);

/**
 * One turn with a Fleet model: what this chat sees and keeps of it, as it arrives. That machine can tell a request
 * again from its beginning, after a broken line or a restart of this FLUJO: each message then has the id it had, so
 * what is already here is not shown twice.
 */
export class FleetTurn {
  readonly transcript: FlujoChatMessage[];
  /** Grows with everything new. */
  news = 0;
  segmentText = '';
  private request = '';
  private segment = 0;
  /** The longest text heard of each segment. That machine may tell a request again and be cut off sooner. */
  private readonly heard = new Map<string, string>();
  private readonly nextMessageTime = createRecordedAt();
  private readonly unanswered = new Set<string>();

  /** `known`: what the chat has of this turn from before a restart. */
  constructor(private readonly input: CompletionInput, private readonly machineName: string, known: readonly FlujoChatMessage[] = []) {
    this.transcript = [...known];
    for (const { id, content } of known) this.heard.set(id, extractText(content));
  }

  get segmentId(): string {
    return `${this.prefix}${this.segment}`;
  }

  private get prefix(): string {
    return `stream_fleet_${this.request}_`;
  }

  /** From here on that machine tells this request from its beginning. */
  hear(request: string): void {
    this.request = request;
    this.segment = 0;
    this.segmentText = '';
  }

  resultOf(toolCallId: string): Extract<FlujoChatMessage, { role: 'tool' }> | undefined {
    return this.transcript.find((message): message is Extract<FlujoChatMessage, { role: 'tool' }> => message.role === 'tool' && message.tool_call_id === toolCallId);
  }

  text(text: string): void {
    this.segmentText += text;
    const { segmentId } = this;
    const fresh = this.segmentText.length - (this.heard.get(segmentId) ?? '').length;
    if (fresh <= 0) return;
    this.heard.set(segmentId, this.segmentText);
    this.news += 1;
    if (this.transcript.some(({ id }) => id === segmentId)) return;
    this.input.onModelDelta?.({ messageId: segmentId, contentDelta: this.segmentText.slice(-fresh) });
  }

  /** One step message: the text written before it and its tool calls. */
  step(calls: Array<{ id: string; name: string; arguments: string; destination?: ToolDestination }>): void {
    const destinations: Record<string, ToolDestination> = {};
    for (const call of calls) if (call.destination) destinations[call.id] = call.destination;
    this.record({
      id: this.segmentId,
      timestamp: this.nextMessageTime(),
      role: 'assistant',
      content: this.segmentText,
      tool_calls: calls.map(call => ({ id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments } })),
      ...(Object.keys(destinations).length ? { mcpToolCalls: destinations } : {}),
    });
    this.segment += 1;
    this.segmentText = '';
  }

  /** Tool steps the other machine took with its own tools. */
  machineSteps(calls: Array<{ id: string; name: string; server: string; arguments: string }>): void {
    const isFromEarlier = (callId: string) => this.transcript.some(({ id, mcpToolCalls }) => mcpToolCalls?.[callId] && !id.startsWith(this.prefix));
    const ofThisRequest = calls.filter(({ id }) => !isFromEarlier(id));
    for (const { id } of calls) if (!this.resultOf(id)) this.unanswered.add(id);
    if (!ofThisRequest.length) return;
    this.step(ofThisRequest.map(call => ({
      ...call,
      destination: { serverName: call.server ? `${call.server} · ${this.machineName}` : this.machineName, toolName: call.name, machine: this.machineName },
    })));
  }

  result(toolCallId: string, content: string, shown: Pick<FlujoChatMessage, 'ui' | 'fleetText' | 'toolFailed'> = {}): void {
    this.unanswered.delete(toolCallId);
    this.record({
      id: this.resultOf(toolCallId)?.id ?? `stream_fleet_result_${toolCallId}`, timestamp: this.nextMessageTime(), role: 'tool', tool_call_id: toolCallId, content,
      ...shown,
    });
  }

  machineResult(toolCallId: string, content: string, failed: boolean, dropped?: number): void {
    if (!this.isMachineStep(toolCallId)) return;
    const fleetText: FleetResultText | undefined = dropped ? { code: 'result-shortened', machineName: this.machineName, dropped } : undefined;
    this.result(toolCallId, content, { ...(fleetText ? { fleetText } : {}), ...(failed ? { toolFailed: true } : {}) });
  }

  get hasMachineSteps(): boolean {
    return this.transcript.some(({ mcpToolCalls }) => Object.values(mcpToolCalls ?? {}).some(({ machine }) => machine !== undefined));
  }

  /** Results that stayed on the other machine get a note, so every step has a result here. */
  closeSteps(): void {
    for (const toolCallId of this.unanswered) {
      this.result(toolCallId, `The result of this tool stayed on ${this.machineName}.`,
        { fleetText: { code: 'result-stayed', machineName: this.machineName } });
    }
  }

  /** The flow's handoffs the model asked for, which the flow follows after this turn. */
  handoff(calls: OpenAI.ChatCompletionMessageFunctionToolCall[]): void {
    this.record({ id: `stream_fleet_${this.request}_handoff`, timestamp: this.nextMessageTime(), role: 'assistant', content: null, tool_calls: calls });
  }

  /**
   * The other machine counts text written together with its last tool call (often the hand-off to Finish) as the
   * answer when nothing follows. The text moves from that step to the answer, so it shows once, as the answer.
   */
  answer(fleetRun: FleetRunInfo): string {
    const lastStep = this.segmentText.trim() ? undefined : this.transcript.findLast(message => message.role === 'assistant' && message.tool_calls?.length);
    const answer = lastStep ? extractText(lastStep.content) : this.segmentText;
    if (lastStep && answer.trim()) this.record({ ...lastStep, content: '' });
    this.write(answer, fleetRun);
    return answer;
  }

  /** The answer ends here before it is whole. A run that stands still there is shown also when nothing came of it. */
  breakOff(fleetRun: FleetRunInfo): void {
    this.closeSteps();
    this.segment = this.transcript.filter(({ id, role, tool_calls: calls }) => role === 'assistant' && calls && id.startsWith(this.prefix)).length;
    const content = this.heard.get(this.segmentId) ?? '';
    const standsStill = fleetRun.notice !== undefined && fleetRun.notice !== 'cut-off';
    if (content.trim() || this.transcript.length > 0 || standsStill) this.write(content, fleetRun);
  }

  private write(content: string, fleetRun: FleetRunInfo): void {
    this.record({ id: this.segmentId, timestamp: this.nextMessageTime(), role: 'assistant', content, fleetRun });
  }

  private isMachineStep(toolCallId: string): boolean {
    return this.transcript.some(({ mcpToolCalls }) => mcpToolCalls?.[toolCallId]?.machine !== undefined);
  }

  private record(message: FlujoChatMessage): void {
    const at = this.transcript.findIndex(({ id }) => id === message.id);
    const known = this.transcript[at];
    if (known && isSame(known, message)) return;
    const recorded = known ? { ...message, timestamp: known.timestamp } : message;
    if (known) this.transcript[at] = recorded;
    else this.transcript.push(recorded);
    this.news += 1;
    this.input.onTranscriptMessage?.(recorded);
  }
}
