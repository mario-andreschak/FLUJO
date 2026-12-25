import type { FlowExecutionAuthority } from '@/backend/execution/flow/types';
import type { MeetingParticipant, MeetingRecord } from '@/shared/types/meeting';
import { createLogger } from '@/utils/logger';
import {
  cancelMeetingPersonaReservations,
  completeMeetingPersonaReservations,
  reserveMeetingPersonas,
  startMeetingPersonaHeartbeat,
  type MeetingPersonaHeartbeat,
  type MeetingPersonaReservation,
} from './personaReservations';

const log = createLogger('backend/execution/meeting/joinedPersonas');

/**
 * Agents with memory that came into a meeting while it went on. Each takes part from the round in which it is free; the
 * meeting does not wait for it.
 */
export class JoinedPersonas {
  private readonly asked = new Map<string, MeetingRecord>();
  private readonly reservations: MeetingPersonaReservation[] = [];
  private readonly heartbeats: MeetingPersonaHeartbeat[] = [];
  private readonly ended = new AbortController();

  constructor(private readonly attemptId: string, private readonly run: AbortSignal) {}

  reservationOf(participantId: string): MeetingPersonaReservation | undefined {
    return this.reservations.find((reservation) => reservation.participantId === participantId);
  }

  authorityFor(participantId: string): FlowExecutionAuthority | undefined {
    return this.heartbeats.map((heartbeat) => heartbeat.authorityFor(participantId)).find(Boolean);
  }

  lost(participantId: string): boolean {
    return this.heartbeats.some((heartbeat) => heartbeat.lost(participantId));
  }

  /** Asks this agent once. Comes back when it is reserved, or as soon as it has to be waited for. */
  ask(meeting: MeetingRecord, participant: MeetingParticipant): Promise<void> {
    if (this.asked.has(participant.id)) return Promise.resolve();
    const onlyThis = { ...meeting, participants: [participant] };
    this.asked.set(participant.id, onlyThis);
    return new Promise((goOn) => {
      reserveMeetingPersonas(onlyThis, {
        attemptId: this.attemptId,
        signal: AbortSignal.any([this.ended.signal, this.run]),
        onWaiting: () => goOn(),
      }).then((reserved) => {
        this.reservations.push(...reserved);
        this.heartbeats.push(startMeetingPersonaHeartbeat(reserved, this.run));
      }).catch((error) => {
        if (!this.ended.signal.aborted) log.warn('An agent with memory could not come into a meeting', { meetingId: meeting.id, error });
      }).finally(goOn);
    });
  }

  async end(outcome: { status: 'completed' | 'cancelled' | 'error'; error?: string }): Promise<void> {
    this.ended.abort();
    await Promise.all(this.heartbeats.map((heartbeat) => heartbeat.stop()));
    const waiting = [...this.asked].filter(([participantId]) => !this.reservationOf(participantId));
    await Promise.all(waiting.map(([, meeting]) => cancelMeetingPersonaReservations(meeting, this.attemptId)));
    if (this.reservations.length) await completeMeetingPersonaReservations(this.reservations, outcome.status, outcome.error);
  }
}
