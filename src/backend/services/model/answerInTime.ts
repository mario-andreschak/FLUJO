import { RefusedError } from '@/shared/refusal';

/** Long enough for a large AI on this computer to be loaded into its memory first. */
const ANSWER_WITHIN_MINUTES = 10;

/**
 * Asks an AI a question of a test. `signal` ends when the person closes the test. An address that takes the question and
 * never answers ends too, and says so: nothing else would ever end the test.
 */
export async function answerInTime<T>(signal: AbortSignal | undefined, ask: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const tooLong = AbortSignal.timeout(ANSWER_WITHIN_MINUTES * 60_000);
  try {
    return await ask(signal ? AbortSignal.any([signal, tooLong]) : tooLong);
  } catch (error) {
    signal?.throwIfAborted();
    if (!tooLong.aborted) throw error;
    throw new RefusedError(`The AI gave no answer within ${ANSWER_WITHIN_MINUTES} minutes.`, 504, 'ai-gives-no-answer', { minutes: ANSWER_WITHIN_MINUTES });
  }
}
