/** The cards of a running workflow (#1706) group its helpers by phase and note a large workflow. */
import { helpersByPhase, isLargeWorkflow } from '@/frontend/components/Chat/WorkflowRun';
import type { WorkflowRunView } from '@/shared/types/workflow';

const run = (overrides: Partial<WorkflowRunView> = {}): WorkflowRunView => ({
  runId: 'r', conversationId: 'c', name: 'W', phases: [{ title: 'Check' }, { title: 'Sum up' }], enteredPhases: ['Check', 'Extra'], status: 'running',
  helpers: [
    { position: 1, kind: 'agent', label: 'b', phase: 'Check', state: 'running' },
    { position: 0, kind: 'agent', label: 'a', phase: 'Check', state: 'completed' },
    { position: 2, kind: 'agent', label: 'c', phase: 'Extra', state: 'waiting' },
    { position: 3, kind: 'agent', label: 'd', state: 'failed' },
  ],
  helperCount: 4, usage: { inputTokens: 10, outputTokens: 5 }, logs: [], createdAt: 1, updatedAt: 2, ...overrides,
});

it('groups helpers by phase in the planned order and notes a large workflow', () => {
  expect(helpersByPhase(run()).map(({ phase, helpers }) => [phase, helpers.map((helper) => helper.label)])).toEqual([
    ['Check', ['a', 'b']], ['Sum up', []], ['Extra', ['c']], ['', ['d']],
  ]);
  expect(isLargeWorkflow(run())).toBe(false);
  expect(isLargeWorkflow(run({ helperCount: 26 }))).toBe(true);
  expect(isLargeWorkflow(run({ usage: { inputTokens: 1_400_000, outputTokens: 200_000 } }))).toBe(true);
});
