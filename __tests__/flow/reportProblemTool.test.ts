/**
 * #1701 plan PR 8a: the synthetic `report_problem` tool lets a run nobody
 * watches say what blocks it. Pins: a deterministic definition; offered only
 * where the conversation began unattended (never in chats, meetings, Persona
 * steps or extension runs); one fixed reply; reports kept on the live run with
 * secrets masked and repeats counted; both tool loops dispatch it.
 */
import type { SharedState } from '@/backend/execution/flow/types';

const mockStates = new Map<string, Partial<SharedState>>();
jest.mock('@/backend/execution/flow/conversationStateRegistry', () => ({
  getConversationStates: () => mockStates,
}));

import {
  addProblemReport,
  buildReportProblemTool,
  executeReportProblemTool,
  maskSecrets,
  offersReportProblem,
  REPORT_PROBLEM_REPLY,
  REPORT_PROBLEM_TOOL_NAME,
} from '@/backend/execution/flow/handlers/reportProblemTool';
import { buildSelfOrchestratedToolExecutors } from '@/backend/execution/flow/handlers/selfOrchestratedToolExecutors';

beforeEach(() => mockStates.clear());

describe('report_problem tool', () => {
  it('has one fixed definition, so the tool block never changes between turns', () => {
    expect(JSON.stringify(buildReportProblemTool())).toBe(JSON.stringify(buildReportProblemTool()));
    const tool = buildReportProblemTool();
    expect(tool.name).toBe('report_problem');
    expect(tool.inputSchema.required).toEqual(['kind', 'detail', 'can_continue']);
    expect(tool.description).toContain('Do not include passwords, keys or tokens.');
    expect(tool.description).not.toMatch(/\b(?:MUST|IMPORTANT|NEVER)\b/);
  });

  it.each([
    ['schedule', true], ['trigger', true], ['subflow', true], ['mcp', true], ['internal', true],
    ['chat', false], ['api', false], ['meeting', false], [undefined, false],
  ] as const)('a conversation that began from %s gets it: %s', (source, offered) => {
    expect(offersReportProblem({ source } as SharedState)).toBe(offered);
  });

  it('is never offered to meetings, Persona steps or extension runs, which report elsewhere', () => {
    const base = { source: 'schedule' } as SharedState;
    expect(offersReportProblem({ ...base, meetingParticipant: {} } as unknown as SharedState)).toBe(false);
    expect(offersReportProblem({ ...base, personaAttribution: { personaId: 'p1' } } as SharedState)).toBe(false);
    expect(offersReportProblem({ ...base, executionExtensionOwned: true } as SharedState)).toBe(false);
  });

  it('records the report on the live run and answers with the one fixed reply', async () => {
    mockStates.set('conv-1', {});
    const outcome = await executeReportProblemTool(
      { kind: 'credential', detail: 'The mail server refused the sign-in with key sk-abcdef1234567890.', can_continue: false },
      { conversationId: 'conv-1', node: { nodeId: 'mailer' } },
    );
    expect(outcome).toEqual({ success: true, data: REPORT_PROBLEM_REPLY });
    expect(mockStates.get('conv-1')?.problemReports).toEqual([expect.objectContaining({
      kind: 'credential', canContinue: false, nodeId: 'mailer', count: 1,
      detail: 'The mail server refused the sign-in with key [hidden].',
    })]);
  });

  it('reaches a run that saves no conversation (a scheduled run that keeps none) by its run id', async () => {
    mockStates.set('unsaved-conv', { logicalRunId: 'run-9', ephemeral: true });
    const outcome = await executeReportProblemTool(
      { kind: 'environment', detail: 'The output folder does not exist.', can_continue: false },
      { runId: 'run-9', node: { nodeId: 'writer' } },
    );
    expect(outcome.success).toBe(true);
    expect(mockStates.get('unsaved-conv')?.problemReports).toEqual([expect.objectContaining({ kind: 'environment', nodeId: 'writer' })]);
  });

  it('refuses a call without a known kind or a detail, so the model can correct it', async () => {
    mockStates.set('conv-1', {});
    expect((await executeReportProblemTool({ kind: 'oops', detail: 'x', can_continue: true }, { conversationId: 'conv-1' })).success).toBe(false);
    expect((await executeReportProblemTool({ kind: 'other', detail: '  ', can_continue: true }, { conversationId: 'conv-1' })).success).toBe(false);
    expect((await executeReportProblemTool({ kind: 'other', detail: 'x', can_continue: true }, {})).success).toBe(false);
  });

  it('counts repeats of the same problem and keeps a run list that cannot grow without end', () => {
    const state: Partial<SharedState> = {};
    for (let i = 0; i < 3; i++) addProblemReport(state, { kind: 'tool_failure', detail: 'search returned nothing', canContinue: true });
    for (let i = 0; i < 30; i++) addProblemReport(state, { kind: 'other', detail: `problem ${i}`, canContinue: true });
    expect(state.problemReports?.[0]).toMatchObject({ detail: 'search returned nothing', count: 3 });
    expect(state.problemReports).toHaveLength(20);
    expect(state.problemReportsLeftOut).toBe(11);
  });

  it('masks values that look like keys or tokens but keeps file paths', () => {
    expect(maskSecrets('Authorization: Bearer abcdefghijklmnop failed')).toBe('Authorization: [hidden] failed');
    expect(maskSecrets('token=ghp_0123456789abcdefABCDEF here')).toContain('[hidden]');
    expect(maskSecrets('missing /Users/someone/Documents/projects/reports/quarterly/final-summary.xlsx'))
      .toBe('missing /Users/someone/Documents/projects/reports/quarterly/final-summary.xlsx');
  });

  it('runs inside a self-orchestrating runtime too (Claude subscription, Codex)', async () => {
    mockStates.set('conv-2', {});
    const { localToolExecutors } = buildSelfOrchestratedToolExecutors({
      input: {}, conversationId: 'conv-2',
      tools: [{ type: 'function', function: { name: REPORT_PROBLEM_TOOL_NAME, description: '', parameters: {} } }],
    } as never);
    const reply = await localToolExecutors?.[REPORT_PROBLEM_TOOL_NAME]({ kind: 'missing_input', detail: 'No CSV in the inbox folder.', can_continue: true }, { toolCallId: 'call' });
    expect(reply).toBe(REPORT_PROBLEM_REPLY);
    expect(mockStates.get('conv-2')?.problemReports?.[0]).toMatchObject({ kind: 'missing_input', canContinue: true });
  });
});
