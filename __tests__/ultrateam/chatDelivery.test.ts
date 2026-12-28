/** @jest-environment node */
/**
 * A team's words reach its chat (#1706), and the chat turn they start is the work of whoever started the team (#1894):
 * a team a linked machine started stays that machine's work even when the sweep delivers its message, and a team the
 * person started stays the person's own even when a member's call from another machine brought the message.
 */
import type { TeamChatMessage, UltrateamRecord } from '@/backend/services/ultrateam/teamStore';
import { textOf } from '@/frontend/chat/talk/messageContent';

const runFlow = jest.fn();
const enqueueSteeringMessage = jest.fn((..._args: unknown[]) => undefined);
const everyLineSaved = jest.fn(async (..._args: unknown[]) => undefined);
const chatListeners = new Set<() => void>();
const loadConversationState = jest.fn(async (..._args: unknown[]) => ({ messages: [] }));
const deletedChats = new Set<string>();
jest.mock('@/backend/execution/flow/runFlow', () => ({ runFlow: (...args: unknown[]) => runFlow(...args) }));
jest.mock('@/backend/execution/flow/FlowExecutor', () => ({ FlowExecutor: { conversationStates: new Map() } }));
jest.mock('@/backend/execution/flow/loadConversationState', () => ({ loadConversationState: (...args: unknown[]) => loadConversationState(...args) }));
jest.mock('@/backend/execution/flow/runAdmission', () => ({
  acquireFlowRunAdmissionWhenAvailable: jest.fn(async () => ({})),
  withFlowRunAdmission: (_permit: unknown, work: () => Promise<unknown>) => work(),
  isFlowRunPressureError: () => false,
}));
jest.mock('@/backend/execution/flow/steeringInbox', () => ({ enqueueSteeringMessage: (...args: unknown[]) => enqueueSteeringMessage(...args) }));
jest.mock('@/backend/execution/flow/conversationLog', () => ({ everyLineSaved: (...args: unknown[]) => everyLineSaved(...args) }));
jest.mock('@/backend/execution/flow/engine/ExecutionEventBus', () => ({
  executionEventBus: { subscribe: (_chat: string, listener: () => void) => { chatListeners.add(listener); return () => chatListeners.delete(listener); } },
}));
jest.mock('@/backend/execution/flow/conversationTrash', () => ({
  deletedConversations: async () => new Map([...deletedChats].map((id) => [id, {}])),
}));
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

import { deliverTeamMessageToChat, flushTeamOutbox, teamChatMessage } from '@/backend/services/ultrateam/chatDelivery';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';

