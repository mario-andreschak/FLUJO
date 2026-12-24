import type { FleetRemoveKind } from '@/shared/types/fleet';
import type { DeletePlan } from '@/shared/types/deletePlan';
import { flowService } from '@/backend/services/flow';
import { deleteFlowAndMoveUses, findFlowUsage } from '@/backend/services/flow/flowDeletion';
import { deleteMcpServerAndMoveUses, findMcpServerUsage } from '@/backend/services/mcp/serverDeletion';
import { modelService } from '@/backend/services/model';
import { modelUsage } from '@/utils/shared/whereUsed';

/** What used a deleted item until now, or why it is still there. */
export type ItemDeletion = { deleted: true; usedBy: string[] } | { deleted: false; reason?: string };

type Use = { key: string; place: Record<string, unknown> };

const letGo = (uses: readonly Use[] = []): DeletePlan => ({
  choices: Object.fromEntries(uses.map(use => [use.key, { remove: true as const }])),
});

const placeNames = (uses: readonly Use[] = []): string[] => [...new Set(uses.map(({ place }) =>
  String(place.personaName ?? place.automationName ?? place.flowName)))];

/** Deletes an agent, app or AI model here; whatever uses it lets go of it first. */
export async function deleteItem(kind: FleetRemoveKind, id: string): Promise<ItemDeletion> {
  if (kind === 'model') {
    const [flows, models] = await Promise.all([flowService.loadFlows(), modelService.loadModels()]);
    if (!models.some(model => model.id === id)) return { deleted: true, usedBy: [] };
    const usedBy = (modelUsage(flows, models)[id] ?? []).map(use => use.name);
    const result = await modelService.deleteModel(id);
    return result.success ? { deleted: true, usedBy } : { deleted: false, reason: result.error };
  }
  const uses: readonly Use[] | undefined = (kind === 'flow' ? await findFlowUsage(id) : await findMcpServerUsage(id))?.uses;
  const outcome = kind === 'flow'
    ? await deleteFlowAndMoveUses(id, letGo(uses), null)
    : await deleteMcpServerAndMoveUses(id, letGo(uses), null);
  switch (outcome.status) {
    case 'refused': return { deleted: false, reason: outcome.error };
    case 'in-use': return { deleted: false, reason: `${placeNames(outcome.usage.uses).join(', ')} cannot go on without it. Choose what to use instead there, then delete it.` };
    default: return { deleted: true, usedBy: placeNames(uses) };
  }
}
