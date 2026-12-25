import type { PersonaLease } from '@/shared/types/enduringAgent';
import { isOwnerAlive } from '@/backend/execution/flow/runOwner';
import { workspaceWritesHeldMs } from '@/backend/services/workspace/workspaceMutationGate';
import { getPersonaRuntimeClock } from './runtimeClock';

const host = globalThis as typeof globalThis & { __flujoLeasesAtWork?: Set<string> };
const atWork = host.__flujoLeasesAtWork ??= new Set();

/** Work goes on under this lease in this process. After a sleep of the computer it is renewed late, and still its own. */
export function noteLeaseAtWork(leaseId: string): () => void {
  atWork.add(leaseId);
  return () => { atWork.delete(leaseId); };
}

/** How far a lease reaches without a renewal. While a backup holds back every write nobody can renew it, so that time is added. */
export function leaseTerm(lease: Pick<PersonaLease, 'renewedAt' | 'expiresAt'>): number {
  return lease.expiresAt + workspaceWritesHeldMs(lease.renewedAt);
}

/** When a lease may be taken from its work. */
export function leaseEnd(lease: Pick<PersonaLease, 'id' | 'renewedAt' | 'expiresAt'>): number {
  return atWork.has(lease.id) ? Infinity : leaseTerm(lease);
}

/** A lease that ran out, or whose FLUJO is gone. */
export async function hasEnded(lease: PersonaLease): Promise<boolean> {
  return leaseEnd(lease) <= getPersonaRuntimeClock().now() || (lease.holder !== undefined && !await isOwnerAlive(lease.holder));
}
