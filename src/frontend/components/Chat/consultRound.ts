import type { FleetRunInfo } from '@/shared/fleetModels';
import type { MeetingErrorCode, MeetingEvent, MeetingParticipant, MeetingRecord } from '@/shared/types/meeting';

/** How one guest did in the newest round of a second opinion. */
export type GuestOutcome =
  | { kind: 'answered'; content: string; fleetRun?: FleetRunInfo }
  | { kind: 'failed'; error: string; errorCode?: MeetingErrorCode; fleetRun?: FleetRunInfo }
  | { kind: 'silent' | 'stopped' | 'working' | 'waiting' };

export interface ConsultRound {
  outcomes: Map<string, GuestOutcome>;
  answered: number;
  failed: number;
}

function outcomeOf(guest: MeetingParticipant, meeting: MeetingRecord, event: MeetingEvent | undefined): GuestOutcome {
  if (event?.type === 'participant:spoke') return { kind: 'answered', content: event.content, ...(event.fleetRun ? { fleetRun: event.fleetRun } : {}) };
  if (event?.type === 'participant:error') return { kind: 'failed', error: event.error, errorCode: event.errorCode, ...(event.fleetRun ? { fleetRun: event.fleetRun } : {}) };
  if (event) return { kind: 'silent' };
  if (meeting.status === 'running') return { kind: guest.status === 'running' ? 'working' : 'waiting' };
  if (guest.error) return { kind: 'failed', error: guest.error, errorCode: guest.errorCode };
  return { kind: meeting.status === 'cancelled' ? 'stopped' : 'silent' };
}

/** Reads the newest round only: earlier answers already stand in the chat. */
export function consultRound(meeting: MeetingRecord, events: readonly MeetingEvent[]): ConsultRound {
  const newest = events.findLastIndex((event) => event.type === 'round:started');
  const last = new Map<string, MeetingEvent>();
  for (const event of events.slice(newest + 1)) {
    if (event.type === 'participant:spoke' || event.type === 'participant:error' || event.type === 'participant:silent' || event.type === 'participant:left') {
      last.set(event.participantId, event);
    }
  }
  const outcomes = new Map(meeting.participants.map((guest) => [guest.id, outcomeOf(guest, meeting, last.get(guest.id))]));
  const kinds = [...outcomes.values()].map((outcome) => outcome.kind);
  return {
    outcomes,
    answered: kinds.filter((kind) => kind === 'answered').length,
    failed: kinds.filter((kind) => kind === 'failed').length,
  };
}
