/** A comment of the event stream. The web server sends the head of an answer only together with its first bytes. */
const FIRST_LINE = ': working\n\n';

/**
 * Answers a request with a server of its own and closes it. A tool call is answered as an event stream, so its server
 * stays until the answer is read; every other answer is complete when it is handed over.
 */
export async function answerAndClose(isToolCall: boolean, answer: () => Promise<Response>, close: () => Promise<unknown>): Promise<Response> {
  if (isToolCall) return untilAnswered(answer, close, FIRST_LINE);
  try {
    return await answer();
  } finally {
    await close();
  }
}

/**
 * Answers a request and calls `ended` once nobody works on the answer any more: when it is complete, when it
 * failed, and for an event stream when the caller has read it to its end or hung up.
 */
export async function untilAnswered(answer: () => Promise<Response>, ended: () => unknown, opening?: string): Promise<Response> {
  let response: Response;
  try {
    response = await answer();
  } catch (error) {
    await ended();
    throw error;
  }
  if (!response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
    await ended();
    return response;
  }
  const reader = response.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    start: controller => { if (opening) controller.enqueue(new TextEncoder().encode(opening)); },
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (!done) return controller.enqueue(value);
        controller.close();
      } catch (error) {
        controller.error(error);
      }
      await ended();
    },
    async cancel(reason) {
      try {
        await reader.cancel(reason);
      } finally {
        await ended();
      }
    },
  });
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}
