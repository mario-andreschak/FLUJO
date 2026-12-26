import type { AutomationMapRelation, AutomationMapResponse } from '@/shared/types/waves/automationMap';

/** One automation starts another one. Calling a helper starts nothing. */
const isStart = ({ kind }: AutomationMapRelation) => kind !== 'subflow';

const agentsIn = (relation: AutomationMapRelation): string[] =>
  relation.kind === 'subflow' ? [relation.parentFlowId, relation.childFlowId] : [relation.producerFlowId, relation.consumerFlowId];

/**
 * The agents that start by themselves, those that start them and those that follow. An agent with memory stands
 * there under its own name; the parts it is made of are none of the person's business.
 */
export function whatStarts(map: AutomationMapResponse, nameOf: (agentId: string) => string | undefined): AutomationMapResponse {
  const waitedFor = new Set(map.relations.flatMap(relation => relation.kind === 'completion' ? [relation.producerFlowId] : []));
  const parts = new Set(map.flows.filter(({ flow, executionIds }) => flow.personaOwnership && !executionIds.length && !waitedFor.has(flow.id)).map(({ flow }) => flow.id));
  const relations = map.relations.filter(relation => !agentsIn(relation).some(id => parts.has(id)));
  const shown = new Set([
    ...map.executions.map(({ flowId }) => flowId),
    ...relations.filter(isStart).flatMap(agentsIn),
  ]);
  for (const id of shown) relations.forEach(relation => { if (relation.kind === 'subflow' && relation.parentFlowId === id) shown.add(relation.childFlowId); });
  return {
    ...map,
    relations: relations.filter(relation => agentsIn(relation).every(id => shown.has(id))),
    flows: map.flows.filter(({ flow }) => shown.has(flow.id)).map(entry => entry.flow.personaOwnership
      ? { ...entry, flow: { ...entry.flow, name: nameOf(entry.flow.id) ?? entry.flow.name, description: undefined, nodes: [], edges: [] } }
      : entry),
  };
}

export const startEachOther = ({ relations }: AutomationMapResponse): boolean => relations.some(isStart);
