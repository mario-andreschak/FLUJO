/** Why a file with keys and passwords could not be saved or opened, where a person can do something about it. */
export const TRANSFER_PROBLEMS = ['wrong-password', 'other-file', 'too-old', 'other-clock', 'name-taken', 'unreadable-key', 'other-computer'] as const;

export type TransferProblem = typeof TRANSFER_PROBLEMS[number];
