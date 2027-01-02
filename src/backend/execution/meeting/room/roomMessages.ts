import type { Person } from '@/shared/types/accounts';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { FileReference } from '@/shared/types/chatPage';
import type { MeetingEvent, MeetingNews, MeetingRecord } from '@/shared/types/meeting';
import { mediaOfFiles } from '../../flow/chatFiles';

const nameIn = (meeting: MeetingRecord, participantId: string): string =>
  meeting.participants.find(({ id }) => id === participantId)?.name ?? '';

/** Whom an event knows only by their ids. */
function idsIn(event: MeetingEvent): string[] {
  switch (event.type) {
    case 'private-message': return [event.fromParticipantId, ...event.toParticipantIds];
    case 'breakout:queued':
    case 'breakout:started':
    case 'breakout:completed': return event.participantIds;
    case 'motion:opened': return event.motion.proposedByParticipantId ? [event.motion.proposedByParticipantId] : [];
    default: return [];
  }
}

function newsOf(meeting: MeetingRecord, event: MeetingEvent): MeetingNews {
  const ids = idsIn(event);
  return ids.length ? { ...event, names: Object.fromEntries(ids.map(id => [id, nameIn(meeting, id)])) } : event;
}

const namesIn = (meeting: MeetingRecord, ids: readonly string[]): string => ids.map(id => nameIn(meeting, id)).join(', ');

const sentences = (...parts: Array<string | undefined>): string => parts.filter(Boolean).join(' ');

/** What a line says to whoever reads the chat as plain text: the search, an export or a program. */
function wordsOf(meeting: MeetingRecord, event: MeetingEvent): string | undefined {
  switch (event.type) {
    case 'round:started':
      return event.round.phase === 'discussion' ? `Round ${event.round.talked ?? event.round.number}` : undefined;
    case 'participant:joined':
      return `${event.participantName} takes part now.`;
    case 'participant:left':
      return sentences(`${event.participantName} left.`, event.reason);
    case 'participant:silent':
      return sentences(`${event.participantName} has nothing to add.`, event.reason);
    case 'participant:error':
      return `${event.participantName} could not answer: ${event.error}`;
    case 'private-message':
      return `${event.fromTeamId ? 'An AI team' : nameIn(meeting, event.fromParticipantId)} wrote to ${namesIn(meeting, event.toParticipantIds)} only: ${event.content}`;
    case 'private-note':
      return event.content;
    case 'motion:opened':
      return sentences(`Motion: ${event.motion.kind}.`, event.motion.proposal, event.motion.reason);
    case 'motion:resolved':
      return `The motion was ${event.outcome}: ${event.tally.yes} yes, ${event.tally.no} no, ${event.tally.abstain} without an opinion.`;
    case 'breakout:queued':
      return `${namesIn(meeting, event.participantIds)} talk among themselves next: ${event.topic}`;
    case 'breakout:started':
      return `${namesIn(meeting, event.participantIds)} talk among themselves: ${event.topic}`;
    case 'breakout:completed':
      return event.childKind === 'ultrateam' ? undefined : `${namesIn(meeting, event.participantIds)} are back. ${event.summary}`;
    case 'meeting:resumed':
      return event.quiet ? undefined : 'The meeting went on.';
    case 'meeting:completed':
      return event.only ? undefined : sentences('The meeting is over.', event.reason);
    case 'meeting:cancelled':
      return 'The meeting was stopped.';
    case 'meeting:paused':
      return sentences('The meeting waits.', event.reason);
    case 'meeting:error':
      return `The meeting could not go on: ${event.error}`;
    default:
      return undefined;
  }
}

type Said = Pick<FlujoChatMessage, 'content'> & Partial<FlujoChatMessage>;

function byPerson(content: string, id?: string, files?: readonly FileReference[]): Said {
  return { content, ...(id ? { id } : {}), ...(files?.length ? { written: content, media: mediaOfFiles(files) } : {}) };
}

/** Words somebody said: the person, somebody who takes part, or a team that works for the meeting. */
function saidIn(meeting: MeetingRecord, event: MeetingEvent, author: Person | undefined): Said | undefined {
  const said = (kind: 'voice' | 'completion' | 'message', content: string, senderName: string, senderConversationId = '') => ({
    content, agentMessage: { senderConversationId, senderName, recipientConversationId: meeting.id, kind },
  });
  switch (event.type) {
    case 'meeting:created':
      return {
        ...byPerson(meeting.origin ? meeting.title : meeting.openingPrompt, meeting.openingMessageId, meeting.openingFiles),
        ...(meeting.openingMedia?.length ? { media: meeting.openingMedia } : {}),
        ...(author ? { writtenBy: author } : {}),
      };
    case 'meeting:resumed':
      return event.direction ? { content: event.direction } : undefined;
    case 'moderator:intervention':
      return event.fromTeam
        ? said('message', event.content, event.fromTeam.name, event.fromTeam.conversationId)
        : {
            ...byPerson(event.content, event.messageId, event.files),
            ...(event.to ? { meetingTo: { id: event.to, name: nameIn(meeting, event.to) } } : {}),
            ...(event.writtenBy ? { writtenBy: event.writtenBy } : {}),
          };
    case 'participant:spoke':
      return {
        ...said('voice', event.content, event.participantName, meeting.participants.find(({ id }) => id === event.participantId)?.conversationId),
        ...(event.media?.length ? { media: event.media } : {}),
      };
    case 'breakout:completed':
      return event.childKind === 'ultrateam' ? said('completion', event.summary, '', event.leadConversationId) : undefined;
    default:
      return undefined;
  }
}

/** The message with which the chat of a meeting says what happened there. `undefined` when nobody needs to read it. */
export function roomMessageOf(meeting: MeetingRecord, event: MeetingEvent, author?: Person): FlujoChatMessage | undefined {
  const said = saidIn(meeting, event, author);
  const words = said ? undefined : wordsOf(meeting, event);
  if (!said && words === undefined) return undefined;
  return {
    id: event.eventId,
    role: 'user',
    timestamp: event.timestamp,
    ...(said ?? { content: words, injected: true, meetingEvent: newsOf(meeting, event) }),
    ...('fleetRun' in event && event.fleetRun ? { fleetRun: event.fleetRun } : {}),
    ...(event.audience === 'public' ? {} : { notForAll: true as const }),
  } as FlujoChatMessage;
}
