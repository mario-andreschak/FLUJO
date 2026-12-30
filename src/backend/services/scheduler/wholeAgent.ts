import omit from 'lodash/omit';
import uniqBy from 'lodash/uniqBy';
import { authoredCoreFlowRef } from '@/backend/services/enduringAgents/personaComposition';
import type { Persona } from '@/shared/types/enduringAgent';
import type { Flow } from '@/shared/types/flow';
import { flowsMeantBy } from '@/shared/types/flow/apiName';
import { isPersonaControlledPlannedExecution, type PlannedExecution } from '@/shared/types/plannedExecution';
import { createLogger } from '@/utils/logger';

const log = createLogger('backend/services/scheduler/wholeAgent');

const services = () => Promise.all([import('@/backend/services/flow'), import('@/backend/services/enduringAgents/store')]);

/** The agent with memory that an id means: its own, or that of an inner part of it. One that cannot be read now is looked at again when FLUJO starts. */
async function agentWithMemory(id: unknown): Promise<Persona | undefined> {
  if (typeof id !== 'string' || !id) return undefined;
  try {
    const [{ flowService }, { getPersona }] = await services();
    const flow = await flowService.getFlow(id);
    const whole = flow ? flow.personaOwnership?.personaId : id;
    return whole ? await getPersona(whole) ?? undefined : undefined;
  } catch (error) {
    log.warn(`Could not read whether ${id} means an agent with memory`, error);
    return undefined;
  }
}

/** An inner part of an agent with memory works without the memory, so its work belongs to the whole agent, and who waits for the part waits for the agent. */
export async function forTheWholeAgent<T extends Partial<PlannedExecution>>(work: T): Promise<T> {
  const { flowId, trigger } = work;
  const worker = work.personaId ? undefined : await agentWithMemory(flowId);
  const starter = trigger?.type === 'flow-event' ? await agentWithMemory(trigger.source?.flowId) : undefined;
  if (!worker && !starter) return work;
  return {
    ...(worker ? {
      ...omit(work, 'modelId', 'given', 'behaviorSlotKey') as T,
      personaId: worker.id,
      flowId: flowId === worker.id ? authoredCoreFlowRef(worker) ?? '' : flowId,
    } : work),
    ...(starter ? { trigger: { ...trigger, source: { personaId: starter.id } } } : {}),
  };
}

/** Whether an agent with memory does this work, or starts it. */
export async function concernsAgentWithMemory(work: Partial<PlannedExecution> | null | undefined): Promise<boolean> {
  if (isPersonaControlledPlannedExecution(work)) return true;
  const { personaId, trigger } = await forTheWholeAgent(work ?? {});
  return Boolean(personaId || (trigger?.type === 'flow-event' && trigger.source?.personaId));
}

/** An agent as a person knows it, with the saved agent that does its main work. */
export interface OwnAgent { id: string; name: string; apiName?: string; flow?: Flow; isPersona?: true; mission?: string }

/** The agents a name or an id means. A part of an agent with memory means the whole agent. */
export async function ownAgentsMeantBy(ref: string): Promise<OwnAgent[]> {
  const [{ flowService }, { listPersonas }] = await services();
  const [flows, withMemory] = await Promise.all([flowService.loadFlows(), listPersonas()]);
  const whole = new Map(withMemory.map(({ id, name, mission, composition }): [string, OwnAgent] => {
    const coreId = authoredCoreFlowRef({ composition });
    const flow = (coreId ? flows.find(candidate => candidate.id === coreId) : undefined)
      ?? flows.find(candidate => candidate.personaOwnership?.personaId === id && candidate.personaOwnership.kind === 'core');
    return [id, { id, name, mission, isPersona: true, flow }];
  }));
  const agents = flows.map((flow): OwnAgent => ({ id: flow.id, name: flow.name, apiName: flow.apiName, flow }));
  return uniqBy(flowsMeantBy(ref, [...agents, ...whole.values()])
    .map(agent => whole.get(agent.flow?.personaOwnership?.personaId ?? '') ?? agent), 'id');
}
