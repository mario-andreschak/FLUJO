import { ANTIGRAVITY_EFFORT_LEVELS, antigravityModelTakesEffort } from './antigravityEffort';
import { claudeTakesEffort, claudeThinksAdaptively, isOpenAiReasoningModel } from './modelGenerations';
import { isGuidanceChoice } from './guidanceChoice';

/**
 * Supported model providers (the vendor / endpoint identity).
 */
export const MODEL_PROVIDERS = [
  'openai',
  'azure',
  'openrouter',
  'requesty',
  'martllm',
  'anthropic',
  'gemini',
  'mistral',
  'xai',
  'ollama',
  'litellm',
  'claude-subscription',
  'codex',
  'antigravity-cli',
  'fleet',
  'a2a',
] as const;
export type ModelProvider = typeof MODEL_PROVIDERS[number];

/** True for a provider id FLUJO knows, such as one read from an API answer. */
export function isModelProvider(value: unknown): value is ModelProvider {
  return MODEL_PROVIDERS.some((provider) => provider === value);
}

/** Stable Azure OpenAI data-plane API version used for new connections. */
export const AZURE_OPENAI_DEFAULT_API_VERSION = '2024-10-21';

/**
 * Which backend completion adapter (and SDK) drives a model.
 *
 * - 'openai'     -> OpenAiAdapter, the OpenAI-compatible HTTP path (Chat
 *                   Completions) used by every classic provider and by the
 *                   "OpenAI Format" variants of Gemini / Anthropic.
 * - 'openai-responses' -> OpenAiResponsesAdapter, OpenAI's Responses API. Same
 *                   stateless request/response contract as 'openai' (FLUJO keeps
 *                   owning the history — no previous_response_id), but carries
 *                   encrypted REASONING items across turns, so a gpt-5 / o-series
 *                   model in an agentic tool loop stops re-deriving its own
 *                   reasoning each iteration. Also used by the OpenRouter and
 *                   Requesty gateway profiles.
 * - 'azure'      -> AzureOpenAiAdapter, Azure OpenAI's deployment-scoped Chat
 *                   Completions API through the AzureOpenAI SDK client.
 * - 'openrouter-agent' -> OpenRouterAgentAdapter, @openrouter/agent callModel
 *                   with manual tools; FLUJO drives the execution loop.
 * - 'gemini'     -> GeminiAdapter, native Google GenAI SDK.
 * - 'anthropic'  -> AnthropicAdapter, native Anthropic SDK.
 * - 'claude-cli' -> ClaudeSubscriptionAdapter, drives the `claude` CLI against a
 *                   Claude Pro/Max subscription (OAuth token in the API Key field).
 * - 'codex-cli'  -> CodexAdapter, drives the `codex` CLI through the Codex SDK
 *                   against a ChatGPT plan (`codex login`) or an OpenAI API key.
 * - 'antigravity-cli' -> AntigravityCliAdapter, drives the official Antigravity CLI
 *                   with its local account login or a Gemini API key.
 * - 'fleet'      -> FleetAdapter, a model of another machine of the fleet ("Use here",
 *                   #1954). It runs there as that machine's agent, with that machine's
 *                   tools; this FLUJO sends the chat through its relay and shows the answer.
 * - 'a2a'        -> A2AAdapter, an outside agent the person connected. It gets the chat as text and
 *                   works with the tools it has where it runs.
 */
export const MODEL_ADAPTERS = [
  'openai',
  'openai-responses',
  'openrouter-agent',
  'azure',
  'gemini',
  'anthropic',
  'claude-cli',
  'codex-cli',
  'antigravity-cli',
  'fleet',
  'a2a',
] as const;
export type ModelAdapter = typeof MODEL_ADAPTERS[number];

/** True for an adapter id FLUJO knows, such as one read from an API answer. */
export function isModelAdapter(value: unknown): value is ModelAdapter {
  return MODEL_ADAPTERS.some((adapter) => adapter === value);
}

/**
 * Adapters that work when no API key was configured: a CLI uses its login on this computer (Claude Code since #1740),
 * and an outside agent has its access key saved with the agent.
 */
export function supportsLocalModelAuth(adapter?: string): boolean {
  return adapter === 'codex-cli' || adapter === 'antigravity-cli' || adapter === 'claude-cli' || adapter === 'a2a';
}

