import type { AutomationMapRelation, AutomationMapResponse } from '@/shared/types/waves/automationMap';

/** An automation and everything that follows from it. */
export interface Followed {
  flows: ReadonlySet<string>;
  relations: ReadonlySet<string>;
}

export function followedFrom({ executions, relations }: AutomationMapResponse, id: string): Followed | undefined {
  const start = executions.find(({ executionId }) => executionId === id);
  if (!start) return undefined;
  const automations = new Set([id]);
  const flows = new Set([start.flowId]);
  const taken = new Set<string>();
  const comesNext = (relation: AutomationMapRelation) => {
    if (relation.kind === 'subflow') return flows.has(relation.parentFlowId);
    return relation.producerExecutionId ? automations.has(relation.producerExecutionId) : flows.has(relation.producerFlowId);
  };
  let known: number;
  do {
    known = taken.size;
    for (const relation of relations) {
      if (taken.has(relation.id) || !comesNext(relation)) continue;
      taken.add(relation.id);
      if (relation.kind === 'subflow') flows.add(relation.childFlowId);
      else {
        automations.add(relation.consumerExecutionId);
        flows.add(relation.consumerFlowId);
      }
    }
  } while (taken.size > known);
  return { flows, relations: taken };
}
