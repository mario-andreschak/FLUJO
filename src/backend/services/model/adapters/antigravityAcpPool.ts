import type { AgyPurpose, AntigravityConnection } from './antigravityAcpConnection';
import type { AntigravityProfile } from './antigravityAcpProfile';

/**
 * Runs `task` on a short-lived, initialized (not yet authenticated) connection for the profile and stops it
 * afterwards. It is not held by the profile gate, because sign-out uses it while the gate is closed.
 */
export async function withAntigravityConnection<T>(profile: AntigravityProfile, purpose: AgyPurpose,
  task: (connection: AntigravityConnection) => Promise<T>, signal?: AbortSignal): Promise<T> {
  throw new Error('Connections come with the Antigravity ACP backend.');
}

/**
 * Without a reason: closes the profile's gate (new sessions wait), closes parked sessions, lets running
 * turns finish for up to 2 minutes then cancels them, stops the front. The gate stays closed until a call
 * with a reason: 'signed-in' clears needs-sign-in, 'signed-out' sets it; both bump the catalog generation
 * and reopen the gate. `reopenAntigravityProfile` reopens it without a reason (cancel, failure, expiry).
 */
export async function resetAntigravityProfile(profileId: AntigravityProfile['id'],
  reason?: 'signed-in' | 'signed-out'): Promise<void> {
  throw new Error('Profile resets come with the Antigravity ACP backend.');
}

export function reopenAntigravityProfile(profileId: AntigravityProfile['id']): void {
  throw new Error('Profile resets come with the Antigravity ACP backend.');
}
