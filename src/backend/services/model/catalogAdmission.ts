import { createHash } from 'node:crypto';
import {
  assertModelCatalogFilesystemLeaseOwned,
  scopeModelCatalogFilesystemLease,
  withModelCatalogFilesystemAdditionLease,
  withModelCatalogFilesystemLease,
  withModelCatalogFilesystemWriteLease,
  type ModelCatalogLeaseOptions,
  type ModelCatalogScope,
  type ModelCatalogWaitInfo,
  type ModelCatalogWriteLeaseOptions,
  type ModelCatalogWriteTarget,
} from '@/backend/services/enduringAgents/runtimeLock';
import { ExecutionExtensionError } from '@/backend/execution/extensions';
import { hasOwnerBoundFallbackMember, materializeFallbackPolicy } from '@/shared/types/model/fallbackPolicy';
import { isOwnerCredentialBoundModel, type Model } from '@/shared/types/model';
import { resolveModelGuidance, type ResolvedGuidance } from '@/shared/types/model/guidance';
import { getHarnessExecution } from '@/backend/services/harness/executionScope';
import { StorageKey } from '@/shared/types/storage';
import { loadItem } from '@/utils/storage/backend';
import { withCurrentFleetModels, withStoredModelIds } from './storedModels';
import { readTrashItems } from '@/backend/services/trash';

export type {
  ModelCatalogLeaseOptions,
  ModelCatalogScope,
  ModelCatalogWaitInfo,
  ModelCatalogWriteLeaseOptions,
  ModelCatalogWriteTarget,
};

