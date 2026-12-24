import { withWorkspaceRuntimeLock } from '@/backend/services/enduringAgents/runtimeLock';
import { ExecutionExtensionError } from '@/backend/execution/extensions';
import { hasOwnerBoundFallbackMember, materializeFallbackPolicy } from '@/shared/types/model/fallbackPolicy';
import type { Model } from '@/shared/types/model';
import { resolveModelGuidance, type ResolvedGuidance } from '@/shared/types/model/guidance';
import { getHarnessExecution } from '@/backend/services/harness/executionScope';
import { StorageKey } from '@/shared/types/storage';
import { loadItem } from '@/utils/storage/backend';
import { withCurrentFleetModels, withStoredModelIds } from './storedModels';

/**
 * The model one step of a run works with, from its preparation to its answer.
 * It is a copy: a model may be changed or deleted at any time, the step goes on
 * with what it started with, and the next step reads the saved models again.
 */
export interface ModelCatalogAdmission {
  readonly model: Model;
  /** The members of a fallback policy, as they were saved at that moment. */
  readonly policyMembers?: readonly Model[];
  /**
   * The model's guidance level, decided with the whole catalog at hand so a
   * fallback policy sees its members. Absent counts as Full.
   */
  readonly guidance?: ResolvedGuidance;
}

function freezeSnapshot<T>(value: T): T {
  const seen = new WeakSet<object>();
  const visit = (item: unknown): void => {
    if (!item || typeof item !== 'object' || seen.has(item)) return;
    seen.add(item);
    for (const child of Object.values(item)) visit(child);
    Object.freeze(item);
  };
  visit(value);
  return value;
}

/** Edits of the saved models follow each other, also from several processes. Model calls take no part in it. */
export function withModelCatalogEdit<T>(task: () => Promise<T>): Promise<T> {
  return withWorkspaceRuntimeLock('model-catalog', () => task());
}

/** Read the model before any prompt, resource or app work of the step. */
export async function admitCatalogModel(modelId: string): Promise<ModelCatalogAdmission> {
  const saved = await loadItem<Model[]>(StorageKey.MODELS, []);
  if (!Array.isArray(saved)) throw new ExecutionExtensionError('execution_model_catalog_invalid');
  const { models } = withCurrentFleetModels(withStoredModelIds(saved).models);
  const stored = models.find(model => model.id === modelId);
  if (!stored || hasOwnerBoundFallbackMember(stored, models)) {
    throw new ExecutionExtensionError('execution_model_not_found');
  }
  const comparison = getHarnessExecution()?.comparison?.guidance;
  const memberIds = stored.fallbackPolicy?.modelIds;
  return freezeSnapshot(structuredClone({
    model: materializeFallbackPolicy(stored, models),
    ...(memberIds ? { policyMembers: models.filter(model => memberIds.includes(model.id)) } : {}),
    guidance: comparison
      ? { level: comparison, reason: { kind: 'comparison' as const } }
      : resolveModelGuidance(stored, models),
  }));
}
