/**
 * How a step offers Ultracode's tools (#1706): its `ultracode` setting adds
 * the code-registered set, and the tool description follows the setting and
 * the size guide in Settings.
 */
jest.mock('@/backend/execution/flow/ultracode/workflowEngine', () => ({}));

import { stepToolSetNames } from '@/backend/execution/flow/toolSets';
import { buildRunWorkflowTool, buildWorkflowControlTool, RUN_WORKFLOW_TOOL_NAME } from '@/backend/execution/flow/ultracode/ultracodeTools';
import { setAgentCapacitySettings } from '@/backend/execution/flow/agentCapacityNow';

afterEach(() => setAgentCapacitySettings({}));

it('offers the workflow set only when the step switches Ultracode on', () => {
  const state = { conversationId: 'c' };
  expect(stepToolSetNames(undefined, state)).toBeUndefined();
  expect(stepToolSetNames({ ultracode: 'off' }, state)).toBeUndefined();
  expect(stepToolSetNames({ ultracode: 'when-asked' }, state)).toEqual(['ultracode:when-asked']);
  expect(stepToolSetNames({ ultracode: 'always', toolSets: ['team:alice', 'bad name!'] }, state)).toEqual(['team:alice', 'ultracode:always']);
});

it('describes when to use run_workflow, the API and the size guide', () => {
  setAgentCapacitySettings({ maxHelpers: 6 });
  const asked = buildRunWorkflowTool('when-asked', 'medium');
  expect(asked.name).toBe(RUN_WORKFLOW_TOOL_NAME);
  expect(asked.description).toContain('only when the person asks for a workflow');
  expect(asked.description).toContain('agent(prompt, { label, phase, schema, model, effort, apps, flow, checklist })');
  expect(asked.description).toContain('6 work at once');
  expect(asked.description).toContain('fewer than 10 helpers');
  const always = buildRunWorkflowTool('always', 'none');
  expect(always.description).toContain('Decide per task');
  expect(always.description).not.toContain('fewer than');
  expect(asked.inputSchema.required).toEqual(['script']);
  expect(buildWorkflowControlTool().inputSchema.properties).toHaveProperty('action');
});

it('reads the size guide from Settings, medium by default', () => {
  expect(buildRunWorkflowTool('always').description).toContain('fewer than 10 helpers');
  setAgentCapacitySettings({ workflowSize: 'small' });
  expect(buildRunWorkflowTool('always').description).toContain('fewer than 5 helpers');
});
