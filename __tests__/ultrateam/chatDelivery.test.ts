/** @jest-environment node */
/**
 * A team's words reach its chat (#1706), and the chat turn they start is the work of whoever started the team (#1894):
 * a team a linked machine started stays that machine's work even when the sweep delivers its message, and a team the
 * person started stays the person's own even when a member's call from another machine brought the message.
 */
import type { UltrateamRecord } from '@/backend/services/ultrateam/teamStore';

const runFlow = jest.fn();
const loadConversationState = jest.fn(async (..._args: unknown[]) => ({ messages: [] }));
jest.mock('@/backend/execution/flow/runFlow', () => ({ runFlow: (...args: unknown[]) => runFlow(...args) }));
jest.mock('@/backend/execution/flow/FlowExecutor', () => ({ FlowExecutor: { conversationStates: new Map() } }));
jest.mock('@/backend/execution/flow/loadConversationState', () => ({ loadConversationState: (...args: unknown[]) => loadConversationState(...args) }));
jest.mock('@/backend/execution/flow/runAdmission', () => ({
  acquireFlowRunAdmissionWhenAvailable: jest.fn(async () => ({})),
  withFlowRunAdmission: (_permit: unknown, work: () => Promise<unknown>) => work(),
  isFlowRunPressureError: () => false,
}));
jest.mock('@/backend/execution/flow/steeringInbox', () => ({ enqueueSteeringMessage: jest.fn() }));
const records = new Map<string, UltrateamRecord>();
jest.mock('@/backend/services/ultrateam/teamStore', () => ({
  loadUltrateam: async (teamId: string) => records.get(teamId) ?? null,
  mutateUltrateam: async (teamId: string, change: (record: UltrateamRecord) => UltrateamRecord | undefined) => {
    const current = records.get(teamId);
    if (!current) return null;
    const changed = change(current);
    if (changed) records.set(teamId, changed);
    return records.get(teamId)!;
  },
}));

import { deliverTeamMessageToChat, flushTeamOutbox } from '@/backend/services/ultrateam/chatDelivery';
import { linkedMachineCaller, runForLinkedMachine } from '@/backend/services/fleet/fleetCaller';
import { waitUntil } from '../helpers/waitFor';

const LINKED = 'm_abcdefghijklmnopqrstuvwxyz';
const MEMBER_MACHINE = 'm_zyxwvutsrqponmlkjihgfedcba';

function team(startedByMachine?: string): UltrateamRecord {
  return {
    teamId: 'team-abc-0123abcd', conversationId: 'chat-1', goal: 'Write a guide', status: 'working', createdAt: 1, updatedAt: 1, members: [],
    ...(startedByMachine ? { startedByMachine } : {}),
  };
}

const message = { id: 'm-1', kind: 'message' as const, senderConversationId: 'c-ana', senderName: 'ana', content: 'Done with part one.' };

async function chatTurnRunsAs(record: UltrateamRecord, deliveredFrom?: string): Promise<string> {
  let seen = '';
  runFlow.mockImplementationOnce(async () => { seen = linkedMachineCaller() ?? 'this machine'; return { status: 'completed' }; });
  await runForLinkedMachine(deliveredFrom, () => deliverTeamMessageToChat(record, message));
  await waitUntil(() => seen !== '');
  return seen;
}

describe('a team message that starts a chat turn', () => {
  beforeEach(() => {
    records.clear();
    runFlow.mockReset();
    loadConversationState.mockReset();
    loadConversationState.mockResolvedValue({ messages: [] });
  });

  it('runs as the work of the linked machine that started the team, also when the sweep delivers it', async () => {
    expect(await chatTurnRunsAs(team(LINKED))).toBe(LINKED);
  });

  it('runs as this machine\'s own work for a team the person started, also when a member\'s machine brought it', async () => {
    expect(await chatTurnRunsAs(team(), MEMBER_MACHINE)).toBe('this machine');
  });

  it('keeps the message when reading its chat fails once, then delivers it once the read works', async () => {
    const record = { ...team(), outbox: [message] };
    records.set(record.teamId, record);
    loadConversationState.mockRejectedValueOnce(new Error('database is locked'));

    await flushTeamOutbox(record);

    expect(records.get(record.teamId)!.outbox).toEqual([message]);
    expect(loadConversationState).toHaveBeenCalledWith('chat-1', { throwOnReadError: true });
    expect(runFlow).not.toHaveBeenCalled();

    runFlow.mockResolvedValueOnce({ status: 'completed' });
    await flushTeamOutbox(records.get(record.teamId)!);
    expect(records.get(record.teamId)!.outbox).toEqual([]);
    expect(runFlow).toHaveBeenCalledTimes(1);
  });

});
