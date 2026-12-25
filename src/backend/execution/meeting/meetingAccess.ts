import type { MeetingParticipant, MeetingRecord } from '@/shared/types/meeting';
import { linkedMachineCaller } from '@/backend/services/fleet/fleetCaller';

/** A meeting action that cannot happen, with the HTTP status its route answers and, where a page acts on it, a code. */
export class MeetingActionError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
    this.name = 'MeetingActionError';
  }
}

/** Something the caller sent for a meeting is missing or wrong. The message names it. */
export class MeetingInputError extends MeetingActionError {
  constructor(message: string) {
    super(message, 400);
    this.name = 'MeetingInputError';
  }
}

export function reachesAnotherMachine(participant: Pick<MeetingParticipant, 'fleet' | 'a2a'>): boolean {
  return Boolean(participant.fleet || participant.a2a);
}

function refusal(peer: string, what: string): MeetingActionError {
  return new MeetingActionError(
    `The connected machine ${peer} started this work, so it cannot ${what}: only the person on this machine reaches its other machines and outside agents. Use a model or agent of this machine, or ask the person here to do it.`,
    403,
  );
}

/** Linked machines never reach a third machine through this one: not as a seat they add, nor as one already there. */
export function assertMayReachAnotherMachine(peer = linkedMachineCaller()): void {
  if (peer) throw refusal(peer, 'use a participant that runs on another machine');
}

/**
 * Whose work this meeting is now: the linked machine that started it, else the one asking. Undefined means the
 * person here. Refuses a linked machine that asks for another one's meeting or for one with seats on other machines.
 */
export function meetingWorkCaller(meeting: Pick<MeetingRecord, 'startedByMachine' | 'participants'>): string | undefined {
  const caller = linkedMachineCaller();
  if (caller && meeting.startedByMachine && caller !== meeting.startedByMachine) {
    throw refusal(caller, 'change a meeting another connected machine started');
  }
  const peer = meeting.startedByMachine ?? caller;
  if (peer && meeting.participants.some((seat) => seat.status !== 'left' && reachesAnotherMachine(seat))) {
    assertMayReachAnotherMachine(peer);
  }
  return peer;
}