const conversationStates = FlowExecutor.conversationStates as Map<string, { status: string; isCancelled?: boolean; startedBy?: string; messages: Array<{ id?: string }> }>;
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
    conversationStates.clear();
    deletedChats.clear();
    enqueueSteeringMessage.mockClear();
    everyLineSaved.mockClear();
    runFlow.mockReset();
    loadConversationState.mockReset();
    loadConversationState.mockResolvedValue({ messages: [] });
  });

  it.each([
    ['ben', undefined, 1],
    ['cleo', undefined, 0],
    ['ben', LINKED, 0],
  ])('gives a message of a team of %s (machine %s) to a chat that works for ben %s times', async (startedBy, startedByMachine, given) => {
    const record = { ...team(startedByMachine), startedBy, outbox: [message] };
    records.set(record.teamId, record);
    conversationStates.set(record.conversationId, { status: 'running', messages: [], startedBy: 'ben' });

    await flushTeamOutbox(record);

    expect(enqueueSteeringMessage).toHaveBeenCalledTimes(given);
    expect(records.get(record.teamId)!.outbox).toEqual([message]);
  });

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

  it('hides private finishing instructions in a saved completion from before shown text was stored', () => {
    const result = "The team's job was reviewed and accepted. The lead's answer:\n\nAll done.";
    const completion: TeamChatMessage = {
      id: 'result-old', kind: 'completion', senderConversationId: 'c-boss', senderName: 'Boss',
      content: `${result}\n\nWrite the final answer for the person from this. Tell them files are kept in C:/private.`,
    };
    expect(textOf(teamChatMessage(team(), completion))).toBe(result);
  });

  it.each([
    ['Which style?', '\n\nAnswer with team_message (teamId team-1, recipient ana, replyTo m1).'],
    ['ana paused its work.', ' To go on at once, team_member {teamId:"team-1", action:"replace", name:"ana"} gives the seat a fresh agent.'],
  ])('hides the instruction for the agent in a saved message from a member: %s', (said, instruction) => {
    const chat = teamChatMessage(team(), { id: 'old', kind: 'message', senderConversationId: 'c-ana', senderName: 'ana', content: said + instruction });
    expect(textOf(chat)).toBe(said);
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

  it('keeps a completed answer while its chat is in trash, then delivers it after restore', async () => {
    const record = { ...team(), status: 'finished' as const, outbox: [message] };
    records.set(record.teamId, record);
    deletedChats.add(record.conversationId);
    loadConversationState.mockResolvedValueOnce(undefined as never);

    await flushTeamOutbox(record);

    expect(records.get(record.teamId)!.outbox).toEqual([message]);
    expect(runFlow).not.toHaveBeenCalled();

    deletedChats.delete(record.conversationId);
    runFlow.mockResolvedValueOnce({ status: 'completed' });
    await flushTeamOutbox(records.get(record.teamId)!);
    expect(records.get(record.teamId)!.outbox).toEqual([]);
    expect(runFlow).toHaveBeenCalledTimes(1);
  });

  it('keeps the message when its chat turn rejects before accepting it, then retries it', async () => {
    runFlow.mockClear();
    const record = { ...team(), outbox: [message] };
    records.set(record.teamId, record);
    runFlow.mockRejectedValueOnce(new Error('admission failed'));

    await flushTeamOutbox(record);

    expect(records.get(record.teamId)!.outbox).toEqual([message]);

    runFlow.mockResolvedValueOnce({ status: 'completed' });
    await flushTeamOutbox(records.get(record.teamId)!);
    expect(records.get(record.teamId)!.outbox).toEqual([]);
    expect(runFlow).toHaveBeenCalledTimes(2);
  });

  it('lets the team go on once the chat stored the message, however long the chat then works', async () => {
    const record = { ...team(), outbox: [message] };
    records.set(record.teamId, record);
    runFlow.mockImplementationOnce(() => new Promise(() => {}));

    let isDelivered = false;
    const delivery = flushTeamOutbox(record).then(() => { isDelivered = true; });
    await waitUntil(() => runFlow.mock.calls.length === 1);
    chatListeners.forEach((listener) => listener());
    expect(everyLineSaved).not.toHaveBeenCalled();
    expect(isDelivered).toBe(false);

    conversationStates.set(record.conversationId, { status: 'running', messages: [teamChatMessage(record, message)] });
    chatListeners.forEach((listener) => listener());
    await delivery;

    expect(everyLineSaved).toHaveBeenCalledWith(record.conversationId);
    expect(records.get(record.teamId)!.outbox).toEqual([]);
    expect(chatListeners.size).toBe(0);
  });

  it('tries again when the chat could not write the message to the disk', async () => {
    const record = { ...team(), outbox: [message] };
    records.set(record.teamId, record);
    runFlow.mockImplementationOnce(() => new Promise(() => {}));
    everyLineSaved.mockRejectedValueOnce(new Error('no space left on device'));

    const delivery = flushTeamOutbox(record);
    await waitUntil(() => runFlow.mock.calls.length === 1);
    conversationStates.set(record.conversationId, { status: 'running', messages: [teamChatMessage(record, message)] });
    chatListeners.forEach((listener) => listener());
    await delivery;

    expect(records.get(record.teamId)!.outbox).toEqual([message]);
    expect(chatListeners.size).toBe(0);
  });

  it('keeps a message for a running chat until the run has stored it', async () => {
    const record = { ...team(), outbox: [message] };
    records.set(record.teamId, record);
    const live = { status: 'running', messages: [] as Array<{ id?: string }> };
    conversationStates.set(record.conversationId, live);

    await flushTeamOutbox(record);

    expect(enqueueSteeringMessage).toHaveBeenCalledTimes(1);
    expect(records.get(record.teamId)!.outbox).toEqual([message]);

    live.messages.push(teamChatMessage(record, message));
    await flushTeamOutbox(records.get(record.teamId)!);

    expect(everyLineSaved).toHaveBeenCalledWith(record.conversationId);
    expect(records.get(record.teamId)!.outbox).toEqual([]);
  });
});
