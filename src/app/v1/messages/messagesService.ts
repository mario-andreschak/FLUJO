import { NextResponse, type NextRequest } from 'next/server';
import { estimateWireInputTokens } from '@/backend/execution/flow/handlers/wireTokenEstimate';
import { flowService } from '@/backend/services/flow';
import { runsOneModel } from '@/shared/requestSettings';
import { createLogger } from '@/utils/logger';
import { checkChatRateLimit } from '@/utils/http/chatRateLimit';
import { finishChatInputParsing, isChatIngressError, readChatJson, type ChatIngressPermit } from '@/utils/http/chatIngress';
import { completionToMessage, type ChatCompletionBody } from '@/shared/anthropicMessages/completionToMessage';
import { translateMessagesRequest, type TranslatedMessagesRequest } from '@/shared/anthropicMessages/requestToChat';
import { MESSAGES_PING_FRAME, MessagesStreamBuilder } from '@/shared/anthropicMessages/streamBuilder';
import { errorBody, MessagesRequestError } from '@/shared/anthropicMessages/wire';
import { IGNORED_SETTINGS_HEADER, leftOutHeaders } from '@/shared/leftOutTools';
import { withWordsForModel, wordsForFormat } from '@/shared/requestSettings';
import { toSse } from '@/shared/openaiResponses/sseStream';
import { processChatCompletion } from '../chat/completions/chatCompletionService';
import { beginExternalChatTurn, isExternalChatRequest, type ExternalChatTurn } from '../chat/completions/externalChatContinuity';
import type { ChatCompletionRequest, ParsedChatCompletionRequest } from '../chat/completions/requestParser';

const log = createLogger('app/v1/messages/service');

const STREAM_HEADERS = {
  'Content-Type': 'text/event-stream',
  'Cache-Control': 'no-cache',
  'Connection': 'keep-alive',
};

export function messagesErrorResponse(status: number, message: string, headers?: Record<string, string>) {
  return NextResponse.json(errorBody(status, message), { status, headers });
}

