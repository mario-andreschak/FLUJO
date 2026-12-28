// A streamed answer of the Chat Completions kind says when it is whole: with a finish reason or with [DONE]. When the
// connection only closes, half an answer is all there is, and the OpenAI SDK would take it for the whole one.

const SAYS_IT_IS_WHOLE = /(?:^data:\s*\[DONE\])|(?:"finish_reason"\s*:\s*"[^"])/m;

export const ANSWER_BROKE_OFF = {
  code: 'provider_stream_incomplete',
  type: 'provider_response_error',
  message: 'The answer broke off: the connection to the AI ended before it was finished. Try again.',
} as const;

function sayingWhenItBrokeOff(): TransformStream<Uint8Array, Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let isWhole = false;
  let openLine = '';
  return new TransformStream({
    transform(bytes, controller) {
      const text = decoder.decode(bytes, { stream: true });
      const end = text.lastIndexOf('\n') + 1;
      if (end === 0) {
        openLine += text;
        return;
      }
      const lines = openLine + text.slice(0, end);
      openLine = text.slice(end);
      isWhole ||= SAYS_IT_IS_WHOLE.test(lines);
      controller.enqueue(encoder.encode(lines));
    },
    flush(controller) {
      controller.enqueue(encoder.encode(isWhole || SAYS_IT_IS_WHOLE.test(openLine) ? openLine
        : `\nevent: error\ndata: ${JSON.stringify(ANSWER_BROKE_OFF)}\n\n`));
    },
  });
}

/** A fetch whose streamed answers end with an error when they were not finished. */
export function noticingHalfAnswers(send: typeof fetch): typeof fetch {
  return async (input, init) => {
    const response = await send(input, init);
    const { pathname } = new URL(input instanceof Request ? input.url : input);
    if (!response.body || !pathname.endsWith('/chat/completions')
      || !response.headers.get('content-type')?.includes('text/event-stream')) return response;
    return new Response(response.body.pipeThrough(sayingWhenItBrokeOff()), response);
  };
}