/** Adapters whose model works with the tools and files of another computer: a linked machine or an outside agent. */
export function worksOnAnotherComputer(adapter: ModelAdapter): boolean {
  return adapter === 'fleet' || adapter === 'a2a';
}

/** Gateways use Responses, including connections saved before that became their default. */
export function resolveModelAdapter(provider?: ModelProvider, adapter?: ModelAdapter): ModelAdapter {
  if (provider === 'antigravity-cli' && !adapter) return 'antigravity-cli';
  if (provider === 'fleet' || provider === 'a2a') return provider;
  if ((provider === 'requesty' || provider === 'openrouter') && (!adapter || adapter === 'openai')) {
    return 'openai-responses';
  }
  return adapter || 'openai';
}

/** Well-known provider-neutral reasoning effort levels with localized labels. */
export type KnownModelReasoningEffort =
  | 'off'
  | 'none'
  | 'minimal'
  | 'low'
  | 'medium'
  | 'high'
  | 'xhigh'
  | 'max'
  | 'ultra';

/**
 * Provider-neutral reasoning effort stored on a configured model.
 * OpenAI-compatible models may also declare custom accepted tokens in
 * `reasoningEffortOptions` (for example `['off', 'low', 'high', 'xhigh']`).
 */
export type ModelReasoningEffort = KnownModelReasoningEffort | (string & {});

/**
 * How an OpenAI-compatible request carries `reasoningEffort` (#1796):
 * - `'reasoning_effort'` (default): top-level `reasoning_effort` (or Responses `reasoning.effort`)
 * - `'chat_template_kwargs'`: `chat_template_kwargs.reasoning_effort` (for vLLM / chat-template servers)
 * - `'both'`: sends both top-level and `chat_template_kwargs.reasoning_effort`
 */
export type OpenAiReasoningEffortWire = 'reasoning_effort' | 'chat_template_kwargs' | 'both';

export const OPENAI_REASONING_EFFORT_WIRES: readonly OpenAiReasoningEffortWire[] = [
  'reasoning_effort',
  'chat_template_kwargs',
  'both',
];

/** Default effort levels offered for OpenAI-compatible models without an explicit allowed list. */
export const OPENAI_COMPATIBLE_DEFAULT_EFFORT_LEVELS: readonly KnownModelReasoningEffort[] = [
  'off',
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
];

/** Allowed token shape for custom per-model reasoning effort values. */
export const REASONING_EFFORT_TOKEN_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,31}$/;

/** Adapters that speak an OpenAI-compatible wire contract. */
export function isOpenAiCompatibleAdapter(adapter: ModelAdapter): boolean {
  return adapter === 'openai' || adapter === 'openai-responses' || adapter === 'azure';
}

/** Validate and normalize an optional per-model list of accepted reasoning effort values. */
export function normalizeReasoningEffortOptions(
  raw: unknown,
): { ok: true; value: string[] | undefined } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, value: undefined };
  if (!Array.isArray(raw)) {
    return { ok: false, error: 'Allowed reasoning effort values must be a list of strings' };
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'string') {
      return { ok: false, error: 'Each allowed reasoning effort value must be a non-empty string' };
    }
    const trimmed = entry.trim();
    if (!trimmed || !REASONING_EFFORT_TOKEN_PATTERN.test(trimmed)) {
      return {
        ok: false,
        error: `Invalid reasoning effort value "${entry}": use 1–32 letters, digits, dots, underscores, colons or hyphens`,
      };
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  if (out.length > 32) {
    return { ok: false, error: 'At most 32 allowed reasoning effort values may be configured' };
  }
  return { ok: true, value: out.length > 0 ? out : undefined };
}

