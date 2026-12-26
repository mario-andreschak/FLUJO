import { isHandoffToolName } from '@/shared/utils/handoffNaming';
import type OpenAI from 'openai';
import { v4 as uuidv4 } from 'uuid';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { FleetErrorCode } from '@/shared/types/fleet';
import { toolCallOfApprovalRequest } from '@/shared/openaiResponses/fleetSteps';
import { MODEL_FAILURE_PREFIX } from '@/shared/types/execution/errors';
import type { Model } from '@/shared/types/model';
import { LOCKED_ERROR_CODE } from '@/utils/encryption/lockGate';
import {
  FLEET_AGENT_METADATA,
  FLEET_CALLER_TOOLS_SINCE,
  FLEET_RUN_FAILED,
  OLDER_MACHINE_TOOL_REFUSAL,
  fleetMachineOf,
  type FleetAgentStatus,
  type FleetErrorText,
  type FleetResultText,
  type FleetRunInfo,
  type FleetRunNotice,
} from '@/shared/fleetModels';
import { approvalLevelNow } from '@/backend/execution/flow/approvalSetting';
import { ToolApprovalUnavailableError } from '@/backend/execution/flow/toolApprovalGate';
import { linkedMachineCaller } from '@/backend/services/fleet/fleetCaller';
import { localOrigin } from '@/backend/services/fleet/localOrigin';
import { patientFetch } from '@/backend/services/fleet/patientFetch';
import { assertEveryToolCanRun, runCallerTool } from './fleetCallerTools';
import { FleetModelError } from './fleetModelError';
import { readFleetResponse, type FleetApprovalRequest, type FleetFunctionCall, type FleetResponseOutcome } from './fleetResponsesClient';
import { modelCallerOf } from './modelCaller';
import { buildProviderToolNameTranslation, translateToolsForProvider } from './providerToolNames';
import { createRecordedAt } from './recordedAt';
import { observeSdkRequest, type CompletionAdapter, type CompletionInput, type CompletionResult } from './types';

/**
 * A Fleet model (#1954): a model or agent of another machine that "Use here" made usable here. It runs on that
 * machine as that machine's agent, with that machine's tools, in a conversation kept there. This adapter talks to
 * that machine over the Responses API, through this FLUJO's relay (`/api/fleet/machines/<id>/v1/responses`), and
 * shows what comes back as it arrives: the answer word by word and each tool step that machine took.
 *
 * The tools this chat offers travel along as function tools. When the model there calls one, the call comes back
 * here, runs here (or with whoever offered it), and its result goes back with `previous_response_id`; when that
 * machine no longer keeps the response, the whole turn is sent again. An approval that machine waits for is put in
 * front of a person in this chat, whatever this chat's own approval setting, and answered with
 * `mcp_approval_response`; with nobody here to ask, the run there keeps waiting for its own chat. A turn that ends
 * here while that machine waits for this one (Stop, or a failure here) cancels the response there.
 */

/**
 * Why this call may not run a Fleet model, or null when it may. A Fleet model acts with this machine's link to
 * another machine, which is for the person on this machine (#1894): work a linked machine started never reaches this
 * machine's other machines through it, and an outside app's direct model call never reaches them either (see
 * `callerMayUseModel`). This also stops two machines from asking each other in a circle.
 */
export function fleetModelRefusal(input: Pick<CompletionInput, 'caller' | 'directCompletion'>): FleetModelError | null {
  const peer = linkedMachineCaller();
  if (peer) {
    return new FleetModelError(`The connected machine ${peer} started this work, and a model that runs on another machine `
      + 'of this FLUJO\'s fleet is only for the person on this machine. Use the model on the machine it runs on, or '
      + 'choose a model of this machine.', { code: 'not-for-linked-work' }, 403, 'fleet_model_not_for_linked_work');
  }
  if (modelCallerOf(input) === 'outside-app' && input.directCompletion) {
    return new FleetModelError('This model runs on another machine of this FLUJO\'s fleet. Other apps cannot use it '
      + 'here: use the model on the machine it runs on, or choose another model.', { code: 'not-for-outside-apps' }, 403, 'fleet_model_not_for_outside_apps');
  }
  return null;
}

type WireMessage = OpenAI.ChatCompletionMessageParam;
type Json = Record<string, unknown>;
type ToolDestination = NonNullable<FlujoChatMessage['mcpToolCalls']>[string];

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

