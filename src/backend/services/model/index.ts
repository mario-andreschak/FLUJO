import OpenAI from 'openai';
import { Model, isOwnerCredentialBoundModel, normalizeMaxTokens, validateOwnerCredentialBinding } from '@/shared/types/model';
import { saveItem } from '@/utils/storage/backend';
import { StorageKey } from '@/shared/types/storage';
import { createLogger } from '@/utils/logger';
import { fetchCodexModels } from './adapters/codexDiscovery';
import { fetchAntigravityCliModels } from './adapters/antigravityCliDiscovery';
import { 
  ModelServiceResponse, 
  ModelOperationResponse, 
  ModelListResponse,
  CompletionResponse,
  NormalizedModel
} from '@/shared/types/model/response';
import {
  ModelProvider,
  ModelAdapter,
  getProviderProfileById,
  isSelfOrchestratingAdapter,
  supportsLocalModelAuth,
  resolveModelAdapter,
  normalizeModelTemperature,
  normalizeReasoningEffortOptions,
  validateModelConfiguration,
} from '@/shared/types/model/provider';
import {
  encryptApiKey,
  decryptApiKey,
  resolveAndDecryptApiKey,
} from './encryption';
import {
  fetchModelsFromProvider,
  getProviderFromBaseUrl
} from './provider';
import { modelCache, filterModels } from './cache';
import { keyForDestination, keyNeededAt, type KeyRequest } from './storedKey';
import { testModelConnection } from './testConnection';
import { checkKeyOf } from './keyCheck';
import { noteKeyAnswer } from './refusedKeys';
import { credentialFingerprint } from '@/backend/services/statistics';
import type { KeyAnswer } from '@/shared/types/model/keyCheck';
import { keyDestinationName } from '@/shared/types/model/keyDestination';
import { ModelTestResult } from '@/shared/types/model/response';
import { getCompletionAdapter, type ModelCaller } from './adapters';
import { resolveCompletionAdapterRoute } from './adapters/completionRoute';
import { isAntigravitySignInError } from './adapters/antigravitySignIn';
import { isAntigravityProblem } from './adapters/antigravityAcpErrors';
import { callerMayUseModel, outsideAppModelRefusal } from './callers';
import type { ModelMediaPart } from '@/shared/types/model/media';
import type { CompletionInput, ModelStreamDelta } from './adapters/types';
import { historyHasCallerTools, runCallerToolCompletion } from './clientTools/directTurn';
import { hasOwnerBoundFallbackMember, materializeFallbackPolicy, validateFallbackPolicy, type FallbackPolicyRules } from '@/shared/types/model/fallbackPolicy';
import { changedModel, movedBefore, type ModelChanges } from '@/shared/types/model/changes';
import { validateStandIn } from '@/shared/types/model/standIn';
import { MASKED_API_KEY } from '@/shared/types/constants';
import { FallbackRoutingError } from './adapters/fallbackAdapter';
import { MediaModelToolsError } from './adapters/openrouterMediaAdapter';
import { ClientToolTurnReleasedError } from './clientTools/clientToolTurns';
import { withModelCatalogEdit, type DeletedModel } from './catalogAdmission';
import { modelApiName, withModelApiName } from '@/shared/types/model/apiName';
import { AisNotReadableError, loadStoredModels, withKeysWhereNoneIsNeeded, withPicturesThroughAntigravity } from './storedModels';
import { v4 as uuidv4 } from 'uuid';
import { noteItemSave, sameContent } from '@/backend/services/fleet/machineChanges';
import { withFollowedFleetModelNames } from '@/backend/services/fleet/fleetModelNames';
import { newRecordId } from '@/shared/recordId';
import type { Flow } from '@/shared/types/flow';
import type { DeletedSummary } from '@/shared/types/trash';
import { discardTrashItem, putInTrash } from '@/backend/services/trash';
import { deletedSummary, firstNames } from '@/backend/services/trash/deletedSummary';
import { stepModelIds } from '@/utils/shared/flowModelBoundary';
import { aisOfAutomation } from '@/shared/types/plannedExecution';
import { standInModel } from '@/utils/shared/flowModelReplacement';
import { getCurrentWorkspace, runWithWorkspace } from '@/utils/workspace';
import { tellChange } from '@/utils/workspaceChanges';
import { hostBehindModel, hostsBehindModels } from '@/backend/services/ollama';
import { normaliseOllamaRoot } from '@/backend/services/ollama/modelRegistry';
import { mayAskOllama } from '@/shared/types/model/connection';
import { isOnThisComputer } from '@/utils/paths';
import { isRecord } from '@/shared/utils/records';
import { HOSTED_CUSTOMER_REFUSED, assertHostedCustomerMayRun, hostedCustomerModelRefusal } from '@/backend/services/security/hostedCustomer';
import { refusal, refusalOf } from '@/shared/refusal';
import { placeOfModel } from '@/backend/services/sharedValues/places';
import { placesChosen, SharedValueWaitsError } from '@/backend/services/sharedValues/agreedPlaces';
import { isWorkerMode } from '@/backend/services/workspace/workerMode';
import { answerInTime } from './answerInTime';

/** A Fleet model without the name FLUJO gives it after its machine's. */
function withoutFollowedName(model: Model | null): Model | null {
  return model?.fleet && model.displayName === model.fleet.shownAs
    ? { ...model, displayName: undefined, fleet: { ...model.fleet, shownAs: undefined } } : model;
}

async function noteModelSave(before: Model | null, after: Model | null): Promise<void> {
  if (sameContent(withoutFollowedName(before), withoutFollowedName(after))) return;
  const { id, displayName, name } = (after ?? before)!;
  return noteItemSave('model', { itemId: id, name: displayName || name, before, after });
}

/** What a save may carry beside the model itself; none of it is stored. */
type ModelToSave = Model & {
  /** Copy the stored key of this model (a duplicate). */
  credentialSourceId?: unknown;
  /** The person chose the key's workspace variable for this address. */
  keyChosenHere?: unknown;
};

function catalogWriteFailure(error: unknown): ModelServiceResponse {
  return { success: false, ...refusalOf(error, 'Model catalog is unavailable') };
}

/**
 * Result of a direct (single-turn) chat completion through ModelService.
 * On failure the error carries only sanitized, client-safe fields — the raw
 * provider body (which can echo request headers) is never passed through.
 */
export type DirectCompletionResult =
  | {
      success: true;
      completion: OpenAI.Chat.Completions.ChatCompletion & {
        flujo_routing?: import('@/shared/types/model/fallbackPolicy').ModelRouteReceipt;
      };
      media?: ModelMediaPart[];
    }
  | {
      success: false;
      error: { message: string; type: string; code: string; param?: string | null;
        flujo_routing?: import('@/shared/types/model/fallbackPolicy').ModelRouteReceipt };
      statusCode: number;
    };

// Create a logger instance for this file
const log = createLogger('backend/services/model/index');

interface SomeChanges {
  id: string;
  changes: ModelChanges;
}

/** The whole model a save asks for. Changes come from a page that never saw the key: it stays. */
function requestedModel(requested: Model | SomeChanges, models: readonly Model[]): Model {
  if (!('changes' in requested)) return requested;
  const saved = models.find(model => model.id === requested.id);
  return changedModel({ ...saved, id: requested.id, ApiKey: saved?.ApiKey ? MASKED_API_KEY : '' } as Model, requested.changes);
}

/** How long to wait before trying again to write back healed model ids. */
const MODEL_ID_HEAL_RETRY_MS = 5_000;
const modelIdHeals = new Map<string, { running?: Promise<void>; retryAt: number }>();
const ollamaHostChecks = new Map<string, { host: string | null; retryAt?: number }>();
const ollamaRootProbes = new Map<string, Promise<Map<string, string | undefined> | null>>();
const ollamaHostSaves = new Map<string, Promise<void>>();
const ollamaCheckKey = (root: string, name: string) => `${root}\0${name}`;

