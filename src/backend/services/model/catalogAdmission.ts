import { withWorkspaceRuntimeLock } from '@/backend/services/enduringAgents/runtimeLock';
import { ExecutionExtensionError } from '@/backend/execution/extensions';
import { hasOwnerBoundFallbackMember, materializeFallbackPolicy } from '@/shared/types/model/fallbackPolicy';
import { isOwnerCredentialBoundModel, type Model } from '@/shared/types/model';
import { modelNotAway } from '@/shared/types/model/standIn';
import { resolveModelGuidance, type ResolvedGuidance } from '@/shared/types/model/guidance';
import { getHarnessExecution } from '@/backend/services/harness/executionScope';
import { readTrashItems } from '@/backend/services/trash';
import { harnessModelUsable } from '@/shared/harnessModelPolicy';
import { canAnswer, standInModel } from '@/utils/shared/flowModelReplacement';
import { isAway } from './awayModels';
import { AisNotReadableError, loadStoredModels, withKeysWhereNoneIsNeeded } from './storedModels';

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
  /** Another AI can answer when this one cannot; the next admission names it. */
  readonly hasStandIn?: boolean;
  /** The AI that should answer: the chosen one, or the first of a choice. */
  readonly asked?: { readonly id: string; readonly name: string };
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

/** A model in the trash, and its place in the catalog. */
export interface DeletedModel {
  model: Model;
  position: number;
}

/** Work that may go on after its model was deleted. */
export interface ModelRun {
  /** When the work began: with a model deleted later it goes on, with one deleted before it uses another. */
  startedAt?: number;
  allowedModels?: readonly string[];
}

async function deletedModel(id: string, since = 0): Promise<Model | undefined> {
  const [latest] = await readTrashItems<DeletedModel>({ kind: 'model', itemId: id });
  const model = latest && latest.deletedAt >= since ? latest.payload.model : undefined;
  return model && !isOwnerCredentialBoundModel(model) ? model : undefined;
}

/** The model that answers for `modelId`: itself, its deleted copy for work begun before, or a stand-in, also while it cannot. */
export async function answeringModel(modelId: string, models: readonly Model[], run: ModelRun): Promise<Model | undefined> {
  const stored = models.find(model => model.id === modelId);
  const own = stored && canAnswer(stored, models) ? stored : await deletedModel(modelId, run.startedAt);
  const model = own ?? standInModel(models, run.allowedModels);
  return model && (modelNotAway(model, models, isAway, run.allowedModels) ?? model);
}

async function askedModel(id: string, models: readonly Model[]): Promise<Model | undefined> {
  const chosen = models.find(model => model.id === id) ?? await deletedModel(id);
  const [first] = (chosen?.fallbackPolicy?.modelIds ?? []).flatMap(member => models.find(model => model.id === member) ?? []);
  return first ?? chosen;
}

/**
 * Read the model before any prompt, resource or app work of the step. With `run`, work whose model was deleted goes on,
 * see `answeringModel`. When the AIs cannot be read just now, the error says what a run needs to wait and ask again.
 */
export async function admitCatalogModel(modelId: string, run?: ModelRun): Promise<ModelCatalogAdmission> {
  const { models: saved } = await loadStoredModels().catch((error: unknown) => {
    if (!(error instanceof AisNotReadableError)) throw error;
    const { message, status, code } = error;
    throw Object.assign(error, { details: { message, status, code, modelId } });
  });
  const catalog = withKeysWhereNoneIsNeeded(saved);
  const test = getHarnessExecution();
  const models = test ? catalog.filter(model => model.id === modelId || harnessModelUsable(model, catalog)) : catalog;
  const stored = run ? await answeringModel(modelId, models, run) : models.find(model => model.id === modelId);
  if (!stored || hasOwnerBoundFallbackMember(stored, models)) {
    throw new ExecutionExtensionError('execution_model_not_found');
  }
  const cannotAnswer = (model: Model) => model.id === stored.id || isAway(model);
  const hasStandIn = Boolean(run && modelNotAway(stored, models, cannotAnswer, run.allowedModels));
  const comparison = test?.comparison?.guidance;
  const memberIds = stored.fallbackPolicy?.modelIds;
  const asked = await askedModel(modelId, models);
  return freezeSnapshot(structuredClone({
    model: materializeFallbackPolicy(stored, models),
    ...(hasStandIn ? { hasStandIn } : {}),
    ...(asked ? { asked: { id: asked.id, name: asked.displayName || asked.name } } : {}),
    ...(memberIds ? { policyMembers: models.filter(model => memberIds.includes(model.id)) } : {}),
    guidance: comparison
      ? { level: comparison, reason: { kind: 'comparison' as const } }
      : resolveModelGuidance(stored, models),
  }));
}
