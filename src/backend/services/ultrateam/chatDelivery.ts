import type { FlujoChatMessage } from '@/shared/types/chat';
import { createLogger } from '@/utils/logger';
import { chatAdmissionWaitMs } from '@/utils/http/chatIngress';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { acquireFlowRunAdmissionWhenAvailable, isFlowRunPressureError, withFlowRunAdmission } from '@/backend/execution/flow/runAdmission';
import { enqueueSteeringMessage } from '@/backend/execution/flow/steeringInbox';
import { requireApprovalOf } from '@/backend/execution/flow/toolApprovalGate';
import type { SharedState } from '@/backend/execution/flow/types';
import { isWorkerMode } from '@/backend/services/workspace/workerMode';
import { runForLinkedMachine } from '@/backend/services/fleet/fleetCaller';
import { mutateUltrateam, type TeamChatMessage, type UltrateamRecord } from './teamStore';

export type { TeamChatMessage } from './teamStore';

/**
 * Brings a team's words into its chat (#1706 step 5): the lead's accepted
 * answer, and members' messages to root. A running chat gets them at its next
 * safe point, like a background child's message; an idle chat gets a turn of
 * its own, so its agent can answer. Whatever cannot be delivered now (FLUJO is
 * busy, or about to restart) stays in the team's outbox and the next sweep
 * delivers it, so nothing is lost and nothing blocks the team. The chat's turn
 * is the work of whoever started the team (#1894), whichever caller brought the
 * message along.
 */

const log = createLogger('backend/services/ultrateam/chatDelivery');

function isLive(state: Readonly<SharedState>): boolean {
  return state.status === 'running' || state.status === 'awaiting_tool_approval' || state.status === 'paused_debug';
}

export function teamChatMessage(record: Pick<UltrateamRecord, 'conversationId'>, message: TeamChatMessage): FlujoChatMessage {
  return {
    id: message.id,
    role: 'user',
    timestamp: Date.now(),
    injected: true,
    content: `[Agent ${message.kind === 'completion' ? 'result' : 'message'} from ${message.senderName} (${message.senderConversationId})]\n${message.content}`,
    agentMessage: { senderConversationId: message.senderConversationId, senderName: message.senderName, recipientConversationId: record.conversationId, kind: message.kind },
  };
}

async function deliverToMeeting(
  record: UltrateamRecord,
  meetingSink: Extract<NonNullable<UltrateamRecord['sink']>, { kind: 'meeting' }>,
  message: TeamChatMessage,
): Promise<'delivered' | 'later' | 'gone'> {
  const { getMeeting, saveMeeting } = await import('@/backend/services/meetings/store');
  const { withMeetingControlLock } = await import('@/backend/services/meetings/controlLock');
  const { meetingEventBus } = await import('@/backend/services/meetings/MeetingEventBus');
  const outcome = await withMeetingControlLock(meetingSink.meetingId, async () => {
    const meeting = await getMeeting(meetingSink.meetingId);
    if (!meeting) return { status: 'gone' as const };
    const participantIds = meetingSink.requestedByParticipantId
      ? [meetingSink.requestedByParticipantId]
      : meeting.participants.map((p) => p.id);
    if (message.kind === 'completion') {
      const emitted = await meetingEventBus.emit(meeting.id, {
        type: 'breakout:completed',
        audience: 'public',
        childMeetingId: record.teamId,
        childKind: 'ultrateam',
        teamId: record.teamId,
        participantIds,
        summary: message.content,
        eventId: `${meeting.id}:team:${record.teamId}:completed:${message.id}`,
      });
      meeting.lastEventSeq = Math.max(meeting.lastEventSeq, emitted.seq);
      if (!meeting.teamIds?.includes(record.teamId)) {
        meeting.teamIds = [...(meeting.teamIds ?? []), record.teamId];
      }
      await saveMeeting(meeting);
      return { status: 'delivered' as const, meeting };
    }
    const emitted = meetingSink.requestedByParticipantId
      ? await meetingEventBus.emit(meeting.id, {
          type: 'private-message',
          audience: [meetingSink.requestedByParticipantId],
          fromParticipantId: meetingSink.requestedByParticipantId,
          toParticipantIds: [meetingSink.requestedByParticipantId],
          content: `[Ultrateam "${record.title ?? record.goal}" · ${message.senderName}]\n${message.content}`,
          eventId: `${meeting.id}:team:${record.teamId}:msg:${message.id}`,
        })
      : await meetingEventBus.emit(meeting.id, {
          type: 'moderator:intervention',
          audience: 'public',
          content: `[Ultrateam "${record.title ?? record.goal}" · ${message.senderName}]\n${message.content}`,
          eventId: `${meeting.id}:team:${record.teamId}:msg:${message.id}`,
        });
    meeting.lastEventSeq = Math.max(meeting.lastEventSeq, emitted.seq);
    await saveMeeting(meeting);
    return { status: 'delivered' as const, meeting };
  });
  if (outcome.status === 'delivered' && message.kind === 'completion' && outcome.meeting.origin?.conversationId) {
    const { appendPassiveMessagesToChat } = await import('@/backend/execution/meeting/chatConsult');
    await appendPassiveMessagesToChat(outcome.meeting.origin.conversationId, [
      {
        id: `consult-team-${record.teamId}-${message.id}`,
        senderConversationId: message.senderConversationId,
        senderName: `Ultrateam (${record.title ?? message.senderName})`,
        content: `[Ultrateam result from ${record.title ?? message.senderName}]\n${message.content}`,
        kind: 'completion',
      },
    ]).catch((err) => log.warn('Could not mirror meeting Ultrateam completion to origin chat', { teamId: record.teamId, err }));
  }
  return outcome.status;
}

