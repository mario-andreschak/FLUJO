import { createLogger } from '@/utils/logger';
import { NormalizedModel } from '@/shared/types/model/response';
import { modelService } from '@/backend/services/model';
import { isAntigravitySignInError } from '@/backend/services/model/adapters/antigravitySignIn';
import { isAntigravityProblem } from '@/backend/services/model/adapters/antigravityAcpErrors';

// Create a logger instance for this file
const log = createLogger('app/api/model/backend-provider-adapter');

/**
 * Fetch models from a provider
 * This adapter delegates to the backend service
 * @param baseUrl The base URL of the provider
 * @param modelId Optional model ID for existing models
 * @param searchTerm Optional search term to filter models
 */
export async function fetchProviderModels(
  baseUrl: string,
  modelId?: string,
  searchTerm?: string,
  apiKey?: string,
  profileId?: string,
): Promise<NormalizedModel[]> {
  log.debug('fetchProviderModels: Delegating to backend service', {
    hasModelId: Boolean(modelId),
    hasApiKey: Boolean(apiKey),
    profileId,
    hasSearch: Boolean(searchTerm)
  });
  try {
    return await modelService.fetchProviderModels(
      baseUrl,
      modelId,
      searchTerm,
      apiKey,
      profileId,
    );
  } catch (error) {
    // AI Setup shows FLUJO's reason and offers sign-in instead of an empty list.
    if (isAntigravitySignInError(error) || isAntigravityProblem(error)) throw error;
    log.warn('fetchProviderModels: Provider catalogue unavailable');
    // Return empty array instead of throwing to avoid UI errors
    return [];
  }
}
