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
import { MASKED_API_KEY } from '@/shared/types/constants';
import {
  encryptApiKey,
  decryptApiKey,
  resolveAndDecryptApiKey,
  isEncryptionConfigured,
  isUserEncryptionEnabled,
  setEncryptionKey,
  initializeDefaultEncryption
} from './encryption';
import {
  fetchModelsFromProvider,
  getProviderFromBaseUrl
} from './provider';
import { modelCache, filterModels } from './cache';
import { sameCatalogueEndpoint } from './catalogueDestination';
import { testModelConnection } from './testConnection';
import { ModelTestResult } from '@/shared/types/model/response';
import { getCompletionAdapter, type ModelCaller } from './adapters';
import { resolveCompletionAdapterRoute } from './adapters/completionRoute';
import { isAntigravitySignInError } from './adapters/antigravitySignIn';
import { isAntigravityProblem } from './adapters/antigravityAcpErrors';
import { callerMayUseModel, outsideAppModelRefusal } from './callers';
import type { ModelMediaPart } from '@/shared/types/model/media';
import type { CompletionInput, ModelStreamDelta } from './adapters/types';
import { historyHasCallerTools, runCallerToolCompletion } from './clientTools/directTurn';
import { hasOwnerBoundFallbackMember, materializeFallbackPolicy, validateFallbackPolicy } from '@/shared/types/model/fallbackPolicy';
import { FallbackRoutingError } from './adapters/fallbackAdapter';
import { MediaModelToolsError } from './adapters/openrouterMediaAdapter';
import { ClientToolTurnReleasedError } from './clientTools/clientToolTurns';
import {
  affectedModelsForAddition,
  affectedModelsForModelId,
  affectedModelsForUpdate,
  isReasoningEffortOnlyUpdate,
  modelDisplayLabel,
  withModelCatalogAdditionLease,
  withModelCatalogWriteLease,
} from './catalogAdmission';
import { ModelCatalogBusyError } from '@/backend/services/enduringAgents/runtimeLock';
import { loadStoredModels } from './storedModels';
import { newRecordId } from '@/shared/recordId';
import { getCurrentWorkspace } from '@/utils/workspace';
import { isRecord } from '@/shared/utils/records';
import { HOSTED_CUSTOMER_REFUSED, assertHostedCustomerMayRun, hostedCustomerModelRefusal } from '@/backend/services/security/hostedCustomer';
import { discardTrashItem, putInTrash } from '@/backend/services/trash';
import { remapFlowModelBindings } from '@/utils/shared/flowModelReplacement';

