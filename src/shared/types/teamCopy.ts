/** Why a value did not go along with a copy for a team. */
export type LeftOutReason = 'secret' | 'address' | 'folder' | 'signIn' | 'variable' | 'keyElsewhere';

export interface LeftOutValue {
  /** Where the value was, in English words: "Environment variable GITHUB_TOKEN". */
  readonly field: string;
  readonly why: LeftOutReason;
  /** What to do about it, in English words. */
  readonly hint: string;
  /** What the saved key belongs to, when it was saved for another address. */
  readonly place?: string;
}