/** The person's message as Responses content: text, and pictures by their address. */
function userContent(content: WireMessage['content']): Json[] {
  if (typeof content === 'string') return [{ type: 'input_text', text: content }];
  return (Array.isArray(content) ? content : []).flatMap((part): Json[] => {
    if (part.type === 'text') return [{ type: 'input_text', text: part.text }];
    if (part.type === 'image_url') return [{ type: 'input_image', image_url: part.image_url.url, detail: part.image_url.detail ?? 'auto' }];
    return [];
  });
}

/** `fleetHistory` as Responses message items. */
export function fleetInput(messages: readonly WireMessage[], ephemeralTailCount = 0): Json[] {
  return fleetHistory(messages, ephemeralTailCount).map(message => (message.role === 'user'
    ? { type: 'message', role: 'user', content: userContent(message.content) }
    : { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: textOf(message.content) }] }));
}

/** The tools this chat offers, as Responses function tools. */
function fleetTools(tools: CompletionInput['tools']): Json[] {
  return (tools ?? []).filter(tool => tool.type === 'function').map(({ function: { name, description, parameters } }) => ({
    type: 'function',
    name,
    ...(description ? { description } : {}),
    parameters: parameters ?? { type: 'object', properties: {} },
  }));
}

interface MachineThere { id: string; name: string; flujoVersion?: string }

async function linkedMachine(machineId: string): Promise<MachineThere> {
  const { getLink, linkName } = await import('@/backend/services/fleet/links');
  const link = await getLink(machineId, { includeRevoked: true });
  if (link && !link.revokedAt) return { id: machineId, name: linkName(link), flujoVersion: link.card?.flujoVersion };
  const said = 'This FLUJO is no longer linked with the machine this model runs on. Link it again on the page Machines.';
  throw new FleetModelError(said, {
    code: 'fleet-problem', problem: 'NOT_LINKED', machineId, said, ...(link ? { machineName: linkName(link) } : {}),
  }, 403, 'NOT_LINKED');
}

interface Refusal {
  /** The reason given, or empty. */
  said: string;
  code?: string;
  /** The code is one of FLUJO's fleet problems. */
  fleetProblem?: boolean;
  clockAheadMs?: number;
}

async function refusalOf(response: Response): Promise<Refusal> {
  const text = await response.text().catch(() => '');
  try {
    const body = JSON.parse(text) as { error?: unknown; problem?: unknown };
    const error = (body.problem ?? body.error) as { message?: unknown; code?: unknown; type?: unknown; action?: unknown; detail?: unknown; clockAheadMs?: unknown } | string | undefined;
    if (typeof error === 'string') return { said: error };
    if (error && typeof error.message === 'string') {
      return {
        said: [error.message, error.detail, error.action].filter(part => typeof part === 'string' && part).join(' '),
        ...(typeof error.clockAheadMs === 'number' ? { clockAheadMs: error.clockAheadMs } : {}),
        ...(typeof error.code === 'string' ? { code: error.code, fleetProblem: Boolean(body.problem) || error.type === 'fleet_error' } : {}),
      };
    }
  } catch { /* not JSON: the text itself says what went wrong */ }
  return { said: text.trim().slice(0, 400) };
}

/** Refusals of the other machine that have their own words here, by its code. */
const REFUSAL_TEXTS: ReadonlyMap<string | undefined, 'not-offered' | 'tools-not-ready' | 'approval-gone' | 'locked'> = new Map([
  ['model_not_found', 'not-offered'],
  ['flow_not_found', 'not-offered'],
  ['fleet_agent_unavailable', 'tools-not-ready'],
  ['fleet_run_ended', 'approval-gone'],
  [LOCKED_ERROR_CODE, 'locked'],
]);

function errorTextOf({ said, code, fleetProblem, clockAheadMs }: Refusal, { id: machineId, name: machineName }: MachineThere): FleetErrorText {
  if (fleetProblem) return { code: 'fleet-problem', problem: code as FleetErrorCode, machineId, machineName, ...(clockAheadMs === undefined ? {} : { clockAheadMs }), said };
  const known = REFUSAL_TEXTS.get(code);
  return known ? { code: known, machineId, machineName } : { code: 'refused', machineId, machineName, ...(said ? { said } : {}) };
}

/** The other machine no longer keeps the response to continue (or never kept any): send the whole turn instead. */
const SEND_WHOLE_TURN = new Set(['previous_response_not_found', 'previous_response_id_not_supported']);

