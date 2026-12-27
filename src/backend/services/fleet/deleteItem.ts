import type { FleetRemoveKind } from '@/shared/types/fleet';
import { listPersonas } from '@/backend/services/enduringAgents/store';
import { flowService } from '@/backend/services/flow';
import { deleteFlowAndMoveUses, findFlowUsage } from '@/backend/services/flow/flowDeletion';
import { deleteMcpServerAndMoveUses, findMcpServerUsage } from '@/backend/services/mcp/serverDeletion';
import { modelService } from '@/backend/services/model';
import { refusalOf, type Refusal } from '@/shared/refusal';
import { modelUsage } from '@/utils/shared/whereUsed';

/** What uses a deleted item, or why it is still there. */
export type ItemDeletion = { deleted: true; usedBy: string[] } | { deleted: false; refusal: Refusal };

function placeNames(uses: ReadonlyArray<{ place: object }> = []): string[] {
  return [...new Set(uses.map(({ place }) => {
    const { personaName, automationName, flowName } = place as Record<string, unknown>;
    return String(personaName ?? automationName ?? flowName);
  }))];
}

/**
 * Moves an agent, app or AI model to the trash here. What uses it still names it, and works again once it is back.
 * `beforeChange` is called when it is this deletion's turn among the saves; when it throws, nothing is deleted.
 */
export async function deleteItem(kind: FleetRemoveKind, id: string, beforeChange?: () => Promise<void>): Promise<ItemDeletion> {
  if (kind === 'model') {
    const { getSchedulerService } = await import('@/backend/services/scheduler');
    const [flows, models, personas, automations] = await Promise.all([
      flowService.loadFlows(), modelService.loadModels(), listPersonas(), getSchedulerService().listConfigs(),
    ]);
    if (!models.some(model => model.id === id)) return { deleted: true, usedBy: [] };
    const usedBy = [...new Set((modelUsage(flows, models, personas, automations)[id] ?? []).map(use => use.name))];
    const result = await modelService.deleteModel(id, undefined, beforeChange);
    return result.success ? { deleted: true, usedBy } : { deleted: false, refusal: refusalOf(result) };
  }
  const usage = await (kind === 'flow' ? findFlowUsage : findMcpServerUsage)(id);
  const outcome = await (kind === 'flow' ? deleteFlowAndMoveUses : deleteMcpServerAndMoveUses)(id, null, null, undefined, beforeChange);
  return outcome.status === 'refused' ? { deleted: false, refusal: refusalOf(outcome) } : { deleted: true, usedBy: placeNames(usage?.uses) };
}
