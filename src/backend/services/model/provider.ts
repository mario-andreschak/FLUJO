import { GoogleGenAI } from '@google/genai';
import { createLogger } from '@/utils/logger';
import { NormalizedModel } from '@/shared/types/model';
import { ModelAdapter, ModelProvider } from '@/shared/types/model/provider';
import { hostsBehindModels } from '@/backend/services/ollama';
import { normaliseOllamaRoot } from '@/backend/services/ollama/modelRegistry';
import { mayAskOllama } from '@/shared/types/model/connection';
import { ANTHROPIC_API_VERSION } from './adapters/anthropicApiVersion';

// Create a logger instance for this file
const log = createLogger('backend/services/model/provider');

interface ProviderModelRecord {
  id: string;
  name?: string;
  /** Anthropic's Models API carries the human-readable label here, not in `name`. */
  display_name?: string;
  description?: string;
  owned_by?: string;
  supported_parameters?: unknown;
  context_length?: unknown;
  /** vLLM reports a served model's context size under this name. */
  max_model_len?: unknown;
  max_completion_tokens?: unknown;
  top_provider?: { max_completion_tokens?: unknown };
  architecture?: {
    input_modalities?: unknown;
    output_modalities?: unknown;
  };
}

interface GeminiModelRecord {
  name?: unknown;
  displayName?: unknown;
  description?: unknown;
  inputTokenLimit?: unknown;
  outputTokenLimit?: unknown;
  supportedActions?: unknown;
  supportedGenerationMethods?: unknown;
}

const GEMINI_SPECIALIST_MODEL =
  /(?:^|-)(?:embedding|image|audio|tts|live|transcribe|robotics|computer-use|deep-research|omni)(?:-|$)/i;

function isProviderModelRecord(value: unknown): value is ProviderModelRecord {
  return value !== null
    && typeof value === 'object'
    && 'id' in value
    && typeof value.id === 'string';
}

function discoverProviderMetadata(model: ProviderModelRecord): Partial<NormalizedModel> {
  const supportedParameters = Array.isArray(model.supported_parameters)
    ? model.supported_parameters.filter((value: unknown): value is string => typeof value === 'string')
    : undefined;
  const contextWindow =
    typeof model.context_length === 'number' && Number.isFinite(model.context_length)
      ? model.context_length
      : typeof model.max_model_len === 'number' && Number.isFinite(model.max_model_len)
        ? model.max_model_len
        : undefined;
  const maxTokens =
    typeof model.top_provider?.max_completion_tokens === 'number' &&
    Number.isFinite(model.top_provider.max_completion_tokens)
      ? model.top_provider.max_completion_tokens
      : typeof model.max_completion_tokens === 'number' &&
          Number.isFinite(model.max_completion_tokens)
        ? model.max_completion_tokens
        : undefined;
  const inputModalities = Array.isArray(model.architecture?.input_modalities)
    ? model.architecture.input_modalities.filter((value: unknown): value is string => typeof value === 'string')
    : undefined;
  const outputModalities = Array.isArray(model.architecture?.output_modalities)
    ? model.architecture.output_modalities.filter((value: unknown): value is string => typeof value === 'string')
    : undefined;

  return {
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(supportedParameters !== undefined ? {
      supportedParameters,
      supportsTools: supportedParameters.includes('tools'),
    } : {}),
    ...(inputModalities !== undefined ? {
      inputModalities,
      visionInputCapability: inputModalities.some((value: string) => /^(?:image|vision)$/i.test(value))
        ? 'supported' as const
        : 'unsupported' as const,
    } : { visionInputCapability: 'unknown' as const }),
    ...(outputModalities !== undefined ? { outputModalities } : {}),
  };
}

/**
 * Determine the provider from the base URL
 * Maps each URL pattern to its corresponding provider
 */
export function getProviderFromBaseUrl(baseUrl: string): ModelProvider {
  let hostname: string;
  try {
    const url = new URL(baseUrl);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'ollama';
    hostname = url.hostname.toLowerCase().replace(/\.$/, '');
  } catch { return 'ollama'; }
  const belongsTo = (domain: string) => hostname === domain || hostname.endsWith(`.${domain}`);
  if (['openai.azure.com', 'openai.azure.us', 'cognitiveservices.azure.com', 'cognitiveservices.azure.us']
    .some(domain => hostname.endsWith(`.${domain}`))) {
    return 'azure';
  } else if (belongsTo('openrouter.ai')) {
    return 'openrouter';
  } else if (belongsTo('requesty.ai')) {
    return 'requesty';
  } else if (belongsTo('martllm.com') || belongsTo('uberllm.dev')) {
    // MartLLM was called UberLLM until November 2026; its old addresses still work.
    return 'martllm';
  } else if (hostname === 'api.x.ai') {
    return 'xai';
  } else if (hostname === 'generativelanguage.googleapis.com') {
    return 'gemini';
  } else if (hostname === 'api.anthropic.com') {
    return 'anthropic';
  } else if (hostname === 'api.mistral.ai') {
    return 'mistral';
  } else if (hostname === 'api.openai.com') {
    return 'openai';
  } else if (isLitellmUrl(baseUrl)) {
    return 'litellm';
  } else {
    return 'ollama';
  }
}

