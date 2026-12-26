import type { FleetAgentMark } from '@/shared/fleetModels';
import type { OpenFleetStep } from '@/shared/openaiResponses/fleetSteps';
import { toResponsesSse } from '@/shared/openaiResponses/sseStream';
import { ResponsesStreamBuilder, type ChatStreamChunk } from '@/shared/openaiResponses/streamBuilder';
import { ToolBindings } from '@/shared/openaiResponses/toolBindings';
import { createResponseContext } from '@/shared/openaiResponses/wire';

const echo = {
  instructions: null, parallelToolCalls: true, toolChoice: 'auto', temperature: null, topP: null, maxOutputTokens: null,
  metadata: {}, reasoning: { effort: null, summary: null }, text: { format: { type: 'text' } }, user: null,
};

export type RunChunk = ChatStreamChunk | '[DONE]';
type FleetOptions = NonNullable<NonNullable<ConstructorParameters<typeof ResponsesStreamBuilder>[3]>['fleet']>;

/** What another machine answers on /v1/responses for the chat chunks of its run, made by the code that makes it there. */
export function answerOfMachine(
  chunks: RunChunk[], { mark, asked, openSteps, measure, onOpenSteps }: {
    /** Left out for an older machine. */
    mark?: FleetAgentMark;
    asked?: string; openSteps?: OpenFleetStep[]; measure?: FleetOptions['measure']; onOpenSteps?: (open: OpenFleetStep[]) => void;
  } = {},
): { id: string; response: Response } {
  const context = createResponseContext('model-Claude Haiku', echo, undefined, mark ? asked : undefined);
  const encoder = new TextEncoder();
  const source = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(`data: ${typeof chunk === 'string' ? chunk : JSON.stringify(chunk)}\n\n`));
      controller.close();
    },
  });
  const builder = new ResponsesStreamBuilder(context, new ToolBindings(), true, mark ? {
    fleet: { mark, ...(openSteps ? { openSteps } : {}), ...(measure ? { measure } : {}) },
    onTerminal: (_response, open) => { onOpenSteps?.(open); },
  } : {});
  return { id: context.id, response: new Response(toResponsesSse(source, builder), { status: 200, headers: { 'content-type': 'text/event-stream' } }) };
}

/** The machine began its answer with this text, and then the line broke. */
export function brokenAnswer(text: string, { asked, mark }: { asked: string; mark: FleetAgentMark }): Response {
  const pieces = [
    { type: 'response.created', response: { id: asked, status: 'in_progress', output: [], flujo_fleet_agent: mark } },
    { type: 'response.output_text.delta', delta: text },
  ].map(event => new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
  return new Response(new ReadableStream<Uint8Array>({
    pull(controller) {
      const piece = pieces.shift();
      if (piece) controller.enqueue(piece);
      else controller.error(new TypeError('terminated'));
    },
  }), { headers: { 'content-type': 'text/event-stream' } });
}

export function refusal(status: number, code: string, message = 'refused', type = 'invalid_request_error'): Response {
  return new Response(JSON.stringify({ error: { message, type, code } }), { status, headers: { 'content-type': 'application/json' } });
}

export const delta = (content: string): ChatStreamChunk => ({ choices: [{ delta: { content }, finish_reason: null }] });
export const ended = (status: string): ChatStreamChunk => ({ choices: [{ delta: { content: '' }, finish_reason: 'stop' }], flujo_status: status as never });
