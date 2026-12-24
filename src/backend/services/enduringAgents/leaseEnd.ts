import type { PersonaLease } from '@/shared/types/enduringAgent';
import { workspaceWritesHeldMs } from '@/backend/services/workspace/workspaceMutationGate';

/** When a lease runs out. While a backup holds back every write nobody can renew it, so that time is added. */
export function leaseEnd(lease: Pick<PersonaLease, 'renewedAt' | 'expiresAt'>): number {
  return lease.expiresAt + workspaceWritesHeldMs(lease.renewedAt);
}
