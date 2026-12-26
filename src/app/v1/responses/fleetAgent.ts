import type { RequestedApproval } from '@/shared/types/approval';
import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { isUnderWay } from '@/app/v1/agentRuns/askedRuns';
import { attachToRunStream, decideRunApprovals, followAskedRun, stopWaitingRun, whenTakenUp } from '@/app/v1/agentRuns/waitingRuns';
import type { FleetAgentRun } from '@/app/v1/agentRuns/fleetRun';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { withLinesApart } from '@/backend/execution/flow/messageClock';
import { readFleetPrincipal } from '@/backend/services/fleet/internalAuth';
import { findOfferedModel } from '@/backend/services/fleet/offers';
import { buildQuickChatFlow, type BuildQuickChatResult } from '@/backend/services/flow/quickChat';
import { isDirectModelCallsEnabled, isQuickChatEnabled } from '@/backend/services/workspace/modelAccess';
import { FLEET_ASK_NOT_KNOWN, type FleetAgentMark } from '@/shared/fleetModels';
import { toolCallOfApprovalRequest } from '@/shared/openaiResponses/fleetSteps';
import type { ApprovalResponse } from '@/shared/openaiResponses/requestToChat';
import { ResponsesRequestError, type ChatUsage } from '@/shared/openaiResponses/wire';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ModelContextUsage } from '@/shared/types/model/contextUsage';
import type { ChatIngressPermit } from '@/utils/http/chatIngress';
import { createLogger } from '@/utils/logger';
import { processChatCompletion } from '../chat/completions/chatCompletionService';
import { beginExternalChatTurn, resumeExternalChatTurn, type ExternalChatTurn } from '../chat/completions/externalChatContinuity';
import type { ChatCompletionRequest } from '../chat/completions/requestParser';
import {
  askWithNumber, forgetEarlierAsks, forgetWaitingResponse, isStoppedNumber, keepAsk, type KeptAsk, type NumberedAsk, type WaitingResponse,
} from './waitingResponses';
import { refusal } from '@/shared/refusal';

/**
 * A linked machine uses one of this machine's models or agents as a Fleet model (#1954): the person chats there,
 * everything runs here, over the Responses API. A model runs as this machine's agent, the way a Quick Chat runs it,
 * with this machine's tools and the tools the asking chat offers (their calls go back to that machine); an agent runs
 * as it always does. The conversation is kept here and the next turn continues it: the asking machine sends the whole
 * chat each time and the turn joins the conversation whose history it matches (as for chat apps, see
 * externalChatContinuity). After an edit or a new answer there, the chat no longer matches and a new conversation
 * starts from the chat as sent, so nothing here is overwritten. Within a turn, the asking machine continues a
 * response that waits for it (its tool results, or the person's approval) with `previous_response_id`.
 *
 * A request can bring a number (`metadata.fleetAskId`). Its run then goes on when the line breaks and after a restart,
 * and the same number again tells what became of it. Only `cancel` stops it. A request that names its conversation
 * (`metadata.conversationId`, from `fleet_ask`) brings only the new messages.
 *
 * Rights are those of fleet_ask: a linked machine whose link allows `models` (or `impersonate`, which allows
 * everything) may already ask this machine's agents, which run their tools. Tool approvals follow the asking chat's
 * level (`metadata.requireApproval` and `metadata.approvalLevel`), and this machine's own minimum counts on top: the
 * asking machine shows each question in its chat and sends the answer back. Any other caller gets an ordinary
 * answer, so "Allow direct model calls" never lets an outside program run this machine's tools.
 */

const log = createLogger('app/v1/responses/fleetAgent');

/** The linked machine that asks for a model as this machine's agent, or null when the request may not ask. */
export async function fleetAgentCaller(request: Request, asked: boolean): Promise<string | null> {
  if (!asked) return null;
  const principal = await readFleetPrincipal(request);
  if (!principal) return null;
  return principal.scopes.includes('models') || principal.scopes.includes('impersonate') ? principal.peerId : null;
}

const isModelId = (id: string) => id.startsWith('model-') || id.startsWith('policy/');

/**
 * What the run in `conversationId` used for the messages it wrote since `since` (ms): the tokens of every model call
 * and the context of the latest one. The asking chat shows them like those of any other answer.
 */
