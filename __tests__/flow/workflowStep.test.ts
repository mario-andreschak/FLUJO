/**
 * "Save as agent" (#1706): a step with a stored workflow runs it with the
 * newest user message as args and answers with the script's result.
 */
const startWorkflowRun = jest.fn();
const getWorkflowRun = jest.fn();
const waitForWorkflowRun = jest.fn(async (..._args: unknown[]) => undefined);
jest.mock('@/backend/execution/flow/ultracode/workflowEngine', () => ({
  startWorkflowRun: (...args: unknown[]) => startWorkflowRun(...args),
  getWorkflowRun: (...args: unknown[]) => getWorkflowRun(...args),
  waitForWorkflowRun: (...args: unknown[]) => waitForWorkflowRun(...args),
  stopWorkflowRun: jest.fn(),
}));

import { runWorkflowStep } from '@/backend/execution/flow/ultracode/workflowStep';
import type { ProcessNodePrepResult } from '@/backend/execution/flow/types';

const prep = {
  conversationId: 'chat', nodeId: 'step', boundModel: 'm1',
  messages: [{ id: '1', role: 'user', content: 'first', timestamp: 1 }, { id: '2', role: 'assistant', content: 'ok', timestamp: 2 }, { id: '3', role: 'user', content: 'review PR 12', timestamp: 3 }],
} as unknown as ProcessNodePrepResult;

beforeEach(() => {
  startWorkflowRun.mockReset().mockResolvedValue({ ok: true, run: { runId: 'run-1' } });
  getWorkflowRun.mockReset();
});

it('runs the stored script with the newest user message as args and answers with the result', async () => {
  getWorkflowRun.mockResolvedValue({ runId: 'run-1', name: 'Review', status: 'completed', result: { verdict: 'fine' } });
  const result = await runWorkflowStep(prep, "export const meta = { name: 'Review' }; return 1;");
  expect(startWorkflowRun).toHaveBeenCalledWith(expect.objectContaining({ conversationId: 'chat', nodeId: 'step', args: 'review PR 12', deliver: false }));
  expect(result).toMatchObject({ success: true, usedToolFreeFallback: true, content: JSON.stringify({ verdict: 'fine' }, null, 2) });
  expect(result.messages?.[0]).toMatchObject({ role: 'assistant', processNodeId: 'step' });
});

it('reports a failed workflow as a failed step', async () => {
  getWorkflowRun.mockResolvedValue({ runId: 'run-1', name: 'Review', status: 'failed', error: 'boom' });
  expect(await runWorkflowStep(prep, 'x')).toMatchObject({ success: false, error: 'The workflow "Review" failed: boom' });
  startWorkflowRun.mockResolvedValue({ ok: false, error: 'bad script' });
  expect(await runWorkflowStep(prep, 'x')).toMatchObject({ success: false, error: 'bad script' });
});