async function probeOllamaRoot(root: string, names: readonly string[]): Promise<Map<string, string | undefined> | null> {
  const key = `${root}\0${[...new Set(names)].sort().join('\0')}`;
  let running = ollamaRootProbes.get(key);
  if (!running) {
    running = hostsBehindModels(root, names).finally(() => ollamaRootProbes.delete(key));
    ollamaRootProbes.set(key, running);
  }
  const found = await running;
  const retryAt = Date.now() + MODEL_ID_HEAL_RETRY_MS;
  for (const name of names) {
    ollamaHostChecks.set(
      ollamaCheckKey(root, name),
      found ? { host: found.get(name) ?? null } : { host: null, retryAt },
    );
  }
  return found;
}

function saveDiscoveredOllamaHosts(workspace: string, discovered: ReadonlyMap<string, string>): Promise<void> {
  const existing = ollamaHostSaves.get(workspace);
  const next = (existing ?? Promise.resolve()).catch(() => undefined).then(() =>
    runWithWorkspace(workspace, () => withModelCatalogEdit(async () => {
      const { models } = await loadStoredModels();
      let changed = false;
      const updated = models.map((item) => {
        const host = !item.passedOnTo && mayAskOllama(item) ? discovered.get(item.id) : undefined;
        if (!host) return item;
        changed = true;
        return { ...item, passedOnTo: host };
      });
      if (changed) {
        await saveItem(StorageKey.MODELS, updated);
        tellChange('models', workspace);
      }
    })).catch((error) => {
      log.warn('Could not write back discovered remote hosts of Ollama models', error);
    }),
  ).finally(() => {
    if (ollamaHostSaves.get(workspace) === next) ollamaHostSaves.delete(workspace);
  });
  ollamaHostSaves.set(workspace, next);
  return next;
}

async function withOllamaPassedOn(models: Model[]): Promise<Model[]> {
  const workspace = getCurrentWorkspace();
  const now = Date.now();
  const hereByRoot = new Map<string, Model[]>();
  const awayByRoot = new Map<string, Model[]>();
  let applied = models.map((model) => {
    if (model.passedOnTo || !mayAskOllama(model) || !model.baseUrl) return model;
    const root = normaliseOllamaRoot(model.baseUrl);
    const cached = ollamaHostChecks.get(ollamaCheckKey(root, model.name));
    if (cached && (cached.retryAt === undefined || now < cached.retryAt)) {
      return cached.host ? { ...model, passedOnTo: cached.host } : model;
    }
    const target = isOnThisComputer(model.baseUrl) ? hereByRoot : awayByRoot;
    const list = target.get(root) ?? [];
    list.push(model);
    target.set(root, list);
    return model;
  });

  if (hereByRoot.size > 0) {
    const discovered = new Map<string, string>();
    await Promise.all([...hereByRoot.entries()].map(async ([root, group]) => {
      const found = await probeOllamaRoot(root, group.map((item) => item.name));
      if (!found) return;
      for (const item of group) {
        const host = found.get(item.name);
        if (host) discovered.set(item.id, host);
      }
    }));
    if (discovered.size > 0) {
      applied = applied.map((item) => {
        const host = discovered.get(item.id);
        return host ? { ...item, passedOnTo: host } : item;
      });
      void saveDiscoveredOllamaHosts(workspace, discovered);
    }
  }

  if (awayByRoot.size > 0) {
    void (async () => {
      const discovered = new Map<string, string>();
      await Promise.all([...awayByRoot.entries()].map(async ([root, group]) => {
        const found = await probeOllamaRoot(root, group.map((item) => item.name));
        if (!found) return;
        for (const item of group) {
          const host = found.get(item.name);
          if (host) discovered.set(item.id, host);
        }
      }));
      if (discovered.size > 0) await saveDiscoveredOllamaHosts(workspace, discovered);
    })();
  }

  return applied;
}

/**
 * ModelService class provides a clean interface for model-related operations
 * This is the core backend service that handles all model operations
 */
class ModelService {
  /**
   * Load all models from storage. Throws `AisNotReadableError` when they cannot be read just now. A damaged file, which
   * no waiting repairs, counts as none, so the rest of FLUJO still opens.
   */
  async loadModels(options?: { withoutFollowedNames?: boolean }): Promise<Model[]> {
    log.debug('loadModels: Entering method');
    try {
      const { models, healed } = await loadStoredModels();
      if (healed > 0) void this.saveHealedModelIds();
      const withKeys = withKeysWhereNoneIsNeeded(models);
      if (options?.withoutFollowedNames) return withKeys;
      const withHosts = await withOllamaPassedOn(withKeys);
      return await withFollowedFleetModelNames(withHosts);
    } catch (error) {
      log.warn('loadModels: Failed to load models:', error);
      if (error instanceof AisNotReadableError) throw error;
      return [];
    }
  }

  /** The saved models this caller may reach (see `callerMayUseModel`). */
  async loadModelsFor(caller: ModelCaller): Promise<Model[]> {
    const models = await this.loadModels();
    return models.filter(model => callerMayUseModel(caller, model, models));
  }

  /**
   * Writes back the ids that loading gave to models saved without one (#1350).
   * A failed write waits a few seconds. Until then every reader still sees the
   * same ids.
   */
  saveHealedModelIds(): Promise<void> {
    const workspace = getCurrentWorkspace();
    const state = modelIdHeals.get(workspace);
    if (state?.running) return state.running;
    if (state && Date.now() < state.retryAt) return Promise.resolve();
    const heal = async () => {
      try {
        await withModelCatalogEdit(async () => {
          const { models, healed } = await loadStoredModels();
          if (healed > 0) await saveItem(StorageKey.MODELS, models);
        });
        modelIdHeals.delete(workspace);
      } catch (error) {
        modelIdHeals.set(workspace, { retryAt: Date.now() + MODEL_ID_HEAL_RETRY_MS });
        log.warn('Could not save the ids of models stored without one; trying again on a later load', error);
      }
    };
    const running = Promise.resolve().then(heal);
    modelIdHeals.set(workspace, { running, retryAt: 0 });
    return running;
  }

  /** One model. `null` only when it is not there (any more): models that cannot be read throw `AisNotReadableError`. */
  async getModel(modelId: string): Promise<Model | null> {
    log.debug(`getModel: Looking for model with ID: ${modelId}`);
    try {
      const models = await this.loadModels();
      const model = models.find(model => model.id === modelId) || null;
      
      if (model) {
        log.debug(`getModel: Model ${modelId} found`);
        if (hasOwnerBoundFallbackMember(model, models)) {
          log.warn(`getModel: Owner-bound fallback member refused for ${modelId}`);
          return null;
        }
        return materializeFallbackPolicy(model, models);
      }
      
      log.debug(`getModel: Model ${modelId} not found`);
      return null;
    } catch (error) {
      log.error(`getModel: Error finding model ${modelId}:`, error);
      if (error instanceof AisNotReadableError) throw error;
      return null;
    }
  }

  /** Add a new model. */
  async addModel(model: Model, rules?: FallbackPolicyRules, beforeChange?: () => Promise<void>): Promise<ModelOperationResponse> {
    try {
      return await withModelCatalogEdit(async () => {
        await beforeChange?.();
        return this.addModelWithinLease(model, rules);
      });
    } catch (error) {
      return catalogWriteFailure(error);
    }
  }

