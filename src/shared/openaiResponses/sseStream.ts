import type { ChatStreamChunk, ResponsesEvent } from './streamBuilder';

const KEEPALIVE_MS = 15_000;
const KEEPALIVE_FRAME = ': keepalive\n\n';

export interface SseBuilder {
  readonly isTerminal: boolean;
  begin(): ResponsesEvent[];
  accept(chunk: ChatStreamChunk): ResponsesEvent[];
  finish(): ResponsesEvent[];
  fail(failure: { code: string; message: string }): ResponsesEvent[];
  settle(): Promise<void>;
}

export interface SseOptions {
  keepaliveMs?: number;
  keepaliveFrame?: string;
}

function parseChunk(block: string): ChatStreamChunk | undefined {
  const payload = block
    .split('\n')
    .filter(line => line.startsWith('data:'))
    .map(line => line.slice(5).trimStart())
    .join('\n');
  if (payload.length === 0 || payload === '[DONE]') return undefined;
  try {
    const parsed: unknown = JSON.parse(payload);
    return typeof parsed === 'object' && parsed !== null ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function failureMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'The model stream was interrupted.';
}

export function toSse(
  source: ReadableStream<Uint8Array>,
  builder: SseBuilder,
  { keepaliveMs = KEEPALIVE_MS, keepaliveFrame = KEEPALIVE_FRAME }: SseOptions = {},
): ReadableStream<Uint8Array> {
  const reader = source.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = '';
  let pending: Promise<ReadableStreamReadResult<Uint8Array>> | undefined;

  const send = (controller: ReadableStreamDefaultController<Uint8Array>, events: ResponsesEvent[]) => {
    for (const { event, data } of events) controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
  };

  const drain = (): ResponsesEvent[] => {
    const events: ResponsesEvent[] = [];
    for (let boundary = buffer.indexOf('\n\n'); boundary >= 0; boundary = buffer.indexOf('\n\n')) {
      const block = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const chunk = parseChunk(block);
      if (chunk) events.push(...builder.accept(chunk));
    }
    return events;
  };

  const readOrKeepalive = async (): Promise<ReadableStreamReadResult<Uint8Array> | undefined> => {
    pending ??= reader.read();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const idle = new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), keepaliveMs); });
    try {
      const result = await Promise.race([pending, idle]);
      if (result) pending = undefined;
      return result;
    } finally {
      clearTimeout(timer);
    }
  };

  return new ReadableStream<Uint8Array>({
    start(controller) {
      send(controller, builder.begin());
    },
    async pull(controller) {
      try {
        for (;;) {
          const result = await readOrKeepalive();
          if (!result) {
            controller.enqueue(encoder.encode(keepaliveFrame));
            return;
          }
          if (result.done) {
            buffer += decoder.decode();
            const events = [...drain(), ...builder.finish()];
            await builder.settle();
            send(controller, events);
            controller.close();
            return;
          }
          buffer = (buffer + decoder.decode(result.value, { stream: true })).replace(/\r\n/g, '\n');
          const events = drain();
          if (builder.isTerminal) await builder.settle();
          if (events.length > 0) send(controller, events);
          if (builder.isTerminal) {
            await reader.cancel().catch(() => undefined);
            controller.close();
            return;
          }
          if (events.length > 0) return;
        }
      } catch (error) {
        send(controller, builder.fail({ code: 'server_error', message: failureMessage(error) }));
        controller.close();
      }
    },
    async cancel(reason) {
      await reader.cancel(reason).catch(() => undefined);
    },
  });
}

export function toResponsesSse(
  source: ReadableStream<Uint8Array>,
  builder: SseBuilder,
  keepaliveMs = KEEPALIVE_MS,
): ReadableStream<Uint8Array> {
  return toSse(source, builder, { keepaliveMs });
}
