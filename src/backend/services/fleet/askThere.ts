// `fleet_ask`: a tool call asks an agent or an AI of a linked machine and waits for the whole answer, like a step of a
// chat does (docs/features/fleet.md).
import { FLEET_AGENT_METADATA, FLEET_ASK_METADATA, FLEET_ASK_NOT_KNOWN, FLEET_UNREACHABLE_STATUS, type FleetErrorText } from '@/shared/fleetModels';
import type { FleetAskRequest, FleetProblem } from '@/shared/types/fleet';
import { isClosing } from '@/backend/closing';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { liveRunState } from '@/backend/execution/flow/handlers/reportProblemTool';
import { keepLinkedCall, stopLinkedRun, type LinkedCall } from '@/backend/execution/flow/linkedAsk';
import type { SharedState } from '@/backend/execution/flow/types';
import { runOfOwnerScope } from '@/backend/services/mcp/ownerScope';
import { FleetModelError, unfinishedRun } from '@/backend/services/model/adapters/fleetModelError';
import { readFleetResponse, refusalOf, type FleetResponseOutcome } from '@/backend/services/model/adapters/fleetResponsesClient';
import { askUntilEnded, newAskNumber } from './askUntilEnded';
import { fleetFetch } from './client';
import { FleetError, isFleetError } from './errors';
import { LONGEST_CALL_MS } from './patientFetch';

type Json = Record<string, unknown>;

export interface AnswerThere {
  /** The name of who answered there. */
  asked: string;
  answer: string;
  conversationId?: string;
}

const CONVERSATION = 'conversationId';
const isOnlyAnAi = (callAs: string): boolean => !callAs.startsWith('flow-');

const problemError = (problem: FleetProblem): FleetModelError =>
  new FleetModelError(problem.message, { code: 'fleet-problem', problem: problem.code, said: problem.message }, undefined, problem.code, problem.undelivered, problem);

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map(part => (typeof (part as { text?: unknown } | null)?.text === 'string' ? (part as { text: string }).text : '')).join('');
}

class AskThere {
  private readonly state: SharedState | undefined;
  private readonly toolCallId: string | undefined;
  private readonly number: string;
  /** What the call asked for before a restart. */
  private readonly before: LinkedCall | undefined;
  private callAs = '';
  private answer = '';
  private conversationId: string | undefined;
  private readonly timeout = new AbortController();
  private readonly signal: AbortSignal;

  constructor(
    private readonly machine: { id: string; name: string },
    private readonly whom: () => Promise<string>,
    private readonly request: FleetAskRequest,
    private readonly stopped?: AbortSignal,
  ) {
    this.signal = stopped ? AbortSignal.any([this.timeout.signal, stopped]) : this.timeout.signal;
    this.conversationId = request.conversationId;
    const { run, toolCallId } = request.call ?? {};
    const asking = runOfOwnerScope(run);
    this.state = asking && liveRunState(asking);
    this.toolCallId = toolCallId;
    const before = toolCallId ? this.state?.linkedCalls?.[toolCallId] : undefined;
    this.before = before?.machineId === machine.id ? before : undefined;
    this.number = this.before?.id ?? newAskNumber();
  }

  /** The answer in the time the call has. When that is over, the work there goes on. */
  async inTime(): Promise<AnswerThere> {
    const waitMs = Math.min(LONGEST_CALL_MS, (this.request.timeoutSeconds ?? Infinity) * 1000);
    const timer = setTimeout(() => this.timeout.abort(), waitMs);
    try {
      return await this.whole();
    } catch (error) {
      if (this.timeout.signal.aborted) {
        throw FleetError.of('PEER_TIMEOUT', `${this.machine.name} did not answer within ${Math.round(waitMs / 1000)} seconds. It goes on working.`,
          this.howToGoOn() ?? { action: `Look on ${this.machine.name} how far it is, or ask again without timeoutSeconds.` });
      }
      if (!(error instanceof FleetModelError)) throw error;
      throw new FleetError(error.problem ?? FleetError.of('PEER_REFUSED', error.message, this.howToGoOn()).problem);
    } finally {
      clearTimeout(timer);
    }
  }

  private howToGoOn(): { action: string } | undefined {
    return this.conversationId ? { action: `To ask how it went, or to go on there, ask again with conversationId "${this.conversationId}".` } : undefined;
  }

  private async whole(): Promise<AnswerThere> {
    const { machine, signal } = this;
    const callAs = this.callAs = this.before?.callAs ?? await this.whom();
    const chat = this.state?.conversationId;
    let isAway = false;
    const onReachable = (isReachable: boolean, there?: FleetErrorText) => {
      isAway = !isReachable;
      if (chat) executionEventBus.emit(chat, { type: 'model:status', kind: FLEET_UNREACHABLE_STATUS, state: isReachable ? 'back' : 'waiting', app: machine.name, toolCallId: this.toolCallId, ...(there ? { there } : {}) });
    };
    const question = { machine, id: this.number, signal, waits: this.before !== undefined, onReachable };
    try {
      if (isOnlyAnAi(callAs)) {
        await this.keep({ machineId: machine.id, callAs });
        await askUntilEnded({ ...question, isAgent: false, changesNothing: true, body: {}, news: () => 0, send: (_id, _body, heard) => this.once(heard) });
      } else if (this.before || await this.tellsLater()) {
        await this.keep({ machineId: machine.id, callAs, id: this.number });
        await this.agent(question);
      } else if (!(await this.once()).ended) {
        throw unfinishedRun('cut-off', machine);
      }
      return { asked: callAs, answer: this.answer, ...(this.conversationId ? { conversationId: this.conversationId } : {}) };
    } catch (error) {
      if (this.stopped?.aborted && !isClosing() && !isOnlyAnAi(callAs)) void stopLinkedRun(machine.id, this.number);
      throw error;
    } finally {
      if (isAway) onReachable(true);
      if (this.state?.linkedCalls && this.toolCallId) {
        const { [this.toolCallId]: _ended, ...others } = this.state.linkedCalls;
        this.state.linkedCalls = Object.keys(others).length > 0 ? others : undefined;
      }
    }
  }

