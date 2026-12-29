// What a guest asks the person outlives FLUJO: the turn waits for the answer and goes on from the saved call
// (docs/architecture/human-input-waiting.md).
import { setTimeout as pause } from 'node:timers/promises';
import { isConversationExecutionLocked } from '@/backend/execution/flow/conversationExecutionLock';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { hasAllAnswers, isWaitingForPerson } from '@/backend/execution/flow/pendingInputs';
import { isAnsweredByPersona } from '@/backend/execution/flow/personaConversationOwnership';
import { endStandingPersonaRun, stopConversationRun } from '@/backend/execution/flow/stopConversationRun';
import type { SharedState } from '@/backend/execution/flow/types';
import type { MeetingParticipant } from '@/shared/types/meeting';

const LOOK_AGAIN_MS = 60_000;

const isSetAside = (saved: SharedState | undefined): saved is SharedState =>
  (saved?.status === 'awaiting_tool_approval' && (isWaitingForPerson(saved) || hasAllAnswers(saved)))
  || (saved?.status === 'running' && isWaitingForPerson(saved));

/** Whether this turn asked the person something and did not go on since, also when the answer is there already. */
export async function hasAskedThePerson({ conversationId }: MeetingParticipant, turnId: string): Promise<boolean> {
  const saved = await loadConversationState(conversationId);
  return isSetAside(saved) && saved.meetingTurn?.turnId === turnId;
}

/** Whether this turn came to its end, and only the meeting did not get the answer any more. */
export async function hasAnswered({ conversationId }: MeetingParticipant, turnId: string): Promise<boolean> {
  const saved = await loadConversationState(conversationId);
  return saved?.status === 'completed' && saved.meetingTurn?.turnId === turnId;
}

export async function waitsForThePerson(seat: MeetingParticipant, turnId: string): Promise<boolean> {
  return await hasAskedThePerson(seat, turnId) && isWaitingForPerson(await loadConversationState(seat.conversationId));
}

/** Returns when the person answered what this turn asked, or at once when it asks nothing. */
export async function untilThePersonAnswered(seat: MeetingParticipant, turnId: string, signal: AbortSignal): Promise<void> {
  let lookAgain = () => {};
  const stopHearing = executionEventBus.subscribe(seat.conversationId, () => lookAgain());
  try {
    for (;;) {
      const news = new Promise<void>((resolve) => { lookAgain = resolve; });
      if (!await waitsForThePerson(seat, turnId)) return;
      await Promise.race([news, pause(LOOK_AGAIN_MS, undefined, { signal, ref: false })]);
    }
  } catch (error) {
    throw signal.aborted ? signal.reason : error;
  } finally {
    stopHearing();
  }
}

/** The meeting was stopped, so nobody has to answer its guests any more. */
export async function dropQuestionsOfGuests(seats: readonly MeetingParticipant[]): Promise<void> {
  for (const { conversationId } of seats) {
    const saved = await loadConversationState(conversationId);
    if (!isSetAside(saved) || isConversationExecutionLocked(conversationId)) continue;
    if (isAnsweredByPersona(saved)) {
      if (saved.personaAttribution?.activityId) {
        await endStandingPersonaRun(conversationId, saved.personaAttribution.activityId);
      }
    } else {
      await stopConversationRun(conversationId, saved, conversationId);
    }
  }
}
