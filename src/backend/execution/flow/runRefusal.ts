import type { ProblemCode } from '@/shared/problemCodes';

/** A run that ends for a reason of FLUJO itself: words for other programs, and a code the chat turns into a sentence of the person's language. */
export const runRefusal = (code: ProblemCode, message: string) => ({ success: false as const, error: message, errorDetails: { message, code } });
