import { readTrashItems } from '@/backend/services/trash';
import type { PlannedExecution } from '@/shared/types/plannedExecution';

/** The agents with memory in "Recently deleted" that these automations start. Such an automation rests until its agent is back. */
export async function agentsInTrash(executions: readonly Pick<PlannedExecution, 'personaId' | 'personaRetired' | 'personaArchived'>[]): Promise<ReadonlySet<string>> {
  const named = [...new Set(executions.flatMap(({ personaId, personaRetired, personaArchived }) => (personaId && !personaRetired && !personaArchived ? personaId : [])))];
  if (!named.length) return new Set();
  const { getPersona } = await import('@/backend/services/enduringAgents/store');
  const isHere = await Promise.all(named.map(id => getPersona(id).then(Boolean, () => true)));
  const gone = named.filter((_, index) => !isHere[index]);
  if (!gone.length) return new Set();
  const deleted = new Set((await readTrashItems({ kind: 'persona' })).map(({ itemId }) => itemId));
  return new Set(gone.filter(id => deleted.has(id)));
}
