import { NextResponse, type NextRequest } from 'next/server';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { flowService } from '@/backend/services/flow';
import { runsOneModel } from '@/shared/requestSettings';
import { createLogger } from '@/utils/logger';
import { isStorageError } from '@/utils/durableSave';
import { oneAfterTheOther } from '@/utils/oneAfterTheOther';
import { bindToCurrentWorkspace, workspaceCacheKey } from '@/utils/workspace';
import { checkChatRateLimit } from '@/utils/http/chatRateLimit';
import { claimChatIngress, finishChatInputParsing, isChatIngressError, readChatJson, type ChatIngressPermit } from '@/utils/http/chatIngress';
import { FLEET_ASK_METADATA, FLEET_ASK_NOT_KNOWN } from '@/shared/fleetModels';
import { IGNORED_SETTINGS_HEADER, leftOutHeaders, mergeIgnoredSettings } from '@/shared/leftOutTools';
import { completionToResponse, type ChatCompletionBody } from '@/shared/openaiResponses/completionToResponse';
import type { OpenFleetStep } from '@/shared/openaiResponses/fleetSteps';
import { translateResponsesRequest, type TranslatedResponsesRequest } from '@/shared/openaiResponses/requestToChat';
import { toResponsesSse } from '@/shared/openaiResponses/sseStream';
import { ResponsesStreamBuilder, type ResponsesStreamOptions } from '@/shared/openaiResponses/streamBuilder';
import { createResponseContext, ResponsesRequestError, type ResponseObject } from '@/shared/openaiResponses/wire';
import { CONVERSATION_ID_HEADER, processChatCompletion } from '../chat/completions/chatCompletionService';
import { beginExternalChatTurn, isExternalChatRequest, type ExternalChatTurn } from '../chat/completions/externalChatContinuity';
import { parseRequireApproval, type ChatCompletionRequest, type ParsedChatCompletionRequest } from '../chat/completions/requestParser';
import { askTakenUp, continuedTurn, fleetAgentCaller, fleetRunUsage, followNumbered, runFleetAgent, type FleetAnswer } from './fleetAgent';
import {
  answeredText,
  claimWaitingResponse,
  forgetWaitingResponse,
  inputItemsOf,
  releaseWaitingResponse,
  rememberWaitingResponse,
  type NumberedAsk,
  type WaitingResponse,
} from './waitingResponses';

const log = createLogger('app/v1/responses/service');

const STREAM_HEADERS = {
  'Content-Type': 'text/event-stream',
  'Cache-Control': 'no-cache',
  'Connection': 'keep-alive',
};

export const PREVIOUS_RESPONSE_GONE = 'FLUJO keeps a response only while it waits for your tool results. Send the whole conversation in input.';

function errorResponse(status: number, code: string, message: string, param: string | null, type: string, headers?: Record<string, string>) {
  return NextResponse.json({ error: { message, type, code, param } }, { status, headers });
}

function parsedChatRequest(translated: TranslatedResponsesRequest): ParsedChatCompletionRequest {
  return {
    ...translated.chat,
    flujo: false,
    requireApproval: undefined,
    flujodebug: false,
    compactToolPayloads: false,
    appendMessages: false,
    fleetAgent: false,
  };
}

/** Where an answer stopped in its run's events, heard while the answer is made. */
interface AnswerEnd {
  seq?: number;
}

/**
 * Runs the request. A chat app's new turn joins the conversation its history matches; a continued response runs on
 * from the whole conversation, which finds the run that waits for these tool results (also when the request does not
 * send its tools again) and goes on where the answer before stopped.
 */
function runChat(parsed: ParsedChatCompletionRequest, ingress: ChatIngressPermit, externalTurn: ExternalChatTurn | undefined,
  waiting: WaitingResponse | undefined, end: AnswerEnd): Promise<Response> {
  const { flujo, conversation_id, requireApproval, flujodebug, personaTarget, ...completion } = parsed;
  const continues = Boolean(waiting);
  const options = {
    callerTools: Boolean(completion.tools?.length) || continues,
    ...(waiting?.resumeSeq !== undefined ? { fromSeq: waiting.resumeSeq } : {}),
    onAnswerEnd: (seq: number) => { end.seq = seq; },
  };
  if (!externalTurn || continues) {
    return processChatCompletion(completion as ChatCompletionRequest, flujo, requireApproval, flujodebug, conversation_id, false, true, personaTarget,
      ingress, externalTurn, undefined, options);
  }
  const request: ChatCompletionRequest = {
    ...completion,
    messages: externalTurn.messages,
    ...(externalTurn.conversationId ? { appendMessages: true } : {}),
  };
  return processChatCompletion(request, flujo, requireApproval, flujodebug, externalTurn.conversationId, false, true, personaTarget, ingress,
    externalTurn, undefined, options);
}

