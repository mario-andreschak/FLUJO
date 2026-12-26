import { RefusedError, type ProblemCode, type ProblemValues } from '@/shared/refusal';

/** A team change or read that cannot be done, in plain words, with the HTTP status the API answers with. */
export class UltrateamActionError extends RefusedError {
  constructor(message: string, status = 400, code?: ProblemCode, values?: ProblemValues) {
    super(message, status, code, values);
  }
}