function parsedChatRequest(translated: TranslatedMessagesRequest): ParsedChatCompletionRequest {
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

// A flow offers the request's tools on every step; their calls come back as tool_use blocks (#1975).
const RUN_OPTIONS = { callerTools: true };

function runChat(parsed: ParsedChatCompletionRequest, ingress: ChatIngressPermit, externalTurn: ExternalChatTurn | undefined): Promise<Response> {
  const { flujo, conversation_id, requireApproval, flujodebug, personaTarget, ...completion } = parsed;
  if (!externalTurn) {
    return processChatCompletion(completion as ChatCompletionRequest, flujo, requireApproval, flujodebug, conversation_id, false, true, personaTarget, ingress,
      undefined, undefined, RUN_OPTIONS);
  }
  const request: ChatCompletionRequest = {
    ...completion,
    messages: externalTurn.messages,
    ...(externalTurn.conversationId ? { appendMessages: true } : {}),
  };
  return processChatCompletion(request, flujo, requireApproval, flujodebug, externalTurn.conversationId, false, true, personaTarget, ingress, externalTurn,
    undefined, RUN_OPTIONS);
}

function refusedRequest({ status, message, errorCode }: MessagesRequestError): Response {
  const { headers } = messagesErrorResponse(status, message);
  return NextResponse.json(errorBody(status, message, errorCode), { status, headers });
}

async function chatErrorMessage(chat: Response): Promise<string> {
  const raw = await chat.text().catch(() => '');
  try {
    const parsed: unknown = JSON.parse(raw);
    const error = typeof parsed === 'object' && parsed !== null ? (parsed as { error?: unknown }).error : undefined;
    if (typeof error === 'string' && error) return error;
    if (typeof error === 'object' && error !== null) {
      const message = (error as { message?: unknown }).message;
      if (typeof message === 'string' && message) return message;
    }
  } catch {
    return raw || `The request failed with status ${chat.status}.`;
  }
  return raw || `The request failed with status ${chat.status}.`;
}

async function toMessagesReply(chat: Response, translated: TranslatedMessagesRequest): Promise<Response> {
  if (chat.status >= 400) {
    const retryAfter = chat.headers.get('retry-after');
    return messagesErrorResponse(chat.status, await chatErrorMessage(chat), retryAfter ? { 'Retry-After': retryAfter } : {});
  }
  const { model } = translated.chat;
  const headers = leftOutHeaders({
    tools: translated.ignoredTools,
    blocks: translated.ignoredBlocks,
    settings: [...translated.ignoredSettings, ...(chat.headers.has(IGNORED_SETTINGS_HEADER) ? ['output_config.effort'] : [])],
  });
  if (translated.chat.stream) {
    if (!chat.body) return messagesErrorResponse(502, 'The model produced no stream.');
    const builder = new MessagesStreamBuilder(model, translated.bindings, translated.stopSequences);
    return new NextResponse(toSse(chat.body, builder, { keepaliveFrame: MESSAGES_PING_FRAME }), {
      status: 200, headers: { ...STREAM_HEADERS, ...headers },
    });
  }
  const completion = (await chat.json()) as ChatCompletionBody;
  const finish = completion.choices?.[0]?.finish_reason;
  if (finish === 'error') return messagesErrorResponse(500, 'The model reported an error before it finished.');
  return NextResponse.json(completionToMessage(completion, model, translated.bindings, translated.stopSequences), { headers });
}

export async function handleMessagesRequest(request: NextRequest, ingress: ChatIngressPermit): Promise<Response> {
  const rate = checkChatRateLimit(request.headers.get('x-forwarded-for'));
  if (rate !== 'allowed') {
    return messagesErrorResponse(429,
      rate === 'capacity' ? 'Chat IP quota capacity is busy. Retry after the current minute window expires.' : 'Rate limit exceeded. Please try again later.',
      { 'Retry-After': '60' });
  }

  let externalTurn: ExternalChatTurn | undefined;
  try {
    const decoded = await readChatJson(request, ingress);
    if (typeof decoded.data !== 'object' || decoded.data === null || Array.isArray(decoded.data)) {
      return messagesErrorResponse(400, 'The request body must be a JSON object.');
    }
    const translated = translateMessagesRequest(decoded.data as Record<string, unknown>);
    finishChatInputParsing(ingress, decoded.characters, decoded.values, decoded.rawBytes);
    log.info('Handling messages request', {
      modelCharacters: translated.chat.model.length,
      messageCount: translated.chat.messages.length,
      stream: translated.chat.stream,
      toolCount: translated.chat.tools?.length ?? 0,
      ignoredTools: translated.ignoredTools,
      ignoredBlocks: translated.ignoredBlocks,
    });

    const parsed = parsedChatRequest(translated);
    externalTurn = isExternalChatRequest(request.method, parsed) ? await beginExternalChatTurn(parsed) : undefined;
    if (translated.chat.stream && !runsOneModel(translated.chat.model) && !externalTurn?.conversationId) {
      const flowName = translated.chat.model.replace(/^flow-/, '');
      if (!(await flowService.getFlowByName(flowName))) {
        await externalTurn?.release();
        return messagesErrorResponse(400, `Flow not found: ${flowName}`);
      }
    }
    const chat = await runChat(parsed, ingress, externalTurn);
    if (chat.status >= 400) await externalTurn?.release();
    return await toMessagesReply(chat, translated);
  } catch (error) {
    await externalTurn?.release();
    if (error instanceof MessagesRequestError) return refusedRequest(error);
    if (isChatIngressError(error)) {
      const busy = error.status === 429 || error.status === 503;
      return messagesErrorResponse(error.status, error.message, busy ? { 'Retry-After': '5' } : {});
    }
    log.error('Error handling messages request', { errorType: error instanceof Error ? error.name : typeof error });
    return messagesErrorResponse(500, error instanceof Error ? error.message : 'Failed to process the messages request.');
  }
}

export async function handleCountTokensRequest(request: NextRequest, ingress: ChatIngressPermit): Promise<Response> {
  try {
    const decoded = await readChatJson(request, ingress);
    if (typeof decoded.data !== 'object' || decoded.data === null || Array.isArray(decoded.data)) {
      return messagesErrorResponse(400, 'The request body must be a JSON object.');
    }
    const translated = translateMessagesRequest(decoded.data as Record<string, unknown>);
    finishChatInputParsing(ingress, decoded.characters, decoded.values, decoded.rawBytes);
    const { messages, tools, response_format: format } = translated.chat;
    return NextResponse.json({ input_tokens: estimateWireInputTokens(withWordsForModel(messages, wordsForFormat(format)), tools) });
  } catch (error) {
    if (error instanceof MessagesRequestError) return refusedRequest(error);
    if (isChatIngressError(error)) {
      const busy = error.status === 429 || error.status === 503;
      return messagesErrorResponse(error.status, error.message, busy ? { 'Retry-After': '5' } : {});
    }
    log.error('Error counting message tokens', { errorType: error instanceof Error ? error.name : typeof error });
    return messagesErrorResponse(500, error instanceof Error ? error.message : 'Failed to count tokens.');
  }
}