/**
 * Detect whether a base URL points at a LiteLLM proxy.
 *
 * The default LiteLLM proxy listens on port 4000. We match any URL whose
 * host:port resolves to :4000 (localhost, 127.0.0.1, 0.0.0.0) as well as
 * any URL that includes "/litellm" in its path (common when the proxy sits
 * behind a reverse-proxy or is deployed to a cloud host).
 */
export function isLitellmUrl(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl);
    if (url.port === '4000') return true;
    if (url.pathname.toLowerCase().includes('/litellm')) return true;
  } catch {
    // Tolerate malformed URLs -- fall through to simple string checks.
    if (baseUrl.includes(':4000')) return true;
    if (baseUrl.toLowerCase().includes('/litellm')) return true;
  }
  return false;
}

function normalizeGeminiModel(value: unknown): NormalizedModel | null {
  if (!value || typeof value !== 'object') return null;

  const model = value as GeminiModelRecord;
  if (typeof model.name !== 'string') return null;

  const id = model.name.trim().replace(/^models\//i, '');
  if (!/^gemini-/i.test(id) || GEMINI_SPECIALIST_MODEL.test(id)) return null;

  const rawActions = Array.isArray(model.supportedActions)
    ? model.supportedActions
    : Array.isArray(model.supportedGenerationMethods)
      ? model.supportedGenerationMethods
      : [];
  const actions = rawActions.filter((action): action is string => typeof action === 'string');

  // Missing capability metadata is treated conservatively: only explicitly
  // generateContent-capable models belong in the native text model picker.
  if (!actions.some(action => action.toLowerCase() === 'generatecontent')) return null;

  const displayName = typeof model.displayName === 'string' && model.displayName.trim()
    ? model.displayName.trim()
    : id;
  const description = typeof model.description === 'string' && model.description.trim()
    ? model.description.trim()
    : undefined;
  const contextWindow = typeof model.inputTokenLimit === 'number' &&
    Number.isFinite(model.inputTokenLimit)
    ? model.inputTokenLimit
    : undefined;
  const maxTokens = typeof model.outputTokenLimit === 'number' &&
    Number.isFinite(model.outputTokenLimit)
    ? model.outputTokenLimit
    : undefined;

  return {
    id,
    name: displayName,
    ...(description ? { description } : {}),
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    visionInputCapability: 'unknown',
  };
}

/**
 * Fetch every native Gemini model page and retain only models that explicitly
 * support generateContent through the adapter used by FLUJO.
 */
export async function fetchGeminiModels(apiKey: string | null): Promise<NormalizedModel[]> {
  if (!apiKey) return [];

  const ai = new GoogleGenAI({ apiKey });
  const pager = await ai.models.list({ config: { pageSize: 1000 } });
  const discovered = new Map<string, NormalizedModel>();

  for await (const rawModel of pager) {
    const model = normalizeGeminiModel(rawModel);
    if (model && !discovered.has(model.id)) {
      discovered.set(model.id, model);
    }
  }

  return [...discovered.values()].sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Fetch models from OpenRouter
 */
export async function fetchOpenRouterModels(): Promise<NormalizedModel[]> {
  log.debug('fetchOpenRouterModels: Entering method');
  // OpenRouter's default catalogue can omit image-output-only models. Asking
  // for all output modalities gives the picker one complete capability list.
  const response = await fetch('https://openrouter.ai/api/v1/models?output_modalities=all', {
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json'
    }
  });
  
  if (!response.ok) {
    throw new Error(`OpenRouter API error: ${response.status} ${response.statusText}`);
  }
  
  const data = await response.json();
  
  if (!data.data || !Array.isArray(data.data)) {
    return [];
  }
  
  return (data.data as unknown[]).filter(isProviderModelRecord).map((model) => ({
    id: model.id,
    name: model.name || model.id,
    description: model.description,
    ...discoverProviderMetadata(model),
  }));
}

/**
 * Fetch models from OpenAI
 */
/**
 * `configured` is the connection as saved. An "Anthropic (Native)" connection
 * behind a custom base URL (a gateway, Microsoft Foundry) signs in like the
 * Messages API does, with X-Api-Key and the API version, whatever its address.
 */
export async function fetchOpenAIModels(apiKey: string | null, baseUrl: string,
  configured: { provider?: ModelProvider; adapter?: ModelAdapter } = {}): Promise<NormalizedModel[]> {
  log.debug('fetchOpenAIModels: Entering method');
  const provider = configured.provider === 'anthropic' && configured.adapter === 'anthropic' ? 'anthropic' : getProviderFromBaseUrl(baseUrl);
  
  // Ensure baseUrl ends with /v1 but avoid duplicate /v1/v1
  let modelsUrl = baseUrl;

  // lets not do that because we dont want to magically add something to the url. 
  // use it exactly as entered on the frontend:

  // if (!modelsUrl.endsWith('/v1') && !modelsUrl.endsWith('/v1/')) {
  //   modelsUrl = modelsUrl.endsWith('/') ? `${modelsUrl}v1` : `${modelsUrl}/v1`;
  // }
  // Remove trailing slash if present before adding /models
  modelsUrl = modelsUrl.endsWith('/') ? `${modelsUrl}models` : `${modelsUrl}/models`;
  
  log.debug('Fetching configured provider model catalogue');
  
  // Prepare headers
  const headers: Record<string, string> = {
    'Content-Type': 'application/json'
  };
  
  // Add Authorization header if API key is provided (OpenRouter doesn't require it for listing models)
  if (apiKey) {
    if (provider === 'anthropic'){
    headers['x-api-key'] = `${apiKey}`;
    headers['anthropic-version'] = ANTHROPIC_API_VERSION;

    } else {
    headers['Authorization'] = `Bearer ${apiKey}`;

    }
  }
  
  try {
    log.verbose('Requesting provider model catalogue', { provider, credentialProvided: Boolean(apiKey) });
    // A redirect must not forward x-api-key or other configured credentials to
    // another endpoint. Operators can enter the final catalogue base URL.
    const response = await fetch(modelsUrl, { headers, redirect: 'error' });
    
    if (!response.ok) {
      log.verbose('Provider model catalogue rejected', { status: response.status });
      throw new Error('Provider model catalogue request failed');
    }
    
    const data = await response.json();
    
    // Try parsing as standard OpenAI format
    if (data.data && Array.isArray(data.data)) {
      log.debug('Successfully parsed response in standard OpenAI format');
      
      // For OpenAI, filter to only include chat models
      if (provider === 'openai') {
        return (data.data as unknown[])
          .filter(isProviderModelRecord)
          .filter((model) => model.id.includes('gpt'))
          .map((model) => ({
            id: model.id,
            name: model.id,
            description: `OpenAI ${model.id}`
          }));
      }
      
      // Anthropic's Models API records carry no `name`/`description`; the label
      // lives in `display_name`. Read it so the picker reflects the live
      // catalogue instead of falling back to a stale snapshot.
      if (provider === 'anthropic') {
        return (data.data as unknown[])
          .filter(isProviderModelRecord)
          .map((model) => ({
            id: model.id,
            name: model.display_name || model.id,
            description: `Anthropic ${model.display_name || model.id}`,
          }));
      }
      
      // For other providers using OpenAI format (like OpenRouter)
      return (data.data as unknown[])
        .filter(isProviderModelRecord)
        .map((model) => ({
          id: model.id,
          name: model.name || model.id,
          description: model.description || `Model ${model.id}`,
          ...discoverProviderMetadata(model),
        }));
    }
    // Fallback for Ollama format
    else if (data.object === 'list' && Array.isArray(data.data)) {
      log.debug('Parsing response in Ollama format');
      return (data.data as unknown[]).filter(isProviderModelRecord).map((model) => ({
        id: model.id,
        name: model.id,
        description: `${model.owned_by ? `${model.owned_by}: ` : ''}${model.id}`
      }));
    }
    
    // If we can't parse the response in any known format, return an empty array
    log.warn('Could not parse provider model catalogue');
    return [];
  } catch {
    log.error('OpenAI-compatible model catalogue request failed');
    throw new Error('Provider model catalogue request failed');
  }
}


/**
 * Fetch models from the specified provider and adapter. Native SDK discovery is
 * selected explicitly so an empty URL can never accidentally choose it.
 */
export async function fetchModelsFromProvider(
  provider: ModelProvider,
  baseUrl: string,
  apiKey: string | null,
  adapter: ModelAdapter = 'openai',
): Promise<NormalizedModel[]> {
  log.debug(`fetchModelsFromProvider: Fetching models for provider: ${provider}`);
  
  try {
    // Azure's inference/data-plane endpoint is deployment-scoped and does not
    // expose the resource's deployment catalogue. Listing deployments belongs
    // to Azure's management plane, so the UI keeps the deployment field free-text.
    if (provider === 'azure') {
      return [];
    }

    if (provider === 'gemini' && adapter === 'gemini') {
      return await fetchGeminiModels(apiKey);
    }

    // Only OpenRouter has a special endpoint for fetching models.
    if (provider === 'openrouter') {
      return await fetchOpenRouterModels();
    }

    // For all other providers (including Ollama), use the OpenAI-compatible API.
    const listed = await fetchOpenAIModels(apiKey, baseUrl, { provider, adapter });
    if (!mayAskOllama({ provider, baseUrl })) return listed;
    const hosts = await hostsBehindModels(normaliseOllamaRoot(baseUrl), listed.map(model => model.id));
    if (!hosts) return listed;
    return listed.map((model) => {
      const passedOnTo = hosts.get(model.id);
      return passedOnTo ? { ...model, passedOnTo } : model;
    });
  } catch {
    log.warn('Provider model catalogue request failed', { provider, adapter });
    // Return empty array instead of throwing to preserve picker fallbacks.
    return [];
  }
}
