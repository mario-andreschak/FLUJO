import type OpenAI from 'openai';
import { v4 as uuidv4 } from 'uuid';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { Model } from '@/shared/types/model';
import {
  FLEET_AGENT_METADATA,
  fleetMachineOf,
  type FleetAgentMark,
  type FleetAgentStatus,
  type FleetAgentStep,
  type FleetRunInfo,
  type FleetRunNotice,
} from '@/shared/fleetModels';
import { approvalSettingNow } from '@/backend/execution/flow/approvalSetting';
import { linkedMachineCaller } from '@/backend/services/fleet/fleetCaller';
import { localOrigin } from '@/backend/services/fleet/localOrigin';
import { patientFetch } from '@/backend/services/fleet/patientFetch';
import { modelCallerOf } from './modelCaller';
import { createRecordedAt } from './recordedAt';
import { observeSdkRequest, type CompletionAdapter, type CompletionInput, type CompletionResult } from './types';

/**
 * A Fleet model (#1954): a model or agent of another machine that "Use here" made usable here. It runs on that
 * machine as that machine's agent, with that machine's tools, in a conversation kept there. This adapter sends the
 * chat through this FLUJO's relay to that machine and shows what comes back as it arrives: the answer word by word
 * and each tool step that machine took. It never offers this machine's tools, so the model is never asked to run a
 * tool here.
 *
 * The wire format is Chat Completions with FLUJO's own fields (`metadata.fleetAgent`, `flujo_fleet_agent`,
 * `flujo_step`, `flujo_status`): the other machine's Responses and Messages surfaces keep no conversation, and Chat
 * Completions is what every FLUJO the relay can reach already answers. An older FLUJO ignores the request for its
 * tools and answers as a plain model call; the answer then says that machine needs an update for its tools.
 */

export class FleetModelError extends Error {
  constructor(message: string, readonly status?: number, readonly code = 'fleet_model_failed') {
    super(message);
    this.name = 'FleetModelError';
  }
}

/**
 * Why this call may not run a Fleet model, or null when it may. A Fleet model acts with this machine's link to
 * another machine, which is for the person on this machine (#1894): work a linked machine started never reaches this
 * machine's other machines through it, and an outside app's direct model call never reaches them either (see
 * `callerMayUseModel`). This also stops two machines from asking each other in a circle.
 */
export function fleetModelRefusal(input: Pick<CompletionInput, 'caller' | 'directCompletion'>): FleetModelError | null {
  const peer = linkedMachineCaller();
  if (peer) {
    return new FleetModelError(`The linked machine ${peer} started this work, and a model that runs on another machine `
      + 'of this FLUJO\'s fleet is only for the person on this machine. Use the model on the machine it runs on, or '
      + 'choose a model of this machine.', 403, 'fleet_model_not_for_linked_work');
  }
  if (modelCallerOf(input) === 'outside-app' && input.directCompletion) {
    return new FleetModelError('This model runs on another machine of this FLUJO\'s fleet. Other apps cannot use it '
      + 'here: use the model on the machine it runs on, or choose another model.', 403, 'fleet_model_not_for_outside_apps');
  }
  return null;
}

type WireMessage = OpenAI.ChatCompletionMessageParam;

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map(part => (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string'
    ? (part as { text: string }).text : '')).join('');
}

/**
 * The chat as the other machine keeps it: every user message as written and, for each turn, one answer made of the
 * texts that machine streamed (its tool steps stay there). This machine's instructions are not sent: the other
 * machine uses its own.
 */
export function fleetHistory(messages: readonly WireMessage[], ephemeralTailCount = 0): WireMessage[] {
  const durable = ephemeralTailCount > 0 ? messages.slice(0, Math.max(0, messages.length - ephemeralTailCount)) : messages;
  const history: WireMessage[] = [];
  let answer: string | null = null;
  const endAnswer = () => {
    if (answer !== null && answer.trim()) history.push({ role: 'assistant', content: answer });
    answer = null;
  };
  for (const message of durable) {
    if (message.role === 'user') {
      endAnswer();
      history.push({ role: 'user', content: message.content });
    } else if (message.role === 'assistant') {
      answer = (answer ?? '') + textOf(message.content);
    }
  }
  endAnswer();
  return history;
}

async function machineNameOf(machineId: string): Promise<string | null> {
  const { getLink, linkName } = await import('@/backend/services/fleet/links');
  const link = await getLink(machineId);
  return link ? linkName(link) : null;
}

async function refusal(response: Response, machineName: string): Promise<FleetModelError> {
  const text = await response.text().catch(() => '');
  let message = '';
  let code: string | undefined;
  try {
    const body = JSON.parse(text) as { error?: unknown; problem?: unknown };
    const error = (body.problem ?? body.error) as { message?: unknown; code?: unknown; action?: unknown } | string | undefined;
    if (typeof error === 'string') message = error;
    else if (error && typeof error.message === 'string') {
      message = typeof error.action === 'string' && error.action ? `${error.message} ${error.action}` : error.message;
      if (typeof error.code === 'string') code = error.code;
    }
  } catch { /* not JSON: the text itself says what went wrong */ }
  message ||= text.trim().slice(0, 400) || `${machineName} answered with status ${response.status}.`;
  return new FleetModelError(message, response.status, code);
}

