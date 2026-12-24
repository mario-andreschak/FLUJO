import { flowService } from '@/backend/services/flow';
import type { Flow } from '@/shared/types/flow';

import { PersonaDomainConflictError, withPersonaDomainMutation } from './domainMutation';
import { authoredCoreFlowRef } from './personaComposition';
import { resolvePersonaCoreRevision } from './personaCoreResolver';

const GOAL_ABILITIES = ['work_item_goal_create', 'work_item_runtime_read'];

function withGoalAbilities(flow: Flow, processNodeId: string): Flow {
  const copy = structuredClone(flow);
  const node = copy.nodes.find(({ id }) => id === processNodeId);
  const properties = node?.type === 'process' ? node.data?.properties as Record<string, unknown> | undefined : undefined;
  if (!properties) throw new PersonaDomainConflictError('The main steps of this agent have no such AI step.');
  const abilities = properties.personaTools;
  if (!Array.isArray(abilities)) {
    throw new PersonaDomainConflictError('This AI step has no list of its own that says what it may do with tasks and memory.');
  }
  properties.personaTools = [...new Set([...abilities, ...GOAL_ABILITIES])];
  return copy;
}

/** Work that is running keeps the steps it started with; the next work uses the revision made here. */
export async function reconcilePersonaCore({ personaId, enableGoalAbilities }: {
  personaId: string;
  enableGoalAbilities?: { processNodeId: string };
}): Promise<{ personaId: string; revisionId: string; contentHash: string; dependencyCount: number; authoredFlowUpdatedAt?: number }> {
  return withPersonaDomainMutation(personaId, {}, async ({ persona }) => {
    let authoredFlowUpdatedAt: number | undefined;
    while (enableGoalAbilities && authoredFlowUpdatedAt === undefined) {
      const flowRef = authoredCoreFlowRef(persona);
      const flow = flowRef ? await flowService.getFlow(flowRef) : null;
      if (flow?.personaOwnership?.personaId !== persona.id) {
        throw new PersonaDomainConflictError('This agent uses main steps that belong to others too. Give it a copy of its own first.');
      }
      const next = withGoalAbilities(flow, enableGoalAbilities.processNodeId);
      const saved = await flowService.saveFlow(next, { expectedUpdatedAt: flow.updatedAt });
      if (saved.success) authoredFlowUpdatedAt = next.updatedAt;
      else if ((await flowService.getFlow(flow.id))?.updatedAt === flow.updatedAt) {
        throw new Error(saved.error || 'Failed to save Core abilities.');
      }
    }
    const revision = await resolvePersonaCoreRevision(persona.id);
    return {
      personaId: persona.id,
      revisionId: revision.id,
      contentHash: revision.contentHash,
      dependencyCount: revision.flowSnapshot.executionDependencies?.flows.length ?? 0,
      ...(authoredFlowUpdatedAt === undefined ? {} : { authoredFlowUpdatedAt }),
    };
  });
}
