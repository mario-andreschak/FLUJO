import { meetingEventBus } from '@/backend/services/meetings/MeetingEventBus';
import { withMeetingControlLock } from '@/backend/services/meetings/controlLock';
import { getMeeting, isMeetingGone, saveMeeting } from '@/backend/services/meetings/store';
import type { MeetingRecord, RawMeetingEvent } from '@/shared/types/meeting';
import { whoseSavedWork } from '@/backend/services/accounts/whoseWork';
import { createLogger } from '@/utils/logger';
import { loadUltrateam, mutateUltrateam, type TeamChatMessage, type UltrateamRecord } from './teamStore';

const log = createLogger('backend/services/ultrateam/meetingSink');

/**
 * A team that works for a meeting: the meeting lists it, hears its messages and gets its accepted answer. Every event
 * has an id made from the team and its message, so telling the meeting twice (after a restart) shows it once.
 */

export type MeetingSink = Extract<NonNullable<UltrateamRecord['sink']>, { kind: 'meeting' }>;

async function tellMeeting(
  record: UltrateamRecord,
  meetingId: string,
  eventFor: (meeting: MeetingRecord) => RawMeetingEvent,
  hasToWait: (meeting: MeetingRecord) => boolean = () => false,
): Promise<'told' | 'later' | 'gone'> {
  return withMeetingControlLock(meetingId, async () => {
    const meeting = await getMeeting(meetingId);
    if (!meeting) {
      if (await isMeetingGone(meetingId)) return 'gone';
      throw new Error(`Meeting ${meetingId} cannot be read now.`);
    }
    if (hasToWait(meeting)) return 'later';
    const event = await meetingEventBus.emit(meetingId, eventFor(meeting));
    meeting.lastEventSeq = Math.max(meeting.lastEventSeq, event.seq);
    meeting.teamIds = [...new Set([...(meeting.teamIds ?? []), record.teamId])];
    await saveMeeting(meeting);
    return 'told';
  });
}

/** What a meeting was when the person asked for a team, to tell a Stop during the start from one before it. */
export type MeetingBefore = Pick<MeetingRecord, 'status' | 'completedAt'>;

/**
 * Pauses a new team whose meeting was stopped while the team was starting. The team is saved before this looks, and
 * Stop saves the meeting before it looks for teams, so one of the two always sees the other; the lock keeps Continue
 * from passing in between. Without `before` (agents started the team) any stopped meeting counts.
 */
export async function pauseTeamOfStoppedMeeting(record: UltrateamRecord, sink: MeetingSink, before?: MeetingBefore): Promise<UltrateamRecord> {
  return withMeetingControlLock(sink.meetingId, async () => {
    const meeting = await getMeeting(sink.meetingId);
    if (meeting?.status !== 'cancelled') return record;
    if (before?.status === 'cancelled' && before.completedAt === meeting.completedAt) return record;
    return (await mutateUltrateam(record.teamId, (current) => (current.status === 'working'
      ? { ...current, status: 'paused', pausedBy: 'chat-stopped', resumePending: undefined }
      : undefined))) ?? record;
  });
}

/** Marks a team that Stop paused as working again, unless its meeting was stopped once more since. Null: it stays as it is. */
export async function unpauseTeamOfContinuedMeeting(teamId: string, meetingId: string): Promise<UltrateamRecord | null> {
  return withMeetingControlLock(meetingId, async () => {
    const meeting = await getMeeting(meetingId);
    if (!meeting || meeting.status === 'cancelled') return null;
    let unpaused = false;
    const record = await mutateUltrateam(teamId, (current) => {
      unpaused = current.status === 'paused' && current.pausedBy === 'chat-stopped';
      return unpaused ? { ...current, status: 'working', pausedBy: undefined, resumedAt: Date.now(), resumePending: true } : undefined;
    });
    return unpaused ? record : null;
  });
}

/**
 * Whether a team works although its meeting was stopped after the team last started or went on: a crash came between
 * the two, or pausing it failed. A team the person started or resumed after that Stop is meant to work.
 */
export async function wasMissedByStop(teamId: string, meetingId: string): Promise<boolean> {
  const [meeting, team] = await Promise.all([getMeeting(meetingId), loadUltrateam(teamId)]);
  return meeting?.status === 'cancelled' && team?.status === 'working'
    && Math.max(team.createdAt, team.resumedAt ?? 0) < (meeting.completedAt ?? 0);
}

/**
 * Lists a started team in its meeting. False when the meeting is gone. The team works already, so a meeting that
 * cannot be read now is no failed start: it lists the team once the team reports.
 */
export async function attachTeamToMeeting(record: UltrateamRecord, sink: MeetingSink): Promise<boolean> {
  try {
    return await listTeamInMeeting(record, sink) !== 'gone';
  } catch (error) {
    log.warn('A meeting does not list a started team yet; it will once the team reports', { teamId: record.teamId, error });
    return true;
  }
}

function listTeamInMeeting(record: UltrateamRecord, sink: MeetingSink): ReturnType<typeof tellMeeting> {
  return tellMeeting(record, sink.meetingId, (meeting) => ({
    type: 'breakout:started',
    audience: 'public',
    childMeetingId: record.teamId,
    childKind: 'ultrateam',
    teamId: record.teamId,
    participantIds: sink.requestedByParticipantId
      ? [sink.requestedByParticipantId]
      : meeting.participants.map((participant) => participant.id),
    topic: record.title ?? record.goal,
    eventId: `${meeting.id}:team:${record.teamId}:started`,
  }));
}

/**
 * Brings one message of a team into its meeting, and the team's answer on into the chat the meeting came from. While
 * the meeting works for somebody else than the team, the message waits as the words of that person would.
 */
export async function deliverToMeeting(
  record: UltrateamRecord,
  sink: MeetingSink,
  message: TeamChatMessage,
): Promise<'delivered' | 'later' | 'gone'> {
  const { meetingEngine } = await import('@/backend/execution/meeting');
  const requester = sink.requestedByParticipantId;
  const name = `${record.title ?? record.goal} · ${message.senderName}`;
  const told = await tellMeeting(record, sink.meetingId, (meeting) => {
    if (message.kind === 'completion') {
      return {
        type: 'breakout:completed',
        audience: 'public',
        childMeetingId: record.teamId,
        childKind: 'ultrateam',
        teamId: record.teamId,
        leadConversationId: message.senderConversationId,
        participantIds: requester ? [requester] : meeting.participants.map((participant) => participant.id),
        summary: message.content,
        eventId: `${meeting.id}:team:${record.teamId}:completed:${message.id}`,
      };
    }
    const eventId = `${meeting.id}:team:${record.teamId}:msg:${message.id}`;
    return requester
      ? {
          type: 'private-message', audience: [requester], fromParticipantId: requester, fromTeamId: record.teamId,
          toParticipantIds: [requester], content: `[${name}]\n${message.content}`, eventId,
        }
      : {
          type: 'moderator:intervention', audience: 'public', content: message.content,
          fromTeam: { name, conversationId: message.senderConversationId }, eventId,
        };
  }, (meeting) => meetingEngine.worksForSomebodyElse(meeting, whoseSavedWork(record)));
  if (told !== 'told') return told;
  if (message.kind === 'completion') {
    const { mirrorAnswersToOriginChat } = await import('@/backend/execution/meeting/chatConsult');
    await mirrorAnswersToOriginChat(sink.meetingId);
  }
  return 'delivered';
}