/**
 * When the run on the other machine asks: the level of this conversation, read when the turn starts. The approvals it
 * asks for are answered in this chat. A machine that does not know `approvalLevel` yet asks before everything instead.
 */
function levelThere(input: Pick<CompletionInput, 'approvalLevel' | 'conversationId'>): Json {
  const level = approvalLevelNow(input.conversationId, input.approvalLevel ?? 'never');
  return { requireApproval: level === 'never' ? 'false' : 'true', ...(level === 'matters' ? { approvalLevel: level } : {}) };
}

/** What the chat says under an answer whose run did not simply finish on the other machine. */
function howTheRunEnded(status: FleetAgentStatus | undefined): FleetRunNotice | undefined {
  if (status === 'awaiting_tool_approval') return 'awaiting-approval';
  if (status === 'stopped') return 'stopped';
  return status === 'paused' ? 'paused' : undefined;
}

function isModelKind(model: Model): boolean {
  if (model.fleet?.kind) return model.fleet.kind === 'model';
  return !model.name.startsWith('flow-');
}

function argumentsOf(json: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(json || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

/** How long Stop waits for the other machine to hear that a response it keeps is cancelled. */
const CANCEL_WAIT_MS = 60_000;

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

/** One turn with a Fleet model: what this chat sees and keeps of it, as it arrives. */
class FleetTurn {
  readonly transcript: FlujoChatMessage[] = [];
  private readonly namespace = `stream_fleet_${Date.now()}_${uuidv4()}`;
  private readonly nextMessageTime = createRecordedAt();
  private segment = 0;
  segmentId = `${this.namespace}_0`;
  segmentText = '';
  lastStep: FlujoChatMessage | undefined;
  private readonly recordedSteps = new Set<string>();
  readonly unanswered = new Map<string, string>();

  constructor(private readonly input: CompletionInput, private readonly machineName: string) {}

  record(message: FlujoChatMessage): void {
    this.transcript.push(message);
    this.input.onTranscriptMessage?.(message);
  }

  text(text: string): void {
    this.segmentText += text;
    this.input.onModelDelta?.({ messageId: this.segmentId, contentDelta: text });
  }

  /** One step message: the text written before it and its tool calls. */
  step(calls: Array<{ id: string; name: string; arguments: string; destination?: ToolDestination }>): void {
    const destinations: Record<string, ToolDestination> = {};
    for (const call of calls) if (call.destination) destinations[call.id] = call.destination;
    this.lastStep = {
      id: this.segmentId,
      timestamp: this.nextMessageTime(),
      role: 'assistant',
      content: this.segmentText,
      tool_calls: calls.map(call => ({ id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments } })),
      ...(Object.keys(destinations).length ? { mcpToolCalls: destinations } : {}),
    };
    this.record(this.lastStep);
    this.segment += 1;
    this.segmentId = `${this.namespace}_${this.segment}`;
    this.segmentText = '';
  }

  /** Tool steps the other machine took with its own tools. */
  machineSteps(calls: Array<{ id: string; name: string; server: string; arguments: string }>): void {
    const fresh = calls.filter(call => !this.recordedSteps.has(call.id));
    if (!fresh.length) return;
    for (const call of fresh) {
      this.recordedSteps.add(call.id);
      this.unanswered.set(call.id, call.name);
    }
    this.step(fresh.map(call => ({
      ...call,
      destination: { serverName: call.server ? `${call.server} · ${this.machineName}` : this.machineName, toolName: call.name, machine: this.machineName },
    })));
  }

  result(toolCallId: string, content: string, shown: Pick<FlujoChatMessage, 'ui' | 'fleetText' | 'toolFailed'> = {}): void {
    this.unanswered.delete(toolCallId);
    this.record({
      id: `${this.namespace}_result_${toolCallId}`, timestamp: this.nextMessageTime(), role: 'tool', tool_call_id: toolCallId, content,
      ...shown,
    });
  }

  machineResult(toolCallId: string, content: string, failed: boolean, dropped?: number): void {
    if (!this.unanswered.has(toolCallId)) return;
    const fleetText: FleetResultText | undefined = dropped ? { code: 'result-shortened', machineName: this.machineName, dropped } : undefined;
    this.result(toolCallId, content, { ...(fleetText ? { fleetText } : {}), ...(failed ? { toolFailed: true } : {}) });
  }

  /** Results that stayed on the other machine get a note, so every step has a result here. */
  closeSteps(): void {
    for (const [toolCallId] of this.unanswered) {
      this.result(toolCallId, `The result of this tool stayed on ${this.machineName}.`,
        { fleetText: { code: 'result-stayed', machineName: this.machineName } });
    }
  }

  /** The flow's handoffs the model asked for, which the flow follows after this turn. */
  handoff(calls: OpenAI.ChatCompletionMessageFunctionToolCall[]): void {
    this.record({ id: `${this.namespace}_handoff`, timestamp: this.nextMessageTime(), role: 'assistant', content: null, tool_calls: calls });
  }

  answer(fleetRun: FleetRunInfo): string {
    const answer = this.segmentText.trim() || !this.lastStep
      ? this.segmentText
      : answerWrittenWithLastStep(this.transcript, this.lastStep, this.input.onTranscriptMessage);
    this.record({ id: this.segmentId, timestamp: this.nextMessageTime(), role: 'assistant', content: answer, fleetRun });
    return answer;
  }
}

export class FleetAdapter implements CompletionAdapter {
  createStreamCompletion(input: CompletionInput): Promise<CompletionResult> {
    return this.createCompletion(input);
  }

  async createCompletion(input: CompletionInput): Promise<CompletionResult> {
    const { model, signal } = input;
    let { apiKey } = input;
    const refused = fleetModelRefusal(input);
    if (refused) throw refused;
    const machineId = fleetMachineOf(model);
    if (!machineId) {
      throw new FleetModelError('This model does not say which machine it runs on. Use it again on the page Machines.', { code: 'no-machine' }, 400);
    }
    const machine = await linkedMachine(machineId);
    assertEveryToolCanRun(input);
    const machineName = machine.name;
    const toolNames = buildProviderToolNameTranslation(input.tools, input.toolNameMap);
    const tools = fleetTools(translateToolsForProvider(input.tools, toolNames));
    const base: Json = {
      model: model.fleet?.callAs ?? model.name,
      ...(tools.length ? { tools, parallel_tool_calls: true } : {}),
      stream: true,
      metadata: { [FLEET_AGENT_METADATA]: 'true', ...levelThere(input) },
    };
    const history = fleetInput(input.messages, input.ephemeralTailCount);
    // An agent on an older machine runs without the tools this chat offers: stop as soon as its answer begins.
    const needsMark = tools.length > 0 && !isModelKind(model);
    const turn = new FleetTurn(input, machineName);
    const turnItems: Json[] = [];
    const handoffs: Array<{ id: string; name: string; args: Record<string, unknown> }> = [];
    let mark: FleetResponseOutcome['mark'];
    let waitingThere: string | undefined;
    const used = { input: 0, output: 0, cached: 0, reported: false };
    const count = (outcome: FleetResponseOutcome) => {
      if (!outcome.usage) return;
      used.reported = true;
      used.input += outcome.usage.input;
      used.output += outcome.usage.output;
      used.cached += outcome.usage.cached;
    };

    const send = async (body: Json): Promise<FleetResponseOutcome> => observeSdkRequest(input,
      { adapter: 'fleet', operation: 'fleet.responses', request: body, wireMessages: fleetHistory(input.messages, input.ephemeralTailCount) },
      async () => {
        const ask = () => patientFetch(`${localOrigin()}/api/fleet/machines/${machineId}/v1/responses`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'text/event-stream', authorization: `Bearer ${apiKey}` },
          body: JSON.stringify(body),
          ...(signal ? { signal } : {}),
        });
        let response = await ask();
        let refusal = response.ok ? undefined : await refusalOf(response);
        if (refusal?.code === 'NOT_USED_HERE') {
          const { renewKeyOfModel } = await import('@/backend/services/fleet/use');
          apiKey = await renewKeyOfModel(machineId, model.id);
          response = await ask();
          refusal = response.ok ? undefined : await refusalOf(response);
        }
        if (refusal) throw this.refusal(response.status, refusal, machine, tools.length > 0);
        waitingThere = undefined;
        const outcome = await readFleetResponse(response, {
          onText: text => turn.text(text),
          onStepCalls: calls => turn.machineSteps(calls),
          onStepResult: (id, output, failed, dropped) => turn.machineResult(id, output, failed, dropped),
        }, { stopUnmarked: needsMark });
        signal?.throwIfAborted();
        if (outcome.unmarked) throw this.needsUpdate(machine);
        return outcome;
      });
    const continueWith = async (responseId: string | undefined, items: Json[], wholeTurn: Json[] | null): Promise<FleetResponseOutcome> => {
      if (!responseId) return send({ ...base, input: wholeTurn ?? items });
      try {
        return await send({ ...base, previous_response_id: responseId, input: items });
      } catch (error) {
        if (!(error instanceof FleetModelError) || !SEND_WHOLE_TURN.has(error.code) || !wholeTurn) throw error;
        return send({ ...base, input: wholeTurn });
      }
    };

    try {
      let outcome = await send({ ...base, input: history });
      for (;;) {
        mark = outcome.mark ?? mark;
        count(outcome);
        if (outcome.failure || outcome.status === 'failed') throw this.failed(outcome, machine);
        if (!outcome.ended) break;
        if (outcome.functionCalls.length) {
          waitingThere = outcome.responseId;
          const calls = outcome.functionCalls.map(call => ({ ...call, name: toolNames.providerToCanonical.get(call.name) ?? call.name }));
          const outputs = await this.runCallerCalls(input, turn, calls, handoffs, signal);
          turnItems.push(...outcome.functionCalls.map(call => ({ type: 'function_call', call_id: call.callId, name: call.name, arguments: call.arguments })), ...outputs);
          outcome = await continueWith(outcome.responseId, outputs, [...history, ...turnItems]);
          continue;
        }
        if (outcome.approvals.length && input.requestToolApproval && mark) {
          waitingThere = outcome.responseId;
          const answers = await this.askApprovals(input, outcome.approvals, { id: machineId, name: machineName });
          if (!answers) {
            waitingThere = undefined;
            break;
          }
          outcome = await continueWith(outcome.responseId, answers, null).catch(error => {
            if (error instanceof FleetModelError && SEND_WHOLE_TURN.has(error.code)) {
              throw new FleetModelError(`${machineName} no longer waits for this approval. Send your message again to ask once more.`,
                { code: 'approval-gone', machineId, machineName }, 409, 'fleet_approval_gone');
            }
            throw error;
          });
          continue;
        }
        break;
      }
      if (outcome.ended && needsMark && !mark) throw this.needsUpdate(machine);
      turn.closeSteps();
      const notice: FleetRunNotice | undefined = !outcome.ended ? 'cut-off'
        : !mark ? (isModelKind(model) && !tools.length ? 'older-machine' : undefined)
          : mark.toolsOff ?? howTheRunEnded(mark.status);
      const fleetRun: FleetRunInfo = {
        machineId,
        machineName,
        ...(mark?.conversationId ? { conversationId: mark.conversationId } : {}),
        ...(notice ? { notice } : {}),
      };
      const answer = turn.answer(fleetRun);
      const handoffCalls: OpenAI.ChatCompletionMessageFunctionToolCall[] = handoffs.map(handoff => ({
        id: handoff.id, type: 'function', function: { name: handoff.name, arguments: JSON.stringify(handoff.args) },
      }));
      if (handoffCalls.length) turn.handoff(handoffCalls);
      const completion: OpenAI.Chat.Completions.ChatCompletion = {
        id: `fleet_${uuidv4()}`,
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: model.name,
        choices: [{
          index: 0, finish_reason: handoffCalls.length ? 'tool_calls' : 'stop', logprobs: null,
          message: { role: 'assistant', content: answer || null, refusal: null, ...(handoffCalls.length ? { tool_calls: handoffCalls } : {}) },
        }],
      };
      if (used.reported) {
        completion.usage = {
          prompt_tokens: used.input, completion_tokens: used.output, total_tokens: used.input + used.output,
          prompt_tokens_details: { cached_tokens: used.cached },
        };
      }
      return { completion, transcript: turn.transcript, liveMessageId: turn.segmentId, contextUsage: mark?.contextUsage ?? null };
    } catch (error) {
      if (waitingThere) await this.cancelThere(machineId, waitingThere, apiKey);
      throw error;
    }
  }

  /** Runs the calls of this chat's tools one after the other and records each as a step here. */
  private async runCallerCalls(
    input: CompletionInput,
    turn: FleetTurn,
    calls: readonly FleetFunctionCall[],
    handoffs: Array<{ id: string; name: string; args: Record<string, unknown> }>,
    signal: AbortSignal | undefined,
  ): Promise<Json[]> {
    const runSignal = signal ?? new AbortController().signal;
    const steps = calls.filter(call => !isHandoffToolName(call.name));
    if (steps.length) {
      turn.step(steps.map(call => {
        const decoded = input.toolNameMap?.[call.name];
        return { id: call.callId, name: call.name, arguments: call.arguments, ...(decoded ? { destination: { serverName: decoded.server, toolName: decoded.tool } } : {}) };
      }));
    }
    const outputs: Json[] = [];
    for (const call of calls) {
      const outcome = await runCallerTool(input, call, runSignal);
      if (outcome.handoff) handoffs.push({ id: call.callId, ...outcome.handoff });
      else turn.result(call.callId, outcome.recorded, { ...(outcome.ui ? { ui: outcome.ui } : {}), ...(outcome.failed ? { toolFailed: true } : {}) });
      outputs.push({ type: 'function_call_output', call_id: call.callId, output: outcome.output });
    }
    return outputs;
  }

  /**
   * Asks a person in this chat for each approval the run on the other machine waits for. Only a person answers
   * these: the level of this chat covers the tools that run here, never the other
   * machine's. Null when nobody here can be asked: the run there keeps waiting, and its own chat can answer.
   */
  private async askApprovals(input: CompletionInput, requests: readonly FleetApprovalRequest[], machine: { id: string; name: string }): Promise<Json[] | null> {
    const answers: Json[] = [];
    for (const request of requests) {
      const name = `${request.name} · ${machine.name}`;
      const toolCallId = toolCallOfApprovalRequest(request.id);
      const decision = await input.requestToolApproval!({
        id: request.stepId ?? request.id, name, offeredAs: name, args: argumentsOf(request.arguments),
        asks: { tool: request.name, reason: 'machine', about: machine.name },
        ...(toolCallId ? { standsFor: { machineId: machine.id, toolCallId } } : {}),
      }).catch((error: unknown) => {
        if (error instanceof ToolApprovalUnavailableError) return null;
        throw error;
      });
      if (decision === null) return null;
      answers.push({ type: 'mcp_approval_response', approval_request_id: request.id, approve: decision.approved, ...(decision.said ? { reason: decision.said } : {}) });
    }
    return answers;
  }

  /** An older machine that cannot run the tools this chat offers says so, instead of answering without them. */
  private needsUpdate(machine: MachineThere, status?: number): FleetModelError {
    return new FleetModelError(`${machine.name} needs FLUJO ${FLEET_CALLER_TOOLS_SINCE} or newer for tools; update it on the page Machines.`,
      { code: 'needs-update', machineId: machine.id, machineName: machine.name, version: FLEET_CALLER_TOOLS_SINCE }, status, 'fleet_machine_needs_update_for_tools');
  }

  private refusal(status: number, refusal: Refusal, machine: MachineThere, offeredTools: boolean): FleetModelError {
    if (refusal.code === OLDER_MACHINE_TOOL_REFUSAL && offeredTools) return this.needsUpdate(machine, status);
    if (status === 404 && !refusal.code) {
      return new FleetModelError(`${machine.name} runs FLUJO ${machine.flujoVersion ?? 'in an older version'}, which cannot run models for other machines. Update it on the page Machines.`,
        { code: 'too-old', machineId: machine.id, machineName: machine.name }, status, 'fleet_machine_too_old');
    }
    return new FleetModelError(refusal.said || `${machine.name} answered with status ${status}.`, errorTextOf(refusal, machine), status, refusal.code);
  }

  private failed(outcome: FleetResponseOutcome, { id: machineId, name: machineName }: MachineThere): FleetModelError {
    const { code, message = '' } = outcome.failure ?? {};
    const said = code === FLEET_RUN_FAILED.code || message === FLEET_RUN_FAILED.message ? '' : message.replace(MODEL_FAILURE_PREFIX, '');
    return new FleetModelError(said || `${machineName} stopped with an error before it answered.`,
      { code: 'run-failed', machineId, machineName, ...(said ? { said } : {}) }, undefined, code);
  }

  /** Stop while the other machine waits for this one: its kept response is cancelled, so its run stops there too. */
  private async cancelThere(machineId: string, responseId: string, apiKey: string): Promise<void> {
    await patientFetch(`${localOrigin()}/api/fleet/machines/${machineId}/v1/responses/${encodeURIComponent(responseId)}/cancel`, {
      method: 'POST',
      headers: { authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(CANCEL_WAIT_MS),
    }).then(response => response.body?.cancel()).catch(() => undefined);
  }
}