function catalogWriteFailure(error: unknown): ModelServiceResponse {
  return {
    success: false,
    error: error instanceof Error ? error.message : 'Model catalog is unavailable',
    ...(error instanceof ModelCatalogBusyError ? { code: error.code } : {}),
  };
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

const catalogMutations = new Map<string, Promise<unknown>>();

function serializeCatalogMutation<T>(task: () => Promise<T>): Promise<T> {
  const workspace = getCurrentWorkspace();
  const previous = catalogMutations.get(workspace) ?? Promise.resolve();
  const current = previous.catch(() => undefined).then(task);
  catalogMutations.set(workspace, current);
  void current.catch(() => undefined).finally(() => {
    if (catalogMutations.get(workspace) === current) catalogMutations.delete(workspace);
  });
  return current;
}

/** How long to wait before trying again to write back healed model ids. */
const MODEL_ID_HEAL_RETRY_MS = 5_000;
const modelIdHeals = new Map<string, { running?: Promise<void>; retryAt: number }>();

/**
 * ModelService class provides a clean interface for model-related operations
 * This is the core backend service that handles all model operations
 */
class ModelService {
  /**
   * Load all models from storage
   */
  async loadModels(): Promise<Model[]> {
    log.debug('loadModels: Entering method');
    try {
      const { models, healed } = await loadStoredModels();
      if (healed > 0) void this.saveHealedModelIds();
      return models;
    } catch (error) {
      log.warn('loadModels: Failed to load models:', error);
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
   * While a model call or catalog edit holds the catalog, the next load tries
   * again (an edit saves the ids itself); a failed write waits a few seconds.
   * Until then every reader still sees the same ids.
   */
  saveHealedModelIds(): Promise<void> {
    const workspace = getCurrentWorkspace();
    const state = modelIdHeals.get(workspace);
    if (state?.running) return state.running;
    if (state && Date.now() < state.retryAt) return Promise.resolve();
    const heal = async () => {
      try {
        await withModelCatalogWriteLease(async () => {
          const { models, healed } = await loadStoredModels();
          if (healed > 0) await saveItem(StorageKey.MODELS, models);
        });
        modelIdHeals.delete(workspace);
      } catch (error) {
        if (error instanceof ModelCatalogBusyError) {
          modelIdHeals.delete(workspace);
          log.debug('Model ids are saved once the model catalog is free');
          return;
        }
        modelIdHeals.set(workspace, { retryAt: Date.now() + MODEL_ID_HEAL_RETRY_MS });
        log.warn('Could not save the ids of models stored without one; trying again on a later load', error);
      }
    };
    const running = Promise.resolve().then(heal);
    modelIdHeals.set(workspace, { running, retryAt: 0 });
    return running;
  }

  /**
   * Get a specific model by ID
   */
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
      return null;
    }
  }

  /**
   * Add a new model. A model whose id and names do not affect any running call
   * is saved without waiting; any conflict only waits for running calls using
   * the affected model(s).
   */
  async addModel(model: Model): Promise<ModelOperationResponse> {
    try {
      const newId = newRecordId(model.id);
      if (!newId.ok) return { success: false, error: newId.error };
      const requested: Model = { ...model, id: newId.id };
      return await withModelCatalogWriteLease(
        () => this.addModelWithinLease(requested),
        {
          resolveTarget: async () => {
            let models: Model[];
            try {
              ({ models } = await loadStoredModels());
            } catch {
              // Let addModelWithinLease report the exact catalog load failure without waiting.
              return { scope: [] };
            }
            const affected = affectedModelsForAddition(requested, models);
            return {
              scope: affected.map(item => item.id),
              modelLabels: affected.map(modelDisplayLabel),
            };
          },
        },
      );
    } catch (error) {
      return catalogWriteFailure(error);
    }
  }

  private async addModelWithinLease(
    requested: Model,
    maySave: (model: Model, models: Model[]) => boolean = () => true,
  ): Promise<ModelOperationResponse> {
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

      const policyError = validateFallbackPolicy(model, models);
      if (policyError) return { success: false, error: policyError };
      if (models.some(item => item.id === model.id)) {
        return { success: false, error: `A model with the id "${model.id}" already exists` };
      }

      // Duplicate detection is by DISPLAY name only (case-insensitive). The technical
      // `name` is the provider's model id and is intentionally allowed to repeat — e.g.
      // two entries both pointing at "openrouter/auto" but distinguished by display name
      // (and possibly different keys, temperature, or prompt template). The display name
      // is what the UI shows and what a flow's process node surfaces, so that is the field
      // that must be unique. Mirrors updateModel's check.
      if (model.displayName && model.displayName.trim()) {
        const normalizedDisplayName = model.displayName.trim();
        const duplicate = models.find(
          m => m.displayName?.toLowerCase() === normalizedDisplayName.toLowerCase()
        );
        if (duplicate) {
          return { success: false, error: `A model with the display name "${normalizedDisplayName}" already exists` };
        }
        model.displayName = normalizedDisplayName;
      }

      if (!maySave(model, models)) return { success: false, error: 'The model catalog is busy' };

      // Encrypt the API key before persisting. A brand-new model's first save arrives here
      // with the plaintext key the user typed (or a "${global:VAR}" binding), so this is the
      // point that prevents an unencrypted key from being written to disk. A duplicate
      // arrives with the masked placeholder and names its source: its stored key is
      // copied server-side, so the browser never holds it (#1278).
      const { credentialSourceId, ...incoming } = model as Model & { credentialSourceId?: unknown };
      const credentialSource = typeof credentialSourceId === 'string' ? models.find(item => item.id === credentialSourceId) : undefined;
      const normalizedEffortOptions = normalizeReasoningEffortOptions(incoming.reasoningEffortOptions);
      const modelToSave: Model = {
        ...incoming,
        ...(typeof incoming.reasoningEffort === 'string' && incoming.reasoningEffort.trim()
          ? { reasoningEffort: incoming.reasoningEffort.trim() } : {}),
        ...(normalizedEffortOptions.ok && normalizedEffortOptions.value
          ? { reasoningEffortOptions: normalizedEffortOptions.value } : {}),
        ...(incoming.reasoningEffortWire ? { reasoningEffortWire: incoming.reasoningEffortWire } : {}),
        ApiKey: await this.resolveApiKeyForSave(incoming.ApiKey, credentialSource?.ApiKey)
      };
      if (!modelToSave.reasoningEffort) delete modelToSave.reasoningEffort;
      if (!modelToSave.reasoningEffortOptions?.length) delete modelToSave.reasoningEffortOptions;
      if (!modelToSave.reasoningEffortWire) delete modelToSave.reasoningEffortWire;

      await saveItem(StorageKey.MODELS, [...models, modelToSave]);

      return { success: true, model: modelToSave };
    } catch (error) {
      log.warn('addModel: Failed to add model:', error);
      return { 
        success: false, 
        error: error instanceof Error ? error.message : 'Failed to add model' 
      };
    }
  }

  /**
   * Decide what to persist for a model's API key on save.
   *
   * The frontend never holds the real key (the API adapter masks it), so it cannot send it
   * back. This resolves the incoming value against the existing stored key:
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
  private async resolveApiKeyForSave(incomingApiKey: string | undefined, existingApiKey: string | undefined): Promise<string> {
    let incoming = incomingApiKey ?? '';

    if (incoming === MASKED_API_KEY) {
      incoming = existingApiKey ?? '';
    }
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

  /**
   * Update an existing model. An edit that changes only reasoning effort
   * settings on a non-owner-bound model (#1796) saves at once and takes effect
   * on the next turn. Any other edit waits only for active calls using this
   * model, any fallback policy referencing it, or a model whose name it would
   * shadow.
   */
  async updateModel(model: Model): Promise<ModelOperationResponse> {
    try {
      let mustWait = false;
      const updated = await withModelCatalogAdditionLease(() => this.updateModelWithinLease(model, (existing, next) => {
        mustWait = !isReasoningEffortOnlyUpdate(existing, next);
        return !mustWait;
      }));
      if (!mustWait) return updated;
      return await withModelCatalogWriteLease(
        () => this.updateModelWithinLease(model),
        {
          resolveTarget: async () => {
            if (!model.id) return { scope: [] };
            let models: Model[];
            try {
              ({ models } = await loadStoredModels());
            } catch {
              return { scope: '*' };
            }
            const affected = affectedModelsForUpdate(model, models);
            return {
              scope: affected.map(item => item.id),
              modelLabels: affected.map(modelDisplayLabel),
            };
          },
        },
      );
    } catch (error) {
      return catalogWriteFailure(error);
    }
  }

  /** Compose the private owner journal with a catalog edit in catalog→journal
   * order. The updater cannot escape this exclusive lease or upgrade a reader. */
  async withOwnerCatalogUpdate<T>(
    task: (update: (model: Model) => Promise<ModelOperationResponse>) => Promise<T>,
    modelId?: string,
  ): Promise<T> {
    return withModelCatalogWriteLease(async () => {
      let active = true;
      try {
        return await task(async model => {
          if (!active) throw new Error('The model catalog update has finished.');
          return this.updateModelWithinLease(model);
        });
      } finally { active = false; }
    }, modelId ? {
      resolveTarget: async () => {
        let models: Model[];
        try {
          ({ models } = await loadStoredModels());
        } catch {
          return { scope: '*' };
        }
        const affected = affectedModelsForModelId(modelId, models);
        return affected.length > 0
          ? { scope: affected.map(item => item.id), modelLabels: affected.map(modelDisplayLabel) }
          : { scope: [modelId] };
      },
    } : undefined);
  }

  private async updateModelWithinLease(
    model: Model,
    maySave: (existing: Model, next: Model) => boolean = () => true,
  ): Promise<ModelOperationResponse> {
    log.debug('updateModel: Entering method');
    try {
      log.debug('updateModel: validating model metadata', {
        modelId: model.id,
        provider: model.provider,
        adapter: model.adapter,
        credentialConfigured: Boolean(model.ApiKey?.trim()),
      });
      // Validate required fields
      if (!model.id) {
        log.warn('updateModel: Missing model ID');
        return { success: false, error: 'Model ID is required' };
      }

      // Load current models
      const models = await this.loadModels();
      
      // Check if model exists
      const existingModel = models.find(m => m.id === model.id);
      if (!existingModel) {
        log.warn('updateModel: Model not found', { modelId: model.id });
        return { success: false, error: 'Model not found' };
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

      const policyError = validateFallbackPolicy(model, models);
      if (policyError) return { success: false, error: policyError };
      if (model.fallbackPolicy && models.some(item => item.id !== model.id && item.fallbackPolicy?.modelIds.includes(model.id))) {
        return { success: false, error: 'A referenced model cannot become a fallback policy' };
      }

      // Check for duplicate display name (excluding the current model)
      if (model.displayName && model.displayName.trim()) {
        const normalizedDisplayName = model.displayName.trim();
        const duplicate = models.find(m => 
          m.displayName?.toLowerCase() === normalizedDisplayName.toLowerCase() && 
          m.id !== model.id
        );
        
        if (duplicate) {
          const errorMessage = `A model with the display name "${normalizedDisplayName}" already exists (ID: ${duplicate.id})`;
          log.warn('updateModel: Duplicate display name', { 
            modelId: model.id,
            displayName: normalizedDisplayName,
            duplicateId: duplicate.id,
            duplicateDisplayName: duplicate.displayName
          });
          return { 
            success: false, 
            error: errorMessage
          };
        }

        // Update display name with normalized version
        model.displayName = normalizedDisplayName;
      }
      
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

      // Resolve the API key against the existing stored value. Critically, a masked
      // placeholder coming from the frontend means "unchanged" and must preserve the
      // existing key rather than be encrypted on top of it.
      updatedModel.ApiKey = await this.resolveApiKeyForSave(model.ApiKey, existingModel.ApiKey);
      const ownerBindingError = validateOwnerCredentialBinding(updatedModel);
      if (ownerBindingError) return { success: false, error: ownerBindingError };
      if (isOwnerCredentialBoundModel(updatedModel) && resolveCompletionAdapterRoute(updatedModel) !== 'openai') {
        return { success: false, error: 'Owner-bound models require the OpenAI-compatible completion route' };
      }
      if (!maySave(existingModel, updatedModel)) return { success: false };

      // Update all the models
      const updatedModels = models.map(m => 
        m.id === model.id ? updatedModel : m
      );
      
      // Log the update details
      log.verbose('updateModel: Updating models', JSON.stringify(updatedModel));

      // Save the changes
      await saveItem(StorageKey.MODELS, updatedModels);
      
      // Log success
      log.debug('updateModel: Model updated successfully', {
        modelId: model.id,
        displayName: updatedModel.displayName
      });
      
      return { success: true, model: updatedModel };
    } catch (error) {
      // Log detailed error
      log.error('updateModel: Failed to update model', { 
        modelId: model.id,
        displayName: model.displayName,
        error: error instanceof Error ? error.message : error
      });

      return { 
        success: false, 
        error: error instanceof Error ? 
          error.message : 
          'An unexpected error occurred while updating the model' 
      };
    }
  }

  /** Delete immediately. Calls that already admitted this model keep their frozen copy. */
  async deleteModel(id: string, options: { trashParentId?: string } = {}): Promise<ModelServiceResponse> {
    return serializeCatalogMutation(async () => {
      log.debug('deleteModel: Entering method');
      if (!id) return { success: false, error: 'Model ID is required' };

      try {
        const { models } = await loadStoredModels();
        const existingModel = models.find((model) => model.id === id);
        if (!existingModel) return { success: false, error: 'Model not found' };

        const remaining = models.filter((model) => model.id !== id);
        const standard = remaining.find((model) => !model.fallbackPolicy) ?? remaining[0];
        const policies = remaining.filter((model) => model.fallbackPolicy?.modelIds.includes(id));
        const [{ flowService }, { rewriteSavedFlow }] = await Promise.all([
          import('@/backend/services/flow'),
          import('@/backend/services/flow/flowRewrite'),
        ]);
        const flows = await flowService.loadFlows();
        const affectedFlows = flows.filter((flow) => (
          flow.allowedModels?.includes(id)
          || flow.nodes.some((node) => node.data?.properties?.boundModel === id)
        ));
        const trash = await putInTrash({
          kind: 'model',
          itemId: id,
          label: existingModel.displayName || existingModel.name || id,
          ...(options.trashParentId ? { parentId: options.trashParentId } : {}),
          payload: {
            item: structuredClone(existingModel),
            catalog: structuredClone(models),
            references: {
              fallbackPolicies: structuredClone(policies),
              flows: structuredClone(affectedFlows),
            },
          },
          counts: {
            flows: affectedFlows.length,
            fallbackPolicies: policies.length,
            needsReplacement: standard ? 0 : affectedFlows.length + policies.length,
          },
        });

        const updatedModels = remaining.map((model) => {
          if (!model.fallbackPolicy?.modelIds.includes(id) || !standard) return model;
          const modelIds = model.fallbackPolicy.modelIds.map((memberId) => (
            memberId === id ? standard.id : memberId
          ));
          return {
            ...model,
            fallbackPolicy: { ...model.fallbackPolicy, modelIds: [...new Set(modelIds)] },
          };
        });

        try {
          await saveItem(StorageKey.MODELS, updatedModels);
        } catch (error) {
          await discardTrashItem(trash.id);
          throw error;
        }

        let changedFlows = 0;
        if (standard) {
          const replacement = { [id]: { id: standard.id, name: standard.displayName || standard.name } };
          for (const flow of affectedFlows) {
            const error = await rewriteSavedFlow(
              flow.id,
              (current) => current.allowedModels?.includes(id)
                || current.nodes.some((node) => node.data?.properties?.boundModel === id),
              (current) => remapFlowModelBindings(current, replacement).flow,
              null,
            );
            if (error) {
              log.warn('AI was deleted but an agent still needs its replacement saved', {
                modelId: id,
                flowId: flow.id,
                error,
              });
            } else {
              changedFlows += 1;
            }
          }
        }

        return {
          success: true,
          trashId: trash.id,
          deleteSummary: {
            runningCopies: 0,
            flows: changedFlows,
            fallbackPolicies: policies.length,
            needsReplacement: standard ? 0 : affectedFlows.length + policies.length,
          },
        };
      } catch (error) {
        log.error('deleteModel: Failed to delete model', {
          modelId: id,
          error: error instanceof Error ? error.message : error,
        });
        return {
          success: false,
          error: error instanceof Error ? error.message : 'An unexpected error occurred while deleting the model',
        };
      }
    });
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
        error: error instanceof Error ? 
          error.message : 
          'An unexpected error occurred while listing models'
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

      let storedModel: Model | undefined;
      if (modelId) {
        const models = await this.loadModels();
        storedModel = models.find(model => model.id === modelId);
        if (storedModel && hasOwnerBoundFallbackMember(storedModel, models)) {
          ownerTransportRequired = true;
          throw new Error('Owner-bound models require an authorized model-step transport.');
        }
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

      if (provider === 'antigravity-cli' && adapter === 'antigravity-cli') {
        if (baseUrl.trim()) return [];
        const supplied = apiKey !== undefined && apiKey !== MASKED_API_KEY;
        if (!supplied && storedModel && storedModel.provider !== 'antigravity-cli') return [];
        const selected = supplied ? apiKey : storedModel?.ApiKey;
        const key = selected?.trim() ? await resolveAndDecryptApiKey(selected) : '';
        if (selected?.trim() && (!key?.trim() || key.includes('${global:'))) throw new Error('Could not resolve the selected Antigravity API key.');
        const models = await fetchAntigravityCliModels(key || '');
        return searchTerm?.trim() ? filterModels(models, searchTerm) : models;
      }

      if (usesCodex) {
        // Subscription discovery cannot send a stored key to an edited endpoint.
        if (baseUrl.trim()) return [];
        const suppliedKey = apiKey && apiKey !== MASKED_API_KEY ? await resolveAndDecryptApiKey(apiKey) : null;
        const savedKey = !suppliedKey && storedModel?.provider === 'codex'
          ? await resolveAndDecryptApiKey(storedModel.ApiKey) : null;
        // Explicit API-billed connections use their API catalogue, never the subscription login.
        const models = suppliedKey || savedKey
          ? await fetchModelsFromProvider('openai', 'https://api.openai.com/v1', suppliedKey || savedKey, 'openai')
          : await fetchCodexModels();
        return searchTerm?.trim() ? filterModels(models, searchTerm) : models;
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
      let resolvedApiKey: string | null = null;
      if (apiKey && apiKey !== MASKED_API_KEY) {
        resolvedApiKey = await resolveAndDecryptApiKey(apiKey);
        log.debug('Using directly supplied API key for provider fetch');
      } else if (storedModel) {
        const storedProvider = storedModel.provider ?? getProviderFromBaseUrl(storedModel.baseUrl ?? '');
        const storedNativeGemini = storedProvider === 'gemini' && storedModel.adapter === 'gemini';
        // A masked/missing key cannot authorize sending the stored credential to
        // an unsaved URL or another native provider. Native Gemini's SDK has a
        // fixed destination; HTTP-compatible adapters share the saved endpoint.
        if (provider !== storedProvider || usesNativeGemini !== storedNativeGemini
          || (!usesNativeGemini && !sameCatalogueEndpoint(storedModel.baseUrl, baseUrl))) {
          log.warn('Stored catalogue credential cannot be reused for a changed destination or provider');
          return [];
        }
        resolvedApiKey = await resolveAndDecryptApiKey(storedModel.ApiKey);
        log.debug('Resolved stored API key for provider fetch');
      } else if (modelId) {
        log.warn(`Model with ID ${modelId} not found for API key resolution`);
      } else {
        log.warn('Provider fetch will be unauthenticated');
      }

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
      if (isAntigravitySignInError(error) || isAntigravityProblem(error)) throw error;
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
  }): Promise<ModelTestResult> {
    const { modelId, apiKey } = params;
    if (modelId) {
      const models = await this.loadModels();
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
    let resolvedApiKey: string | null = null;

    if (apiKey && apiKey !== MASKED_API_KEY) {
      resolvedApiKey = await resolveAndDecryptApiKey(apiKey);
    }

    // Fill in any missing fields (and the key, if no usable one was supplied)
    // from the stored model record.
    if (modelId) {
      storedModel = await this.getModel(modelId);
      if (storedModel) {
        if (isOwnerCredentialBoundModel(storedModel)) {
          throw new Error('Owner-bound models require an authorized model-step transport.');
        }
        if (storedModel.fallbackPolicy) {
          const started = Date.now();
          const result = await this.generateChatCompletion({
            caller: 'flujo',
            modelIdentifier: storedModel.name,
            messages: [{ role: 'user', content: 'Reply with OK.' }],
            // eslint-disable-next-line flujo/no-literal-output-cap -- the connection check asks for one word, so a short cap keeps it quick and cheap
            maxTokens: 16,
          });
          const attempt = result.success
            ? { ok: true, durationMs: Date.now() - started, content: result.completion.choices[0]?.message.content ?? undefined }
            : { ok: false, durationMs: Date.now() - started, error: { message: result.error.message } };
          const skipped = { ok: false, skipped: true, durationMs: 0, content: 'Policy routes through member adapters.' };
          return { ok: result.success, model: storedModel.name, sdk: skipped, axios: skipped, adapter: attempt,
            diagnosis: result.success ? 'Fallback policy completed successfully.' : 'Fallback policy failed.' };
        }
        modelName = modelName || storedModel.name;
        baseUrl = baseUrl || storedModel.baseUrl;
        provider = provider || storedModel.provider;
        adapter = adapter || storedModel.adapter;
        if (apiKey === undefined || apiKey === MASKED_API_KEY) {
          resolvedApiKey = await resolveAndDecryptApiKey(storedModel.ApiKey);
        }
      }
    }

    if (!modelName) {
      throw new Error('Model name is required to run a test');
    }
    adapter = resolveModelAdapter(provider, adapter);
    assertHostedCustomerMayRun({ provider, adapter });
    if (adapter === 'antigravity-cli' && resolvedApiKey?.includes('${global:')) {
      throw new Error('Could not resolve the selected Antigravity API key.');
    }
    if (!resolvedApiKey) {
      const configuredKey = apiKey !== undefined && apiKey !== MASKED_API_KEY ? apiKey : storedModel?.ApiKey;
      // Empty-key CLI models use the operator's local login. A failed key
      // binding/decryption must still fail rather than selecting another account.
      if (supportsLocalModelAuth(adapter) && !configuredKey?.trim()) {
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

    return testModelConnection({
      modelName,
      baseUrl,
      apiKey: resolvedApiKey,
      provider,
      adapter,
      // Native adapters need a Model-shaped object to run via getCompletionAdapter.
      model: mergedModel,
    });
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
   * Identifier resolution: FLUJO enforces uniqueness on displayName only; the
   * technical `name` may legitimately repeat across configured models. So the
   * identifier is matched case-insensitively against displayName FIRST, and
   * only when no display name matches, against the technical name. Zero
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
        : models.filter(m => (m.displayName?.trim().toLowerCase() || '') === needle);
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
              'Address the model by its unique display name instead.',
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
      const resolvedKey = await resolveAndDecryptApiKey(model.ApiKey);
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
      body.message !== baseMessage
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
  isEncryptionConfigured = isEncryptionConfigured;
  isUserEncryptionEnabled = isUserEncryptionEnabled;
  setEncryptionKey = setEncryptionKey;
  initializeDefaultEncryption = initializeDefaultEncryption;
}

// Export a singleton instance of the service
export const modelService = new ModelService();