  private async addModelWithinLease(requested: Model, rules?: FallbackPolicyRules): Promise<ModelOperationResponse> {
    log.debug('addModel: Entering method');
    try {
      const newId = newRecordId(requested.id);
      if (!newId.ok) return { success: false, error: newId.error };
      const model: Model = { ...requested, id: newId.id };
      const configurationError = validateModelConfiguration(model) ?? hostedCustomerModelRefusal(model);
      if (configurationError) {
        return { success: false, error: configurationError };
      }
      const ownerBindingError = validateOwnerCredentialBinding(model);
      if (ownerBindingError) return { success: false, error: ownerBindingError };
      if (isOwnerCredentialBoundModel(model) && resolveCompletionAdapterRoute(model) !== 'openai') {
        return { success: false, error: 'Owner-bound models require the OpenAI-compatible completion route' };
      }

      // A catalog that cannot be read is never replaced by one holding only this model.
      const { models } = await loadStoredModels();

      const policyError = validateFallbackPolicy(withModelApiName(model, models), models, rules) ?? validateStandIn(model, models);
      if (policyError) return { success: false, error: policyError };
      if (models.some(item => item.id === model.id)) {
        return { success: false, error: `A model with the id "${model.id}" already exists` };
      }

      if (model.displayName?.trim()) model.displayName = model.displayName.trim();

      // Encrypt the API key before persisting. A brand-new model's first save arrives here
      // with the plaintext key the user typed (or a "${global:VAR}" binding), so this is the
      // point that prevents an unencrypted key from being written to disk. A duplicate
      // arrives with the masked placeholder and names its source: its stored key is
      // copied server-side, so the browser never holds it (#1278).
      const { credentialSourceId, keyChosenHere, keyRefused: _refused, ...incoming } = model as ModelToSave;
      const { ApiKey, keyNeeded } = await this.resolveApiKeyForSave({
        given: incoming.ApiKey ?? '',
        chosenHere: keyChosenHere === true,
        source: typeof credentialSourceId === 'string' ? models.find(item => item.id === credentialSourceId) : undefined,
        wanted: incoming,
        models,
      });
      const normalizedEffortOptions = normalizeReasoningEffortOptions(incoming.reasoningEffortOptions);
      const modelToSave: Model = {
        ...incoming,
        ...(typeof incoming.reasoningEffort === 'string' && incoming.reasoningEffort.trim()
          ? { reasoningEffort: incoming.reasoningEffort.trim() } : {}),
        ...(normalizedEffortOptions.ok && normalizedEffortOptions.value
          ? { reasoningEffortOptions: normalizedEffortOptions.value } : {}),
        ...(incoming.reasoningEffortWire ? { reasoningEffortWire: incoming.reasoningEffortWire } : {}),
        ApiKey,
      };
      if (!modelToSave.reasoningEffort) delete modelToSave.reasoningEffort;
      if (!modelToSave.reasoningEffortOptions?.length) delete modelToSave.reasoningEffortOptions;
      if (!modelToSave.reasoningEffortWire) delete modelToSave.reasoningEffortWire;
      if (!modelToSave.passedOnTo && mayAskOllama(modelToSave) && modelToSave.baseUrl) {
        const root = normaliseOllamaRoot(modelToSave.baseUrl);
        const passedOn = await hostBehindModel(root, modelToSave.name);
        ollamaHostChecks.set(ollamaCheckKey(root, modelToSave.name), { host: passedOn ?? null });
        if (passedOn) modelToSave.passedOnTo = passedOn;
      }

      const [saved] = withPicturesThroughAntigravity([withModelApiName(modelToSave, models)]).models;
      await saveItem(StorageKey.MODELS, [...models, saved]);
      await placesChosen({}, { models: [saved] });
      await noteModelSave(null, saved);
      return { success: true, model: saved, ...(keyNeeded ? { keyNeeded } : {}) };
    } catch (error) {
      log.warn('addModel: Failed to add model:', error);
      return { 
        success: false, 
        ...refusalOf(error, 'Failed to add model'),
      };
    }
  }

  /**
   * Decide what to persist for a model's API key on save.
   *
   * The frontend never holds the real key (the API adapter masks it), so it cannot send it
   * back. A stored key asked to go to another origin or provider stays home: the rest is
   * saved, the key is empty and `keyNeeded` names its place (see storedKey.ts). Otherwise this
   * resolves the incoming value against the existing stored key:
   *   - masked placeholder  -> keep the existing stored key unchanged (the key was not edited)
   *   - "${global:VAR}"      -> store the reference verbatim; it is not a secret and is
   *                             resolved+decrypted on demand at use time
   *   - already encrypted    -> store as-is (idempotent; avoids double-encryption)
   *   - empty                -> store empty (key explicitly cleared)
   *   - anything else        -> a freshly typed plaintext key; encrypt it
   *
   * This is the single authoritative place that prevents the masked placeholder from ever
   * overwriting (and destroying) a real stored key.
   */
  private async resolveApiKeyForSave(request: KeyRequest): Promise<{ ApiKey: string; keyNeeded?: string }> {
    const { key, savedFor } = keyForDestination(request);
    if (!savedFor) return { ApiKey: await this.keyToStore(key) };
    // Ollama takes any key, so nobody has to enter one.
    return request.wanted.provider === 'ollama'
      ? { ApiKey: await this.keyToStore('ollama') }
      : { ApiKey: '', keyNeeded: keyDestinationName(savedFor) };
  }

  private async keyToStore(incoming: string): Promise<string> {
    if (incoming.startsWith('${global:')) {
      return incoming;
    }
    // Re-saving an affected record explicitly upgrades the old plaintext marker.
    // If encryption fails the surrounding save aborts before changing storage.
    if (incoming.startsWith('encrypted_failed:')) {
      return await encryptApiKey(incoming.substring('encrypted_failed:'.length));
    }
    if (incoming.startsWith('encrypted:')) {
      return incoming;
    }
    if (incoming.trim() === '') {
      return '';
    }
    return await encryptApiKey(incoming);
  }

  /** Change a saved model at once. Steps that already work with it go on with their copy. */
  async updateModel(model: Model, rules?: FallbackPolicyRules, beforeChange?: () => Promise<void>): Promise<ModelOperationResponse> {
    return this.saveUpdate(model, rules, beforeChange);
  }

  /** Changes only the named fields, on the model as it is saved now, so other edits stay. */
  async changeModel(id: string, changes: ModelChanges): Promise<ModelOperationResponse> {
    return this.saveUpdate({ id, changes });
  }

  /** The other AIs of the same service with the same key or token. */
  async othersWithSameKey(id: string): Promise<{ id: string; name: string }[]> {
    const models = await this.loadModels();
    const chosen = models.find(model => model.id === id);
    if (!chosen?.ApiKey) return [];
    const readable = async ({ ApiKey }: Model) => await resolveAndDecryptApiKey(ApiKey, 'compared-here') ?? ApiKey;
    const key = await readable(chosen);
    const same = await Promise.all(models.map(async model =>
      model !== chosen && model.provider === chosen.provider && !isOwnerCredentialBoundModel(model) && Boolean(model.ApiKey) && await readable(model) === key));
    return models.flatMap((model, index) => same[index] ? [{ id: model.id, name: model.displayName || model.name }] : []);
  }

  private async saveUpdate(requested: Model | SomeChanges, rules?: FallbackPolicyRules, beforeChange?: () => Promise<void>): Promise<ModelOperationResponse> {
    try {
      return await withModelCatalogEdit(async () => {
        await beforeChange?.();
        return this.updateModelWithinLease(requested, rules);
      });
    } catch (error) {
      return catalogWriteFailure(error);
    }
  }

  /** Compose the private owner journal with a catalog edit in catalog→journal
   * order. The updater cannot escape this edit. */
  async withOwnerCatalogUpdate<T>(
    task: (update: (model: Model) => Promise<ModelOperationResponse>) => Promise<T>,
  ): Promise<T> {
    return withModelCatalogEdit(async () => {
      let active = true;
      try {
        return await task(async model => {
          if (!active) throw new Error('The model catalog update has finished.');
          return this.updateModelWithinLease(model);
        });
      } finally { active = false; }
    });
  }

