import { isHandoffToolName } from '@/shared/utils/handoffNaming';
import type OpenAI from 'openai';
import { v4 as uuidv4 } from 'uuid';
import type { FleetErrorCode } from '@/shared/types/fleet';
import { toolCallOfApprovalRequest } from '@/shared/openaiResponses/fleetSteps';
import { MODEL_FAILURE_PREFIX } from '@/shared/types/execution/errors';
import type { Model } from '@/shared/types/model';
import { LOCKED_ERROR_CODE } from '@/utils/encryption/lockGate';
import {
  FLEET_AGENT_METADATA,
  FLEET_ASK_METADATA,
  FLEET_ASK_NOT_KNOWN,
  FLEET_CALLER_TOOLS_SINCE,
  FLEET_RUN_FAILED,
  FLEET_UNREACHABLE_STATUS,
  OLDER_MACHINE_TOOL_REFUSAL,
  fleetMachineOf,
  type FleetErrorText,
  type FleetRunInfo,
  type FleetRunNotice,
} from '@/shared/fleetModels';
import { toolResultModelText } from '@/shared/toolResultModelText';
import { approvalLevelNow } from '@/backend/execution/flow/approvalSetting';
import { isParkAbortSignal } from '@/backend/execution/flow/cancellation';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { keepLinkedAsk, letGoOfLinkedAsk, messagesSince, openLinkedAsk, stopLinkedRun, type LinkedAsk } from '@/backend/execution/flow/linkedAsk';
import { ToolApprovalUnavailableError } from '@/backend/execution/flow/toolApprovalGate';
import type { SharedState } from '@/backend/execution/flow/types';
import { isOtherAiChosen } from '@/backend/execution/flow/whenToAskAgain';
import { folderToTell } from '@/backend/execution/flow/workingFolder';
import { refusalIn } from '@/backend/services/approvals/refusalText';
import { askUntilEnded, newAskNumber } from '@/backend/services/fleet/askUntilEnded';
import { linkedMachineCaller } from '@/backend/services/fleet/fleetCaller';
import { localOrigin } from '@/backend/services/fleet/localOrigin';
import { patientFetch } from '@/backend/services/fleet/patientFetch';
import { HANDING_OFF, assertEveryToolCanRun, runCallerTool } from './fleetCallerTools';
import { FleetModelError, unfinishedRun } from './fleetModelError';
import { readFleetResponse, type FleetApprovalRequest, type FleetFunctionCall, type FleetResponseOutcome } from './fleetResponsesClient';
import { modelCallerOf } from './modelCaller';
import { FleetTurn } from './fleetTurn';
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
 * `mcp_approval_response`; with nobody here to ask, the run there keeps waiting for its own chat.
 *
 * Every request has a number (askUntilEnded.ts). When the line breaks or that machine is off for a while, the step
 * waits, asks with the same number what became of its run, and takes over what was done there. The chat keeps the
 * number (linkedAsk.ts), so this also holds after a restart of this FLUJO. Half an answer never counts as a whole one.
 * When nobody waits here any more (Stop, another AI, a failure here), the run there is stopped.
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

/**
 * The tools this chat offers, as Responses function tools whose description says where they run. The chat's folder
 * is on this machine, so it is named only there: in the chat's text it would pass for a folder of the other machine.
 */
export function fleetTools(tools: CompletionInput['tools'], hereName: string, folder?: string): Json[] {
  const place = `Runs on ${hereName}, the machine the person chats from.${folder ? ` The chat's folder there is ${folder}.` : ''}`;
  return (tools ?? []).filter(tool => tool.type === 'function').map(tool => ({
    type: 'function',
    name: tool.function.name,
    description: `${tool.function.description ? `${tool.function.description.trim()} ` : ''}${place}`,
    parameters: tool.function.parameters ?? { type: 'object', properties: {} },
  }));
}

async function folderHere(conversationId: string | undefined): Promise<string | undefined> {
  return conversationId ? folderToTell(conversationId).catch(() => undefined) : undefined;
}

