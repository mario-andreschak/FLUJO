import type { DirectCompletionResult } from '@/backend/services/model';
import type { ModelStreamDelta } from '@/backend/services/model/adapters/types';

export interface DirectModelStreamHooks {
  onModelDelta: (delta: ModelStreamDelta) => void;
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
): Promise<Response> {
  const encoder = new TextEncoder();
  const abort = new AbortController();
  const chunkId = `chatcmpl-${globalThis.crypto.randomUUID()}`;
  const created = Math.floor(Date.now() / 1000);
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  let streamedText = '';
  let closed = false;
  let promiseSettled = false;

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
    const resolveOnce = (response: Response) => {
      if (promiseSettled) return;
      promiseSettled = true;
      resolve(response);
    };
    const rejectOnce = (error: unknown) => {
      if (promiseSettled) return;
      promiseSettled = true;
      reject(error);
    };
    const onCallerAbort = () => {
      closed = true;
      abort.abort(callerSignal?.reason);
      if (controller) {
        try {
          controller.close();
        } catch {
          // Stream was already closed or cancelled.
        }
        return;
      }
      resolveOnce(new Response(null, { status: 499, headers: { 'Cache-Control': 'no-store' } }));
    };
    if (callerSignal?.aborted) {
      onCallerAbort();
      return;
    }
    callerSignal?.addEventListener('abort', onCallerAbort, { once: true });
    const detachCaller = () => {
      callerSignal?.removeEventListener('abort', onCallerAbort);
    };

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
      resolveOnce(new Response(body, { headers: SSE_HEADERS }));
    };

    const onModelDelta = (delta: ModelStreamDelta) => {
      const text = delta.contentDelta;
      if (!text || closed) return;
      if (!controller) commit();
      streamedText += text;
      send(chunk({ content: text }, null));
    };

    const finish = (result: Completed) => {
      const choice = result.completion.choices?.[0];
      const text = finalText(result.completion);
      const remainder = text.startsWith(streamedText) ? text.slice(streamedText.length) : '';
      if (remainder) send(chunk({ content: remainder }, null));
      if (result.media?.length) send(chunk({ media: result.media }, null));
      const toolCalls = choice?.message?.tool_calls;
      if (toolCalls?.length) send(chunk({ tool_calls: toolCalls.map((call, index) => ({ index, ...call })) }, null));
      send(chunk({}, choice?.finish_reason ?? 'stop', {
        ...(result.completion.usage ? { usage: result.completion.usage } : {}),
        ...(result.completion.flujo_routing ? { flujo_routing: result.completion.flujo_routing } : {}),
      }));
      close();
    };

    start({ onModelDelta, signal: abort.signal }).then(result => {
      detachCaller();
      if (!controller) {
        resolveOnce(settled(result));
        return;
      }
      if (!result.success) {
        send(failureChunk(new Error(result.error.message)));
        close();
        return;
      }
      finish(result);
    }, (error: unknown) => {
      detachCaller();
      if (!controller) {
        rejectOnce(error);
        return;
      }
      send(failureChunk(error));
      close();
    });
  });
}
