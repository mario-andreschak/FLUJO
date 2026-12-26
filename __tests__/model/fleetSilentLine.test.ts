import { readFleetResponse } from '@/backend/services/model/adapters/fleetResponsesClient';
import { KEEPALIVE_MS } from '@/shared/openaiResponses/sseStream';
import type { FleetAgentMark } from '@/shared/fleetModels';

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

/** An answer that has begun and whose line then says only what `say` gives it. */
function answering(mark: FleetAgentMark) {
  const encoder = new TextEncoder();
  let line!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(controller) { line = controller; } });
  const say = (text: string) => line.enqueue(encoder.encode(text));
  say(`data: ${JSON.stringify({ type: 'response.created', response: { id: 'resp_1', status: 'in_progress', output: [], flujo_fleet_agent: mark } })}\n\n`);
  let isOver = false;
  const events = { onText: jest.fn(), onStepCalls: jest.fn(), onStepResult: jest.fn() };
  const outcome = readFleetResponse(new Response(body, { headers: { 'content-type': 'text/event-stream' } }), events)
    .finally(() => { isOver = true; });
  return { say, outcome, isOver: () => isOver };
}

it('takes a silent line for a broken one when that machine keeps the run', async () => {
  const { say, outcome, isOver } = answering({ conversationId: 'there', kept: true });
  for (let time = 0; time < 20; time += 1) {
    await jest.advanceTimersByTimeAsync(KEEPALIVE_MS);
    say(': keepalive\n\n');
  }
  expect(isOver()).toBe(false);
  await jest.advanceTimersByTimeAsync(5 * KEEPALIVE_MS);
  expect(await outcome).toMatchObject({ ended: false, responseId: 'resp_1' });
});

it('waits on when nobody could tell the rest', async () => {
  const { say, outcome, isOver } = answering({ conversationId: 'there' });
  await jest.advanceTimersByTimeAsync(60 * 60_000);
  expect(isOver()).toBe(false);
  say(`data: ${JSON.stringify({ type: 'response.completed', response: { id: 'resp_1', status: 'completed', output: [] } })}\n\n`);
  expect(await outcome).toMatchObject({ ended: true });
});
