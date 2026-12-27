import { isProblemCode, type ProblemCode } from './problemCodes';

export type { ProblemCode };

/** Names, numbers and lists of names in a sentence. */
export type ProblemValues = Readonly<Record<string, string | number | readonly string[]>>;

/** Why FLUJO did not do something: words for other programs, and a code the pages turn into a sentence of the person's language. */
export type Refusal<Code extends string = string> = {
  error: string;
  code?: Code;
  values?: ProblemValues;
  /** The words of what said no, when the code only names that it did. They stand behind "Details". */
  detail?: string;
};

export const refusal = <Code extends ProblemCode>(code: Code, error: string, values?: ProblemValues): Refusal<Code> => ({ error, code, ...(values && { values }) });

/** Something FLUJO does not do, with the status its route answers and, where the person can act on it, the code of a sentence. */
export class RefusedError extends Error {
  constructor(message: string, readonly status: number, readonly code?: ProblemCode, readonly values?: ProblemValues, readonly detail?: string) {
    super(message);
    this.name = new.target.name;
  }

  /** What a service answered, for a caller that goes on by throwing. */
  static of({ error, code, values, detail }: Partial<Refusal>, words: string, status = 500): RefusedError {
    return new RefusedError(error || words, status, isProblemCode(code) ? code : undefined, values, detail);
  }
}

/** What the system calls a full disk. */
const DISK_FULL: readonly unknown[] = ['ENOSPC', 'EDQUOT'];

/** The answer for an error or for the result of a service. One without a code keeps its words, which the pages show behind "Details". `words`: when it has none. */
export function refusalOf(failure: unknown, words = 'Unknown error'): Refusal {
  if (failure === null || typeof failure !== 'object') return { error: failure === undefined ? words : String(failure) };
  const { error, message, errorCode, code = errorCode, values, detail } = failure as Partial<Record<'error' | 'message' | 'errorCode' | 'code' | 'detail', unknown>> & { values?: ProblemValues };
  return {
    error: [error, message].find((text): text is string => typeof text === 'string' && text !== '') ?? words,
    ...(typeof code === 'string' && { code: DISK_FULL.includes(code) ? 'disk-full' satisfies ProblemCode : code }),
    ...(values && { values }),
    ...(typeof detail === 'string' && { detail }),
  };
}

/** The answer when something broke off: why, when FLUJO has a sentence for it, else only `words`. */
export function brokenOff(error: unknown, words: string): Refusal {
  const refused = refusalOf(error);
  return isProblemCode(refused.code) ? refused : { error: words };
}
