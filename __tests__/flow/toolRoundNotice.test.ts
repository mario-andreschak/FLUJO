/**
 * Real limits shown before they hit (#1701): the step's tool budget in its last tenth,
 * a background job's runtime limit, and the reply before a message being cut off.
 */
import type { FlujoChatMessage } from '@/shared/types/chat';
import { toolRoundNotice, withToolRoundNotice } from '@/backend/execution/flow/toolRoundNotice';
import { scopeMessagesForInput, toApiMessages } from '@/backend/execution/flow/buildNodeContext';
import { AFTER_CUT_OFF_LINE, clockLine, stampTurnClock } from '@/backend/execution/flow/messageClock';
import { jobLimitLine, taskTiming } from '@/backend/services/subflowTasks/timing';

const message = (fields: Partial<FlujoChatMessage> & { role: FlujoChatMessage['role'] }): FlujoChatMessage =>
  ({ id: Math.random().toString(36).slice(2), timestamp: 1, content: '', ...fields }) as FlujoChatMessage;

describe('the tool budget notice', () => {
  it('appears only in the last tenth of the rounds, with the time since the request', () => {
    expect(toolRoundNotice(228, 255)).toBeUndefined();
    expect(toolRoundNotice(229, 255, 1_000, 1_000 + 41 * 60_000 + 5_000)).toBe('[FLUJO] Tool round 229 of 255, 41 min since this request.');
    expect(toolRoundNotice(8, 10)).toBeUndefined();
    expect(toolRoundNotice(9, 10)).toBe('[FLUJO] Tool round 9 of 10.');
    expect(toolRoundNotice(1, 1)).toBeUndefined();
  });

  it('ends the round\'s last tool result, and only that one', () => {
    const round = [
      message({ role: 'tool', tool_call_id: 'a', content: 'first' } as Partial<FlujoChatMessage> & { role: 'tool' }),
      message({ role: 'tool', tool_call_id: 'b', content: 'second' } as Partial<FlujoChatMessage> & { role: 'tool' }),
    ];
    const noted = withToolRoundNotice(round, { currentNodeId: 'step', turnBudgets: { step: 255 }, lastUserMessageAt: 0 }, new Map([['step', 232]]), 41 * 60_000);
    expect(noted.map((item) => item.content)).toEqual(['first', 'second\n\n[FLUJO] Tool round 232 of 255, 41 min since this request.']);
    expect(round[1].content).toBe('second');
    expect(withToolRoundNotice(round, { currentNodeId: 'step', turnBudgets: { step: 255 } }, new Map([['step', 12]]))).toBe(round);
    expect(withToolRoundNotice(round, { currentNodeId: 'step' }, new Map([['step', 5_000]]))).toBe(round);
  });

  it('stays with the tool work an isolated or latest-message step keeps, next to its request', () => {
    const request = message({ role: 'user', content: 'Poll the job', clock: clockLine(new Date('2026-12-11T10:00:00Z')) });
    const call = message({ role: 'assistant', content: null, tool_calls: [{ id: 'c', type: 'function', function: { name: 'check', arguments: '{}' } }] });
    const [result] = withToolRoundNotice([message({ role: 'tool', tool_call_id: 'c', content: 'running' } as Partial<FlujoChatMessage> & { role: 'tool' })],
      { currentNodeId: 'step', turnBudgets: { step: 255 } }, new Map([['step', 230]]));
    for (const mode of ['isolated', 'latest-message'] as const) {
      const wire = toApiMessages(scopeMessagesForInput([request, call, result], mode, 'Poll the job'));
      expect(wire.at(-1)).toEqual({ role: 'tool', tool_call_id: 'c', content: 'running\n\n[FLUJO] Tool round 230 of 255.' });
      expect(JSON.stringify(wire[0])).toContain('Poll the job');
    }
  });
});

describe('a background job\'s runtime limit', () => {
  it('reports start, time used and when it stops, and nothing about a limit it does not have', () => {
    const start = Date.parse('2026-12-11T10:00:00Z');
    expect(taskTiming({ createdAt: start, maxRuntimeMs: 30 * 60_000 }, start + 12 * 60_000)).toEqual({
      startedAt: '2026-12-11T10:00:00.000Z', elapsedMinutes: 12, stopsAfterMinutes: 30,
    });
    expect(taskTiming({ createdAt: start, completedAt: start + 5 * 60_000 }, start + 60 * 60_000)).toEqual({ startedAt: '2026-12-11T10:00:00.000Z', elapsedMinutes: 5 });
    expect(jobLimitLine(30 * 60_000)).toBe('[FLUJO] You run as a background job. It stops after 30 min if you have not finished by then.');
    expect(jobLimitLine(0)).toBeUndefined();
  });
});

describe('a reply cut off at its output limit', () => {
  it('is named on the next new message, before its time line', () => {
    const previous = [message({ id: 'u1', role: 'user', content: 'Write it' }), message({ id: 'a1', role: 'assistant', content: 'Half of it', cutOff: 'length' })];
    const incoming = [...previous.map((item) => ({ ...item })), message({ id: 'u2', role: 'user', content: 'Go on' })];
    const now = new Date('2026-12-11T10:00:00Z');
    stampTurnClock(incoming, previous, now);
    expect(incoming[2].afterCutOff).toBe(true);
    expect(toApiMessages([incoming[2]])).toEqual([{ role: 'user', content: `Go on\n\n${AFTER_CUT_OFF_LINE}\n${clockLine(now)}` }]);

    const settled = [message({ id: 'u1', role: 'user', content: 'Write it' }), message({ id: 'a1', role: 'assistant', content: 'All of it' })];
    const next = [...settled, message({ id: 'u3', role: 'user', content: 'Thanks' })];
    stampTurnClock(next, settled, now);
    expect(next[2].afterCutOff).toBeUndefined();
  });
});
