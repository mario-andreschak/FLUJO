import type { FetchLike } from '@modelcontextprotocol/client';
import { ErrorCode } from '@modelcontextprotocol/sdk/types.js';

type RequestId = string | number;

function toolCallIn(body: unknown): RequestId | undefined {
  if (typeof body !== 'string') return undefined;
  const { method, id } = JSON.parse(body) as { method?: string; id?: RequestId };
  return method === 'tools/call' ? id : undefined;
}

/** Reads along in the event stream that answers one request. */
class ReadsAlong {
  /** The answer came, or the SDK can fetch the rest itself because an event had an id. */
  isSettled = false;
  private readonly decoder = new TextDecoder();
  private line = '';
  private data: string[] = [];

  constructor(private readonly asked: RequestId) {}

  take(chunk: Uint8Array): void {
    if (this.isSettled) return;
    const [end, ...lines] = this.decoder.decode(chunk, { stream: true }).split('\n');
    this.line += end;
    for (const next of lines) {
      this.read(this.line.replace(/\r$/, ''));
      this.line = next;
    }
  }

  private read(line: string): void {
    if (/^id:\s*\S/.test(line)) this.isSettled = true;
    if (line.startsWith('data:')) this.data.push(line.slice(5));
    if (line !== '') return;
    this.isSettled ||= this.data.length > 0 && this.isAnswer(this.data.join('\n'));
    this.data = [];
  }

  private isAnswer(text: string): boolean {
    try {
      const message = JSON.parse(text) as { id?: RequestId; method?: string };
      return message.id === this.asked && message.method === undefined;
    } catch {
      return false;
    }
  }
}

/**
 * The stream of a tool call can end without the answer: the line broke, or the other FLUJO or the app was closed. The
 * SDK then waits for an answer that nobody sends any more, also when the server is long back. Here the call ends as one
 * whose connection was closed, so the AI hears that the outcome is unknown.
 */
export const endsWithAnswer = (send: FetchLike): FetchLike => async (input, init) => {
  const response = await send(input, init);
  const asked = toolCallIn(init?.body);
  if (asked === undefined || !response.ok || !response.body || !response.headers.get('content-type')?.includes('text/event-stream')) return response;
  const reader = response.body.getReader();
  const along = new ReadsAlong(asked);
  const broken = JSON.stringify({ jsonrpc: '2.0', id: asked, error: { code: ErrorCode.ConnectionClosed, message: 'Connection closed' } });
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { value } = await reader.read().catch((error: unknown) => {
        if (init?.signal?.aborted || along.isSettled) throw error;
        return { value: undefined };
      });
      if (value) {
        along.take(value);
        controller.enqueue(value);
        return;
      }
      if (!along.isSettled) controller.enqueue(new TextEncoder().encode(`\n\ndata: ${broken}\n\n`));
      controller.close();
    },
    cancel: reason => reader.cancel(reason),
  });
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
};