  private async updateModelWithinLease(requested: Model | SomeChanges, rules?: FallbackPolicyRules): Promise<ModelOperationResponse> {
    log.debug('updateModel: Entering method', { modelId: requested.id });
    try {
      // Validate required fields
      if (!requested.id) {
        log.warn('updateModel: Missing model ID');
        return { success: false, error: 'Model ID is required' };
      }

      // Load current models
      const models = await this.loadModels({ withoutFollowedNames: true });
      const { keyChosenHere, keyRefused: _refused, ...model } = requestedModel(requested, models) as ModelToSave;
      
      // Check if model exists
      const existingModel = models.find(m => m.id === model.id);
      if (!existingModel) {
        log.warn('updateModel: Model not found', { modelId: model.id });
        return { success: false, ...refusal('ai-gone', 'Model not found') };
      }

      // Validate model data
      if (!model.provider && !model.fallbackPolicy) {
        log.warn('updateModel: Missing provider', { modelId: model.id });
        return { success: false, error: 'Provider is required' };
      }

      const candidateForValidation: Model = { ...existingModel, ...model };
      const configurationError = validateModelConfiguration(candidateForValidation)
        ?? hostedCustomerModelRefusal(candidateForValidation);
      if (configurationError) {
        return { success: false, error: configurationError };
      }

      const policyError = validateFallbackPolicy(withModelApiName(model, models), models, {
        ...rules, savedMembers: existingModel.fallbackPolicy?.modelIds,
      });
      if (policyError) return { success: false, error: policyError };
      const standInError = validateStandIn(candidateForValidation, models);
      if (standInError) return { success: false, error: standInError };
      if (model.fallbackPolicy && models.some(item => item.id !== model.id && item.fallbackPolicy?.modelIds.includes(model.id))) {
        return { success: false, ...refusal('ai-is-stand-in', 'A referenced model cannot become a fallback policy') };
      }

      if (model.displayName?.trim()) model.displayName = model.displayName.trim();

      // Prepare update data
      const normalizedEffortOptions = normalizeReasoningEffortOptions(
        'reasoningEffortOptions' in model ? model.reasoningEffortOptions : existingModel.reasoningEffortOptions,
      );
      const rawEffort = 'reasoningEffort' in model ? model.reasoningEffort : existingModel.reasoningEffort;
      const rawWire = 'reasoningEffortWire' in model ? model.reasoningEffortWire : existingModel.reasoningEffortWire;
      const updatedModel: Model = {
        ...existingModel,
        ...model,
        reasoningEffort: typeof rawEffort === 'string' && rawEffort.trim() ? rawEffort.trim() : undefined,
        reasoningEffortOptions: normalizedEffortOptions.ok ? normalizedEffortOptions.value : undefined,
        reasoningEffortWire: rawWire || undefined,
      };
      if (updatedModel.reasoningEffort === undefined) delete updatedModel.reasoningEffort;
      if (updatedModel.reasoningEffortOptions === undefined) delete updatedModel.reasoningEffortOptions;
      if (updatedModel.reasoningEffortWire === undefined) delete updatedModel.reasoningEffortWire;
      const connectionChanged = updatedModel.name !== existingModel.name
        || updatedModel.baseUrl !== existingModel.baseUrl
        || updatedModel.provider !== existingModel.provider;
      const rawPassedOnTo = 'changes' in requested ? requested.changes.passedOnTo : model.passedOnTo;
      const explicitHost = typeof rawPassedOnTo === 'string' && rawPassedOnTo.trim()
        && (!connectionChanged || 'changes' in requested || rawPassedOnTo.trim() !== existingModel.passedOnTo)
        ? rawPassedOnTo.trim()
        : undefined;
      if ((connectionChanged && !explicitHost) || rawPassedOnTo === null || updatedModel.passedOnTo === undefined) {
        delete updatedModel.passedOnTo;
      }
      if (!updatedModel.passedOnTo && mayAskOllama(updatedModel) && updatedModel.baseUrl) {
        const root = normaliseOllamaRoot(updatedModel.baseUrl);
        const passedOn = await hostBehindModel(root, updatedModel.name);
        ollamaHostChecks.set(ollamaCheckKey(root, updatedModel.name), { host: passedOn ?? null });
        if (passedOn) updatedModel.passedOnTo = passedOn;
      }

      // Resolve the API key against the existing stored value. Critically, a masked
      // placeholder coming from the frontend means "unchanged" and must preserve the
      // existing key rather than be encrypted on top of it.
      const { ApiKey, keyNeeded } = await this.resolveApiKeyForSave({
        given: model.ApiKey ?? '', chosenHere: keyChosenHere === true, source: existingModel, wanted: updatedModel, models,
      });
      updatedModel.ApiKey = ApiKey;
      const ownerBindingError = validateOwnerCredentialBinding(updatedModel);
      if (ownerBindingError) return { success: false, error: ownerBindingError };
      if (isOwnerCredentialBoundModel(updatedModel) && resolveCompletionAdapterRoute(updatedModel) !== 'openai') {
        return { success: false, error: 'Owner-bound models require the OpenAI-compatible completion route' };
      }

      // Update all the models
      const [saved] = withPicturesThroughAntigravity([withModelApiName(updatedModel, models)]).models;
      const replaced = models.map(m => m.id === model.id ? saved : m);
      const before = 'changes' in requested ? requested.changes.before : undefined;
      const updatedModels = before === undefined ? replaced : movedBefore(replaced, model.id, before);
      
      // Log the update details
      log.verbose('updateModel: Updating models', JSON.stringify(updatedModel));

      // Save the changes
      await saveItem(StorageKey.MODELS, updatedModels);
      await placesChosen({ models: [existingModel] }, { models: [saved] });
      await noteModelSave(existingModel, saved);
      
      // Log success
      log.debug('updateModel: Model updated successfully', {
        modelId: model.id,
        displayName: updatedModel.displayName
      });
      
      return { success: true, model: saved, ...(keyNeeded ? { keyNeeded } : {}) };
    } catch (error) {
      // Log detailed error
      log.error('updateModel: Failed to update model', { 
        modelId: requested.id,
        error: error instanceof Error ? error.message : error
      });

      return { 
        success: false, 
        ...refusalOf(error, 'An unexpected error occurred while updating the model'),
      };
    }
  }

  /** Moves a model to the trash at once. Work that uses it goes on; see `admitCatalogModel`. */
  async deleteModel(id: string, trashParentId?: string, beforeChange?: () => Promise<void>): Promise<ModelServiceResponse & { deleted?: DeletedSummary }> {
    try {
      return await withModelCatalogEdit(async () => {
        await beforeChange?.();
        const { models } = await loadStoredModels();
        const position = models.findIndex(model => model.id === id);
        if (position < 0) return { success: false, ...refusal('ai-gone', 'Model not found') };
        const model = models[position];
        const remaining = models.filter(other => other !== model);
        const { deleted, standIn } = await this.agentsLeftBy(id, remaining);
        const trash = await putInTrash<DeletedModel>({
          kind: 'model', itemId: id, label: model.displayName || model.name, payload: { model, position }, parentId: trashParentId,
        });
        try {
          await saveItem(StorageKey.MODELS, remaining);
        } catch (error) {
          await discardTrashItem(trash.id);
          throw error;
        }
        await placesChosen({ models: [model] }, {});
        await noteModelSave(model, null);
        return { success: true, deleted: { ...deleted, trashId: trash.id, standIn } };
      });
    } catch (error) {
      log.error('deleteModel: Failed to delete model', { modelId: id, error });
      return catalogWriteFailure(error);
    }
  }

