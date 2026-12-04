import { normalizeMaxTokens } from '@/shared/types/model/model';
import type { Model } from '@/shared/types/model';
import type { ModelAdapter } from '@/shared/types/model/provider';
import { anthropicDefaultMaxTokens } from '@/backend/services/model/adapters/anthropicOutputCap';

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
  contextWindow?: number;
  adapter?: ModelAdapter;
  reasoningEffort?: Model['reasoningEffort'];
}): { maxTokens: number | undefined; isDefault: boolean } {
  const providerDefault = input.adapter === 'anthropic' ? anthropicDefaultMaxTokens(input.reasoningEffort) : undefined;
  const maxTokens = resolveEffectiveMaxTokens(input.nodeOverride, input.modelSetting, input.contextWindow, providerDefault);
  const configured = normalizeMaxTokens(input.nodeOverride) !== undefined || normalizeMaxTokens(input.modelSetting) !== undefined;
  return { maxTokens, isDefault: maxTokens !== undefined && !configured };
}
