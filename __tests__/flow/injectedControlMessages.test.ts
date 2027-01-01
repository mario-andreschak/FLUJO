/**
 * #1701 plan PR 1: every message FLUJO adds to steer a step reaches that step,
 * whatever its input mode, and each nudge is counted.
 *
 * Before this, the unattended nudge and the turn-limit summary request were
 * plain user messages. An "isolated" step then lost the notice and its own tool
 * round, and a "latest message" step saw only the notice, without the request
 * or its last reply (buildNodeContext.scopeMessagesForInput).
 */
import fs from 'node:fs';
import path from 'node:path';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { SharedState } from '@/backend/execution/flow/types';

const recorded: unknown[] = [];
jest.mock('@/backend/services/statistics', () => ({
  createStatisticsEvent: (input: Record<string, unknown>) => ({ ...input, schemaVersion: 1, eventId: 'e', timestamp: '2026-12-11T00:00:00.000Z' }),
  recordStatisticsEvent: (event: unknown) => { recorded.push(event); },
}));
jest.mock('@/backend/services/flow/index', () => ({ flowService: { getFlow: jest.fn(async () => undefined) } }));

import { scopeMessagesForInput, toApiMessages } from '@/backend/execution/flow/buildNodeContext';
import { flujoControlMessage, turnLimitMessages } from '@/backend/execution/flow/flujoControlMessage';
import { unattendedDriveForward, type UnattendedProgress } from '@/backend/execution/flow/unattendedDriveForward';
import { classifyStandingInstruction } from '@/backend/execution/flow/compaction/standingInstructions';
import { GRACEFUL_CAP_SUMMARY_INSTRUCTION, GRACEFUL_CAP_TOOL_RESULT } from '@/backend/execution/flow/handlers/gracefulCap';
import { sanitizeStatisticsEvent } from '@/shared/types/statistics';

const STEP = 'worker-step';
const system: FlujoChatMessage = { id: 's', role: 'system', content: 'You are the worker.', timestamp: 1 };
const request: FlujoChatMessage = { id: 'u1', role: 'user', content: 'Sort the inbox.', timestamp: 2 };
const call = (id: string): FlujoChatMessage => ({
  id: `a-${id}`, role: 'assistant', content: '', timestamp: 3, processNodeId: STEP,
  tool_calls: [{ id, type: 'function', function: { name: 'list_mail', arguments: '{}' } }],
});
const result = (id: string): FlujoChatMessage => ({ id: `t-${id}`, role: 'tool', tool_call_id: id, content: 'ok', timestamp: 4, processNodeId: STEP });

function stateWithTwoSuccessors(messages: FlujoChatMessage[]): SharedState {
  return {
    unattended: true,
    currentNodeId: STEP,
    logicalRunId: 'run-1',
    conversationId: 'conv-1',
    messages,
    flowSnapshot: {
      id: 'flow', name: 'Flow',
      nodes: [
        { id: STEP, type: 'process', position: { x: 0, y: 0 }, data: { label: 'Worker', type: 'process', properties: { boundModel: 'model-a' } } },
        { id: 'next-a', type: 'process', position: { x: 0, y: 0 }, data: { label: 'A', type: 'process', properties: {} } },
        { id: 'next-b', type: 'finish', position: { x: 0, y: 0 }, data: { label: 'B', type: 'finish', properties: {} } },
      ],
      edges: [
        { id: 'e1', source: STEP, target: 'next-a' },
        { id: 'e2', source: STEP, target: 'next-b' },
      ],
    },
  } as unknown as SharedState;
}

beforeEach(() => { recorded.length = 0; });

