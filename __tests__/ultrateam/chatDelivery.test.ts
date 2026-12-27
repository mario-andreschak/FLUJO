/** @jest-environment node */
/**
 * A team's words reach its chat (#1706), and the chat turn they start is the work of whoever started the team (#1894):
 * a team a linked machine started stays that machine's work even when the sweep delivers its message, and a team the
 * person started stays the person's own even when a member's call from another machine brought the message.
 */
import type { TeamChatMessage, UltrateamRecord } from '@/backend/services/ultrateam/teamStore';
import { textOf } from '@/frontend/chat/talk/messageContent';

const runFlow = jest.fn();
jest.mock('@/backend/execution/flow/runFlow', () => ({ runFlow: (...args: unknown[]) => runFlow(...args) }));
jest.mock('@/backend/execution/flow/FlowExecutor', () => ({ FlowExecutor: { conversationStates: new Map() } }));
jest.mock('@/backend/execution/flow/loadConversationState', () => ({ loadConversationState: jest.fn(async () => ({ messages: [] })) }));
jest.mock('@/backend/execution/flow/runAdmission', () => ({
  acquireFlowRunAdmissionWhenAvailable: jest.fn(async () => ({})),
  withFlowRunAdmission: (_permit: unknown, work: () => Promise<unknown>) => work(),
  isFlowRunPressureError: () => false,
}));
jest.mock('@/backend/execution/flow/steeringInbox', () => ({ enqueueSteeringMessage: jest.fn() }));
jest.mock('@/backend/services/ultrateam/teamStore', () => ({ mutateUltrateam: jest.fn(async () => null) }));

import { deliverTeamMessageToChat, teamChatMessage } from '@/backend/services/ultrateam/chatDelivery';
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
  beforeEach(() => runFlow.mockReset());

  it('runs as the work of the linked machine that started the team, also when the sweep delivers it', async () => {
    expect(await chatTurnRunsAs(team(LINKED))).toBe(LINKED);
  });

  it('runs as this machine\'s own work for a team the person started, also when a member\'s machine brought it', async () => {
    expect(await chatTurnRunsAs(team(), MEMBER_MACHINE)).toBe('this machine');
  });

  it('shows the lead\'s result without the instruction that lets the chat agent finish it', () => {
    const result = "The team's job was reviewed and accepted. The lead's answer:\n\nAll done.";
    const completion: TeamChatMessage & { shown: string } = {
      id: 'result-1', kind: 'completion', senderConversationId: 'c-boss', senderName: 'Boss',
      content: `${result}\n\nWrite the final answer for the person from this.`, shown: result,
    };
    const chat = teamChatMessage(team(), completion);
    expect(chat.content).toContain('Write the final answer for the person from this.');
    expect(textOf(chat)).toBe(result);
  });
});