interface StreamEvents {
  onMark(mark: FleetAgentMark): void;
  onText(text: string): void;
  onStep(step: FleetAgentStep): void;
  /** `fromFinishReason`: only a chunk's `finish_reason` said so, which never replaces the status the machine sent. */
  onStatus(status: FleetAgentStatus, fromFinishReason?: boolean): void;
}

function readChunk(chunk: Record<string, unknown>, events: StreamEvents, machineName: string): void {
  const error = chunk.error as { message?: unknown; code?: unknown } | undefined;
  if (error && typeof error === 'object') {
    throw new FleetModelError(typeof error.message === 'string' && error.message ? error.message : `${machineName} could not answer.`,
      undefined, typeof error.code === 'string' ? error.code : undefined);
  }
  if (chunk.flujo_fleet_agent && typeof chunk.flujo_fleet_agent === 'object') events.onMark(chunk.flujo_fleet_agent as FleetAgentMark);
  const choice = (chunk.choices as Array<{ delta?: { content?: unknown }; message?: { content?: unknown }; finish_reason?: unknown }> | undefined)?.[0];
  const text = choice?.delta?.content ?? choice?.message?.content;
  if (typeof text === 'string' && text) events.onText(text);
  if (chunk.flujo_step && typeof chunk.flujo_step === 'object') events.onStep(chunk.flujo_step as FleetAgentStep);
  if (typeof chunk.flujo_status === 'string') events.onStatus(chunk.flujo_status as FleetAgentStatus);
  else if (choice?.finish_reason === 'error') events.onStatus('error', true);
}

/** Reads the other machine's stream; true when it ended as a stream should, with `[DONE]`. */
async function readStream(response: Response, events: StreamEvents, machineName: string): Promise<boolean> {
  if (!response.body) return false;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  const readEvent = (block: string): boolean => {
    for (const line of block.split('\n')) {
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') return true;
      if (!data) continue;
      let parsed: unknown;
      try { parsed = JSON.parse(data); } catch { continue; }
      if (parsed && typeof parsed === 'object') readChunk(parsed as Record<string, unknown>, events, machineName);
    }
    return false;
  };
  for (;;) {
    const { value, done } = await reader.read();
    buffered += decoder.decode(value, { stream: !done }).replace(/\r\n/g, '\n');
    let end = buffered.indexOf('\n\n');
    while (end >= 0) {
      const block = buffered.slice(0, end);
      buffered = buffered.slice(end + 2);
      if (readEvent(block)) {
        await reader.cancel().catch(() => undefined);
        return true;
      }
      end = buffered.indexOf('\n\n');
    }
    if (done) return buffered.trim() ? readEvent(buffered) : false;
  }
}

/**
 * Whether the run on the other machine should ask before each tool: the "Require tool approvals" setting of this
 * conversation, read when the turn starts. The other machine then waits for the answer in its own chat.
 */
function asksBeforeTools(input: Pick<CompletionInput, 'requestToolApproval' | 'conversationId'>): boolean {
  return Boolean(input.requestToolApproval) && approvalSettingNow(input.conversationId, true);
}

/** What the chat says under an answer whose run did not simply finish on the other machine. */
function howTheRunEnded(status: FleetAgentStatus | undefined, ended: boolean): FleetRunNotice | undefined {
  if (status === 'awaiting_tool_approval') return 'awaiting-approval';
  if (status === 'stopped') return 'stopped';
  if (status === 'paused') return 'paused';
  return !status && !ended ? 'cut-off' : undefined;
}

function isModelKind(model: Model): boolean {
  if (model.fleet?.kind) return model.fleet.kind === 'model';
  return !model.name.startsWith('flow-');
}

/**
 * The other machine counts text written together with its last tool call (often the hand-off to Finish) as the
 * answer when nothing follows. The text moves from that step to the answer, so it shows once, as the answer.
 */
function answerWrittenWithLastStep(
  transcript: FlujoChatMessage[],
  lastStep: FlujoChatMessage,
  onTranscriptMessage: ((message: FlujoChatMessage) => void) | undefined,
): string {
  const text = textOf(lastStep.content);
  if (!text.trim()) return '';
  const withoutAnswer: FlujoChatMessage = { ...lastStep, content: '' };
  transcript[transcript.indexOf(lastStep)] = withoutAnswer;
  onTranscriptMessage?.(withoutAnswer);
  return text;
}

export class FleetAdapter implements CompletionAdapter {
  createStreamCompletion(input: CompletionInput): Promise<CompletionResult> {
    return this.createCompletion(input);
  }