/** A detached model and the catalog state admitted with it during prep. */
export interface ModelCatalogAdmission {
  readonly model: Model;
  /** A hash of the whole catalog as admitted. */
  readonly generation: string;
  /** How many models that catalog held when admitted. */
  readonly catalogSize: number;
  /** Wall-clock time of admission, used only to match a later deletion snapshot. */
  readonly admittedAt?: number;
  /**
   * Hash of the admitted model record and every fallback policy member slot it
   * references. Unrelated model edits or deletions leave this unchanged.
   */
  readonly admissionFingerprint?: string;
  /**
   * Hash of any other catalog entries whose names/aliases collided with the
   * admitted model (or its fallback members) at admission time, so newly
   * introduced name shadows are rejected.
   */
  readonly conflictFingerprint?: string;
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
export const scopeModelCatalogLease = scopeModelCatalogFilesystemLease;

function normalized(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

/** What lookups check before technical names: the id, the display name and a fallback policy's alias. */
function leadingNames(model: Partial<Model> | null | undefined): string[] {
  return [model?.id, model?.displayName, ...(model?.fallbackPolicy ? [model.name] : [])]
    .map(normalized).filter(Boolean);
}

/** Exact model IDs (including fallback policy members) used by a model. */
export function modelIdsUsedBy(model: Pick<Model, 'id' | 'fallbackPolicy'>): string[] {
  const ids = [model.id, ...(model.fallbackPolicy?.modelIds ?? [])]
    .filter((id): id is string => typeof id === 'string' && id.trim().length > 0);
  return [...new Set(ids)];
}

/** Exact model IDs (including fallback policy members) covered by an admission. */
export function admissionModelIds(admission: Pick<ModelCatalogAdmission, 'model'>): string[] {
  return modelIdsUsedBy(admission.model);
}

/** Human-readable name for a model in busy/waiting diagnostics. */
export function modelDisplayLabel(model: Pick<Model, 'id' | 'displayName' | 'name'>): string {
  return model.displayName?.trim() || model.name?.trim() || model.id;
}

/** Whether `candidate`'s id, display name or technical name shadows or collides with `existing`. */
function candidateConflictsWithExisting(candidate: Model, existing: Model): boolean {
  const id = normalized(candidate.id);
  const names = [id, normalized(candidate.displayName)].filter(Boolean);
  const technical = normalized(candidate.name);
  const leading = leadingNames(existing);
  return names.some(name => leading.includes(name) || name === normalized(existing?.name))
    || (technical !== '' && leading.includes(technical))
    || (Array.isArray(existing?.fallbackPolicy?.modelIds)
      && existing.fallbackPolicy.modelIds.some(member => normalized(member) === id));
}

function expandWithReferencingPolicies(seedIds: ReadonlySet<string>, catalog: readonly Model[]): Model[] {
  const affectedKeys = new Set<string>([...seedIds].map(normalized).filter(Boolean));
  let added = true;
  while (added) {
    added = false;
    for (const item of catalog) {
      const itemKey = normalized(item.id);
      if (affectedKeys.has(itemKey)) continue;
      if (Array.isArray(item.fallbackPolicy?.modelIds)
        && item.fallbackPolicy.modelIds.some(member => affectedKeys.has(normalized(member)))) {
        affectedKeys.add(itemKey);
        added = true;
      }
    }
  }
  return catalog.filter(item => affectedKeys.has(normalized(item.id)));
}

/** Existing catalog models (and any fallback policies referencing them) affected by adding `model`. */
export function affectedModelsForAddition(model: Model, catalog: readonly Model[]): Model[] {
  if (normalized(model.id) === '') return [];
  const direct = new Set<string>();
  for (const existing of catalog) {
    if (candidateConflictsWithExisting(model, existing)) direct.add(existing.id);
  }
  return direct.size === 0 ? [] : expandWithReferencingPolicies(direct, catalog);
}

/** Existing catalog models (and referencing fallback policies) affected by updating `nextModel`. */
export function affectedModelsForUpdate(nextModel: Model, catalog: readonly Model[]): Model[] {
  const existing = catalog.find(item => item.id === nextModel.id);
  if (!existing) return [];
  const direct = new Set<string>([existing.id]);
  for (const other of catalog) {
    if (other.id === existing.id) continue;
    if (candidateConflictsWithExisting(nextModel, other)) direct.add(other.id);
  }
  return expandWithReferencingPolicies(direct, catalog);
}

/** Existing catalog models (and referencing fallback policies) affected by deleting `modelId`. */
export function affectedModelsForDelete(modelId: string, catalog: readonly Model[]): Model[] {
  const existing = catalog.find(item => item.id === modelId);
  if (!existing) return [];
  return expandWithReferencingPolicies(new Set([existing.id]), catalog);
}

/** Existing catalog models (and referencing fallback policies) affected by modifying `modelId`. */
export function affectedModelsForModelId(modelId: string, catalog: readonly Model[]): Model[] {
  return affectedModelsForDelete(modelId, catalog);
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
  return normalized(model.id) !== '' && affectedModelsForAddition(model, catalog).length === 0;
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

function computeAdmissionFingerprint(stored: Model, models: readonly Model[]): string {
  const memberIds = stored.fallbackPolicy?.modelIds ?? [];
  const memberRecords = memberIds.map(id => {
    const member = models.find(item => item.id === id);
    return { id, model: member ? withoutLiveEffortSettings(member) : null };
  });
  return createHash('sha256')
    .update(JSON.stringify({ stored: withoutLiveEffortSettings(stored), memberRecords }))
    .digest('hex');
}

function computeConflictFingerprint(stored: Model, models: readonly Model[]): string {
  const admittedModels = [
    stored,
    ...(stored.fallbackPolicy?.modelIds ?? [])
      .map(id => models.find(item => item.id === id))
      .filter((item): item is Model => Boolean(item)),
  ];
  const admittedIds = new Set(admittedModels.map(item => normalized(item.id)));
  const conflicts: string[] = [];
  for (const target of admittedModels) {
    const targetId = normalized(target.id);
    const targetLeading = leadingNames(target);
    const targetTechnical = normalized(target.name);
    for (const other of models) {
      const otherId = normalized(other.id);
      if (admittedIds.has(otherId)) continue;
      const otherNames = [otherId, normalized(other.displayName)].filter(Boolean);
      const otherTechnical = normalized(other.name);
      if (otherNames.some(name => targetLeading.includes(name) || (targetTechnical !== '' && name === targetTechnical))) {
        conflicts.push(`${targetId}:${otherId}:name`);
      } else if (otherTechnical !== '' && targetLeading.includes(otherTechnical)) {
        conflicts.push(`${targetId}:${otherId}:technical`);
      }
    }
  }
  conflicts.sort();
  return createHash('sha256').update(JSON.stringify(conflicts)).digest('hex');
}

/** Under a model catalog lease only unrelated or additive edits replace the file, each atomically. */
async function readCatalog(): Promise<Model[]> {
  const stored = await loadItem<Model[]>(StorageKey.MODELS, []);
  if (!Array.isArray(stored)) throw new ExecutionExtensionError('execution_model_catalog_invalid');
  return withCurrentFleetModels(withStoredModelIds(stored).models).models;
}

/** Legacy fallback check for admissions created without per-model fingerprints. */
function grewOnlyByAdditions(models: readonly Model[], admission: ModelCatalogAdmission): boolean {
  const size = admission.catalogSize;
  return Number.isInteger(size) && models.length >= size
    && catalogGeneration(models.slice(0, size)) === admission.generation
    && models.slice(size).every((model, index) => isIndependentAddition(model, models.slice(0, size + index)));
}

async function admissionMatchesDeletedCatalog(admission: ModelCatalogAdmission): Promise<boolean> {
  const deleted = await readTrashItems<{ catalog?: Model[] }>({ kind: 'model' });
  const admittedIds = new Set(admissionModelIds(admission));
  for (const entry of deleted) {
    if (!admittedIds.has(entry.itemId)) continue;
    if (admission.admittedAt !== undefined && entry.deletedAt < admission.admittedAt) continue;
    const models = entry.payload.catalog;
    if (!Array.isArray(models)) continue;
    const stored = models.find((model) => model.id === admission.model.id);
    if (!stored || hasOwnerBoundFallbackMember(stored, models)) continue;
    const materialized = materializeFallbackPolicy(stored, models);
    if (JSON.stringify(withoutLiveEffortSettings(materialized))
      !== JSON.stringify(withoutLiveEffortSettings(admission.model))) continue;
    if (admission.admissionFingerprint
      && computeAdmissionFingerprint(stored, models) !== admission.admissionFingerprint) continue;
    if (admission.conflictFingerprint
      && computeConflictFingerprint(stored, models) !== admission.conflictFingerprint) continue;
    return true;
  }
  return false;
}

/** Must be called under withModelCatalogLease, before any prompt/resource/MCP work. */
export async function admitCatalogModel(modelId: string): Promise<ModelCatalogAdmission> {
  const loadTarget = async () => {
    const models = await readCatalog();
    const stored = models.find(model => model.id === modelId);
    if (!stored || hasOwnerBoundFallbackMember(stored, models)) {
      throw new ExecutionExtensionError('execution_model_not_found');
    }
    return { models, stored, usedIds: modelIdsUsedBy(stored) };
  };

  let { models, stored, usedIds } = await loadTarget();
  // Narrow an unscoped reader registration to this model + its fallback policy
  // members, or widen a narrower registration to cover newly discovered members
  // and re-read under the widened registration so nothing raced in between.
  const scoped = await scopeModelCatalogFilesystemLease(usedIds);
  if (scoped.widened) {
    ({ models, stored, usedIds } = await loadTarget());
    const rechecked = await scopeModelCatalogFilesystemLease(usedIds);
    if (rechecked.widened) {
      ({ models, stored, usedIds } = await loadTarget());
    }
  }

  const model = materializeFallbackPolicy(stored, models);
  const comparison = getHarnessExecution()?.comparison?.guidance;
  const guidance = comparison ? { level: comparison, reason: { kind: 'comparison' as const } } : resolveModelGuidance(stored, models);
  return freezeSnapshot({
    model: structuredClone(model),
    generation: catalogGeneration(models),
    catalogSize: models.length,
    admittedAt: Date.now(),
    admissionFingerprint: computeAdmissionFingerprint(stored, models),
    conflictFingerprint: computeConflictFingerprint(stored, models),
    guidance,
  });
}

/** Must be called under the same lease immediately before local key and send work. */
export async function assertCatalogAdmissionCurrent(admission: ModelCatalogAdmission): Promise<void> {
  await scopeModelCatalogFilesystemLease(admissionModelIds(admission));
  const models = await readCatalog();
  const stored = models.find(model => model.id === admission.model.id);
  const current = stored && !hasOwnerBoundFallbackMember(stored, models)
    ? materializeFallbackPolicy(stored, models) : null;
  if (!stored || !current
      || JSON.stringify(withoutLiveEffortSettings(current)) !== JSON.stringify(withoutLiveEffortSettings(admission.model))) {
    if (await admissionMatchesDeletedCatalog(admission)) return;
    throw new ExecutionExtensionError('execution_model_catalog_changed');
  }
  if (admission.admissionFingerprint) {
    if (computeAdmissionFingerprint(stored, models) !== admission.admissionFingerprint) {
      if (await admissionMatchesDeletedCatalog(admission)) return;
      throw new ExecutionExtensionError('execution_model_catalog_changed');
    }
    if (admission.conflictFingerprint
      && computeConflictFingerprint(stored, models) !== admission.conflictFingerprint) {
      throw new ExecutionExtensionError('execution_model_catalog_changed');
    }
    const effortUnchanged = JSON.stringify(current) === JSON.stringify(admission.model);
    if (effortUnchanged && admission.guidance && admission.guidance.reason.kind !== 'comparison'
      && JSON.stringify(resolveModelGuidance(stored, models)) !== JSON.stringify(admission.guidance)) {
      throw new ExecutionExtensionError('execution_model_catalog_changed');
    }
    return;
  }
  if (!grewOnlyByAdditions(models, admission)) {
    throw new ExecutionExtensionError('execution_model_catalog_changed');
  }
}