async function machineNameOf(machineId: string): Promise<{ name: string; flujoVersion?: string } | null> {
  const { getLink, linkName } = await import('@/backend/services/fleet/links');
  const link = await getLink(machineId);
  return link ? { name: linkName(link), flujoVersion: link.card?.flujoVersion } : null;
}

async function thisMachineName(): Promise<string> {
  const { getThisMachine } = await import('@/backend/services/fleet/identity');
  return (await getThisMachine().then(signed => signed.card.name).catch(() => '')) || 'this FLUJO';
}

interface Refusal {
  /** The reason given, or empty. */
  said: string;
  code?: string;
  /** The code is one of FLUJO's fleet problems. */
  fleetProblem?: boolean;
  isUndelivered?: boolean;
}

async function refusalOf(response: Response): Promise<Refusal> {
  const text = await response.text().catch(() => '');
  try {
    const body = JSON.parse(text) as { error?: unknown; problem?: unknown };
    const error = (body.problem ?? body.error) as { message?: unknown; code?: unknown; type?: unknown; action?: unknown; undelivered?: unknown } | string | undefined;
    if (typeof error === 'string') return { said: error };
    if (error && typeof error.message === 'string') {
      return {
        said: typeof error.action === 'string' && error.action ? `${error.message} ${error.action}` : error.message,
        ...(typeof error.code === 'string' ? { code: error.code, fleetProblem: Boolean(body.problem) || error.type === 'fleet_error' } : {}),
        ...(error.undelivered === true ? { isUndelivered: true } : {}),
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

function errorTextOf({ said, code, fleetProblem }: Refusal, machineName: string): FleetErrorText {
  if (fleetProblem) return { code: 'fleet-problem', problem: code as FleetErrorCode, said };
  const known = REFUSAL_TEXTS.get(code);
  return known ? { code: known, machineName } : { code: 'refused', machineName, ...(said ? { said } : {}) };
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

/** Failures after which that machine has nothing left to tell. */
const OVER: ReadonlySet<string> = new Set<FleetErrorText['code']>(['run-failed', 'cut-off', 'run-gone', 'stopped-there', 'approval-gone', 'needs-update']);

const NOTICES: Partial<Record<FleetErrorText['code'], FleetRunNotice>> = { 'stopped-there': 'stopped', 'cut-off': 'cut-off', 'run-gone': 'cut-off', 'fleet-problem': 'cut-off' };

type Handoffs = NonNullable<LinkedAsk['handoffs']>;

/** One step of a chat asks a linked machine: from the question, or from what that machine still works on, to the whole answer. */
class FleetTalk {
  private readonly state: SharedState | undefined;
  /** The question from before a restart that this step still waits for. */
  private readonly open: LinkedAsk | undefined;
  private readonly after: string | undefined;
  private readonly turn: FleetTurn;
  private readonly base: Json;
  private readonly history: Json[];
  private readonly needsMark: boolean;
  private readonly turnItems: Json[] = [];
  private readonly handoffs: Handoffs;
  private readonly used = { input: 0, output: 0, cached: 0, reported: false };
  private mark: FleetResponseOutcome['mark'];
  private isKept = false;
  /** What that machine may work on for this step, by the name it knows. */
  private runThere: string | undefined;

  constructor(
    private readonly input: CompletionInput,
    private readonly machine: { id: string; name: string; flujoVersion?: string },
    private readonly tools: Json[],
  ) {
    const { model, conversationId, nodeId } = input;
    this.state = conversationId && nodeId ? getConversationStates().get(conversationId) : undefined;
    const open = openLinkedAsk(this.state);
    this.open = open?.machineId === machine.id && open.modelId === model.id && open.nodeId === nodeId ? open : undefined;
    if (this.state && !this.open) letGoOfLinkedAsk(this.state);
    this.after = this.open ? this.open.after : this.state?.messages.at(-1)?.id;
    this.turn = new FleetTurn(input, machine.name, this.open ? messagesSince(this.state!, this.open).filter(({ role }) => role === 'assistant' || role === 'tool') : []);
    this.handoffs = [...(this.open?.handoffs ?? [])];
    this.runThere = this.open?.id;
    this.base = {
      model: model.fleet?.callAs ?? model.name,
      stream: true,
      metadata: { [FLEET_AGENT_METADATA]: 'true', ...levelThere(input) },
    };
    this.history = fleetInput(input.messages, input.ephemeralTailCount);
    // An agent on an older machine runs without the tools this chat offers: stop as soon as its answer begins.
    this.needsMark = tools.length > 0 && !isModelKind(model);
  }

  async answer(): Promise<CompletionResult> {
    const { input, machine, turn, handoffs } = this;
    try {
      await this.untilWhole(await this.begin());
      turn.closeSteps();
      const answer = turn.answer(this.runInfo(!this.mark ? (isModelKind(input.model) ? 'older-machine' : undefined) : this.mark.toolsOff));
      const handoffCalls: OpenAI.ChatCompletionMessageFunctionToolCall[] = handoffs.map(handoff => ({
        id: handoff.id, type: 'function', function: { name: handoff.name, arguments: JSON.stringify(handoff.args) },
      }));
      if (handoffCalls.length) turn.handoff(handoffCalls);
      if (this.state) this.state.linkedAsk = undefined;
      return { completion: this.completion(answer, handoffCalls), transcript: turn.transcript, liveMessageId: turn.segmentId, contextUsage: this.mark?.contextUsage ?? null };
    } catch (error) {
      if (!isParkAbortSignal(input.signal)) this.breakOff(error);
      throw error;
    }
  }

  /** The chat keeps what came. What that machine still works on is waited for when the person lets the chat go on, or stopped there. */
  private breakOff(error: unknown): void {
    const { input: { signal }, machine, turn, state, mark } = this;
    const code = !signal?.aborted && error instanceof FleetModelError ? error.text.code : undefined;
    const isOver = code !== undefined && OVER.has(code);
    const goesOnLater = code !== undefined && !isOver && this.runThere !== undefined && !this.isOtherAiChosen;
    if (state && !goesOnLater) state.linkedAsk = undefined;
    if (this.runThere && !goesOnLater && !isOver) void stopLinkedRun(machine.id, this.runThere);
    if (signal?.aborted) return;
    turn.breakOff(this.runInfo(code === 'waits-there' ? (mark?.status === 'paused' ? 'paused' : 'awaiting-approval') : code && NOTICES[code]));
  }

  /** What became of the question from before a restart, else a new question. */
  private async begin(): Promise<FleetResponseOutcome> {
    const { open } = this;
    if (!open) return this.ask(this.question({ input: this.history }));
    try {
      return await this.ask(open.previous ? undefined : this.question({ input: this.history }), open);
    } catch (error) {
      if (!open.previous || !(error instanceof FleetModelError) || error.code !== FLEET_ASK_NOT_KNOWN) throw error;
      return this.hearAgain(open.previous);
    }
  }

  /** A question that machine has answered before, but not to its end. */
  private hearAgain(id: string): Promise<FleetResponseOutcome> {
    return this.ask(undefined, { id, isKept: true });
  }

  private question(rest: Json): Json {
    return { ...this.base, ...(this.tools.length ? { tools: this.tools, parallel_tool_calls: true } : {}), ...rest };
  }

  private async ask(body: Json | undefined, asked?: Pick<LinkedAsk, 'id' | 'isKept'>): Promise<FleetResponseOutcome> {
    const { input, machine, state } = this;
    const id = asked?.id ?? newAskNumber();
    this.isKept = asked?.isKept === true;
    if (state && !asked) await this.keep(id, body?.previous_response_id as string | undefined);
    const outcome = await askUntilEnded({
      machine, id, body, isAsked: asked !== undefined, isKept: this.isKept, isAgent: !isModelKind(input.model),
      signal: input.signal, waits: input.keepTrying !== false,
      send: (number, question, heard) => this.send(number, question, heard),
      news: () => this.turn.news,
      onKept: () => {
        this.isKept = true;
        if (state?.linkedAsk) state.linkedAsk.isKept = true;
      },
      onReachable: isReachable => input.onSessionEvent?.({ kind: FLEET_UNREACHABLE_STATUS, state: isReachable ? 'back' : 'waiting', app: machine.name }),
      whileAway: () => { if (this.isOtherAiChosen) throw this.unreachable(); },
    });
    if (outcome.failure || outcome.status === 'failed') throw this.failed(outcome);
    if (!outcome.usage) return outcome;
    this.used.reported = true;
    this.used.input += outcome.usage.input;
    this.used.output += outcome.usage.output;
    this.used.cached += outcome.usage.cached;
    return outcome;
  }

  private keep(id: string, previous: string | undefined): Promise<void> {
    const { input, machine, after, handoffs } = this;
    return keepLinkedAsk(this.state!, {
      id, machineId: machine.id, modelId: input.model.id, nodeId: input.nodeId!, ...(previous ? { previous } : {}), ...(after ? { after } : {}),
      ...(handoffs.length ? { handoffs: [...handoffs] } : {}),
    });
  }

  private send(id: string, body: Json | undefined, heard: () => void): Promise<FleetResponseOutcome> {
    const { input, machine, turn, base } = this;
    const { signal } = input;
    const wasRunning = this.runThere;
    const request: Json = { ...(body ?? base), metadata: { ...base.metadata as Json, [FLEET_ASK_METADATA]: id } };
    turn.hear(id);
    this.runThere = id;
    return observeSdkRequest(input,
      { adapter: 'fleet', operation: 'fleet.responses', request, wireMessages: fleetHistory(input.messages, input.ephemeralTailCount) },
      async () => {
        const response = await patientFetch(`${localOrigin()}/api/fleet/machines/${machine.id}/v1/responses`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'text/event-stream', authorization: `Bearer ${input.apiKey}` },
          body: JSON.stringify(request),
          ...(signal ? { signal } : {}),
        }).catch(() => {
          signal?.throwIfAborted();
          throw this.unreachable();
        });
        if (!response.ok) {
          const refusal = await refusalOf(response);
          if (body && (refusal.isUndelivered || !refusal.fleetProblem)) this.runThere = wasRunning;
          throw this.refusal(response.status, refusal);
        }
        heard();
        const outcome = await readFleetResponse(response, {
          onText: text => turn.text(text),
          onStepCalls: calls => turn.machineSteps(calls),
          onStepResult: (stepId, output, failed, dropped) => turn.machineResult(stepId, output, failed, dropped),
        }, { stopUnmarked: this.needsMark });
        signal?.throwIfAborted();
        if (outcome.unmarked) throw this.needsUpdate();
        this.runThere = outcome.responseId ?? id;
        this.mark = outcome.mark ?? this.mark;
        return outcome;
      });
  }

  /** Goes on with the run there until its last word. */
  private async untilWhole(first: FleetResponseOutcome): Promise<void> {
    const { input, machine, turnItems } = this;
    for (let outcome = first; ;) {
      if (outcome.functionCalls.length) {
        const outputs = await this.runCallerCalls(outcome.functionCalls);
        turnItems.push(...outcome.functionCalls.map(call => ({ type: 'function_call', call_id: call.callId, name: call.name, arguments: call.arguments })), ...outputs);
        outcome = await this.goOnWith(outcome.responseId, outputs, [...this.history, ...turnItems]);
        continue;
      }
      const answers = outcome.approvals.length && input.requestToolApproval && this.mark ? await this.askApprovals(outcome.approvals) : null;
      if (answers) {
        outcome = await this.goOnWith(outcome.responseId, answers, null);
        continue;
      }
      if (this.needsMark && !this.mark) throw this.needsUpdate();
      const status = this.mark?.status;
      if (status === 'stopped') throw unfinishedRun('stopped-there', machine.name);
      if (status === 'paused' || status === 'awaiting_tool_approval') throw unfinishedRun('waits-there', machine.name);
      return;
    }
  }

  /** `wholeTurn`: what is sent when that machine no longer knows the response, unless it could then do again what it has done. */
  private async goOnWith(responseId: string | undefined, items: Json[], wholeTurn: Json[] | null): Promise<FleetResponseOutcome> {
    const { machine, isKept } = this;
    if (!responseId) return this.ask(this.question({ input: wholeTurn ?? items }));
    try {
      return await this.ask(this.question({ previous_response_id: responseId, input: items }));
    } catch (error) {
      if (!(error instanceof FleetModelError)) throw error;
      if (error.text.code === 'approval-gone' && isKept) return this.hearAgain(responseId);
      if (!SEND_WHOLE_TURN.has(error.code)) throw error;
      if (!wholeTurn) {
        throw new FleetModelError(`${machine.name} no longer waits for this approval. Send your message again to ask once more.`,
          { code: 'approval-gone', machineName: machine.name }, 409, 'fleet_approval_gone');
      }
      if (this.turn.hasMachineSteps) throw unfinishedRun('run-gone', machine.name);
      return this.ask(this.question({ input: wholeTurn }));
    }
  }

  /** Runs the calls of this chat's tools one after the other and records each as a step here. One that has its result from before is not run again. */
  private async runCallerCalls(calls: readonly FleetFunctionCall[]): Promise<Json[]> {
    const { input, turn, handoffs } = this;
    const runSignal = input.signal ?? new AbortController().signal;
    const steps = calls.filter(call => !isHandoffToolName(call.name));
    if (steps.length) {
      turn.step(steps.map(call => {
        const decoded = input.toolNameMap?.[call.name];
        return { id: call.callId, name: call.name, arguments: call.arguments, ...(decoded ? { destination: { serverName: decoded.server, toolName: decoded.tool } } : {}) };
      }));
    }
    const outputs: Json[] = [];
    for (const call of calls) {
      const known = turn.resultOf(call.callId);
      let output: unknown = known ? toolResultModelText(textOf(known.content)) : HANDING_OFF;
      if (!known && !handoffs.some(({ id }) => id === call.callId)) {
        const outcome = await runCallerTool(input, call, runSignal);
        if (outcome.handoff) handoffs.push({ id: call.callId, ...outcome.handoff });
        else turn.result(call.callId, outcome.recorded, { ...(outcome.ui ? { ui: outcome.ui } : {}), ...(outcome.failed ? { toolFailed: true } : {}) });
        output = outcome.output;
      }
      outputs.push({ type: 'function_call_output', call_id: call.callId, output });
    }
    return outputs;
  }

  /**
   * Asks a person in this chat for each approval the run on the other machine waits for. Only a person answers
   * these: the level of this chat covers the tools that run here, never the other machine's. Null when nobody here can
   * be asked: the run there keeps waiting, and its own chat can answer.
   */
  private async askApprovals(requests: readonly FleetApprovalRequest[]): Promise<Json[] | null> {
    const { input, machine, turn } = this;
    const answers: Json[] = [];
    for (const request of requests) {
      const name = `${request.name} · ${machine.name}`;
      const toolCallId = toolCallOfApprovalRequest(request.id);
      const callId = request.stepId ?? request.id;
      const refusedBefore = refusalIn(textOf(turn.resultOf(callId)?.content));
      const decision = refusedBefore ? { approved: false, ...refusedBefore } : await input.requestToolApproval!({
        id: callId, name, offeredAs: name, args: argumentsOf(request.arguments),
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

  private get isOtherAiChosen(): boolean {
    return this.state !== undefined && isOtherAiChosen(this.state);
  }

  private runInfo(notice: FleetRunNotice | undefined): FleetRunInfo {
    const { machine, mark } = this;
    return {
      machineId: machine.id,
      machineName: machine.name,
      ...(mark?.conversationId ? { conversationId: mark.conversationId } : {}),
      ...(notice ? { notice } : {}),
    };
  }

  private completion(answer: string, handoffCalls: OpenAI.ChatCompletionMessageFunctionToolCall[]): OpenAI.Chat.Completions.ChatCompletion {
    const { used } = this;
    return {
      id: `fleet_${uuidv4()}`,
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: this.input.model.name,
      choices: [{
        index: 0, finish_reason: handoffCalls.length ? 'tool_calls' : 'stop', logprobs: null,
        message: { role: 'assistant', content: answer || null, refusal: null, ...(handoffCalls.length ? { tool_calls: handoffCalls } : {}) },
      }],
      ...(used.reported ? {
        usage: {
          prompt_tokens: used.input, completion_tokens: used.output, total_tokens: used.input + used.output,
          prompt_tokens_details: { cached_tokens: used.cached },
        },
      } : {}),
    };
  }

  private unreachable(): FleetModelError {
    const said = `${this.machine.name} cannot be reached right now.`;
    return new FleetModelError(said, { code: 'fleet-problem', problem: 'PEER_UNREACHABLE', said }, 502, 'PEER_UNREACHABLE');
  }

  /** An older machine that cannot run the tools this chat offers says so, instead of answering without them. */
  private needsUpdate(status?: number): FleetModelError {
    const { name } = this.machine;
    return new FleetModelError(`${name} needs FLUJO ${FLEET_CALLER_TOOLS_SINCE} or newer for tools; update it on the page Machines.`,
      { code: 'needs-update', machineName: name, version: FLEET_CALLER_TOOLS_SINCE }, status, 'fleet_machine_needs_update_for_tools');
  }

  private refusal(status: number, refusal: Refusal): FleetModelError {
    const { name, flujoVersion } = this.machine;
    if (refusal.code === OLDER_MACHINE_TOOL_REFUSAL && this.tools.length > 0) return this.needsUpdate(status);
    if (status === 404 && !refusal.code) {
      return new FleetModelError(`${name} runs FLUJO ${flujoVersion ?? 'in an older version'}, which cannot run models for other machines. Update it on the page Machines.`,
        { code: 'too-old', machineName: name }, status, 'fleet_machine_too_old');
    }
    return new FleetModelError(refusal.said || `${name} answered with status ${status}.`, errorTextOf(refusal, name), status, refusal.code, refusal.isUndelivered);
  }

  private failed(outcome: FleetResponseOutcome): FleetModelError {
    const { name } = this.machine;
    const { code, message = '' } = outcome.failure ?? {};
    const said = code === FLEET_RUN_FAILED.code || message === FLEET_RUN_FAILED.message ? '' : message.replace(MODEL_FAILURE_PREFIX, '');
    return new FleetModelError(said || `${name} stopped with an error before it answered.`,
      { code: 'run-failed', machineName: name, ...(said ? { said } : {}) }, undefined, code);
  }
}

export class FleetAdapter implements CompletionAdapter {
  createStreamCompletion(input: CompletionInput): Promise<CompletionResult> {
    return this.createCompletion(input);
  }

  async createCompletion(input: CompletionInput): Promise<CompletionResult> {
    const refused = fleetModelRefusal(input);
    if (refused) throw refused;
    const machineId = fleetMachineOf(input.model);
    if (!machineId) {
      throw new FleetModelError('This model does not say which machine it runs on. Use it again on the page Machines.', { code: 'no-machine' }, 400);
    }
    const machine = await machineNameOf(machineId);
    if (!machine) {
      throw new FleetModelError('This FLUJO is no longer linked with the machine this model runs on. Link it again on the page Machines, then use the model again.', { code: 'not-linked' }, 403, 'NOT_LINKED');
    }
    assertEveryToolCanRun(input);
    const tools = input.tools?.length ? fleetTools(input.tools, await thisMachineName(), await folderHere(input.conversationId)) : [];
    return new FleetTalk(input, { id: machineId, ...machine }, tools).answer();
  }
}
