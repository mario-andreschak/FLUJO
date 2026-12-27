import { readTrashItems } from '@/backend/services/trash';
import { awaitedAgentWithMemory, type PlannedExecution } from '@/shared/types/plannedExecution';

type Names = Pick<PlannedExecution, 'personaId' | 'personaRetired' | 'personaArchived'>;

/** Those of these agents with memory that are not here. One that cannot be read now counts as here. */
async function notHere(ids: Iterable<string | undefined>): Promise<string[]> {
  const named = [...new Set(ids)].filter(id => id !== undefined);
  if (!named.length) return [];
  const { getPersona } = await import('@/backend/services/enduringAgents/store');
  const isHere = await Promise.all(named.map(id => getPersona(id).then(Boolean, () => true)));
  return named.filter((_, index) => !isHere[index]);
}

/** The agents with memory in "Recently deleted" that these automations start. Such an automation rests until its agent is back. */
export async function agentsInTrash(executions: readonly Names[]): Promise<ReadonlySet<string>> {
  const gone = await notHere(executions.flatMap(({ personaId, personaRetired, personaArchived }) => (personaId && !personaRetired && !personaArchived ? personaId : [])));
  if (!gone.length) return new Set();
  const deleted = new Set((await readTrashItems({ kind: 'persona' })).map(({ itemId }) => itemId));
  return new Set(gone.filter(id => deleted.has(id)));
}

/** The same with the agents these automations wait for, which are missed also when no trash has them any more. */
export async function deletedAgentsWithMemory(executions: readonly (Names & Pick<PlannedExecution, 'trigger'>)[]): Promise<ReadonlySet<string>> {
  const [workers, awaited] = await Promise.all([agentsInTrash(executions), notHere(executions.map(awaitedAgentWithMemory))]);
  return new Set([...workers, ...awaited]);
}
