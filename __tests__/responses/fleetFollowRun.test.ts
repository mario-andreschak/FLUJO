/**
 * The machine that uses a Fleet model follows the run here across answers (#1954). An answer that goes on from where
 * the one before stopped shows only what is new: text the machine was already sent before an approval is not sent
 * again, and an approval that was asked before and answered since does not end the new answer.
 */
jest.mock('@/backend/execution/flow/FlowExecutor', () => ({ FlowExecutor: { conversationStates: new Map() } }));
jest.mock('@/backend/execution/flow/runFlow', () => ({ runFlow: jest.fn() }));
jest.mock('@/backend/services/model', () => ({ modelService: { generateChatCompletion: jest.fn() } }));

import { createStreamingResponse } from '@/app/v1/chat/completions/chatCompletionService';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';

const pending = [{ id: 'r1', type: 'function' as const, function: { name: 'files__write', arguments: '{}' } }];

async function chunksOf(response: Response): Promise<any[]> {
  return (await response.text()).split('\n\n').filter(block => block.startsWith('data: {')).map(block => JSON.parse(block.slice(6)));
}
const textOf = (chunks: any[]) => chunks.map(chunk => chunk.choices?.[0]?.delta?.content ?? '').join('');

function setState(conversationId: string, status: string): void {
  FlowExecutor.conversationStates.set(conversationId, { conversationId, status, messages: [] } as never);
}

it('does not send text again that the machine was sent before the approval it answered', async () => {
  const id = 'follow-after-approval';
  setState(id, 'awaiting_tool_approval');
  executionEventBus.emit(id, { type: 'run:start', flowId: 'f' });
  executionEventBus.emit(id, { type: 'model:delta', messageId: 'm1', delta: 'Let me write it. ' });
  executionEventBus.emit(id, { type: 'run:awaiting_approval', pendingToolCalls: pending });
  const answerEnd = executionEventBus.currentSeq(id);

  executionEventBus.emit(id, { type: 'message', message: { id: 'm1', role: 'assistant', content: 'Let me write it. ', tool_calls: pending } as never });
  setState(id, 'running');
  const following = createStreamingResponse('model-X', id, undefined, answerEnd, undefined, undefined, undefined, { kind: 'agent' });
  executionEventBus.emit(id, { type: 'model:delta', messageId: 'm2', delta: 'Wrote it.' });
  setState(id, 'completed');
  executionEventBus.emit(id, { type: 'run:done', status: 'completed' });

  const chunks = await chunksOf(following);
  expect(textOf(chunks)).toBe('Wrote it.');
  expect(chunks.at(-2)).toMatchObject({ flujo_status: 'completed' });
});

it('goes on past an approval asked before this answer and answered since', async () => {
  const id = 'follow-past-answered-approval';
  setState(id, 'running');
  executionEventBus.emit(id, { type: 'run:start', flowId: 'f' });
  const answerEnd = executionEventBus.currentSeq(id);
  executionEventBus.emit(id, { type: 'run:awaiting_approval', pendingToolCalls: pending });

  const following = createStreamingResponse('model-X', id, undefined, answerEnd, undefined, undefined, undefined, { kind: 'agent' });
  executionEventBus.emit(id, { type: 'model:delta', messageId: 'm3', delta: 'Done.' });
  setState(id, 'completed');
  executionEventBus.emit(id, { type: 'run:done', status: 'completed' });

  const chunks = await chunksOf(following);
  expect(chunks.some(chunk => chunk.flujo_approval)).toBe(false);
  expect(textOf(chunks)).toBe('Done.');
  expect(chunks.at(-2)).toMatchObject({ flujo_status: 'completed' });
});

it('still ends the answer at an approval the run waits for', async () => {
  const id = 'follow-into-approval';
  setState(id, 'running');
  executionEventBus.emit(id, { type: 'run:start', flowId: 'f' });
  const following = createStreamingResponse('model-X', id, undefined, executionEventBus.currentSeq(id), undefined, undefined, undefined, { kind: 'agent' });
  executionEventBus.emit(id, { type: 'run:awaiting_approval', pendingToolCalls: pending });

  const chunks = await chunksOf(following);
  expect(chunks.find(chunk => chunk.flujo_approval)?.flujo_approval.calls).toEqual([expect.objectContaining({ id: 'r1' })]);
  expect(chunks.at(-2)).toMatchObject({ flujo_status: 'awaiting_tool_approval' });
});