  /** Which agents and automations go on with another model once `id` is gone, and which need one. */
  private async agentsLeftBy(id: string, remaining: Model[]): Promise<{ deleted: Omit<DeletedSummary, 'trashId'>; standIn: DeletedSummary['standIn'] }> {
    const { flowService } = await import('@/backend/services/flow');
    const uses = (flow: Flow) => flow.nodes.some(node => (
      stepModelIds(node.data?.type ?? node.type, node.data?.properties).includes(id)));
    const { getSchedulerService } = await import('@/backend/services/scheduler');
    const flows = (await flowService.loadFlows()).filter(uses);
    const asking = (await getSchedulerService().listConfigs()).filter(execution => aisOfAutomation(execution).includes(id)).map(({ name }) => name);
    const standard = standInModel(remaining);
    const agents = flows.filter(flow => standard && standInModel(remaining, flow.allowedModels) === standard).length;
    const without = flows.filter(flow => !standInModel(remaining, flow.allowedModels)).map(flow => flow.name);
    return {
      deleted: deletedSummary(uses, standard ? without : [...without, ...asking]),
      standIn: standard && agents + asking.length > 0 ? { name: standard.displayName || standard.name, agents, automations: firstNames(asking) } : undefined,
    };
  }

  /** Brings a deleted model back to its place. A new one under the same id keeps it; the old one then gets its own. */
  async restoreModel({ model, position }: DeletedModel): Promise<string> {
    const restoredId = await withModelCatalogEdit(async () => {
      const { models } = await loadStoredModels();
      const restored = models.some(other => other.id === model.id) ? { ...model, id: uuidv4() } : model;
      const named = withModelApiName(restored, models);
      await saveItem(StorageKey.MODELS, [...models.slice(0, position), named, ...models.slice(position)]);
      await placesChosen({}, { models: [named] });
      await noteModelSave(null, named);
      return restored.id;
    });
    if (!isWorkerMode()) {
      const { adoptSavedModelForDefaultAgent } = await import('@/backend/services/flow/defaultAgent');
      await adoptSavedModelForDefaultAgent().catch(error =>
        log.warn('The FLUJO agent could not adopt the restored AI; the user can choose it in the agent', error));
    }
    return restoredId;
  }

  /**
   * List all models
   */
  async listModels(): Promise<ModelListResponse> {
    log.debug('listModels: Entering method');
    try {
      const models = await this.loadModels();
      
      // Log success with count
      log.debug('listModels: Models loaded successfully', {
        count: models.length
      });

      return { success: true, models };
    } catch (error) {
      // Log detailed error
      log.error('listModels: Failed to list models', {
        error: error instanceof Error ? error.message : error
      });

      return {
        success: false,
        ...refusalOf(error, 'An unexpected error occurred while listing models'),
      };
    }
  }

  /**
   * Fetch models from a provider with caching and optional search filtering.
   * A validated profile id selects native SDK discovery without relying on a
   * user-controlled provider string or an empty URL.
   */
  async fetchProviderModels(
    baseUrl: string,
    modelId?: string,
    searchTerm?: string,
    apiKey?: string,
    profileId?: string,
    keyChosenHere?: boolean,
  ): Promise<NormalizedModel[]> {
    log.debug('fetchProviderModels: Fetching provider catalogue', {
      hasModelId: Boolean(modelId),
      hasProfile: Boolean(profileId),
      hasApiKey: Boolean(apiKey),
      hasSearch: Boolean(searchTerm),
    });

    // Local admission errors are safe to expose. Keep them separate from the
    // provider catch, which must continue to sanitize all remote error text.
    let ownerTransportRequired = false;
    try {
      const profile = profileId ? getProviderProfileById(profileId) : undefined;
      if (profileId && !profile) {
        throw new Error('Unsupported provider discovery profile');
      }
      if (profile?.supportsModelDiscovery === false) {
        return [];
      }

      const models = await this.loadModels();
      const storedModel = modelId ? models.find(model => model.id === modelId) : undefined;
      if (storedModel && hasOwnerBoundFallbackMember(storedModel, models)) {
        ownerTransportRequired = true;
        throw new Error('Owner-bound models require an authorized model-step transport.');
      }
      if (storedModel && isOwnerCredentialBoundModel(storedModel)) {
        ownerTransportRequired = true;
        throw new Error('Owner-bound models require an authorized model-step transport.');
      }

      const provider: ModelProvider =
        profile?.provider ?? storedModel?.provider ?? getProviderFromBaseUrl(baseUrl);
      const adapter: ModelAdapter =
        profile?.adapter ?? storedModel?.adapter ?? 'openai';
      if (hostedCustomerModelRefusal({ provider, adapter })) return [];
      const usesNativeGemini = provider === 'gemini' && adapter === 'gemini';
      const usesCodex = provider === 'codex' && adapter === 'codex-cli';
      const goesTo = placeOfModel({ provider, adapter, baseUrl, name: storedModel?.displayName || storedModel?.name || profile?.label });
      const keyToUse = async (given: string | undefined) => {
        const wanted = keyForDestination({ given, chosenHere: keyChosenHere, source: storedModel, wanted: { provider, adapter, baseUrl }, models });
        await placesChosen({ models: storedModel ? [storedModel] : [] }, { keys: [{ text: wanted.key, place: goesTo }] });
        return wanted;
      };

      if (provider === 'antigravity-cli' && adapter === 'antigravity-cli') {
        if (baseUrl.trim()) return [];
        const { key: selected, savedFor } = await keyToUse(apiKey);
        if (savedFor) return [];
        const key = selected.trim() ? await resolveAndDecryptApiKey(selected, goesTo) : '';
        if (selected.trim() && (!key?.trim() || key.includes('${global:'))) throw new Error('Could not resolve the selected Antigravity API key.');
        const listed = await fetchAntigravityCliModels(key || '');
        return searchTerm?.trim() ? filterModels(listed, searchTerm) : listed;
      }

      if (usesCodex) {
        // Subscription discovery cannot send a stored key to an edited endpoint.
        if (baseUrl.trim()) return [];
        const { key: selected } = await keyToUse(apiKey || undefined);
        const key = selected ? await resolveAndDecryptApiKey(selected, goesTo) : null;
        // Explicit API-billed connections use their API catalogue, never the subscription login.
        const listed = key
          ? await fetchModelsFromProvider('openai', 'https://api.openai.com/v1', key, 'openai')
          : await fetchCodexModels();
        return searchTerm?.trim() ? filterModels(listed, searchTerm) : listed;
      }

      if (!baseUrl.trim() && !usesNativeGemini) {
        log.warn('Provider catalogue discovery requires a base URL', {
          provider,
          adapter,
          profileId,
        });
        return [];
      }

      // Resolve the credential before consulting the cache because catalogue
      // visibility can vary by account. Only its cache-lifetime keyed fingerprint enters the key.
      const { key: selected, savedFor } = await keyToUse(apiKey || undefined);
      if (savedFor) log.info('The stored key belongs to another destination; listing models without it');
      if (!selected) log.debug('Provider fetch will be unauthenticated', { modelFound: Boolean(storedModel) });
      const resolvedApiKey = selected ? await resolveAndDecryptApiKey(selected, goesTo) : null;

      const credentialFingerprint = modelCache.credentialFingerprint(resolvedApiKey ?? '');
      const cacheIdentity = {
        baseUrl,
        provider,
        adapter,
        profileId: profile?.id ?? `${provider}:${adapter}`,
        credentialFingerprint,
      };

      let allModels = modelCache.get(cacheIdentity);
      if (allModels) {
        log.debug('Using cached models', { count: allModels.length, provider, adapter });
      } else {
        log.debug('Cache miss - fetching from provider', { provider, adapter });
        allModels = await fetchModelsFromProvider(provider, baseUrl, resolvedApiKey, adapter);
        log.debug('Provider catalogue fetch completed', {
          provider,
          adapter,
          count: allModels.length,
        });

        // Empty/invalid native responses intentionally remain uncached so they
        // cannot displace the UI fallback and a later request may recover.
        if (allModels.length > 0) {
          modelCache.set(cacheIdentity, allModels);
        }
      }

      if (searchTerm && searchTerm.trim()) {
        const filteredModels = filterModels(allModels, searchTerm);
        log.debug('Search filtering applied', {
          searchTerm: `"${searchTerm}"`,
          originalCount: allModels.length,
          filteredCount: filteredModels.length,
        });
        return filteredModels;
      }

      return allModels;
    } catch (error) {
      // FLUJO's own reason for not using the computer's Antigravity sign-in, or for
      // why its CLI cannot list models (such as a missing Google sign-in), says what to do.
      if (isAntigravitySignInError(error) || isAntigravityProblem(error) || error instanceof SharedValueWaitsError) throw error;
      if (ownerTransportRequired) {
        throw new Error('Owner-bound models require an authorized model-step transport.');
      }
      log.error('fetchProviderModels: Provider catalogue fetch failed');
      throw new Error('Provider catalogue request failed');
    }
  }


