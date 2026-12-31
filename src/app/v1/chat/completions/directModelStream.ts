import type { DirectCompletionResult } from '@/backend/services/model';
import type { ModelStreamDelta } from '@/backend/services/model/adapters/types';
import { StopSequences } from '@/shared/anthropicMessages/stopSequences';
import { leftOutHeaders } from '@/shared/leftOutTools';

export interface DirectModelStreamHooks {
  onModelDelta: (delta: ModelStreamDelta) => void;
  onIgnoredSettings?: (settings: readonly string[]) => void;
  signal: AbortSignal;
}

type Completed = Extract<DirectCompletionResult, { success: true }>;

const SSE_HEADERS = {
  'Content-Type': 'text/event-stream',
  'Cache-Control': 'no-cache',
  'Connection': 'keep-alive',
};

function failureChunk(error: unknown): { error: { message: string; type: string; code: string } } {
  return {
    error: {
      message: error instanceof Error && error.message ? error.message : 'The model stream was interrupted.',
      type: 'api_error',
      code: 'model_stream_failed',
    },
  };
}

function finalText(completion: Completed['completion']): string {
  const content = completion.choices?.[0]?.message?.content;
  return typeof content === 'string' ? content : '';
}

export function streamDirectModelCompletion(
  model: string,
  start: (hooks: DirectModelStreamHooks) => Promise<DirectCompletionResult>,
  settled: (result: DirectCompletionResult) => Response,
  callerSignal?: AbortSignal,
  /** Extra fields of the first chunk. */
  opening: Record<string, unknown> = {},
  stopSequences: readonly string[] = [],
  baseIgnoredSettings: readonly string[] = [],
): Promise<Response> {
  const encoder = new TextEncoder();
  const abort = new AbortController();
  const chunkId = `chatcmpl-${globalThis.crypto.randomUUID()}`;
  const created = Math.floor(Date.now() / 1000);
  const stop = stopSequences.length > 0 ? new StopSequences(stopSequences) : undefined;
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  let streamedText = '';
  let closed = false;
  let modelIgnoredSettings: readonly string[] = [];

  const frame = (payload: unknown) => encoder.encode(`data: ${JSON.stringify(payload)}\n\n`);
  const chunk = (delta: unknown, finishReason: string | null, extra: Record<string, unknown> = {}) => ({
    id: chunkId,
    object: 'chat.completion.chunk',
    created,
    model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
    ...extra,
  });
  const send = (payload: unknown) => {
    if (!closed) controller?.enqueue(frame(payload));
  };
  const close = () => {
    if (closed) return;
    closed = true;
    controller?.enqueue(encoder.encode('data: [DONE]\n\n'));
    controller?.close();
  };

  return new Promise<Response>((resolve, reject) => {
    const commit = () => {
      const body = new ReadableStream<Uint8Array>({
        start(streamController) {
          controller = streamController;
          send(chunk({ role: 'assistant', content: '' }, null, opening));
        },
        cancel() {
          closed = true;
          abort.abort();
        },
      });
      resolve(new Response(body, {
        headers: {
          ...SSE_HEADERS,
          ...leftOutHeaders({ tools: [], settings: [...new Set([...baseIgnoredSettings, ...modelIgnoredSettings])] }),
        },
      }));
    };

    const onModelDelta = (delta: ModelStreamDelta) => {
      const rawText = delta.contentDelta;
      if (!rawText || closed) return;
      streamedText += rawText;
      const text = stop ? stop.push(rawText) : rawText;
      if (!text) return;
      if (!controller) commit();
      send(chunk({ content: text }, null));
    };

    const finish = (result: Completed) => {
      const choice = result.completion.choices?.[0];
      const text = finalText(result.completion);
      const rawRemainder = text.startsWith(streamedText) ? text.slice(streamedText.length) : '';
      const remainder = stop ? stop.push(rawRemainder) + stop.rest() : rawRemainder;
      const stopped = stop?.reached !== null && stop?.reached !== undefined;
      if (remainder) send(chunk({ content: remainder }, null));
      if (!stopped && result.media?.length) send(chunk({ media: result.media }, null));
      const toolCalls = stopped ? undefined : choice?.message?.tool_calls;
      if (toolCalls?.length) send(chunk({ tool_calls: toolCalls.map((call, index) => ({ index, ...call })) }, null));
      send(chunk({}, stopped ? 'stop' : (choice?.finish_reason ?? 'stop'), {
        ...(result.completion.usage ? { usage: result.completion.usage } : {}),
        ...(result.completion.flujo_routing ? { flujo_routing: result.completion.flujo_routing } : {}),
      }));
      close();
    };

    const signal = callerSignal ? AbortSignal.any([abort.signal, callerSignal]) : abort.signal;
    const onIgnoredSettings = (settings: readonly string[]) => { modelIgnoredSettings = settings; };
    start({ onModelDelta, onIgnoredSettings, signal }).then(result => {
      if (!controller) {
        resolve(settled(result));
        return;
      }
      if (!result.success) {
        send({ error: { ...result.error, status: result.statusCode } });
        close();
        return;
      }
      finish(result);
    }, (error: unknown) => {
      if (!controller) {
        reject(error);
        return;
      }
      send(failureChunk(error));
      close();
    });
  });
}