export function fleetRunUsage(conversationId: string, since: number): { usage?: ChatUsage; contextUsage?: ModelContextUsage } {
  let prompt = 0;
  let completion = 0;
  let cached = 0;
  let counted = false;
  let contextUsage: ModelContextUsage | undefined;
  for (const message of FlowExecutor.conversationStates.get(conversationId)?.messages ?? []) {
    if (typeof message.timestamp !== 'number' || message.timestamp < since) continue;
    if (message.usage) {
      counted = true;
      prompt += message.usage.promptTokens;
      completion += message.usage.completionTokens;
      cached += message.usage.cacheReadTokens ?? 0;
    }
    if (message.contextUsage) contextUsage = message.contextUsage;
  }
  return {
    ...(counted ? { usage: { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion, prompt_tokens_details: { cached_tokens: cached } } } : {}),
    ...(contextUsage ? { contextUsage } : {}),
  };
}

/** Waits before each try to set up the model's Quick Chat while this machine cannot read its tool servers yet. */
const SETUP_WAITS_MS = [0, 1_000, 3_000];

/** Why the model answers without this machine's tools, or the agent run to start. */
async function planRun(data: ChatCompletionRequest): Promise<FleetAgentRun> {
  if (!isModelId(data.model)) return { kind: 'agent' };
  if (!(await isDirectModelCallsEnabled())) return { kind: 'plain' };
  if (!(await findOfferedModel(data.model))) return { kind: 'plain' };
  if (!(await isQuickChatEnabled())) return { kind: 'plain', toolsOff: 'quick-chat-off' };
  return { kind: 'agent' };
}

/** The model's Quick Chat here. A failure to read this machine's tool servers is tried again a few times first. */
async function setUpQuickChat(conversationId: string, callAs: string): Promise<BuildQuickChatResult> {
  let built: BuildQuickChatResult = { success: false, ...refusal('ai-gone', 'This machine no longer offers this model.'), statusCode: 404 };
  for (const wait of SETUP_WAITS_MS) {
    if (wait) await new Promise(resolve => setTimeout(resolve, wait));
    const model = await findOfferedModel(callAs);
    if (!model) return { success: false, ...refusal('ai-gone', 'This machine no longer offers this model.'), statusCode: 404 };
    built = await buildQuickChatFlow({ conversationId, modelId: model.id });
    if (built.success || built.statusCode !== 503) return built;
  }
  return built;
}

function problem(status: number, code: string, message: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}): Response {
  return NextResponse.json({ error: { message, type: status >= 500 ? 'api_error' : 'invalid_request_error', code, param: null, ...extra } },
    { status, headers });
}

function setupProblem(built: Extract<BuildQuickChatResult, { success: false }>): Response {
  const busy = built.statusCode === 503;
  if (busy) {
    return problem(503, 'fleet_agent_unavailable', `${built.error} This machine could not read its tool servers just now; try again in a moment.`,
      { retry_after: 10 }, { 'Retry-After': '10' });
  }
  return problem(built.statusCode, built.statusCode === 404 ? 'model_not_found' : 'fleet_agent_refused', built.error);
}

/** The run's chat stream and what the response says about it. */
export interface FleetAnswer {
  chat: Response;
  /** The mark every Response of this answer carries, known before the run's first chunk. */
  mark: FleetAgentMark;
  /** The chat app's turn the answer belongs to (as it began), kept with a response that waits for the next request. */
  turn?: ExternalChatTurn;
  /** The run's own stream does not remember the turn's answer (a run that went on after an approval). */
  remembersTurn: boolean;
  asked?: NumberedAsk;
}

export interface FleetRequest {
  chat: ChatCompletionRequest;
  peerId: string;
  ingress: ChatIngressPermit;
  requireApproval?: RequestedApproval;
  /** The conversation here that the messages belong to (`metadata.conversationId`). */
  conversationId?: string;
  /** The response this request continues (`previous_response_id`). */
  waiting?: WaitingResponse;
  approvals: readonly ApprovalResponse[];
  /** The number of the request, and its whole conversation as Responses items. */
  numbered?: { id: string; input: readonly unknown[] };
  /** Hears where this answer stopped in the run's events, so the request that continues it starts right there. */
  onAnswerEnd: (nextSeq: number) => void;
}

/**
 * The chat app's turn a continued response is part of, for the run that continues it: when the run ends, the whole
 * answer of the turn is remembered, so the app's next message finds the conversation.
 */
export function continuedTurn(waiting: WaitingResponse): ExternalChatTurn | undefined {
  if (!waiting.turn) return undefined;
  const turn = resumeExternalChatTurn(waiting.turn);
  return { ...turn, remember: (reply, conversationId, lastMessageId) => turn.remember(waiting.answered + reply, conversationId, lastMessageId) };
}