  /**
   * Run a direct, flow-engine-free connectivity test for a model.
   *
   * Resolution mirrors fetchProviderModels: prefer a directly-supplied key (the
   * value the user just typed, or a "${global:VAR}" binding) so a brand-new,
   * unsaved model can be tested; otherwise fall back to the stored key of an
   * existing model looked up by id. The decrypted key never leaves the backend.
   */
  async testModel(params: {
    modelId?: string;
    name?: string;
    baseUrl?: string;
    apiKey?: string;
    provider?: ModelProvider;
    adapter?: ModelAdapter;
    keyChosenHere?: boolean;
    signal?: AbortSignal;
  }): Promise<ModelTestResult> {
    const { modelId, apiKey, signal } = params;
    const models = await this.loadModels();
    if (modelId) {
      const selected = models.find(model => model.id === modelId);
      if (selected && (isOwnerCredentialBoundModel(selected) || hasOwnerBoundFallbackMember(selected, models))) {
        throw new Error('Owner-bound models require an authorized model-step transport.');
      }
    }

    let modelName = params.name;
    let baseUrl = params.baseUrl;
    let provider = params.provider;
    let adapter = params.adapter;
    let storedModel: Model | null = null;

    // Fill in any missing fields from the stored model record.
    if (modelId) {
      storedModel = await this.getModel(modelId);
      if (storedModel) {
        if (isOwnerCredentialBoundModel(storedModel)) {
          throw new Error('Owner-bound models require an authorized model-step transport.');
        }
        if (storedModel.fallbackPolicy) {
          const started = Date.now();
          const modelIdentifier = storedModel.name;
          const result = await answerInTime(signal, async inTime => {
            const answer = await this.generateChatCompletion({
              caller: 'flujo',
              modelIdentifier,
              messages: [{ role: 'user', content: 'Reply with OK.' }],
              // eslint-disable-next-line flujo/no-literal-output-cap -- the connection check asks for one word, so a short cap keeps it quick and cheap
              maxTokens: 16,
              signal: inTime,
            });
            if (!answer.success) inTime.throwIfAborted();
            return answer;
          }).catch((error: unknown) => {
            const { error: message, code, values } = refusalOf(error);
            return { success: false as const, error: { message, code, values } };
          });
          const attempt = result.success
            ? { ok: true, durationMs: Date.now() - started, content: result.completion.choices[0]?.message.content ?? undefined }
            : { ok: false, durationMs: Date.now() - started, error: {
              message: result.error.message, code: result.error.code, values: 'values' in result.error ? result.error.values : undefined,
            } };
          const skipped = { ok: false, skipped: true, durationMs: 0, content: 'Policy routes through member adapters.' };
          return { ok: result.success, model: storedModel.name, sdk: skipped, axios: skipped, adapter: attempt,
            diagnosis: result.success ? 'Fallback policy completed successfully.' : 'Fallback policy failed.' };
        }
        modelName = modelName || storedModel.name;
        baseUrl = baseUrl || storedModel.baseUrl;
        provider = provider || storedModel.provider;
        adapter = adapter || storedModel.adapter;
      }
    }

    if (!modelName) {
      throw new Error('Model name is required to run a test');
    }
    adapter = resolveModelAdapter(provider, adapter);
    assertHostedCustomerMayRun({ provider, adapter });
    const { key: configuredKey, savedFor } = keyForDestination({
      given: apiKey, chosenHere: params.keyChosenHere === true, source: storedModel ?? undefined,
      wanted: { provider, adapter, baseUrl }, models,
    });
    if (savedFor) {
      const { error: message, ...why } = keyNeededAt(keyDestinationName(savedFor));
      const notSent = { ok: false, skipped: true, durationMs: 0, error: { message, ...why } };
      return { ok: false, model: modelName, baseUrl, provider, sdk: notSent, axios: notSent, diagnosis: message };
    }
    const goesTo = placeOfModel({ provider, adapter, baseUrl, name: storedModel?.displayName || modelName });
    await placesChosen({ models: storedModel ? [storedModel] : [] }, { keys: [{ text: configuredKey, place: goesTo }] });
    let resolvedApiKey = configuredKey ? await resolveAndDecryptApiKey(configuredKey, goesTo) : null;
    if (adapter === 'antigravity-cli' && configuredKey.includes('${global:') && (!resolvedApiKey || resolvedApiKey.includes('${global:'))) {
      throw new Error('Could not resolve the selected Antigravity API key.');
    }
    if (!resolvedApiKey) {
      // Empty-key CLI models use the operator's local login. A failed key
      // binding/decryption must still fail rather than selecting another account.
      if (supportsLocalModelAuth(adapter) && !configuredKey.trim()) {
        resolvedApiKey = '';
      } else {
        throw new Error('Could not resolve an API key for this model');
      }
    }

    // Merge the resolved overrides (name/baseUrl/provider/adapter) onto the
    // stored model so route resolution (getCompletionAdapter /
    // describeCompletionAdapter) sees exactly what will run, not a stale
    // stored record when a draft edit changed provider/adapter/baseUrl.
    const mergedModel: Model | undefined = storedModel
      ? {
          ...storedModel,
          name: modelName,
          baseUrl: baseUrl ?? storedModel.baseUrl,
          provider: (provider ?? storedModel.provider) as Model['provider'],
          adapter: adapter ?? storedModel.adapter,
        }
      : undefined;

    const result = await testModelConnection({
      modelName,
      baseUrl,
      apiKey: resolvedApiKey,
      provider,
      adapter,
      // Native adapters need a Model-shaped object to run via getCompletionAdapter.
      model: mergedModel,
      signal,
    });
    const status = result.sdk.error?.status;
    if (storedModel && resolvedApiKey) await this.noteKeyAnswerOf(storedModel, resolvedApiKey, status === 401 ? 'refused' : result.sdk.ok ? 'works' : 'unknown');
    return result;
  }

  /** Remembers the answer only for the key that is saved, not for one that was just tried. */
  private async noteKeyAnswerOf({ id, ApiKey }: Model, key: string, answer: KeyAnswer): Promise<void> {
    const [tried, saved] = await Promise.all([key, await resolveAndDecryptApiKey(ApiKey, 'compared-here')].map(credentialFingerprint));
    if (tried && tried === saved) await noteKeyAnswer(id, tried, answer);
  }

