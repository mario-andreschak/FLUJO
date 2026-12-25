import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import type { RecoveryRetryEvent } from '@/shared/types/execution/events';
import type { MeetingParticipant, MeetingRecord, MeetingRound } from '@/shared/types/meeting';
import { GONE_BEFORE_GOING_ON_MS, type ParticipantTurnOutcome } from './remoteAndModelParticipants';

interface Turn {
  /** Set while its AI does not answer and FLUJO waits before it asks again. */
  wait?: RecoveryRetryEvent;
  goOnWithout: AbortController;
}

/** What a turn brought when the meeting went on without it: why its AI does not answer, and when it can be asked again. */
export function withoutItsAi(outcome: ParticipantTurnOutcome, goOnWithout: AbortSignal): ParticipantTurnOutcome {
  if (!goOnWithout.aborted || (outcome.content && !outcome.error)) return outcome;
  const { failure, retryAt }: RecoveryRetryEvent = goOnWithout.reason;
  return { ...outcome, error: failure.message, triesAgainAt: retryAt };
}

/**
 * Lets everybody of a round take their turn, as many at a time as the meeting wants. Whoever waits for an AI that does
 * not answer makes room for the next one. Once the others are done, the round waits as long again as they needed, and
 * goes on without everybody whose AI is not asked again before that. While nobody gets an answer, all of them wait.
 */
export async function takeTurns(
  meeting: Pick<MeetingRecord, 'mode' | 'policy'>,
  { startedAt = Date.now() }: Pick<MeetingRound, 'startedAt'>,
  seats: readonly MeetingParticipant[],
  take: (seat: MeetingParticipant, goOnWithout: AbortSignal) => Promise<ParticipantTurnOutcome>,
): Promise<ParticipantTurnOutcome[]> {
  const isOpinion = meeting.mode === 'consult';
  const atOnce = Math.max(1, meeting.policy.concurrencyLimit ?? seats.length);
  let patientUntil = isOpinion || seats.length > 1 ? Infinity : startedAt + GONE_BEFORE_GOING_ON_MS;
  const open = new Set<Turn>();
  const begun: Promise<ParticipantTurnOutcome>[] = [];

  const goOn = () => {
    const isWorking = ({ wait }: Turn) => !wait;
    while (begun.length < seats.length && [...open].filter(isWorking).length < atOnce) {
      const turn = turnOf(seats[begun.length]);
      turn.catch(() => undefined);
      begun.push(turn);
    }
    if ([...open].some(isWorking)) return;
    for (const { wait, goOnWithout } of open) {
      if (wait && wait.retryAt > patientUntil) goOnWithout.abort(wait);
    }
  };

  const turnOf = async (seat: MeetingParticipant): Promise<ParticipantTurnOutcome> => {
    const turn: Turn = { goOnWithout: new AbortController() };
    open.add(turn);
    const stopHearing = executionEventBus.subscribe(seat.conversationId, (event) => {
      if (event.depth || event.type === 'model:status') return;
      const hasWaited = Boolean(turn.wait);
      turn.wait = event.type === 'recovery:retry' ? event : undefined;
      if (turn.wait || hasWaited) goOn();
    });
    try {
      const outcome = await take(seat, turn.goOnWithout.signal);
      const now = Date.now();
      if (!outcome.error && !isOpinion) patientUntil = now + (now - startedAt);
      return outcome;
    } finally {
      stopHearing();
      open.delete(turn);
      goOn();
    }
  };

  goOn();
  const outcomes: ParticipantTurnOutcome[] = [];
  while (outcomes.length < seats.length) outcomes.push(await begun[outcomes.length]);
  return outcomes;
}