/** Parse comma/whitespace-separated effort values entered in the UI. */
export function parseReasoningEffortOptionsInput(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of text.split(/[\s,]+/)) {
    const trimmed = part.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

/** Gemini's qualitative thinking control (Gemini 3+). */
export type GeminiThinkingLevel = 'minimal' | 'low' | 'medium' | 'high';

/** Processing tier exposed by the Codex runtime. */
export type ModelServiceTier = 'default' | 'priority';

export interface ModelConfigurationCapabilities {
  /** Temperature, presented to users as Creativity. */
  creativity?: { min: number; max: number; step: number };
  /**
   * The request format has no Creativity setting any more (Anthropic Messages,
   * API version 2026-10-21). A value saved earlier is kept as it is but never
   * sent, and the settings show a note instead of the field.
   */
  keepsUnusedCreativity?: boolean;
  /** Provider-supported qualitative reasoning values. */
  effortLevels?: ModelReasoningEffort[];
  /** True when the adapter accepts per-model allowed effort lists and wire-format selection. */
  customEffortConfig?: boolean;
  /** Gemini 3+ qualitative thinking levels. */
  thinkingLevels?: GeminiThinkingLevel[];
  /** Gemini 2.5 token-budget thinking control. */
  thinkingBudget?: boolean;
  /** Codex fast/priority processing tier. */
  priority?: boolean;
  /** Whether a single-call output-token cap reaches the selected adapter. */
  maxOutputTokens: boolean;
}

/**
 * Validate optional generation settings before they are persisted. This keeps
 * direct API callers and hand-authored payloads within the same capability
 * contract as the configuration modal.
 */
export function validateModelConfiguration(
  model: {
    provider?: ModelProvider;
    adapter?: ModelAdapter;
    name?: string;
    baseUrl?: string;
    azureApiVersion?: string;
    temperature?: unknown;
    reasoningEffort?: unknown;
    reasoningEffortOptions?: unknown;
    reasoningEffortWire?: unknown;
    thinkingLevel?: unknown;
    thinkingBudget?: unknown;
    serviceTier?: unknown;
    guidance?: unknown;
  },
): string | undefined {
  if (model.adapter === 'azure' || model.provider === 'azure') {
    if (!model.name?.trim()) return 'Azure OpenAI deployment name is required';
    const endpoint = model.baseUrl?.trim();
    if (!endpoint) return 'Azure OpenAI endpoint is required';
    try {
      const parsed = new URL(endpoint);
      if (parsed.protocol !== 'https:') return 'Azure OpenAI endpoint must use HTTPS';
    } catch {
      return 'Azure OpenAI endpoint must be a valid URL';
    }
    if (!model.azureApiVersion?.trim()) return 'Azure OpenAI API version is required';
  }

  const resolvedAdapter = resolveModelAdapter(model.provider, model.adapter);
  const openAiCompatible = isOpenAiCompatibleAdapter(resolvedAdapter);

  const normalizedOptions = normalizeReasoningEffortOptions(model.reasoningEffortOptions);
  if (!normalizedOptions.ok) return normalizedOptions.error;
  if (normalizedOptions.value && !openAiCompatible) {
    return 'Custom reasoning effort values are only supported on OpenAI-compatible models';
  }

  if (model.reasoningEffortWire !== undefined && model.reasoningEffortWire !== '') {
    if (!openAiCompatible) {
      return 'Reasoning effort wire format is only supported on OpenAI-compatible models';
    }
    if (
      typeof model.reasoningEffortWire !== 'string'
      || !OPENAI_REASONING_EFFORT_WIRES.includes(model.reasoningEffortWire as OpenAiReasoningEffortWire)
    ) {
      return `Reasoning effort wire format must be one of: ${OPENAI_REASONING_EFFORT_WIRES.join(', ')}`;
    }
  }

  const capabilities = getModelConfigurationCapabilities(
    model.provider,
    model.adapter,
    model.name ?? '',
    normalizedOptions.value,
  );

  // A model without a Creativity control, such as a newer version of a model
  // that had one, keeps a value saved or copied with it but never sends it, so
  // saving, copying or installing such a model never fails on it.
  if (model.temperature !== undefined && model.temperature !== '' && capabilities.creativity) {
    const temperature = typeof model.temperature === 'number'
      ? model.temperature
      : typeof model.temperature === 'string' ? Number(model.temperature) : NaN;
    if (!Number.isFinite(temperature) ||
      temperature < capabilities.creativity.min || temperature > capabilities.creativity.max) {
      return `Creativity must be between ${capabilities.creativity.min} and ${capabilities.creativity.max}`;
    }
  }

  if (model.reasoningEffort !== undefined && model.reasoningEffort !== '') {
    if (typeof model.reasoningEffort !== 'string' || !capabilities.effortLevels?.includes(model.reasoningEffort as ModelReasoningEffort)) {
      if (normalizedOptions.value?.length) {
        return `The selected reasoning effort "${String(model.reasoningEffort)}" is not allowed for this model (allowed: ${normalizedOptions.value.join(', ')})`;
      }
      return 'The selected reasoning effort is not supported by this model';
    }
  }
  if (model.thinkingLevel !== undefined && model.thinkingLevel !== '') {
    if (!capabilities.thinkingLevels?.includes(model.thinkingLevel as GeminiThinkingLevel)) {
      return 'The selected thinking level is not supported by this model';
    }
  }
  if (model.thinkingBudget !== undefined && model.thinkingBudget !== '') {
    if (resolveModelAdapter(model.provider, model.adapter) === 'gemini') {
      return 'Thinking budget is no longer supported by Gemini Interactions; open and save the model to clear it, or choose a thinking level';
    }
    if (!capabilities.thinkingBudget || typeof model.thinkingBudget !== 'number' ||
      !Number.isInteger(model.thinkingBudget) || model.thinkingBudget < -1) {
      return 'Thinking budget must be an integer greater than or equal to -1 for this model';
    }
  }
  if (model.guidance !== undefined && !isGuidanceChoice(model.guidance)) {
    return 'Choose Automatic, Full or Light guidance for this model';
  }
  if (model.serviceTier !== undefined && model.serviceTier !== '') {
    if (!capabilities.priority ||
      (model.serviceTier !== 'default' && model.serviceTier !== 'priority')) {
      return 'The selected service tier is not supported by this model';
    }
  }

  return undefined;
}

/**
 * Parse a persisted creativity value for the execution path. Invalid values
 * are omitted rather than allowing NaN or an out-of-range value into a SDK.
 */
export function normalizeModelTemperature(
  value: unknown,
  provider?: ModelProvider,
  adapter?: ModelAdapter,
  modelName = ''
): number | undefined {
  const capabilities = getModelConfigurationCapabilities(provider, adapter, modelName);
  if (!capabilities.creativity || value === undefined || value === '') return undefined;
  const temperature = typeof value === 'number'
    ? value
    : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isFinite(temperature)) return undefined;
  return Math.min(capabilities.creativity.max, Math.max(capabilities.creativity.min, temperature));
}

