import {
    GeminiThinkingLevel,
    ModelProvider,
    ModelAdapter,
    ModelReasoningEffort,
    ModelServiceTier,
    OpenAiReasoningEffortWire,
} from './provider';

/**
 * A step's tool-round limit, or undefined for none. There is no default: a step
 * works for as long as it makes progress, for days if it must. Only a limit its
 * author set on the step or the model counts. Loops without progress are
 * stopped by the run guard (passes without tool work) and the repeated-call
 * guard, never by counting rounds.
 */
export function roundLimit(value: unknown): number | undefined {
  const limit = typeof value === 'number' ? value : Number.NaN;
  return Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : undefined;
}

/**
 * Normalize a candidate max-output-tokens value to a positive integer, or
 * `undefined` when it is unset / non-positive / non-finite. Used to build the
 * `explicit request > per-model > adapter default` precedence chain in one
 * consistent place (mirrors the Model settings UI parsing). `0` (the wire
 * parser's "absent" sentinel) and negatives collapse to `undefined` so they
 * don't shadow a lower-precedence value.
 */
export function normalizeMaxTokens(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) && value > 0
        ? Math.floor(value)
        : undefined;
}

export interface Model {
    /** The AI that answers instead while this one cannot, for example when its plan is used up. */
    standInId?: string;
    /** A reusable ordered routing alias backed by existing workspace models. */
    fallbackPolicy?: import('./fallbackPolicy').ModelFallbackPolicy;
    /** Set on a model of another machine that "Use here" made usable here (provider `fleet`, #1954). */
    fleet?: import('@/shared/fleetModels').FleetModelOrigin;
    /** Set on an outside agent that the person connected (provider `a2a`). */
    a2a?: import('@/shared/a2aModels').A2AModelOrigin;
    /**
     * Opaque reference to an upstream credential held by the execution owner.
     * This is not a credential or a grant to send: an owner-issued model-step
     * context and owner transport are required for every provider request.
     * Bound models must persist with an empty ApiKey.
     */
    ownerCredentialBinding?: { ownerId: string; credentialId: string };
    id: string;
    name: string;
    displayName?: string;
    /** The name for programs, set by FLUJO when another model already has this display name. See `withApiNames`. */
    apiName?: string;
    description?: string;
    ApiKey: string;
    /** The service does not accept the key this AI has now. FLUJO says so when it lists the AIs; it is never saved. */
    keyRefused?: boolean;
    baseUrl?: string;
    /** The host an Ollama passes the questions to this AI on to, for example its own cloud. Its name does not always tell. */
    passedOnTo?: string;
    /** Azure OpenAI data-plane API version (for example `2024-10-21`). */
    azureApiVersion?: string;
    provider?: ModelProvider;
    /**
     * Which completion adapter/SDK drives this model. Optional for backward
     * compatibility: models saved before this field existed are treated as
     * 'openai' (the OpenAI-compatible path), which is how they always behaved.
     */
    adapter?: ModelAdapter;
    promptTemplate?: string;
    /**
     * How much of FLUJO's own guidance the model gets (#1701). Unset is
     * automatic; see `resolveModelGuidance` in guidance.ts. Never packaged.
     */
    guidance?: import('./guidanceChoice').GuidanceChoice;
    // New fields
    reasoningSchema?: string;
    temperature?: string;
    /**
     * Provider-specific reasoning depth. Mapped to OpenAI `reasoning_effort`
     * (and/or `chat_template_kwargs.reasoning_effort` on vLLM), Anthropic/Claude
     * `effort`, or Codex `modelReasoningEffort`.
     */
    reasoningEffort?: ModelReasoningEffort;
    /**
     * Optional per-model allowlist of accepted `reasoningEffort` values for
     * OpenAI-compatible endpoints (e.g. `['off', 'low', 'high', 'xhigh']`).
     * When set, the UI offers only these values and save-time validation rejects
     * anything outside this list (#1796).
     */
    reasoningEffortOptions?: string[];
    /**
     * Optional per-model wire placement for OpenAI-compatible `reasoningEffort`
     * (#1796). Defaults to `'reasoning_effort'`; choose `'chat_template_kwargs'`
     * or `'both'` for vLLM / chat-template servers.
     */
    reasoningEffortWire?: OpenAiReasoningEffortWire;
    /** Gemini 3+ qualitative thinking depth. */
    thinkingLevel?: GeminiThinkingLevel;
    /**
     * Gemini 2.5 thinking-token budget. -1 asks Gemini to choose dynamically;
     * 0 disables thinking where that model allows it.
     */
    thinkingBudget?: number;
    /** Codex processing tier (standard/default or priority/Fast). */
    serviceTier?: ModelServiceTier;
    functionCallingSchema?: string;
    /**
     * The model's context window in tokens (as advertised by the provider).
     * Optional metadata: when set, the chat shows a context-usage meter for
     * conversations whose active node runs this model (provider-reported
     * prompt tokens vs. this limit).
     */
    contextWindow?: number;
    /**
     * Capability metadata discovered from the provider's model catalogue.
     * `supportsTools` is intentionally optional: false means explicitly
     * unsupported, while undefined means the provider did not tell us.
     */
    supportsTools?: boolean;
    supportedParameters?: string[];
    inputModalities?: string[];
    outputModalities?: string[];
    /** Explicit tri-state image-input capability used by visual compaction. */
    visionInputCapability?: 'supported' | 'unsupported' | 'unknown';
    /**
     * Upper bound on agentic turns for self-orchestrating adapters (e.g. the
     * Claude subscription / Agent SDK path). A Process node can override this
     * per-node. Unset = no limit.
     */
    maxTurns?: number;
    /**
     * Optional per-model default upper bound on tokens the provider may generate
     * for a single completion. Precedence: an explicit request `max_tokens`
     * overrides this; when neither is set the adapter decides (OpenAI/Gemini send
     * no cap; Anthropic sends room for thinking, 8192 only for an older model
     * without Effort). Unset = no per-model default.
     */
    maxTokens?: number;
    /**
     * Optional per-model override of the prompt-token figure at/above which
     * SUMMARIZING COMPACTION triggers pre-flight (issue #248). When unset the
     * trigger is derived from `contextWindow` minus the configured buffer.
     * Ignored for a Process node whose compaction is off.
     */
    compactionThreshold?: number;
    /** Optional 1–100 percent threshold; an absolute threshold takes precedence. */
    compactionThresholdPercent?: number;
    /**
     * Optional, user-assigned folder for organizing model cards (#71). Absent/empty
     * means "Ungrouped". Frontend-only organization — has no effect on the model.
     */
    folder?: string;
    /**
     * Optional favorite flag (#146, mirrors flows #120). When true the model floats
     * to the top of the Models dashboard and of every model picker. Additive and
     * optional: absence reads as "not a favorite". Frontend-only organization —
     * has no effect on the model.
     */
    favorite?: boolean;
  }

