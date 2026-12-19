import { isAntigravityProblem } from './antigravityAcpErrors';
import type { AntigravityProblemCode } from '@/shared/types/model/antigravityProblems';

/**
 * Google's service, agy or the model's own call can fail in the middle of a
 * run that already did work. The steps are in FLUJO's transcript, so a new agy
 * session goes on from there instead of the whole run ending.
 */

const PASSING: ReadonlySet<AntigravityProblemCode> = new Set<AntigravityProblemCode>([
  'google_unavailable', 'network', 'agy_stopped', 'protocol',
]);
/** The model's last step was at fault: a garbled call Google refused, or a tool FLUJO never offered (it did not run). */
const FAULTY_STEP: ReadonlySet<AntigravityProblemCode> = new Set<AntigravityProblemCode>(['request_rejected', 'unbound_tool']);
/** Waits before another session, by how many sessions in a row got nothing done. */
const WAIT_MS = [1_000, 5_000, 20_000, 60_000] as const;
const FAULTY_STEPS_WITHOUT_PROGRESS = 2;

/** The last message of the new session's first prompt. */
export function antigravityContinueNote(error: unknown): string {
  const unknownTool = isAntigravityProblem(error) && error.code === 'unbound_tool';
  return '[Note from FLUJO, not from the person] A technical error interrupted the work here. '
    + 'Everything above is already done. Go on with the next step and do not repeat finished steps. '
    + (unknownTool
      ? 'The last tool call named a tool that does not exist here: call only the tools listed in <flujo_tools>.'
      : 'Write a long file in several smaller calls.');
}

export interface FailedAntigravitySession {
  /** Google answered at least once, so it accepted what FLUJO sent. */
  answered: boolean;
  /** At least one tool of FLUJO ran. */
  stepDone: boolean;
}

export class AntigravityRestarts {
  private everAnswered = false;
  private withoutProgress = 0;

  /** How long to wait before a new session goes on; undefined when the run has to end with `error`. */
  next(error: unknown, { answered, stepDone }: FailedAntigravitySession): number | undefined {
    if (!isAntigravityProblem(error)) return undefined;
    const faultyStep = FAULTY_STEP.has(error.code);
    if (!faultyStep && !PASSING.has(error.code)) return undefined;
    this.everAnswered ||= answered || stepDone;
    this.withoutProgress = stepDone ? 0 : this.withoutProgress + 1;
    // Google never accepted FLUJO's own request: a new session would send the same one and fail the same way.
    if (!this.everAnswered || (faultyStep && this.withoutProgress > FAULTY_STEPS_WITHOUT_PROGRESS)) return undefined;
    return WAIT_MS[this.withoutProgress];
  }
}
