import type { ProblemCode } from './problemCodes';

export type { ProblemCode };

/** Names, numbers and lists of names in a sentence. */
export type ProblemValues = Readonly<Record<string, string | number | readonly string[]>>;

/** Why FLUJO did not do something: words for other programs, and a code the pages turn into a sentence of the person's language. */
export type Refusal<Code extends string = string> = {
  error: string;
  code?: Code;
  values?: ProblemValues;
};

export const refusal = <Code extends ProblemCode>(code: Code, error: string, values?: ProblemValues): Refusal<Code> => ({ error, code, ...(values && { values }) });

/** Something FLUJO does not do, with the status its route answers and, where the person can act on it, the code of a sentence. */
export class RefusedError extends Error {
  constructor(message: string, readonly status: number, readonly code?: ProblemCode, readonly values?: ProblemValues) {
    super(message);
    this.name = new.target.name;
  }
}

/** The answer for an error or for the result of a service. One without a code keeps its words, which the pages show behind "Details". `words`: when it has none. */
export function refusalOf(failure: unknown, words = 'Unknown error'): Refusal {
  if (failure === null || typeof failure !== 'object') return { error: failure === undefined ? words : String(failure) };
  const { error, message, code, values } = failure as { error?: unknown; message?: unknown; code?: unknown; values?: ProblemValues };
  return {
    error: [error, message].find((text): text is string => typeof text === 'string' && text !== '') ?? words,
    ...(typeof code === 'string' && { code }),
    ...(values && { values }),
  };
}