/**
 * The temperature a request carries. A model without a Creativity control gets
 * none, whatever was saved or asked for. A model with one keeps the old 0.0 when
 * nothing was configured, and a malformed saved value is left out.
 */
export function requestTemperature(
  value: unknown,
  provider?: ModelProvider,
  adapter?: ModelAdapter,
  modelName = ''
): number | undefined {
  if (!getModelConfigurationCapabilities(provider, adapter, modelName).creativity) return undefined;
  return value === undefined || value === '' ? 0 : normalizeModelTemperature(value, provider, adapter, modelName);
}

/**
 * Resolve the controls that have a real request/runtime mapping for a selected
 * provider profile and technical model name. OpenAI-compatible endpoints accept
 * an optional per-model `reasoningEffort` (narrowed to `reasoningEffortOptions`
 * when configured) alongside Creativity (#1796).
 */
export function getModelConfigurationCapabilities(
  provider?: ModelProvider,
  adapter?: ModelAdapter,
  modelName = '',
  reasoningEffortOptions?: readonly string[],
): ModelConfigurationCapabilities {
  const resolvedAdapter = resolveModelAdapter(provider, adapter);
  const resolvedProvider = provider || 'openai';
  const name = modelName.trim();

  // The machine or program the model runs on owns its settings.
  if (resolvedAdapter === 'fleet' || resolvedAdapter === 'a2a') return { maxOutputTokens: false };

  if (resolvedAdapter === 'openrouter-agent') {
    return {
      ...(!claudeThinksAdaptively(name) && !isOpenAiReasoningModel(name)
        ? { creativity: { min: 0, max: 2, step: 0.1 } }
        : {}),
      effortLevels: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
      maxOutputTokens: true,
    };
  }

  if (resolvedAdapter === 'antigravity-cli') {
    // The CLI owns every other generation control. The effort is one of the
    // thinking levels agy's ACP model list offers for the model; the model
    // editor narrows this vocabulary to that list and the CLI refuses any other level.
    return {
      ...(antigravityModelTakesEffort(name) ? { effortLevels: [...ANTIGRAVITY_EFFORT_LEVELS] } : {}),
      maxOutputTokens: false,
    };
  }

  if (resolvedAdapter === 'codex-cli') {
    // The picker narrows this vocabulary using model/list. The CLI validates
    // availability; new model names must not lose valid efforts at save time.
    const effortLevels: ModelReasoningEffort[] = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
    return {
      effortLevels,
      // Current mini/spark/review catalog entries do not advertise Fast mode.
      priority: !/(?:mini|spark|review)/i.test(name),
      maxOutputTokens: false,
    };
  }

  if (resolvedAdapter === 'claude-cli') {
    return {
      ...(claudeTakesEffort(name)
        ? { effortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] as ModelReasoningEffort[] }
        : {}),
      maxOutputTokens: false,
    };
  }

  if (resolvedAdapter === 'anthropic') {
    return {
      keepsUnusedCreativity: true,
      ...(claudeTakesEffort(name)
        ? { effortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] as ModelReasoningEffort[] }
        : {}),
      maxOutputTokens: true,
    };
  }

  if (resolvedAdapter === 'gemini') {
    const thinkingLevels: GeminiThinkingLevel[] = /^(?:gemini-3\.[78]-flash$|gemini-4)/i.test(name)
      ? ['low', 'medium', 'high']
      : ['minimal', 'low', 'medium', 'high'];

    return {
      ...(!/^gemini-4/i.test(name) ? { creativity: { min: 0, max: 2, step: 0.1 } } : {}),
      ...(!/^gemini-2\.0/i.test(name) ? { thinkingLevels } : {}),
      maxOutputTokens: true,
    };
  }

  const isOpenAIReasoningModel =
    resolvedProvider === 'openai' && isOpenAiReasoningModel(name);
  const customOptions = normalizeReasoningEffortOptions(reasoningEffortOptions);
  const openAiEffortLevels: ModelReasoningEffort[] = customOptions.ok && customOptions.value?.length
    ? customOptions.value
    : isOpenAIReasoningModel
      ? ['low', 'medium', 'high']
      : [...OPENAI_COMPATIBLE_DEFAULT_EFFORT_LEVELS];
  return {
    ...(!isOpenAIReasoningModel
      ? { creativity: { min: 0, max: 2, step: 0.1 } }
      : {}),
    effortLevels: openAiEffortLevels,
    customEffortConfig: true,
    maxOutputTokens: true,
  };
}

