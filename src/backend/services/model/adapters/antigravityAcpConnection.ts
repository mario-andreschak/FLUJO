import type { AntigravityProfile } from './antigravityAcpProfile';

export type AgyPurpose = 'session' | 'sign-in';

/** A running agy program FLUJO started. */
export interface AgyChild {
  /** Writes to agy's stdin, for the sign-in code. */
  write(text: string): Promise<void>;
  /** agy's output, one bounded line at a time. */
  readonly lines: AsyncIterable<{ stream: 'stdout' | 'stderr'; text: string }>;
  readonly exit: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  /** Ends stdin, then stops the whole process tree. */
  stop(): Promise<void>;
}

/** The only agy starter: host access (+ PR 1 holder rule for the account profile; suspension stop only for 'session'). */
export async function spawnAgy(profile: AntigravityProfile, extraArgs: readonly string[], purpose: AgyPurpose,
  signal?: AbortSignal): Promise<AgyChild> {
  throw new Error('agy starts with the Antigravity ACP backend.');
}

export interface AntigravityConnection {
  readonly agentVersion: string;
  readonly capabilities: { logout: boolean };
  authenticate(): Promise<void>;
  logout(): Promise<void>;
  stop(): Promise<void>;
}