type Kept = Pick<FleetAnswer, 'asked' | 'mark'>;

/** Keeps a numbered request with the conversation its run works in, before the run begins. */
async function keepNumbered(input: FleetRequest, conversationId: string, after: string | undefined, turn?: ExternalChatTurn): Promise<Kept> {
  const { numbered, waiting, peerId, chat } = input;
  if (!numbered) return { mark: { conversationId } };
  const answered = waiting?.answered ?? '';
  const ask: KeptAsk = {
    askedAt: Date.now(), items: numbered.input.length, answered: answered.length,
    ...(after ? { after } : {}),
    ...(waiting?.resumeSeq !== undefined ? { fromSeq: waiting.resumeSeq } : {}),
    ...(chat.tools?.length ? { tools: chat.tools } : {}),
  };
  const asked: NumberedAsk = {
    id: numbered.id, model: chat.model, input: [...numbered.input], callIds: [], answered, ask,
    fleet: { peerId, conversationId, openSteps: waiting?.fleet?.openSteps ?? [] },
    ...(turn ? { turn: turn.request } : waiting?.turn ? { turn: waiting.turn } : {}),
  };
  await keepAsk(asked);
  if (isStoppedNumber(numbered.id)) {
    await forgetWaitingResponse(numbered.id);
    throw new ResponsesRequestError('request_stopped', 'The machine that asked has stopped this request.', 'metadata', 409);
  }
  return { mark: { conversationId, kept: true }, asked };
}

/** Nothing began for a request that was refused, so its number is free again. The run of one that was stopped while it began ends. */
async function unlessRefused({ numbered }: FleetRequest, chat: Response, conversationId: string): Promise<Response> {
  if (!numbered) return chat;
  const isStopped = isStoppedNumber(numbered.id);
  if (isStopped) await stopWaitingRun(conversationId);
  if (isStopped || chat.status >= 400) await forgetWaitingResponse(numbered.id);
  return chat;
}

/** The request with this number, when a run took it up. */
export async function askTakenUp(id: string, peerId: string, signal?: AbortSignal): Promise<NumberedAsk | undefined> {
  const kept = await askWithNumber(id, peerId);
  const conversationId = kept?.fleet?.conversationId;
  return conversationId && await whenTakenUp(conversationId, kept.ask, signal) ? kept : undefined;
}

/** What became of the run a numbered request began. */
export async function followNumbered(kept: NumberedAsk, input: Pick<FleetRequest, 'chat' | 'ingress' | 'onAnswerEnd'>): Promise<FleetAnswer | Response> {
  const conversationId = kept.fleet!.conversationId!;
  const chat = await followAskedRun({
    conversationId, model: input.chat.model, fleet: { kind: 'agent' }, signal: input.ingress.signal, ask: kept.ask,
    options: { onAnswerEnd: input.onAnswerEnd },
  });
  if (!chat) return problem(404, FLEET_ASK_NOT_KNOWN, 'The conversation of this request was deleted on this machine.');
  if (chat.status >= 400) return chat;
  return {
    chat, mark: { conversationId, kept: true }, asked: kept, remembersTurn: false,
    ...(kept.turn ? { turn: resumeExternalChatTurn(kept.turn) } : {}),
  };
}

/**
 * Answers the approvals the run here waits for, and follows the run from where the answer before stopped: what it
 * did in between (an approval given on this machine meanwhile, another call it waits for) is not lost, and a run
 * that already ended answers with its end. Nothing is decided when the answer cannot start.
 */
async function answerApprovals(input: FleetRequest): Promise<FleetAnswer | Response> {
  const conversationId = input.waiting?.fleet?.conversationId;
  if (!conversationId) {
    return problem(400, 'approval_not_waiting', 'This response does not wait for an approval. Send the whole conversation in input.');
  }
  const decisions = input.approvals.flatMap(answer => {
    const toolCallId = toolCallOfApprovalRequest(answer.approvalRequestId);
    return toolCallId ? [{ toolCallId, approve: answer.approve, ...(answer.reason ? { reason: answer.reason } : {}) }] : [];
  });
  const fleet: FleetAgentRun = { kind: 'agent' };
  const kept = await keepNumbered(input, conversationId, input.waiting?.lastMessageId);
  const chat = await attachToRunStream({
    conversationId, model: input.chat.model, fleet, ingress: input.ingress,
    ...(input.waiting?.resumeSeq !== undefined ? { fromSeq: input.waiting.resumeSeq } : {}),
    decide: () => decideRunApprovals(conversationId, decisions, { fleet }),
    options: { onAnswerEnd: input.onAnswerEnd, isKept: kept.mark.kept },
  });
  await unlessRefused(input, chat ?? new Response(null, { status: 409 }), conversationId);
  if (!chat) {
    return problem(409, 'fleet_run_ended', 'The run here no longer waits for this approval: it was answered on this machine, or it stopped.');
  }
  if (chat.status >= 400) return chat;
  const turn = input.waiting?.turn;
  return { chat, ...kept, ...(turn ? { turn: resumeExternalChatTurn(turn) } : {}), remembersTurn: false };
}

