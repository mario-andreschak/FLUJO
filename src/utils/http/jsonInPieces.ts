import { setImmediate as nextTurn } from 'node:timers/promises';
import { conversationJsonChunks } from '@/backend/execution/flow/conversationPublication';

/** A JSON answer of any length that leaves piece by piece, so nobody else waits while a huge one is written. */
export function jsonInPieces(value: object, headers?: HeadersInit): Response {
  const pieces = conversationJsonChunks([value], false);
  const answer = new Response(new ReadableStream<Uint8Array>({
    async pull(controller) {
      await nextTurn();
      const { done, value: piece } = pieces.next();
      if (done) controller.close();
      else controller.enqueue(Uint8Array.from(piece));
    },
  }), { headers });
  answer.headers.set('Content-Type', 'application/json');
  return answer;
}
