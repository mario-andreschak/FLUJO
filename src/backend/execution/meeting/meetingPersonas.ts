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

const log = createLogger('backend/execution/meeting/meetingPersonas');

/**
 * The agents with memory of a running meeting. Whoever comes while it goes on takes part from the round in which it is
 * free; the meeting does not wait for it. Whoever leaves is free for other work at once.
 */
export class MeetingPersonas {
  private readonly held = new Map<string, { reservation: MeetingPersonaReservation; heartbeat: MeetingPersonaHeartbeat }>();
  private readonly asked = new Map<string, { meeting: MeetingRecord; over: AbortController }>();

  constructor(private readonly attemptId: string, private readonly run: AbortSignal) {}

  hold(reservations: MeetingPersonaReservation[]): void {
    const heartbeat = startMeetingPersonaHeartbeat(reservations, this.run);
    for (const reservation of reservations) this.held.set(reservation.participantId, { reservation, heartbeat });
  }

  reservations(): MeetingPersonaReservation[] {
    return [...this.held.values()].map(({ reservation }) => reservation);
  }

  reservationOf(participantId: string): MeetingPersonaReservation | undefined {
    return this.held.get(participantId)?.reservation;
  }

  authorityFor(participantId: string): FlowExecutionAuthority | undefined {
    return this.held.get(participantId)?.heartbeat.authorityFor(participantId);
  }

  lost(participantId: string): boolean {
    return this.held.get(participantId)?.heartbeat.lost(participantId) ?? false;
  }

  /** Asks this agent once. Comes back when it is reserved, or as soon as it has to be waited for. */
  ask(meeting: MeetingRecord, participant: MeetingParticipant): Promise<void> {
    if (this.asked.has(participant.id)) return Promise.resolve();
    const onlyThis = { ...meeting, participants: [{ ...participant }] };
    const over = new AbortController();
    this.asked.set(participant.id, { meeting: onlyThis, over });
    return new Promise((goOn) => {
      reserveMeetingPersonas(onlyThis, {
        attemptId: this.attemptId,
        signal: AbortSignal.any([over.signal, this.run]),
        onWaiting: () => goOn(),
      }).then((reserved) => {
        if (over.signal.aborted) return completeMeetingPersonaReservations(reserved, 'cancelled');
        this.hold(reserved);
      }).catch((error) => {
        if (!over.signal.aborted) log.warn('An agent with memory could not come into a meeting', { meetingId: meeting.id, error });
      }).finally(goOn);
    });
  }

  /** This one takes no turn any more. It may come again, and is asked anew then. */
  async letGo(participantId: string): Promise<void> {
    const held = this.held.get(participantId);
    const asked = this.asked.get(participantId);
    this.held.delete(participantId);
    this.asked.delete(participantId);
    asked?.over.abort();
    if (held) {
      await held.heartbeat.letGo(participantId);
      await completeMeetingPersonaReservations([held.reservation], 'completed');
    } else if (asked) await cancelMeetingPersonaReservations(asked.meeting, this.attemptId);
  }

  async stopHeartbeats(): Promise<void> {
    await Promise.all([...new Set([...this.held.values()].map(({ heartbeat }) => heartbeat))].map((heartbeat) => heartbeat.stop()));
  }

  async end(outcome: { status: 'completed' | 'cancelled' | 'error'; error?: string }): Promise<void> {
    await this.stopHeartbeats();
    const waiting = [...this.asked].filter(([participantId]) => !this.held.has(participantId));
    for (const [, { over }] of waiting) over.abort();
    await Promise.all(waiting.map(([, { meeting }]) => cancelMeetingPersonaReservations(meeting, this.attemptId)));
    const reservations = this.reservations();
    this.held.clear();
    this.asked.clear();
    if (reservations.length) await completeMeetingPersonaReservations(reservations, outcome.status, outcome.status === 'error' ? outcome.error : undefined);
  }
}