/** How an answer is kept when it ends waiting for its caller, so the caller can continue it. */
interface Keeping {
  requestInput: readonly unknown[];
  turn?: ExternalChatTurn;
  answeredBefore: string;
  fleet?: { peerId: string; openSteps?: readonly OpenFleetStep[]; answer: FleetAnswer; startedAt: number };
  end: AnswerEnd;
}

function keepIfWaiting(response: ResponseObject, openSteps: OpenFleetStep[], keeping: Keeping, conversationId: string | undefined): void {
  const fleet = keeping.fleet;
  const fleetConversation = fleet?.answer.mark.conversationId ?? response.conversation?.id;
  const lastMessageId = fleetConversation ? FlowExecutor.conversationStates.get(fleetConversation)?.messages.at(-1)?.id : undefined;
  const kept = rememberWaitingResponse({
    response,
    requestInput: keeping.requestInput,
    ...(conversationId ?? fleetConversation ? { conversationId: conversationId ?? fleetConversation } : {}),
    ...(fleet ? { fleet: { peerId: fleet.peerId, ...(fleetConversation ? { conversationId: fleetConversation } : {}), openSteps } } : {}),
    ...(keeping.turn ? { turn: keeping.turn } : {}),
    answeredBefore: keeping.answeredBefore,
    ...(keeping.end.seq !== undefined ? { resumeSeq: keeping.end.seq } : {}),
    ...(lastMessageId ? { lastMessageId } : {}),
    ...(fleet?.answer.asked ? { ask: fleet.answer.asked.ask } : {}),
  });
  const runEnded = response.status === 'completed' && (!fleet || response.flujo_fleet_agent?.status === 'completed');
  if (!kept && runEnded && fleet && !fleet.answer.remembersTurn && keeping.turn && fleetConversation) {
    void keeping.turn.remember(keeping.answeredBefore + answeredText(response), fleetConversation, lastMessageId);
  }
}

function fleetUsageOf(fleet: NonNullable<Keeping['fleet']>): ReturnType<typeof fleetRunUsage> | undefined {
  const conversationId = fleet.answer.mark.conversationId;
  return conversationId ? fleetRunUsage(conversationId, fleet.startedAt) : undefined;
}

/** Reads a whole answer stream and gives its final Response. */
async function finalResponseOf(stream: ReadableStream<Uint8Array>, settled: Promise<ResponseObject>): Promise<ResponseObject> {
  const reader = stream.getReader();
  for (let read = await reader.read(); !read.done; read = await reader.read()) { /* the builder keeps the response */ }
  return settled;
}

async function toResponsesReply(chat: Response, translated: TranslatedResponsesRequest, keeping: Keeping,
  { previousResponseId, id }: { previousResponseId?: string; id?: string } = {}): Promise<Response> {
  if (chat.status >= 400) return chat;
  const ignoredSettings = mergeIgnoredSettings(translated.ignoredSettings, chat.headers.get(IGNORED_SETTINGS_HEADER));
  const echo = ignoredSettings.includes('reasoning') || ignoredSettings.includes('reasoning.effort')
    ? { ...translated.echo, reasoning: { ...translated.echo.reasoning, effort: null } }
    : translated.echo;
  const context = createResponseContext(translated.chat.model, echo, previousResponseId, id);
  const bindings = translated.bindings;
  const headers = leftOutHeaders({ tools: translated.ignoredTools, settings: ignoredSettings });
  const conversationId = chat.headers.get(CONVERSATION_ID_HEADER) ?? undefined;
  const fleet = keeping.fleet;
  if (translated.chat.stream || fleet) {
    if (!chat.body) return errorResponse(502, 'empty_stream', 'The model produced no stream.', null, 'api_error');
    let settle: (response: ResponseObject) => void = () => undefined;
    const settled = new Promise<ResponseObject>(resolve => { settle = resolve; });
    const options: ResponsesStreamOptions = {
      ...(fleet ? { fleet: { mark: fleet.answer.mark, openSteps: fleet.openSteps, measure: () => fleetUsageOf(fleet) } } : {}),
      onTerminal: bindToCurrentWorkspace((response, openSteps) => {
        keepIfWaiting(response, openSteps, keeping, conversationId);
        settle(response);
      }),
    };
    const builder = new ResponsesStreamBuilder(context, bindings, translated.exposesClientTools || Boolean(fleet), options);
    const stream = toResponsesSse(chat.body, builder);
    if (translated.chat.stream) return new NextResponse(stream, { status: 200, headers: { ...STREAM_HEADERS, ...headers } });
    return NextResponse.json(await finalResponseOf(stream, settled), { headers });
  }
  const completion = (await chat.json()) as ChatCompletionBody;
  const response = completionToResponse(completion, context, bindings, translated.exposesClientTools);
  keepIfWaiting(response, [], keeping, conversationId);
  return NextResponse.json(response, { headers });
}