  /** What the service of an AI says about its saved key. */
  async checkSavedKey(modelId: string, signal?: AbortSignal): Promise<KeyAnswer> {
    const model = (await this.loadModels()).find(({ id }) => id === modelId);
    const key = model?.ApiKey && !isOwnerCredentialBoundModel(model) ? await resolveAndDecryptApiKey(model.ApiKey, placeOfModel(model)) : null;
    if (!model || !key) return 'unknown';
    const answer = await checkKeyOf(model, key, signal);
    await this.noteKeyAnswerOf(model, key, answer);
    return answer;
  }

  /**
   * Single-turn chat completion for the OpenAI-compatible `/v1/chat/completions`
   * endpoint (`model-<identifier>` requests). One request → one provider call →
   * one OpenAI-shaped response.
   *
   * Explicitly NOT included (this is the flow layer's job, see ModelHandler):
   * MCP tool execution loop, tool-approval gates, conversation persistence,
   * event-bus emission, debugger.
   *
   * Identifier resolution: both names of a model may repeat across configured
   * models. The identifier is matched case-insensitively against displayName
   * FIRST, and only when no display name matches, against the technical name. Zero
   * matches → 404, more than one → 400 (ambiguous) rather than guessing.
   *
   * SECURITY: the decrypted API key stays inside this method (passed to the
   * backend completion adapter only). It is never logged and never appears in
   * any returned error message. Provider errors are reduced to sanitized
   * message/type/code/param fields.
   */
  async generateChatCompletion(params: {
    /** Who asks: `/v1/chat/completions` passes `outside-app`; FLUJO's own features pass `flujo`. */
    caller: ModelCaller;
    /** The identifier with the `model-` prefix already stripped. */
    modelIdentifier: string;
    messages: OpenAI.ChatCompletionMessageParam[];
    temperature?: number;
    /**
     * Client-supplied upper bound on generated tokens (the wire `max_tokens`).
     * Overrides the per-model default; `undefined`/`0`/negative means "not set".
     */
    maxTokens?: number;
    /** Client-supplied tool definitions — passed through per standard OpenAI semantics. */
    tools?: OpenAI.ChatCompletionFunctionTool[];
    onModelDelta?: (delta: ModelStreamDelta) => void;
    signal?: AbortSignal;
  }): Promise<DirectCompletionResult> {
    const { modelIdentifier, messages, tools } = params;
    log.debug('generateChatCompletion: Entering method', {
      modelIdentifier,
      messageCount: messages?.length || 0,
      hasTools: Boolean(tools && tools.length > 0),
    });

    try {
      // --- Resolve the identifier to a configured model (displayName first) ---
      const models = await this.loadModels();
      const needle = modelIdentifier.trim().toLowerCase();

      // Public identifiers are aliases, not model IDs. A display name can
      // shadow another model's technical name, so check every matching alias
      // before display-name precedence can select a locally credentialed model.
      if (needle && models.some(m => isOwnerCredentialBoundModel(m) &&
          ((m.displayName?.trim().toLowerCase() || '') === needle ||
           (m.name || '').trim().toLowerCase() === needle))) {
        return {
          success: false,
          error: {
            message: 'Owner-bound models require an authorized model-step transport.',
            type: 'permission_error',
            code: 'owner_model_step_required',
            param: 'model',
          },
          statusCode: 403,
        };
      }

      let candidates = modelIdentifier.startsWith('policy/')
        ? models.filter(m => m.fallbackPolicy && m.name.toLowerCase() === needle)
        : models.filter(m => !m.fallbackPolicy && modelApiName(m).toLowerCase() === needle);
      if (candidates.length === 0 && !modelIdentifier.startsWith('policy/')) {
        candidates = models.filter(m => (m.displayName?.trim().toLowerCase() || '') === needle);
      }
      if (candidates.length === 0 && !modelIdentifier.startsWith('policy/')) {
        candidates = models.filter(m => (m.name || '').trim().toLowerCase() === needle);
      }

      if (candidates.length === 0) {
        return {
          success: false,
          error: {
            message: `Model not found: model-${modelIdentifier}`,
            type: 'invalid_request_error',
            code: 'model_not_found',
            param: 'model',
          },
          statusCode: 404,
        };
      }
      if (candidates.length > 1) {
        return {
          success: false,
          error: {
            message:
              `The identifier "${modelIdentifier}" matches more than one configured model. ` +
              'Address the model by its own name from /v1/models instead.',
            type: 'invalid_request_error',
            code: 'model_ambiguous',
            param: 'model',
          },
          statusCode: 400,
        };
      }
      const model = materializeFallbackPolicy(candidates[0], models);
      if (isOwnerCredentialBoundModel(model) || hasOwnerBoundFallbackMember(model, models)) {
        return {
          success: false,
          error: {
            message: 'Owner-bound models require an authorized model-step transport.',
            type: 'permission_error',
            code: 'owner_model_step_required',
            param: 'model',
          },
          statusCode: 403,
        };
      }
      if (!callerMayUseModel(params.caller, candidates[0], models)) {
        const refusal = outsideAppModelRefusal(candidates[0], models);
        return {
          success: false,
          error: { message: refusal.message, type: 'permission_error', code: refusal.code, param: 'model' },
          statusCode: refusal.status,
        };
      }
      const hostedRefusal = hostedCustomerModelRefusal(model);
      if (hostedRefusal) {
        return {
          success: false,
          error: { message: hostedRefusal, type: 'permission_error', code: HOSTED_CUSTOMER_REFUSED, param: 'model' },
          statusCode: 403,
        };
      }

      // --- Resolve + decrypt the API key (never logged, never returned) ---
      // Local-auth CLI connections use their host login only when the saved
      // key is empty. Failed nonempty credentials must never select that path.
      const resolvedKey = await resolveAndDecryptApiKey(model.ApiKey, placeOfModel(model));
      const decryptedApiKey =
        resolvedKey || (model.fallbackPolicy || (supportsLocalModelAuth(resolveModelAdapter(model.provider, model.adapter)) && !model.ApiKey?.trim()) ? '' : null);
      if (decryptedApiKey === null) {
        return {
          success: false,
          error: {
            message: 'Failed to resolve the API key for this model.',
            type: 'api_error',
            code: 'api_key_error',
            param: null,
          },
          statusCode: 500,
        };
      }

      const temperature =
        typeof params.temperature === 'number' && Number.isFinite(params.temperature)
          ? params.temperature
          : normalizeModelTemperature(model.temperature, model.provider, model.adapter, model.name) ??
            (model.temperature === undefined || model.temperature === '' ? 0.0 : undefined);

      // --- Single provider call through the completion-adapter seam ---
      // Resolve the output-token cap once, here at the seam boundary, so the
      // adapters stay dumb. Precedence: explicit request max_tokens > per-model
      // Model.maxTokens > adapter default (undefined). Non-positive/non-finite
      // values are treated as "not set" (mirrors the UI parsing).
      const resolvedMaxTokens = normalizeMaxTokens(params.maxTokens) ?? normalizeMaxTokens(model.maxTokens);

      const adapter = getCompletionAdapter(model);
      log.debug('generateChatCompletion: calling completion adapter', {
        adapter: model.adapter || 'openai',
        model: model.name,
        temperature,
        maxTokens: resolvedMaxTokens,
      });

      const input: CompletionInput = {
        caller: params.caller,
        onModelDelta: params.onModelDelta,
        signal: params.signal,
        model,
        apiKey: decryptedApiKey,
        messages,
        tools: tools && tools.length > 0 ? tools : undefined,
        temperature,
        maxTokens: resolvedMaxTokens,
        directCompletion: true,
        temperatureOverride: params.temperature,
      };
      // A model that runs its own tool loop gets the caller's tools through a
      // parked turn: its calls come back to the caller, whose results continue
      // the same run (docs/features/caller-tools.md). Without caller tools it
      // answers in one model turn.
      const ownLoop = Boolean(model.fallbackPolicy) || isSelfOrchestratingAdapter(resolveModelAdapter(model.provider, model.adapter));
      const createCompletion = params.onModelDelta && adapter.createStreamCompletion
        ? adapter.createStreamCompletion.bind(adapter)
        : adapter.createCompletion.bind(adapter);
      const { completion, media, routing } = ownLoop && (input.tools || historyHasCallerTools(messages))
        ? await runCallerToolCompletion({
            workspace: getCurrentWorkspace(),
            modelKey: model.id,
            adapter,
            input,
            hooks: { onModelDelta: params.onModelDelta, signal: params.signal },
          })
        : await createCompletion({ ...input, maxTurns: 1 });

      // Some providers (e.g. OpenRouter) return HTTP 200 with an error object
      // in the body instead of throwing. Sanitize before echoing to the client.
      if (completion && typeof completion === 'object' && 'error' in completion && (completion as { error?: unknown }).error) {
        const body = (completion as { error?: unknown }).error as Record<string, unknown>;
        log.warn('generateChatCompletion: provider returned an in-band error object', {
          code: body?.code,
          type: body?.type,
        });
        return {
          success: false,
          error: ModelService.sanitizeProviderError(body),
          statusCode: 502,
        };
      }

      if (!completion?.choices?.[0]) {
        return {
          success: false,
          error: {
            message: 'Invalid response structure from provider: missing choices.',
            type: 'api_error',
            code: 'invalid_provider_response',
            param: null,
          },
          statusCode: 502,
        };
      }

      // Return the adapter's OpenAI-shaped completion unchanged, except the
      // public model id so clients see the identifier they addressed.
      return {
        success: true,
        completion: {
          ...completion,
          model: model.fallbackPolicy ? completion.model : `model-${modelIdentifier}`,
          ...(routing ? { flujo_routing: routing } : {}),
        },
        ...(media?.length ? { media } : {}),
      };
    } catch (error) {
      if (error instanceof FallbackRoutingError) {
        return { success: false, statusCode: error.status, error: {
          message: error.message, type: 'api_error', code: error.code, flujo_routing: error.routing,
        } };
      }
      if (error instanceof MediaModelToolsError) {
        return { success: false, statusCode: error.status, error: {
          message: error.message, type: 'invalid_request_error', code: error.code, param: 'tools',
        } };
      }
      if (error instanceof AisNotReadableError) {
        return { success: false, statusCode: error.status, error: {
          message: error.message, type: 'api_error', code: 'models_not_readable', param: null,
        } };
      }
      if (error instanceof ClientToolTurnReleasedError) {
        return { success: false, statusCode: 409, error: {
          message: error.message, type: 'api_error', code: error.code, param: null,
        } };
      }
      if (isAntigravitySignInError(error)) {
        return { success: false, statusCode: error.status, error: {
          message: error.message, type: 'permission_error', code: error.code, param: 'model',
        } };
      }
      if (isAntigravityProblem(error)) {
        return { success: false, statusCode: error.status, error: {
          message: error.message, type: 'api_error', code: error.code, param: 'model',
        } };
      }
      // Never include the key or the raw provider payload in what goes back out.
      log.error('generateChatCompletion: provider call failed', {
        modelIdentifier,
        error: error instanceof Error ? error.message : String(error),
      });

      if (error instanceof OpenAI.APIError) {
        const body = isRecord(error.error) ? error.error : undefined;
        const sanitized = ModelService.sanitizeProviderError(body, error.message);
        return {
          success: false,
          error: {
            message: sanitized.message,
            type: sanitized.type !== 'api_error' ? sanitized.type : (typeof error.type === 'string' ? error.type : 'api_error'),
            code: sanitized.code !== 'provider_error' ? sanitized.code : (typeof error.code === 'string' ? error.code : 'provider_error'),
            param: sanitized.param ?? (typeof error.param === 'string' ? error.param : null),
          },
          statusCode: typeof error.status === 'number' ? error.status : 500,
        };
      }

      const provider = ModelService.providerHttpError(error);
      if (provider) {
        const sanitized = ModelService.sanitizeProviderError(provider.body, provider.body ? undefined : `The provider refused the request (HTTP ${provider.status}).`);
        return {
          success: false,
          error: { message: sanitized.message, type: sanitized.type, code: sanitized.code, param: sanitized.param ?? null },
          statusCode: provider.status,
        };
      }

      return {
        success: false,
        error: {
          message: error instanceof Error ? error.message : 'Failed to generate completion',
          type: 'api_error',
          code: 'internal_error',
          param: null,
        },
        statusCode: 500,
      };
    }
  }