  async createCompletion(input: CompletionInput): Promise<CompletionResult> {
    const { model, apiKey, onModelDelta, onTranscriptMessage, signal } = input;
    const refused = fleetModelRefusal(input);
    if (refused) throw refused;
    const machineId = fleetMachineOf(model);
    if (!machineId) {
      throw new FleetModelError('This model does not say which machine it runs on. Use it again from the Fleet page.', 400);
    }
    const machineName = await machineNameOf(machineId);
    if (!machineName) {
      throw new FleetModelError('This FLUJO is no longer linked with the machine this model runs on. Link it again on the Fleet page, then use the model again.', 403, 'NOT_LINKED');
    }

    const request = {
      model: model.fleet?.callAs ?? model.name,
      messages: fleetHistory(input.messages, input.ephemeralTailCount),
      stream: true,
      metadata: { [FLEET_AGENT_METADATA]: 'true', requireApproval: asksBeforeTools(input) ? 'true' : 'false' },
    };
    const namespace = `stream_fleet_${Date.now()}_${uuidv4()}`;
    const transcript: FlujoChatMessage[] = [];
    const nextMessageTime = createRecordedAt();
    let segment = 0;
    let segmentId = `${namespace}_${segment}`;
    let segmentText = '';
    let lastStep: FlujoChatMessage | undefined;
    const unanswered = new Map<string, string>();
    let mark: FleetAgentMark | undefined;
    let status: FleetAgentStatus | undefined;
    let ended = false;

    const record = (message: FlujoChatMessage) => {
      transcript.push(message);
      onTranscriptMessage?.(message);
    };
    const events: StreamEvents = {
      onMark: value => { mark = value; },
      onText: text => {
        segmentText += text;
        onModelDelta?.({ messageId: segmentId, contentDelta: text });
      },
      onStep: step => {
        if (step.type === 'tool_call' && Array.isArray(step.calls) && step.calls.length) {
          const destinations: NonNullable<FlujoChatMessage['mcpToolCalls']> = {};
          for (const call of step.calls) {
            unanswered.set(call.id, call.name);
            destinations[call.id] = call.server && call.tool
              ? { serverName: `${call.server} · ${machineName}`, toolName: call.tool }
              : { serverName: machineName, toolName: call.name };
          }
          lastStep = {
            id: segmentId,
            timestamp: nextMessageTime(),
            role: 'assistant',
            content: segmentText,
            tool_calls: step.calls.map(call => ({ id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments ?? '' } })),
            mcpToolCalls: destinations,
          };
          record(lastStep);
          segment += 1;
          segmentId = `${namespace}_${segment}`;
          segmentText = '';
        } else if (step.type === 'tool_result' && unanswered.has(step.toolCallId)) {
          unanswered.delete(step.toolCallId);
          record({ id: `${namespace}_result_${step.toolCallId}`, timestamp: nextMessageTime(), role: 'tool', tool_call_id: step.toolCallId, content: step.content ?? '' });
        }
      },
      onStatus: (value, fromFinishReason) => { if (!fromFinishReason || !status) status = value; },
    };

    await observeSdkRequest(input, { adapter: 'fleet', operation: 'fleet.chat.completions', request, wireMessages: request.messages }, async () => {
      const response = await patientFetch(`${localOrigin()}/api/fleet/machines/${machineId}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'text/event-stream', authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(request),
        ...(signal ? { signal } : {}),
      });
      if (!response.ok) throw await refusal(response, machineName);
      if ((response.headers.get('content-type') ?? '').includes('application/json')) {
        readChunk(await response.json() as Record<string, unknown>, events, machineName);
        ended = true;
      } else {
        ended = await readStream(response, events, machineName);
      }
    });
    if (status === 'error') throw new FleetModelError(`${machineName} stopped with an error before it answered.`);

    for (const [toolCallId] of unanswered) {
      record({ id: `${namespace}_result_${toolCallId}`, timestamp: nextMessageTime(), role: 'tool', tool_call_id: toolCallId,
        content: `The result of this tool stayed on ${machineName}.` });
    }
    const notice: FleetRunNotice | undefined = !mark ? (isModelKind(model) ? 'older-machine' : undefined)
      : mark.toolsOff ?? howTheRunEnded(status, ended);
    const fleetRun: FleetRunInfo = {
      machineId,
      machineName,
      ...(mark?.conversationId ? { conversationId: mark.conversationId } : {}),
      ...(notice ? { notice } : {}),
    };
    const answer = segmentText.trim() || !lastStep ? segmentText : answerWrittenWithLastStep(transcript, lastStep, onTranscriptMessage);
    record({ id: segmentId, timestamp: nextMessageTime(), role: 'assistant', content: answer, fleetRun });

    const completion: OpenAI.Chat.Completions.ChatCompletion = {
      id: `fleet_${uuidv4()}`,
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: model.name,
      choices: [{ index: 0, finish_reason: 'stop', logprobs: null, message: { role: 'assistant', content: answer || null, refusal: null } }],
    };
    return { completion, transcript, liveMessageId: segmentId, contextUsage: null };
  }
}
