import type { FleetErrorCode } from '@/shared/types/fleet';

/** The other computer an app is on, and why it cannot be used there. */
export interface AppAway {
  machineId: string;
  /** What the pages call the app. */
  app: string;
  /** The name of the computer; missing when it is not connected any more. */
  machine?: string;
  code: FleetErrorCode;
  /** The same as one sentence, in English. */
  said: string;
  /** When it was first noticed. */
  since: string;
  /** CLOCK_SKEW: how far the clock there is ahead of the one here. */
  clockAheadMs?: number;
}

/** An app of an agent that cannot be used right now. The agent goes on without it. */
export interface MissingApp {
  name: string;
  why: 'not_here' | 'off' | 'updating' | 'sign_in' | 'values' | 'waits_for_yes' | 'host_only' | 'approval' | 'away' | 'broken';
  /** With `values`: what the app waits for, such as the name of its key. With `waits_for_yes`: the shared value that may not go there yet. */
  values?: string[];
  /** With `away`: the computer it is on. */
  away?: AppAway;
}