async function deliverNow(record: UltrateamRecord, message: TeamChatMessage): Promise<'delivered' | 'later' | 'gone'> {
  if (record.sink?.kind === 'meeting') {
    return deliverToMeeting(record, record.sink, message);
  }
  const chat = teamChatMessage(record, message);
  const live = FlowExecutor.conversationStates.get(record.conversationId);
  if (live && isLive(live) && !live.isCancelled) {
    if (!live.messages.some((existing) => existing.id === chat.id)) enqueueSteeringMessage(record.conversationId, chat);
    return 'delivered';
  }
  const state = await loadConversationState(record.conversationId).catch(() => undefined);
  if (!state) return 'gone';
  if (state.messages.some((existing) => existing.id === chat.id)) return 'delivered';
  let permit;
  try {
    permit = await acquireFlowRunAdmissionWhenAvailable({ conversationId: record.conversationId, messages: state.messages }, { deadline: Date.now() + chatAdmissionWaitMs() });
  } catch (error) {
    if (isFlowRunPressureError(error)) return 'later';
    throw error;
  }
  const { runFlow } = await import('@/backend/execution/flow/runFlow');
  void withFlowRunAdmission(permit, () => runFlow({
    conversationId: record.conversationId,
    mode: 'conversation',
    flujo: true,
    messages: [chat],
    resumeAsNewTurn: true,
    requireApproval: requireApprovalOf(state.requireApproval),
    userTurn: false,
    source: isWorkerMode() ? 'internal' : 'chat',
  })).catch((error) => log.warn('The chat turn for a team message ended with an error', { teamId: record.teamId, error }));
  return 'delivered';
}

/** Delivers now, or keeps the message in the team's outbox for the next sweep. */
export async function deliverTeamMessageToChat(record: UltrateamRecord, message: TeamChatMessage): Promise<void> {
  let outcome: 'delivered' | 'later' | 'gone';
  try { outcome = await runForLinkedMachine(record.startedByMachine, () => deliverNow(record, message)); }
  catch (error) { log.warn('Could not deliver a team message to its chat yet', { teamId: record.teamId, error }); outcome = 'later'; }
  await mutateUltrateam(record.teamId, (current) => {
    const waiting = current.outbox?.some((item) => item.id === message.id) ?? false;
    if (outcome === 'later') return waiting ? undefined : { ...current, outbox: [...(current.outbox ?? []), message] };
    return waiting ? { ...current, outbox: current.outbox!.filter((item) => item.id !== message.id) } : undefined;
  });
}

/** Tries every message a team could not deliver before. */
export async function flushTeamOutbox(record: UltrateamRecord): Promise<void> {
  for (const message of record.outbox ?? []) await deliverTeamMessageToChat(record, message);
}