/**
 * Adapters that run their OWN agentic tool loop inside a single
 * `createCompletion` call (Claude subscription / Codex / Antigravity CLI), instead of the
 * request/response contract where FLUJO drives the loop. These adapters flatten
 * the wire themselves, manage their own truncation markers, and return a
 * `transcript` — so ModelHandler skips its wire-side compaction/refit for them.
 */
export function isSelfOrchestratingAdapter(adapter?: string): boolean {
  return adapter === 'fleet' || supportsLocalModelAuth(adapter);
}

/**
 * Provider information mapping
 */
export interface ProviderInfo {
  id: ModelProvider;
  label: string;
  baseUrl: string;
}

/**
 * Map of providers with their display labels and base URLs
 */
export const PROVIDER_INFO: Record<ModelProvider, Omit<ProviderInfo, 'id'>> = {
  openai: {
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1'
  },
  azure: {
    label: 'Azure OpenAI',
    baseUrl: ''
  },
  openrouter: {
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1'
  },
  requesty: {
    label: 'Requesty',
    baseUrl: 'https://router.requesty.ai/v1'
  },
  martllm: {
    label: 'MartLLM',
    baseUrl: 'https://api.martllm.com/v1'
  },
  xai: {
    label: 'X.ai',
    baseUrl: 'https://api.x.ai/v1'
  },
  gemini: {
    label: 'Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/'
  },
  anthropic: {
    label: 'Anthropic',
    baseUrl: 'https://api.anthropic.com/v1/'
  },
  mistral: {
    label: 'Mistral',
    baseUrl: 'https://api.mistral.ai/v1'
  },
  ollama: {
    label: 'Ollama',
    baseUrl: 'http://localhost:11434/v1'
  },
  litellm: {
    label: 'LiteLLM',
    baseUrl: 'http://localhost:4000/v1'
  },
  'claude-subscription': {
    label: 'Claude Subscription',
    baseUrl: ''
  },
  codex: {
    label: 'Codex (OpenAI)',
    baseUrl: ''
  },
  'antigravity-cli': {
    label: 'Antigravity CLI (Google)',
    baseUrl: ''
  },
  fleet: {
    label: 'Fleet',
    baseUrl: ''
  },
  a2a: {
    label: 'Outside agent',
    baseUrl: ''
  }
};