/** True for an AI that FLUJO knows to hold to a JSON schema by itself. */
export function modelHasStructuredOutput(model: Pick<Model, 'adapter' | 'supportedParameters'>): boolean {
  return model.adapter === 'codex-cli'
    || ((!model.adapter || model.adapter === 'openai' || model.adapter === 'openai-responses')
      && Boolean(model.supportedParameters?.includes('structured_outputs')));
}

/** Treat even a malformed loaded binding as protected so it cannot fall back
 * to a local key, native adapter, or ordinary provider transport. */
export function isOwnerCredentialBoundModel(model: Model): boolean {
    return model.ownerCredentialBinding !== undefined;
}

export function validateOwnerCredentialBinding(model: Model): string | undefined {
    if (!isOwnerCredentialBoundModel(model)) return undefined;
    const binding = model.ownerCredentialBinding as unknown;
    if (!binding || typeof binding !== 'object' || Array.isArray(binding) ||
        Object.keys(binding).length !== 2 ||
        typeof (binding as { ownerId?: unknown }).ownerId !== 'string' ||
        !(binding as { ownerId: string }).ownerId.trim() ||
        typeof (binding as { credentialId?: unknown }).credentialId !== 'string' ||
        !(binding as { credentialId: string }).credentialId.trim()) {
        return 'Owner credential binding is invalid';
    }
    if (model.ApiKey !== '') return 'Owner-bound models must have an empty API key';
    if (model.fallbackPolicy) return 'Owner-bound models cannot use fallback policies';
    if (model.adapter && model.adapter !== 'openai') return 'Owner-bound models require the OpenAI-compatible adapter';
    return undefined;
}
