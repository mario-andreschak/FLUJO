/** @jest-environment jsdom */
/**
 * Ultracode in the chat (#1706): the plan card shows a workflow's phases with
 * "Run it", "Show script" and "No"; the live card groups helpers by phase and
 * notes a large workflow.
 */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import WorkflowPlanCard from '@/frontend/components/Chat/WorkflowPlanCard';
import { helpersByPhase, isLargeWorkflow } from '@/frontend/components/Chat/WorkflowDock';
import type { WorkflowRunView } from '@/shared/types/workflow';

const script = "export const meta = { name: 'Three checks', description: 'Checks three things.', phases: [{ title: 'Check', detail: 'one helper each' }, { title: 'Sum up' }] };\nphase('Check');\nreturn 1;";

it('shows the plan and answers the approval request', () => {
  const onApprove = jest.fn();
  const onReject = jest.fn();
  render(<WorkflowPlanCard toolCallId="call-1" argumentsJson={JSON.stringify({ script })} onApprove={onApprove} onReject={onReject} />);
  const card = screen.getByRole('region', { name: 'Run the workflow "Three checks"?' });
  expect(card).toHaveTextContent('Checks three things.');
  expect(screen.getByRole('list', { name: 'Planned phases' })).toHaveTextContent('Check — one helper each');
  expect(screen.queryByLabelText('Workflow script')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Show script' }));
  expect(screen.getByLabelText('Workflow script')).toHaveTextContent("phase('Check');");
  fireEvent.click(screen.getByRole('button', { name: 'Run it' }));
  expect(onApprove).toHaveBeenCalledWith('call-1');
  fireEvent.click(screen.getByRole('button', { name: 'No' }));
  expect(onReject).toHaveBeenCalledWith('call-1');
});

it('says why a script cannot run', () => {
  render(<WorkflowPlanCard toolCallId="call-2" argumentsJson={JSON.stringify({ script: 'return 1;' })} />);
  expect(screen.getByRole('region', { name: 'Run this workflow?' })).toHaveTextContent('starts with `export const meta');
});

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