type JsonObject = Record<string, unknown>;

/**
 * `previous_response_id`: the request continues a response FLUJO keeps because it waits for its caller. Its
 * conversation so far comes first, then the new input. Instructions are not carried over, as in OpenAI's API. The
 * response is claimed while this request runs, so no other request continues it at the same time.
 */
async function continuing(body: JsonObject, peerId: string | null): Promise<{ body: JsonObject; waiting?: WaitingResponse }> {
  const previous = body.previous_response_id;
  if (previous === undefined || previous === null) return { body };
  const waiting = typeof previous === 'string' ? await claimWaitingResponse(previous, { peerId }) : undefined;
  if (!waiting) throw new ResponsesRequestError('previous_response_not_found', PREVIOUS_RESPONSE_GONE, 'previous_response_id');
  const { previous_response_id: _continued, ...rest } = body;
  return { body: { ...rest, input: [...waiting.input, ...inputItemsOf(body.input)] }, waiting };
}

const askNumberOf = (metadata: JsonObject): string | undefined => {
  const number = metadata[FLEET_ASK_METADATA];
  return typeof number === 'string' && /^resp_[A-Za-z0-9_-]{1,128}$/.test(number) ? number : undefined;
};

const conversationOf = ({ conversationId }: JsonObject): string | undefined =>
  typeof conversationId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(conversationId) ? conversationId : undefined;

const startingAsks = new Map<string, Promise<unknown>>();

/** The same number twice at a time: the second waits until the first has begun its run, and then finds it. */
const whenItsTurn = (number: string): Promise<() => void> => new Promise(mayBegin => {
  void oneAfterTheOther(startingAsks, workspaceCacheKey(number), () => new Promise<void>(begun => { mayBegin(begun); }));
});

/** What became of the run that began with this number, told from the begin of its request. */
async function tellNumbered(kept: NumberedAsk, body: JsonObject, peerId: string, ingress: ChatIngressPermit): Promise<Response> {
  const requestInput = kept.input.slice(0, kept.ask.items);
  const translated = translateResponsesRequest({ ...body, input: requestInput, tools: undefined });
  const end: AnswerEnd = {};
  const owner = claimChatIngress(ingress);
  try {
    const answer = await followNumbered(kept, { chat: translated.chat as ChatCompletionRequest, ingress, onAnswerEnd: seq => { end.seq = seq; } });
    if (answer instanceof Response) return answer;
    return await toResponsesReply(answer.chat, translated, {
      requestInput, answeredBefore: kept.answered.slice(0, kept.ask.answered), ...(answer.turn ? { turn: answer.turn } : {}),
      fleet: { peerId, openSteps: kept.fleet?.openSteps, answer, startedAt: kept.ask.askedAt },
      end,
    }, { id: kept.id });
  } finally {
    owner.release();
  }
}

