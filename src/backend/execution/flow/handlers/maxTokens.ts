import { normalizeMaxTokens } from '@/shared/types/model/model';
import type { Model } from '@/shared/types/model';
import { getModelConfigurationCapabilities, resolveModelAdapter, type ModelAdapter } from '@/shared/types/model/provider';
import { claudeTakesEffort, isOpenAiReasoningModel } from '@/shared/types/model/modelGenerations';
import { anthropicDefaultMaxTokens, thinkingRoomTokens } from '@/backend/services/model/adapters/anthropicOutputCap';

/**
 * Resolve the effective per-completion output-token cap for a Process-node
 * model call.
 *
 * Precedence (flow-execution path): per-node override → bound-model setting →
 * adapter default. Unlike `maxTurns`, there is NO numeric system default for
 * tokens: when both the node override and the model setting are unset (or
 * invalid), this returns `undefined` so the adapter's own default remains
 * authoritative (OpenAI/Gemini send no cap; Anthropic uses its documented
 * fallback). Each level is validated with `normalizeMaxTokens` (empty / 0 /
 * negative / non-finite → ignored and falls through; positive float → floored
 * int), mirroring the Model-settings UI parsing and the wire precedence added
 * in #173.
 *
 * @param nodeOverride Per-Process-node override (ProcessNodeProperties.maxTokens).
 * @param modelSetting Bound model's configured cap (Model.maxTokens).
 * @param providerDefault What the provider is sent when nothing is configured,
 * for providers that require a cap. Resolving it here lets the input budget
 * reserve the same room the request asks for. Kept to a quarter of a known
 * context window, so a small window is not spent on output.
 */
export function resolveEffectiveMaxTokens(
  nodeOverride?: number,
  modelSetting?: number,
  contextWindow?: number,
  providerDefault?: number,
): number | undefined {
  const explicit = normalizeMaxTokens(nodeOverride);
  if (explicit !== undefined) return explicit;
  const configured = normalizeMaxTokens(modelSetting);
  // Older discovery could carry a different model's output ceiling into a
  // router whose catalogue has no output limit. Recover that impossible
  // model-level default while respecting deliberate per-node overrides.
  if (configured !== undefined && Number.isFinite(contextWindow) && contextWindow! > 0 && configured >= contextWindow!) {
    return Math.max(1, Math.floor(contextWindow! / 4));
  }
  if (configured !== undefined || providerDefault === undefined) return configured;
  return Number.isFinite(contextWindow) && contextWindow! > 0
    ? Math.min(providerDefault, Math.max(1, Math.floor(contextWindow! / 4)))
    : providerDefault;
}

/**
 * The cap a call sends, and whether it is a provider default nobody configured.
 * Anthropic needs a cap on every request and counts thinking inside it, so its
 * default follows the thinking level; resolving it here keeps the input budget
 * and the request in agreement.
 */
export function resolveOutputCap(input: {
  nodeOverride?: number;
  modelSetting?: number;
  requestCeiling?: number;
  contextWindow?: number;
  adapter?: ModelAdapter;
  reasoningEffort?: Model['reasoningEffort'];
  modelName?: string;
}): { maxTokens: number | undefined; isDefault: boolean } {
  const providerDefault = input.adapter === 'anthropic' ? anthropicDefaultMaxTokens(input.reasoningEffort, input.modelName) : undefined;
  const resolved = resolveEffectiveMaxTokens(input.nodeOverride, input.modelSetting, input.contextWindow, providerDefault);
  const requestCeiling = normalizeMaxTokens(input.requestCeiling);
  const maxTokens = requestCeiling === undefined ? resolved : resolved === undefined ? requestCeiling : Math.min(resolved, requestCeiling);
  const configured = normalizeMaxTokens(input.nodeOverride) !== undefined
    || normalizeMaxTokens(input.modelSetting) !== undefined
    || requestCeiling !== undefined;
  return { maxTokens, isDefault: maxTokens !== undefined && !configured };
}

const REASONING_PARAMETERS = ['reasoning', 'include_reasoning'];

/** True when the model's reasoning counts inside the output cap a request sends. */
function thinksInsideOutputCap(model: Pick<Model, 'provider' | 'adapter' | 'name' | 'reasoningEffort' | 'thinkingLevel' | 'supportedParameters'>): boolean {
  const capabilities = getModelConfigurationCapabilities(model.provider, model.adapter, model.name);
  const hasActiveEffort = Boolean(model.reasoningEffort && model.reasoningEffort !== 'off' && model.reasoningEffort !== 'none');
  const hasNativeEffort = Boolean(capabilities.effortLevels?.length && !capabilities.customEffortConfig);
  return Boolean(hasActiveEffort || model.thinkingLevel || hasNativeEffort || capabilities.thinkingLevels?.length
    || claudeTakesEffort(model.name) || isOpenAiReasoningModel(model.name)
    || model.supportedParameters?.some(parameter => REASONING_PARAMETERS.includes(parameter)));
}

/**
 * The output cap for one of FLUJO's own calls on the side: a decision, a
 * summary, a question of an agent test. `answerTokens` is the room the answer
 * needs. A model that thinks inside the cap also gets the room its thinking
 * level needs, as the Process-step default does, so it does not come back empty
 * (#1701); the cap is never below the answer's room. A cap the user set for
 * replies does not apply here: it is for answers people read, not FLUJO's
 * internal calls. Callers pass `outputCapIsDefault` so a reply that still ends
 * at the cap is retried with a larger one.
 */
export function internalOutputCap(
  model: Pick<Model, 'provider' | 'adapter' | 'name' | 'reasoningEffort' | 'thinkingLevel' | 'supportedParameters' | 'contextWindow'>,
  answerTokens: number,
): number {
  if (!thinksInsideOutputCap(model)) return answerTokens;
  const thinkingRoom = resolveModelAdapter(model.provider, model.adapter) === 'anthropic'
    ? anthropicDefaultMaxTokens(model.reasoningEffort, model.name)
    : thinkingRoomTokens(model.reasoningEffort ?? model.thinkingLevel);
  const room = Math.max(answerTokens, thinkingRoom);
  const window = model.contextWindow;
  return Number.isFinite(window) && window! > 0 ? Math.max(answerTokens, Math.min(room, Math.floor(window! / 4))) : room;
}
