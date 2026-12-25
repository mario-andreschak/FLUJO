/** An app of an agent that cannot be used right now. The agent goes on without it. */
export interface MissingApp {
  name: string;
  why: 'deleted' | 'off' | 'updating' | 'sign_in' | 'values' | 'broken';
  /** With `values`: what the app waits for, such as the name of its key. */
  values?: string[];
}
