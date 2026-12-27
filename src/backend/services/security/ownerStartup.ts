import { loadAccountsState } from '@/backend/services/accounts/store';
import { readOwnerPolicy } from './ownerPolicy';

/** A worker answers only its own bearer, so one without it could do nothing. */
export function assertWorkerStartup(): void {
  if (process.env.FLUJO_WORKER_MODE === '1' && !process.env.FLUJO_SNAPSHOT_CONTROL_TOKEN?.trim()) {
    throw new Error('Worker startup requires FLUJO_SNAPSHOT_CONTROL_TOKEN. Configure the dedicated worker bearer before restarting.');
  }
}

/** Whether people sign in here, so that FLUJO may be opened from other computers. Nobody gets in while their list is not there. */
export async function isSignInSetUp(now = Date.now()): Promise<boolean> {
  if ((await loadAccountsState()).mode !== 'off') return true;
  const file = process.env.FLUJO_OWNER_AUTH_FILE?.trim();
  if (!file) return false;
  try {
    const { credentials } = await readOwnerPolicy(file);
    return credentials.some(({ revokedAt, issuedAt, expiresAt }) => revokedAt === null && issuedAt <= now && expiresAt > now);
  } catch {
    return false;
  }
}