/**
 * Helper function to get all providers as an array
 */
export function getProvidersArray(): ProviderInfo[] {
  return Object.entries(PROVIDER_INFO).map(([id, info]) => ({
    id: id as ModelProvider,
    ...info
  }));
}

/**
 * Current native Gemini text-generation fallbacks, newest stable families
 * first. Runtime discovery remains authoritative; these keep the free-text
 * picker useful before a key is available or when Google's catalogue cannot
 * be reached.
 */
export const GEMINI_NATIVE_FALLBACK_MODELS: string[] = [
  'gemini-3.8-flash',
  'gemini-3.7-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-2.5-pro',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
];

/** Curated quick/balanced/complex subset used by the guided setup. */
export const GEMINI_NATIVE_GUIDED_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.8-flash',
  'gemini-2.5-pro',
] as const;

/** FLUJO sentinel: set no model and let the CLI use its session default. */
export const ANTIGRAVITY_CLI_DEFAULT_MODEL = 'default';

/** Only the stable CLI default is suggested offline. Model names come from agy's ACP model list. */
export const ANTIGRAVITY_CLI_MODELS = [ANTIGRAVITY_CLI_DEFAULT_MODEL] as const;
export const ANTIGRAVITY_CLI_API_KEY_MODELS = ANTIGRAVITY_CLI_MODELS;
export const ANTIGRAVITY_CLI_GUIDED_MODELS = ANTIGRAVITY_CLI_MODELS;

export function getAntigravityCliModelLabel(name: string): string {
  return name === 'default' ? 'Antigravity CLI Default' : name;
}

/**
 * A selectable entry in the model modal's "Provider" dropdown.
 *
 * A profile pins down BOTH the vendor (`provider`) and the SDK/adapter that
 * drives it (`adapter`). The same vendor can appear under more than one profile
 * — e.g. Gemini is offered both as "OpenAI Format" (adapter 'openai') and
 * "Native" (adapter 'gemini') — so the user explicitly chooses the integration
 * path rather than it being inferred from the base URL.
 */
export interface ProviderProfile {
  /** Stable id used as the dropdown's value. */
  id: string;
  /** Human-readable dropdown label. */
  label: string;
  provider: ModelProvider;
  adapter: ModelAdapter;
  /** Informational SDK name shown to the user (e.g. "OpenAI SDK", "Claude CLI"). */
  sdkLabel: string;
  /** Default base URL to prefill (empty when the adapter has no HTTP base URL). */
  baseUrl: string;
  /** Whether the Base URL field is shown/editable for this profile. */
  showBaseUrl: boolean;
  /**
   * Whether this profile supports catalogue discovery. Explicit true allows a
   * native SDK catalogue even when the profile has no editable base URL.
   */
  supportsModelDiscovery?: boolean;
  /** Default Azure API version persisted when this profile is selected. */
  defaultApiVersion?: string;
  /**
   * Suggested model names for the technical-name autocomplete. These remain
   * visible while discovery loads or fails. The field stays free-text, so the
   * list is a hint rather than a validation boundary.
   */
  defaultModels?: string[];
}

/** Resolve discovery independently from whether the profile shows a URL field. */
export function supportsProviderModelDiscovery(
  profile: ProviderProfile,
  baseUrl?: string,
): boolean {
  return profile.supportsModelDiscovery !== false &&
    (profile.supportsModelDiscovery === true || Boolean(baseUrl?.trim()));
}

/**
 * The set of provider profiles offered in the UI, in display order.
 * Mistral is intentionally omitted (hidden from the model modal).
 */
