import { createHash } from 'node:crypto';
import {
  assertModelCatalogFilesystemLeaseOwned,
  withModelCatalogFilesystemAdditionLease,
  withModelCatalogFilesystemLease,
  withModelCatalogFilesystemWriteLease,
} from '@/backend/services/enduringAgents/runtimeLock';
import { ExecutionExtensionError } from '@/backend/execution/extensions';
import { hasOwnerBoundFallbackMember, materializeFallbackPolicy } from '@/shared/types/model/fallbackPolicy';
import { isOwnerCredentialBoundModel, type Model } from '@/shared/types/model';
import { resolveModelGuidance, type ResolvedGuidance } from '@/shared/types/model/guidance';
import { getHarnessExecution } from '@/backend/services/harness/executionScope';
import { StorageKey } from '@/shared/types/storage';
import { loadItem } from '@/utils/storage/backend';
import { withStoredModelIds } from './storedModels';

/** A detached model and the catalog admitted with it during prep. */
export interface ModelCatalogAdmission {
  readonly model: Model;
  /** A hash of the whole catalog as admitted. */
  readonly generation: string;
  /** How many models that catalog held; models added after them are checked by isIndependentAddition. */
  readonly catalogSize: number;
  /**
   * The model's guidance level, decided with the whole catalog at hand so a
   * fallback policy sees its members. Kept beside `model`, which the catalog
   * check compares as JSON. Absent counts as Full.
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

/** Only production catalog writers and Process preparation may own this lease. */
export const withModelCatalogLease = withModelCatalogFilesystemLease;
export const withModelCatalogWriteLease = withModelCatalogFilesystemWriteLease;
/** Only for adding a model that isIndependentAddition accepts under this lease. */
export const withModelCatalogAdditionLease = withModelCatalogFilesystemAdditionLease;
export const assertModelCatalogLeaseOwned = assertModelCatalogFilesystemLeaseOwned;

function normalized(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

/** What lookups check before technical names: the id, the display name and a fallback policy's alias. */
function leadingNames(model: Partial<Model> | null | undefined): string[] {
  return [model?.id, model?.displayName, ...(model?.fallbackPolicy ? [model.name] : [])]
    .map(normalized).filter(Boolean);
}

/**
 * Whether adding `model` to `catalog` leaves every model already in it as a
 * running call sees it. Nothing in the catalog lists the new id as a fallback
 * member. The new id and display name are not the id or a name of another
 * model, and the new technical name is not another model's id, display name or
 * policy alias. A copy may share an ordinary model's technical name: the
 * lookups a running call makes (its admitted model, fallback members, helper
 * models) go by id, display name or alias first and take the model saved
 * first, so they find the same model as before.
 */
export function isIndependentAddition(model: Model, catalog: readonly Model[]): boolean {
  const id = normalized(model.id);
  const names = [id, normalized(model.displayName)].filter(Boolean);
  const technical = normalized(model.name);
  return id !== '' && !catalog.some(existing => {
    const leading = leadingNames(existing);
    return names.some(name => leading.includes(name) || name === normalized(existing?.name))
      || (technical !== '' && leading.includes(technical))
      || (Array.isArray(existing?.fallbackPolicy?.modelIds)
        && existing.fallbackPolicy.modelIds.some(member => normalized(member) === id));
  });
}

/**
 * Strip live-editable reasoning effort settings from a non-owner-bound,
 * non-policy model so updating effort settings (#1796) does not invalidate
 * running chats or require every chat to be idle.
 */
function withoutLiveEffortSettings(model: Model): Model {
  if (isOwnerCredentialBoundModel(model) || model.fallbackPolicy) return model;
  const copy: Model = { ...model };
  delete copy.reasoningEffort;
  delete copy.reasoningEffortOptions;
  delete copy.reasoningEffortWire;
  return copy;
}

/**
 * Whether updating `existing` to `next` changes only reasoning effort settings
 * (`reasoningEffort`, `reasoningEffortOptions`, `reasoningEffortWire`) on a
 * non-owner-bound, non-policy model (#1796). Such an edit cannot change
 * credentials, endpoints, routing, or names, so it can save under the short
 * admission lock and take effect on the next turn without waiting for every
 * running chat to go idle.
 */
export function isReasoningEffortOnlyUpdate(existing: Model, next: Model): boolean {
  if (isOwnerCredentialBoundModel(existing) || isOwnerCredentialBoundModel(next)) return false;
  if (existing.fallbackPolicy || next.fallbackPolicy) return false;
  return JSON.stringify(withoutLiveEffortSettings(existing)) === JSON.stringify(withoutLiveEffortSettings(next));
}

function catalogGeneration(models: readonly Model[]): string {
  return createHash('sha256').update(JSON.stringify(models.map(withoutLiveEffortSettings))).digest('hex');
}

/** Under a model catalog lease only additions replace the file, each atomically. */
async function readCatalog(): Promise<Model[]> {
  const stored = await loadItem<Model[]>(StorageKey.MODELS, []);
  if (!Array.isArray(stored)) throw new ExecutionExtensionError('execution_model_catalog_invalid');
  return withStoredModelIds(stored).models;
}

/** The admitted catalog is still there, followed only by independent additions. */
function grewOnlyByAdditions(models: readonly Model[], admission: ModelCatalogAdmission): boolean {
  const size = admission.catalogSize;
  return Number.isInteger(size) && models.length >= size
    && catalogGeneration(models.slice(0, size)) === admission.generation
    && models.slice(size).every((model, index) => isIndependentAddition(model, models.slice(0, size + index)));
}

/** Must be called under withModelCatalogLease, before any prompt/resource/MCP work. */
export async function admitCatalogModel(modelId: string): Promise<ModelCatalogAdmission> {
  const models = await readCatalog();
  const stored = models.find(model => model.id === modelId);
  if (!stored || hasOwnerBoundFallbackMember(stored, models)) {
    throw new ExecutionExtensionError('execution_model_not_found');
  }
  const model = materializeFallbackPolicy(stored, models);
  const comparison = getHarnessExecution()?.comparison?.guidance;
  const guidance = comparison ? { level: comparison, reason: { kind: 'comparison' as const } } : resolveModelGuidance(stored, models);
  return freezeSnapshot({
    model: structuredClone(model), generation: catalogGeneration(models), catalogSize: models.length, guidance,
  });
}

/** Must be called under the same lease immediately before local key and send work. */
export async function assertCatalogAdmissionCurrent(admission: ModelCatalogAdmission): Promise<void> {
  const models = await readCatalog();
  const stored = models.find(model => model.id === admission.model.id);
  const current = stored && !hasOwnerBoundFallbackMember(stored, models)
    ? materializeFallbackPolicy(stored, models) : null;
  if (!grewOnlyByAdditions(models, admission) || !current
      || JSON.stringify(withoutLiveEffortSettings(current)) !== JSON.stringify(withoutLiveEffortSettings(admission.model))) {
    throw new ExecutionExtensionError('execution_model_catalog_changed');
  }
}
