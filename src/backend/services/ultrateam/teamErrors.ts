import { RefusedError, type ProblemCode, type ProblemValues } from '@/shared/refusal';

/** A team change or read that cannot be done, in plain words, with the HTTP status the API answers with. */
export class UltrateamActionError extends RefusedError {
  constructor(message: string, status = 400, code?: ProblemCode, values?: ProblemValues, detail?: string) {
    super(message, status, code, values, detail);
  }
}

/** The board of the team did not take something. What it said stands behind "Details". */
export function boardRefused(what: string, error: unknown): UltrateamActionError {
  if (error instanceof UltrateamActionError) return error;
  const why = error instanceof Error ? error.message : String(error);
  return new UltrateamActionError(`${what}: ${why}`, 409, 'team-not-changed', undefined, why);
}
