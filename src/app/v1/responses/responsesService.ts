import { NextResponse, type NextRequest } from 'next/server';
import { ConversationLogReadPressureError } from '@/backend/execution/flow/conversationLogReadAdmission';
import { createLogger } from '@/utils/logger';
import { checkChatRateLimit } from '@/utils/http/chatRateLimit';
import { finishChatInputParsing, isChatIngressError, readChatJson, type ChatIngressPermit } from '@/utils/http/chatIngress';
import { completionToResponse, type ChatCompletionBody } from '@/shared/openaiResponses/completionToResponse';
import { translateResponsesRequest, type TranslatedResponsesRequest } from '@/shared/openaiResponses/requestToChat';
import { toResponsesSse } from '@/shared/openaiResponses/sseStream';
import { ResponsesStreamBuilder } from '@/shared/openaiResponses/streamBuilder';
import { createResponseContext, ResponsesRequestError } from '@/shared/openaiResponses/wire';
import { processChatCompletion } from '../chat/completions/chatCompletionService';
import { beginExternalChatTurn, isExternalChatRequest, type ExternalChatTurn } from '../chat/completions/externalChatContinuity';
import type { ChatCompletionRequest, ParsedChatCompletionRequest } from '../chat/completions/requestParser';

const log = createLogger('app/v1/responses/service');

export const responsesCorsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': '*',
  'Access-Control-Allow-Headers': '*',
};

const STREAM_HEADERS = {
  'Content-Type': 'text/event-stream',
  'Cache-Control': 'no-cache',
  'Connection': 'keep-alive',
};

function errorResponse(status: number, code: string, message: string, param: string | null, type: string, headers: Record<string, string> = {}) {
  return NextResponse.json({ error: { message, type, code, param } }, { status, headers: { ...responsesCorsHeaders, ...headers } });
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

function runChat(parsed: ParsedChatCompletionRequest, ingress: ChatIngressPermit, externalTurn: ExternalChatTurn | undefined): Promise<Response> {
  const { flujo, conversation_id, requireApproval, flujodebug, personaTarget, ...completion } = parsed;
  if (!externalTurn) {
    return processChatCompletion(completion as ChatCompletionRequest, flujo, requireApproval, flujodebug, conversation_id, false, true, personaTarget, ingress);
  }
  const request: ChatCompletionRequest = {
    ...completion,
    messages: externalTurn.messages,
    ...(externalTurn.conversationId ? { appendMessages: true } : {}),
  };
  return processChatCompletion(request, flujo, requireApproval, flujodebug, externalTurn.conversationId, false, true, personaTarget, ingress, externalTurn);
}

async function toResponsesReply(chat: Response, translated: TranslatedResponsesRequest): Promise<Response> {
  if (chat.status >= 400) {
    return new NextResponse(chat.body, { status: chat.status, headers: { ...Object.fromEntries(chat.headers.entries()), ...responsesCorsHeaders } });
  }
  const context = createResponseContext(translated.chat.model, translated.echo);
  const bindings = translated.bindings;
  if (translated.chat.stream) {
    if (!chat.body) return errorResponse(502, 'empty_stream', 'The model produced no stream.', null, 'api_error');
    const builder = new ResponsesStreamBuilder(context, bindings, translated.exposesClientTools);
    return new NextResponse(toResponsesSse(chat.body, builder), { status: 200, headers: { ...STREAM_HEADERS, ...responsesCorsHeaders } });
  }
  const completion = (await chat.json()) as ChatCompletionBody;
  return NextResponse.json(completionToResponse(completion, context, bindings, translated.exposesClientTools), { headers: responsesCorsHeaders });
}

export async function handleResponsesRequest(request: NextRequest, ingress: ChatIngressPermit): Promise<Response> {
  const rate = checkChatRateLimit(request.headers.get('x-forwarded-for'));
  if (rate !== 'allowed') {
    return errorResponse(429, rate === 'capacity' ? 'chat_rate_capacity' : 'rate_limit_exceeded',
      rate === 'capacity' ? 'Chat IP quota capacity is busy. Retry after the current minute window expires.' : 'Rate limit exceeded. Please try again later.',
      null, 'rate_limit_error', { 'Retry-After': '60' });
  }

  let externalTurn: ExternalChatTurn | undefined;
  try {
    const decoded = await readChatJson(request, ingress);
    if (typeof decoded.data !== 'object' || decoded.data === null || Array.isArray(decoded.data)) {
      return errorResponse(400, 'invalid_request', 'The request body must be a JSON object.', null, 'invalid_request_error');
    }
    const translated = translateResponsesRequest(decoded.data as Record<string, unknown>);
    finishChatInputParsing(ingress, decoded.characters, decoded.values, decoded.rawBytes);
    log.info('Handling responses request', {
      modelCharacters: translated.chat.model.length,
      messageCount: translated.chat.messages.length,
      stream: translated.chat.stream,
      toolCount: translated.chat.tools?.length ?? 0,
      ignoredTools: translated.ignoredTools,
    });

    const parsed = parsedChatRequest(translated);
    externalTurn = isExternalChatRequest(request.method, parsed) ? await beginExternalChatTurn(parsed) : undefined;
    const chat = await runChat(parsed, ingress, externalTurn);
    if (chat.status >= 400) await externalTurn?.release();
    return await toResponsesReply(chat, translated);
  } catch (error) {
    await externalTurn?.release();
    if (error instanceof ConversationLogReadPressureError) throw error;
    if (error instanceof ResponsesRequestError) {
      return errorResponse(error.status, error.code, error.message, error.param, 'invalid_request_error');
    }
    if (isChatIngressError(error)) {
      const busy = error.status === 429 || error.status === 503;
      return errorResponse(error.status, error.code, error.message, null,
        error.status === 429 ? 'rate_limit_error' : error.status === 503 ? 'api_error' : 'invalid_request_error',
        busy ? { 'Retry-After': '5' } : {});
    }
    log.error('Error handling responses request', { errorType: error instanceof Error ? error.name : typeof error });
    return errorResponse(500, 'internal_error', error instanceof Error ? error.message : 'Failed to process the response request.', null, 'internal_error');
  }
}
