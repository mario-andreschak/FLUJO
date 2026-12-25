/** An app of an agent that cannot be used right now. The agent goes on without it. */
export interface MissingApp {
  name: string;
  why: 'not_here' | 'off' | 'updating' | 'sign_in' | 'values' | 'waits_for_yes' | 'broken';
  /** With `values`: what the app waits for, such as the name of its key. With `waits_for_yes`: the shared value that may not go there yet. */
  values?: string[];
}