  /**
   * An HTTP error from a provider SDK other than OpenAI's (Anthropic, Gemini):
   * it carries the response status and headers. Its 4xx must reach the client
   * as a 4xx: as a 500 the client retries the same rejected request forever.
   */
  private static providerHttpError(
    error: unknown,
  ): { status: number; body: Record<string, unknown> | undefined } | undefined {
    if (!(error instanceof Error) || !isRecord(error) || !isRecord(error.headers)) return undefined;
    const status = error.status;
    if (typeof status !== 'number' || !Number.isInteger(status) || status < 400 || status > 599) return undefined;
    const payload = isRecord(error.error) ? error.error : undefined;
    const body = payload && isRecord(payload.error) ? payload.error : payload;
    return { status, body: body && typeof body.message === 'string' && body.message ? body : undefined };
  }

  /**
   * Reduce a provider error body to client-safe scalar fields. Mirrors the
   * message-extraction of ModelHandler.extractProviderErrorDetails (including
   * OpenRouter's nested `metadata.raw`) but deliberately DROPS the raw provider
   * payload — it can echo request internals and must not reach `/v1` clients.
   */
  private static sanitizeProviderError(
    body: Record<string, unknown> | undefined,
    baseMessage?: string
  ): { message: string; type: string; code: string; param?: string | null } {
    let message =
      baseMessage ||
      (typeof body?.message === 'string' ? (body.message as string) : '') ||
      'Provider returned an unspecified error.';

    if (
      baseMessage &&
      typeof body?.message === 'string' &&
      body.message &&
      !baseMessage.includes(body.message)
    ) {
      message = `${baseMessage} - ${body.message}`;
    }

    // OpenRouter nests the real upstream reason under metadata.raw.
    const meta = body?.metadata as Record<string, unknown> | undefined;
    if (meta) {
      let rawMsg: string | undefined;
      if (typeof meta.raw === 'string') {
        try {
          const parsed = JSON.parse(meta.raw);
          rawMsg = parsed?.error?.message || parsed?.message || meta.raw;
        } catch {
          rawMsg = meta.raw;
        }
      } else if (meta.raw && typeof meta.raw === 'object') {
        const rawObj = meta.raw as { error?: { message?: string }; message?: string };
        rawMsg = rawObj.error?.message || rawObj.message;
      }
      const upstreamParts: string[] = [];
      if (meta.provider_name) upstreamParts.push(String(meta.provider_name));
      if (rawMsg) upstreamParts.push(rawMsg);
      if (upstreamParts.length > 0) {
        message = `${message} (upstream: ${upstreamParts.join(': ')})`;
      }
    }

    return {
      message,
      type: typeof body?.type === 'string' ? (body.type as string) : 'api_error',
      code: typeof body?.code === 'string' ? (body.code as string) : 'provider_error',
      param: typeof body?.param === 'string' ? (body.param as string) : null,
    };
  }

  // Re-export encryption methods for convenience
  encryptApiKey = encryptApiKey;
  decryptApiKey = decryptApiKey;
  resolveAndDecryptApiKey = resolveAndDecryptApiKey;
}

// Export a singleton instance of the service
export const modelService = new ModelService();