export async function handleResponsesRequest(request: NextRequest, ingress: ChatIngressPermit): Promise<Response> {
  const rate = checkChatRateLimit(request.headers.get('x-forwarded-for'));
  if (rate !== 'allowed') {
    return errorResponse(429, rate === 'capacity' ? 'chat_rate_capacity' : 'rate_limit_exceeded',
      rate === 'capacity' ? 'Chat IP quota capacity is busy. Retry after the current minute window expires.' : 'Rate limit exceeded. Please try again later.',
      null, 'rate_limit_error', { 'Retry-After': '60' });
  }

  let externalTurn: ExternalChatTurn | undefined;
  let waiting: WaitingResponse | undefined;
  let answerStarted = false;
  let begun: () => void = () => undefined;
  const started = (reply: Response): Response => {
    answerStarted = reply.status < 400;
    return reply;
  };
  try {
    const decoded = await readChatJson(request, ingress);
    if (typeof decoded.data !== 'object' || decoded.data === null || Array.isArray(decoded.data)) {
      return errorResponse(400, 'invalid_request', 'The request body must be a JSON object.', null, 'invalid_request_error');
    }
    const raw = decoded.data as JsonObject;
    const metadata = (typeof raw.metadata === 'object' && raw.metadata !== null ? raw.metadata : {}) as Record<string, unknown>;
    const fleetPeer = await fleetAgentCaller(request, metadata.fleetAgent === 'true');
    const number = fleetPeer ? askNumberOf(metadata) : undefined;
    const conversationId = conversationOf(metadata);
    if (fleetPeer && number) {
      begun = await whenItsTurn(number);
      const { previous_response_id: _continued, ...body } = raw;
      const kept = await askTakenUp(number, fleetPeer, ingress.signal);
      if (kept) {
        finishChatInputParsing(ingress, decoded.characters, decoded.values, decoded.rawBytes);
        return await tellNumbered(kept, body, fleetPeer, ingress);
      }
      if (raw.input === undefined) {
        throw new ResponsesRequestError(FLEET_ASK_NOT_KNOWN, 'This machine never got a request with this number, or its chat was deleted.', 'metadata', 404);
      }
    }
    const continued = await continuing(raw, fleetPeer);
    const body = continued.body;
    waiting = continued.waiting;
    const translated = translateResponsesRequest(body);
    finishChatInputParsing(ingress, decoded.characters, decoded.values, decoded.rawBytes);
    log.info('Handling responses request', {
      modelCharacters: translated.chat.model.length,
      messageCount: translated.chat.messages.length,
      stream: translated.chat.stream,
      toolCount: translated.chat.tools?.length ?? 0,
      ignoredTools: translated.ignoredTools,
      continues: Boolean(waiting),
      fleet: Boolean(fleetPeer),
    });
    const requestInput = inputItemsOf(body.input);
    const answeredBefore = waiting?.answered ?? '';
    const previousResponseId = waiting?.id;
    const end: AnswerEnd = {};

    if (fleetPeer) {
      const startedAt = Date.now();
      const answer = await runFleetAgent({
        chat: translated.chat as ChatCompletionRequest,
        peerId: fleetPeer,
        ingress,
        requireApproval: metadata.requireApproval === 'true' || metadata.requireApproval === 'false' ? parseRequireApproval(metadata.requireApproval, metadata.approvalLevel) : undefined,
        ...(conversationId ? { conversationId } : {}),
        ...(waiting ? { waiting } : {}),
        approvals: translated.approvalResponses,
        ...(number ? { numbered: { id: number, input: requestInput } } : {}),
        onAnswerEnd: seq => { end.seq = seq; },
      });
      if (answer instanceof Response) return answer;
      return started(await toResponsesReply(answer.chat, translated, {
        requestInput, answeredBefore, ...(answer.turn ? { turn: answer.turn } : {}),
        fleet: { peerId: fleetPeer, ...(waiting?.fleet ? { openSteps: waiting.fleet.openSteps } : {}), answer, startedAt },
        end,
      }, { previousResponseId, id: number }));
    }
    if (translated.approvalResponses.length) {
      throw new ResponsesRequestError('unsupported_input_item', 'mcp_approval_response answers an approval FLUJO asked a connected machine for; this request has none to answer.', 'input');
    }

    const parsed = parsedChatRequest(translated);
    externalTurn = waiting ? continuedTurn(waiting)
      : isExternalChatRequest(request.method, parsed) ? await beginExternalChatTurn(parsed) : undefined;
    if (translated.chat.stream && !runsOneModel(translated.chat.model) && !waiting?.conversationId && !externalTurn?.conversationId) {
      const flowName = translated.chat.model.replace(/^flow-/, '');
      if (!(await flowService.getFlowByName(flowName))) {
        await externalTurn?.release();
        return errorResponse(400, 'flow_not_found', `Flow not found: ${flowName}`, 'model', 'invalid_request_error');
      }
    }
    const chat = await runChat(parsed, ingress, externalTurn, waiting, end);
    if (chat.status >= 400) await externalTurn?.release();
    return started(await toResponsesReply(chat, translated, { requestInput, answeredBefore, ...(externalTurn ? { turn: externalTurn } : {}), end }, { previousResponseId }));
  } catch (error) {
    await externalTurn?.release();
    if (error instanceof ResponsesRequestError) {
      return errorResponse(error.status, error.code, error.message, error.param, 'invalid_request_error');
    }
    if (isChatIngressError(error)) {
      const busy = error.status === 429 || error.status === 503;
      return errorResponse(error.status, error.code, error.message, null,
        error.status === 429 ? 'rate_limit_error' : error.status === 503 ? 'api_error' : 'invalid_request_error',
        busy ? { 'Retry-After': '5' } : {});
    }
    if (isStorageError(error)) {
      log.warn('A request could not be looked up on the disk; its caller asks again', { error });
      return errorResponse(503, 'storage_unavailable', 'This FLUJO cannot read what it needs from its disk right now. Try again in a moment.', null, 'api_error', { 'Retry-After': '5' });
    }
    log.error('Error handling responses request', { errorType: error instanceof Error ? error.name : typeof error });
    return errorResponse(500, 'internal_error', error instanceof Error ? error.message : 'Failed to process the response request.', null, 'internal_error');
  } finally {
    begun();
    if (waiting && answerStarted) await forgetWaitingResponse(waiting.id);
    else if (waiting) releaseWaitingResponse(waiting.id);
  }
}