describe('FLUJO notices reach every step', () => {
  it('an isolated step at its turn limit keeps its tool round and gets the notice last', () => {
    const history = [system, request, call('c1'), result('c1'), call('c2'), ...turnLimitMessages([
      { id: 'c2', type: 'function', function: { name: 'list_mail', arguments: '{}' } },
    ], STEP)];
    const wire = scopeMessagesForInput(history, 'isolated', 'Brief from the orchestrator');
    expect(wire.map((message) => message.id)).toEqual(['s', 'isolated-input', 'a-c1', 't-c1', 'a-c2', expect.any(String), expect.any(String)]);
    expect(wire[5]).toMatchObject({ role: 'tool', tool_call_id: 'c2', content: GRACEFUL_CAP_TOOL_RESULT });
    expect(wire[6]).toMatchObject({ role: 'user', content: GRACEFUL_CAP_SUMMARY_INSTRUCTION, flujoNotice: 'turn_limit', processNodeId: STEP });
  });

  it('a latest-message step gets the request, its last reply and the unattended nudge', async () => {
    const reply: FlujoChatMessage = { id: 'r1', role: 'assistant', content: 'I sorted most of it.', timestamp: 5, processNodeId: STEP };
    const state = stateWithTwoSuccessors([system, request, reply]);
    await expect(unattendedDriveForward(state, jest.fn(), new Map())).resolves.toBe('nudged');

    const wire = scopeMessagesForInput(state.messages, 'latest-message');
    expect(wire.map((message) => message.id).slice(0, 3)).toEqual(['s', 'u1', 'r1']);
    expect(wire).toHaveLength(4);
    expect(wire[3]).toMatchObject({ role: 'user', injected: true, flujoNotice: 'unattended_nudge', processNodeId: STEP });
  });

  it('counts the nudge for the step and its bound model', async () => {
    const state = stateWithTwoSuccessors([system, request, { id: 'r1', role: 'assistant', content: 'done', timestamp: 5 }]);
    await unattendedDriveForward(state, jest.fn(), new Map());
    expect(recorded).toEqual([expect.objectContaining({
      type: 'model.steering', runId: 'run-1', kind: 'unattended_nudge', node: { id: STEP }, model: { id: 'model-a' },
    })]);
    expect(sanitizeStatisticsEvent(recorded[0])).toMatchObject({ type: 'model.steering', kind: 'unattended_nudge' });
    expect(sanitizeStatisticsEvent({ ...(recorded[0] as object), kind: 'made_up' })).toBeUndefined();
  });

  it('the reminder names the hand-off tools, offers report_problem where it exists, and never shouts (#1701 PR 8c)', async () => {
    const state = stateWithTwoSuccessors([system, request, { id: 'r1', role: 'assistant', content: 'done', timestamp: 5 }]);
    state.source = 'schedule';
    state.handoffNameMap = { handoff_to_b: 'next-b', handoff_to_a: 'next-a', handoff_to_elsewhere: 'other' };
    await unattendedDriveForward(state, jest.fn(), new Map());
    const nudge = String(state.messages.at(-1)?.content);
    expect(nudge).toContain('(handoff_to_a, handoff_to_b)');
    expect(nudge).not.toContain('handoff_to_elsewhere');
    expect(nudge).toContain('call report_problem');
    expect(nudge).toContain('No one is waiting on this run; take the rounds you need within the limits shown.');
    expect(nudge).not.toMatch(/\bMUST\b/);
  });

  it('a step that repeats the same answer after the reminder ends as a real circle, with a report', async () => {
    const state = stateWithTwoSuccessors([system, request, { id: 'r1', role: 'assistant', content: 'done', timestamp: 5 }]);
    const nudges = new Map<string, UnattendedProgress>();
    await expect(unattendedDriveForward(state, jest.fn(), nudges)).resolves.toBe('nudged');
    await expect(unattendedDriveForward(state, jest.fn(), nudges)).resolves.toBe('complete');
    expect(state.stalled).toEqual({ nodeId: STEP });
    expect(state.problemReports).toEqual([expect.objectContaining({
      kind: 'other', canContinue: false, nodeId: STEP,
      detail: '“Worker” gave the same answer again without choosing a route. The run stopped because the step is really going in circles.',
      systemDetail: { kind: 'step_circle', step: 'Worker' },
    })]);
  });

  it('a FLUJO note is not the person correcting the agent, and never reaches the provider as a field', () => {
    const note = flujoControlMessage('repeat_hint', 'You already called list_mail with these arguments.', STEP);
    const correction: FlujoChatMessage = { id: 'c', role: 'user', content: 'Use the archive folder instead.', timestamp: 9, injected: true };
    expect(classifyStandingInstruction(note)).toBeUndefined();
    expect(classifyStandingInstruction(correction)).toBe('correction');
    expect(toApiMessages([note])[0]).toEqual({ role: 'user', content: note.content });
  });

  it('flow code builds steering messages only through flujoControlMessage.ts', () => {
    const root = path.join(process.cwd(), 'src/backend/execution/flow');
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.ts') && !full.endsWith('flujoControlMessage.ts')) {
          const source = fs.readFileSync(full, 'utf8');
          if (/\.messages\.push\(\s*\{[^;]*?role:\s*'user'/.test(source)) offenders.push(path.relative(root, full));
        }
      }
    };
    walk(root);
    expect({
      offenders,
      fix: 'Build the message with pushStepNotice or flujoControlMessage from flujoControlMessage.ts, so isolated and latest-message steps receive it and Statistics count it.',
    }).toEqual(expect.objectContaining({ offenders: [] }));
  });
});