  private async agent(question: Pick<Parameters<typeof askUntilEnded>[0], 'machine' | 'id' | 'signal' | 'waits' | 'onReachable'>): Promise<void> {
    const { machine, callAs, before, request: { message } } = this;
    let news = 0;
    const outcome = await askUntilEnded({
      ...question, isAgent: true, isAsked: before !== undefined, news: () => news,
      body: { input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: message }] }] },
      send: async (id, body, heard) => {
        const response = await this.post('/v1/responses', { model: callAs, stream: true, ...body, metadata: this.metadata(id) });
        heard();
        let said = 0;
        let isNewText = true;
        const tells = (length: number) => { said += length; news = Math.max(news, said); };
        const result = await readFleetResponse(response, {
          onText: text => {
            this.answer = isNewText ? text : this.answer + text;
            isNewText = false;
            tells(text.length);
          },
          onStepCalls: calls => { isNewText = true; tells(calls.length); },
          onStepResult: () => tells(1),
        });
        this.conversationId = result.mark?.conversationId ?? this.conversationId;
        return result;
      },
    });
    const { failure, status, mark } = outcome;
    if (failure || status === 'failed') throw this.refused(failure?.message);
    if (mark?.status === 'stopped') throw unfinishedRun('stopped-there', machine);
    if (mark?.status === 'paused' || mark?.status === 'awaiting_tool_approval') throw unfinishedRun('waits-there', machine);
  }

  /** Whether that FLUJO keeps what is asked under a number. An older one does not know the question. */
  private async tellsLater(): Promise<boolean> {
    try {
      await (await this.post('/v1/responses', { model: this.callAs, stream: true, metadata: this.metadata(this.number) })).body?.cancel();
      return true;
    } catch (error) {
      if (!(error instanceof FleetModelError) || error.text.code === 'fleet-problem') throw error;
      if (error.code === FLEET_ASK_NOT_KNOWN) return true;
      if (error.status === 400 || error.status === 404) return false;
      throw error;
    }
  }

  private metadata(id: string): Json {
    const { conversationId } = this.request;
    return { [FLEET_AGENT_METADATA]: 'true', [FLEET_ASK_METADATA]: id, ...(conversationId ? { [CONVERSATION]: conversationId } : {}) };
  }

  /** Asks without a number. */
  private async once(heard?: () => void): Promise<FleetResponseOutcome> {
    const { request: { message, conversationId } } = this;
    const response = await this.post('/v1/chat/completions', {
      model: this.callAs, messages: [{ role: 'user', content: message }], stream: false,
      ...(conversationId ? { metadata: { [CONVERSATION]: conversationId, appendMessages: 'true' } } : {}),
    });
    heard?.();
    const text = await response.text().catch(() => undefined);
    if (text === undefined) return { functionCalls: [], approvals: [], ended: false };
    let whole: { choices?: Array<{ message?: { content?: unknown } }>; conversation_id?: unknown };
    try {
      whole = JSON.parse(text);
    } catch {
      throw FleetError.of('PEER_REFUSED', `${this.machine.name} answered in a form FLUJO does not understand.`, { detail: text.slice(0, 2000) });
    }
    this.answer = textOf(whole.choices?.[0]?.message?.content);
    this.conversationId = typeof whole.conversation_id === 'string' ? whole.conversation_id : undefined;
    return { functionCalls: [], approvals: [], ended: true };
  }

  private async post(path: string, body: Json): Promise<Response> {
    const { machine, signal, request: { timeoutSeconds = Infinity } } = this;
    const response = await fleetFetch(machine.id, path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify(body),
      signal,
      timeoutMs: Math.min(LONGEST_CALL_MS, timeoutSeconds * 1000),
    }).catch((error: unknown) => { throw isFleetError(error) ? problemError(error.problem) : error; });
    if (response.ok) return response;
    const { said, code } = await refusalOf(response);
    throw this.refused(said, response.status, code);
  }

  private refused(said = '', status?: number, code?: string): FleetModelError {
    const { name } = this.machine;
    const problem = FleetError.of('PEER_REFUSED', `${name} could not answer.`, { ...(said ? { detail: said } : {}), action: 'Read the reason, fix it on that machine, then ask again.' }).problem;
    return new FleetModelError(said, { code: 'refused', machineName: name, ...(said ? { said } : {}) }, status, code, false, problem);
  }

  private async keep(call: LinkedCall): Promise<void> {
    if (this.state && this.toolCallId) await keepLinkedCall(this.state, this.toolCallId, call);
  }
}

/** `whom` finds out whom the call means there. When the caller stops, the work there stops too. Fails with a FleetError that the asking AI can read. */
export function askThere(
  machine: { id: string; name: string }, whom: () => Promise<string>, request: FleetAskRequest, stopped?: AbortSignal,
): Promise<AnswerThere> {
  return new AskThere(machine, whom, request, stopped).inTime();
}