export const PROVIDER_PROFILES: ProviderProfile[] = [
  {
    id: 'openai-responses',
    label: 'OpenAI (Responses API)',
    provider: 'openai',
    adapter: 'openai-responses',
    sdkLabel: 'OpenAI SDK (Responses)',
    baseUrl: 'https://api.openai.com/v1',
    showBaseUrl: true,
    defaultModels: ['gpt-5', 'gpt-5-mini', 'o4-mini', 'o3'],
  },
  {
    id: 'azure',
    label: 'Azure OpenAI',
    provider: 'azure',
    adapter: 'azure',
    sdkLabel: 'AzureOpenAI SDK',
    baseUrl: '',
    showBaseUrl: true,
    supportsModelDiscovery: false,
    defaultApiVersion: AZURE_OPENAI_DEFAULT_API_VERSION,
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    provider: 'openrouter',
    adapter: 'openai-responses',
    sdkLabel: 'OpenAI SDK (Responses)',
    baseUrl: 'https://openrouter.ai/api/v1',
    showBaseUrl: true,
  },
  {
    id: 'openrouter-messages',
    label: 'OpenRouter Messages',
    provider: 'openrouter',
    adapter: 'anthropic',
    sdkLabel: 'Anthropic SDK (Messages)',
    baseUrl: 'https://openrouter.ai/api',
    showBaseUrl: true,
    supportsModelDiscovery: false,
  },
  {
    id: 'openrouter-agent',
    label: 'OpenRouter Agent SDK',
    provider: 'openrouter',
    adapter: 'openrouter-agent',
    sdkLabel: 'OpenRouter Agent SDK',
    baseUrl: 'https://openrouter.ai/api/v1',
    showBaseUrl: true,
  },
  {
    id: 'requesty',
    label: 'Requesty',
    provider: 'requesty',
    adapter: 'openai-responses',
    sdkLabel: 'OpenAI SDK (Responses)',
    baseUrl: 'https://router.requesty.ai/v1',
    showBaseUrl: true,
    // Requesty routing policies are addressed like models: set the technical
    // name to `policy/<policy-name>` and the router applies that policy's
    // fallback chain. Policies also appear in Requesty's /v1/models listing,
    // so the autocomplete surfaces them automatically.
  },
  {
    // OpenAI-compatible gateway (formerly UberLLM; api.uberllm.dev still
    // answers). One key covers its catalogue of `vendor/model` ids, which its
    // /models listing returns in the shape the autocomplete already reads.
    // Not official OpenAI, so the system message keeps its usual first place.
    id: 'martllm',
    label: 'MartLLM',
    provider: 'martllm',
    adapter: 'openai',
    sdkLabel: 'OpenAI SDK',
    baseUrl: 'https://api.martllm.com/v1',
    showBaseUrl: true,
  },
  {
    id: 'xai',
    label: 'X.ai',
    provider: 'xai',
    adapter: 'openai',
    sdkLabel: 'OpenAI SDK',
    baseUrl: 'https://api.x.ai/v1',
    showBaseUrl: true,
  },
  {
    id: 'ollama',
    label: 'Ollama',
    provider: 'ollama',
    adapter: 'openai',
    sdkLabel: 'OpenAI SDK',
    baseUrl: 'http://localhost:11434/v1',
    showBaseUrl: true,
  },
  {
    id: 'litellm',
    label: 'LiteLLM',
    provider: 'litellm',
    adapter: 'openai-responses',
    sdkLabel: 'OpenAI Responses SDK (via LiteLLM Proxy)',
    baseUrl: 'http://localhost:4000/v1',
    showBaseUrl: true,
  },
  {
    id: 'litellm-chat-completions',
    label: 'LiteLLM Chat Completions',
    provider: 'litellm',
    adapter: 'openai',
    sdkLabel: 'OpenAI SDK (via LiteLLM Proxy)',
    baseUrl: 'http://localhost:4000/v1',
    showBaseUrl: true,
  },
  {
    id: 'gemini-openai',
    label: 'Gemini (OpenAI Format)',
    provider: 'gemini',
    adapter: 'openai',
    sdkLabel: 'OpenAI SDK',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    showBaseUrl: true,
  },
  {
    id: 'gemini-native',
    label: 'Gemini (Native)',
    provider: 'gemini',
    adapter: 'gemini',
    sdkLabel: 'GenAI SDK',
    baseUrl: '',
    showBaseUrl: false,
    supportsModelDiscovery: true,
    defaultModels: GEMINI_NATIVE_FALLBACK_MODELS,
  },
  {
    id: 'anthropic-openai',
    label: 'Anthropic (OpenAI Format)',
    provider: 'anthropic',
    adapter: 'openai',
    sdkLabel: 'OpenAI SDK',
    baseUrl: 'https://api.anthropic.com/v1/',
    showBaseUrl: true,
  },
  {
    id: 'anthropic-native',
    label: 'Anthropic (Native)',
    provider: 'anthropic',
    adapter: 'anthropic',
    sdkLabel: 'Anthropic SDK',
    baseUrl: '',
    // The native SDK defaults to api.anthropic.com when this is blank, but it
    // also supports Anthropic-compatible endpoints such as Microsoft Foundry.
    // Keep the field editable so a custom URL loaded from models.json is not a
    // runtime-only setting that the connection modal cannot maintain.
    showBaseUrl: true,
    // Native Anthropic endpoints do not expose the OpenAI-compatible /models
    // discovery route used by the modal. Foundry also omits the Models API.
    supportsModelDiscovery: false,
    defaultModels: [
      'claude-opus-4-8',
      'claude-sonnet-4-6',
      'claude-haiku-4-5-20251001',
      'claude-fable-5',
    ],
  },
  {
    id: 'claude-subscription',
    label: 'Claude Subscription',
    provider: 'claude-subscription',
    adapter: 'claude-cli',
    sdkLabel: 'Claude CLI',
    baseUrl: '',
    showBaseUrl: false,
    // The Agent SDK accepts model aliases as well as full ids.
    defaultModels: ['opus', 'sonnet', 'haiku', 'fable'],
  },
  {
    id: 'codex',
    label: 'Codex (OpenAI)',
    provider: 'codex',
    adapter: 'codex-cli',
    sdkLabel: 'Codex SDK',
    baseUrl: '',
    showBaseUrl: false,
    supportsModelDiscovery: true,
    // No static catalogue: preserve manually entered/saved IDs during outages.
    defaultModels: [],
  },
  {
    id: 'antigravity-cli',
    label: 'Antigravity CLI (Google)',
    provider: 'antigravity-cli',
    adapter: 'antigravity-cli',
    sdkLabel: 'Antigravity CLI',
    baseUrl: '',
    showBaseUrl: false,
    supportsModelDiscovery: true,
    defaultModels: [...ANTIGRAVITY_CLI_MODELS],
  },
  {
    // A model of another machine of the fleet. Only "Use here" on the Fleet page makes one, so the model dialog
    // offers this profile only for such a model, without an address to edit (#1954).
    id: 'fleet',
    label: 'Fleet',
    provider: 'fleet',
    adapter: 'fleet',
    sdkLabel: 'Fleet',
    baseUrl: '',
    showBaseUrl: false,
    supportsModelDiscovery: false,
  },
  {
    // An outside agent. Only connecting one makes it, so the model dialog offers this profile only for such a model.
    id: 'a2a',
    label: 'Outside agent',
    provider: 'a2a',
    adapter: 'a2a',
    sdkLabel: 'A2A',
    baseUrl: '',
    showBaseUrl: false,
    supportsModelDiscovery: false,
  },
  {
    id: 'openai',
    label: 'OpenAI ChatCompletions (Legacy)',
    provider: 'openai',
    adapter: 'openai',
    sdkLabel: 'OpenAI SDK',
    baseUrl: 'https://api.openai.com/v1',
    showBaseUrl: true,
  },
];

/** Resolve the profile that best matches a stored model's provider + adapter. */
export function getProviderProfile(
  provider?: ModelProvider,
  adapter?: ModelAdapter
): ProviderProfile {
  const wantProvider = provider || 'openai';
  const wantAdapter = resolveModelAdapter(provider, adapter);
  return (
    PROVIDER_PROFILES.find(p => p.provider === wantProvider && p.adapter === wantAdapter) ||
    PROVIDER_PROFILES.find(p => p.provider === wantProvider) ||
    PROVIDER_PROFILES.find(p => p.id === 'openai')!
  );
}

/** Look up a profile by its dropdown id. */
export function getProviderProfileById(id: string): ProviderProfile | undefined {
  return PROVIDER_PROFILES.find(p => p.id === id);
}