/** Runs the asking machine's turn here and streams it as chat chunks. */
export async function runFleetAgent(input: FleetRequest): Promise<FleetAnswer | Response> {
  if (input.approvals.length) return answerApprovals(input);
  const request: ChatCompletionRequest = { ...input.chat, stream: true };
  const plan = await planRun(request);
  const runPlain = async (run: Extract<FleetAgentRun, { kind: 'plain' }>): Promise<FleetAnswer> => ({
    chat: await processChatCompletion(request, false, undefined, false, undefined, false, true, undefined, input.ingress, undefined, run),
    mark: run.toolsOff ? { toolsOff: run.toolsOff } : {},
    remembersTurn: true,
  });
  if (plan.kind === 'plain') return runPlain(plan);

  const waiting = input.waiting;
  const waitingIn = waiting?.fleet?.conversationId;
  if (waiting && waitingIn) {
    const kept = await keepNumbered(input, waitingIn, waiting.lastMessageId);
    const chat = await processChatCompletion(request, false, input.requireApproval, false, waitingIn, false, true, undefined,
      input.ingress, continuedTurn(waiting), { kind: 'agent' }, {
        callerTools: true, onAnswerEnd: input.onAnswerEnd, isKept: kept.mark.kept,
        ...(waiting.resumeSeq !== undefined ? { fromSeq: waiting.resumeSeq } : {}),
      });
    return { chat: await unlessRefused(input, chat, waitingIn), ...kept, ...(waiting.turn ? { turn: resumeExternalChatTurn(waiting.turn) } : {}), remembersTurn: true };
  }

  const turn = input.conversationId ? undefined
    : await beginExternalChatTurn({ model: `fleet-agent:${request.model}`, user: `fleet:${input.peerId}`, messages: request.messages });
  try {
    const known = input.conversationId ?? turn?.conversationId;
    const asked = turn?.messages ?? request.messages;
    const last = asked.at(-1);
    const lastId = randomUUID();
    const messages = last ? [...asked.slice(0, -1), { ...withLinesApart(last as FlujoChatMessage), id: lastId }] : asked;
    const conversationId = known ?? randomUUID();
    let run: FleetAgentRun = { kind: 'agent' };
    if (!known && isModelId(request.model)) {
      const built = await setUpQuickChat(conversationId, request.model);
      if (!built.success) {
        await turn?.release();
        if (built.needsFlujoConnection) {
          log.info('A Fleet model answers without this machine\'s tools: the FLUJO connection is off here');
          return runPlain({ kind: 'plain', toolsOff: 'no-tools-connection' });
        }
        log.warn('A Fleet model could not start its Quick Chat here', { status: built.statusCode });
        return setupProblem(built);
      }
      run = { kind: 'agent', flowDefinition: built.flow };
    }
    const isShared = isUnderWay(conversationId);
    const kept = await keepNumbered(input, conversationId, lastId, turn);
    const chat = await unlessRefused(input, await processChatCompletion(
      { ...request, messages, ...(known ? { appendMessages: true } : {}) },
      false, input.requireApproval, false, conversationId, false, true, undefined, input.ingress, turn, run,
      { callerTools: true, onAnswerEnd: input.onAnswerEnd, isKept: kept.mark.kept },
    ), conversationId);
    if (chat.status >= 400) await turn?.release();
    else if (kept.asked && isShared) {
      // The stream of a conversation tells what the run before does, too.
      await chat.body?.cancel();
      return await followNumbered(kept.asked, input);
    } else if (kept.asked) await forgetEarlierAsks(conversationId, kept.asked.id);
    return { chat, ...kept, ...(turn ? { turn } : {}), remembersTurn: true };
  } catch (error) {
    await turn?.release();
    throw error;
  }
}
