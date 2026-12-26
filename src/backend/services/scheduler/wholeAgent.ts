import omit from 'lodash/omit';
import type { PlannedExecution } from '@/shared/types/plannedExecution';
import { createLogger } from '@/utils/logger';

const log = createLogger('backend/services/scheduler/wholeAgent');

/** The agent with memory that a saved agent is an inner part of. One that cannot be read now is looked at again when FLUJO starts. */
export async function agentOfPart(flowId: unknown): Promise<string | undefined> {
  if (typeof flowId !== 'string' || !flowId) return undefined;
  try {
    const { flowService } = await import('@/backend/services/flow');
    return (await flowService.getFlow(flowId))?.personaOwnership?.personaId;
  } catch (error) {
    log.warn(`Could not read whether the agent ${flowId} is part of another one`, error);
    return undefined;
  }
}

/** An inner part of an agent with memory works without the memory, so its work belongs to the whole agent. */
export async function forTheWholeAgent<T extends Pick<PlannedExecution, 'flowId'> & Partial<PlannedExecution>>(work: T): Promise<T> {
  const personaId = work.personaId ? undefined : await agentOfPart(work.flowId);
  return personaId ? { ...omit(work, 'modelId', 'given', 'behaviorSlotKey') as T, personaId } : work;
}
