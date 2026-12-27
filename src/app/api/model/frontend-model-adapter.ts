import { createLogger } from '@/utils/logger';
import { Model } from '@/shared/types/model';
import type { ModelChanges } from '@/shared/types/model/changes';
import {
  ModelOperationResponse,
  ModelListResponse,
} from '@/shared/types/model/response';
import { MASKED_API_KEY } from '@/shared/types/constants';
import { modelService } from '@/backend/services/model';
import { refusal } from '@/shared/refusal';
import { withRefusedKeys } from '@/backend/services/model/refusedKeys';

// Create a logger instance for this file
const log = createLogger('app/api/model/model-adapter');

/**
 * Sanitize a model object before sending it to the frontend
 * This ensures sensitive data like API keys are never sent to the client
 */
function sanitizeModelForFrontend(model: Model): Model {
  // Create a copy to avoid modifying the original
  const sanitizedModel = { ...model };

  if (sanitizedModel.ApiKey) {
    // A "${global:VAR}" reference is not a secret - it only names a global variable whose
    // (encrypted) value lives on the backend. The modal needs to see it to show the "bound"
    // state on re-edit, so pass it through. Everything else (plaintext or encrypted real
    // keys) must never reach the frontend, so replace it with the masked placeholder.
    if (!sanitizedModel.ApiKey.startsWith('${global:')) {
      sanitizedModel.ApiKey = MASKED_API_KEY;
    }
  }

  return sanitizedModel;
}

/**
 * Load all models
 * This adapter delegates to the backend service
 */
export async function loadModels(): Promise<ModelListResponse> {
  log.debug('loadModels: Delegating to backend service');
  const result = await modelService.listModels();
  
  // Sanitize models before sending to frontend
  if (result.success && result.models) {
    result.models = (await withRefusedKeys(result.models)).map(sanitizeModelForFrontend);
  }
  
  return result;
}

/**
 * Get a model by ID
 * This adapter delegates to the backend service
 */
export async function getModel(modelId: string): Promise<ModelOperationResponse> {
  log.debug(`getModel: Delegating to backend service for model ID: ${modelId}`);
  try {
    const model = await modelService.getModel(modelId);
    if (!model) {
      return { success: false, ...refusal('ai-gone', `Model not found: ${modelId}`) };
    }
    
    // Sanitize model before sending to frontend
    return { success: true, model: sanitizeModelForFrontend(model) };
  } catch (error) {
    log.error(`getModel: Error getting model ${modelId}:`, error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to get model'
    };
  }
}

/**
 * Add a new model
 * This adapter delegates to the backend service
 */
export async function addModel(model: Model): Promise<ModelOperationResponse> {
  log.debug('addModel: Delegating to backend service');
  const result = await modelService.addModel(model);
  
  // Sanitize model before sending to frontend
  if (result.success && result.model) {
    result.model = sanitizeModelForFrontend(result.model);
  }
  
  return result;
}

/**
 * Update an existing model
 * This adapter delegates to the backend service
 */
export async function updateModel(model: Model): Promise<ModelOperationResponse> {
  log.debug('updateModel: Delegating to backend service');
  const result = await modelService.updateModel(model);
  
  // Sanitize model before sending to frontend
  if (result.success && result.model) {
    result.model = sanitizeModelForFrontend(result.model);
  }
  
  return result;
}

/** Change some fields of a model, or its place in the list. */
export async function changeModel(id: string, changes: ModelChanges): Promise<ModelOperationResponse> {
  const result = await modelService.changeModel(id, changes);
  if (!result.model) return result;
  const [model] = await withRefusedKeys([result.model]);
  return { ...result, model: sanitizeModelForFrontend(model) };
}

export const othersWithSameKey: typeof modelService.othersWithSameKey = (id) => modelService.othersWithSameKey(id);

/**
 * Delete a model by ID
 * This adapter delegates to the backend service
 */
export async function deleteModel(id: string): ReturnType<typeof modelService.deleteModel> {
  log.debug('deleteModel: Delegating to backend service');
  return modelService.deleteModel(id);
}
