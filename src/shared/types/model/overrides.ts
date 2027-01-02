import { normalizeMaxTokens, type Model } from './model';
import { isOpenAiReasoningModel } from './modelGenerations';
import {
  getModelConfigurationCapabilities,
  isOpenAiCompatibleAdapter,
  resolveModelAdapter,
  type GeminiThinkingLevel,
  type ModelConfigurationCapabilities,
  type ModelReasoningEffort,
  type ModelServiceTier,
} from './provider';

/**
 * Per-conversation generation overrides (Quick Chat composer controls).
 * Any omitted field inherits the selected model's configured default.
 */
export interface ConversationModelOverrides {
  reasoningEffort?: ModelReasoningEffort;
  thinkingLevel?: GeminiThinkingLevel;
  serviceTier?: ModelServiceTier;
  temperature?: number;
  maxTokens?: number;
}

/** What the step of an agent sets for its AI, with what the chat sets instead of it. */
export function withOverridesOfStep(
  step: ConversationModelOverrides | undefined,
  chat: ConversationModelOverrides | undefined,
): ConversationModelOverrides | undefined {
  const { reasoningEffort, thinkingLevel, serviceTier, temperature } = step ?? {};
  const effort = typeof reasoningEffort === 'string' ? reasoningEffort.trim() : '';
  const all: ConversationModelOverrides = {
    ...(effort ? { reasoningEffort: effort as ModelReasoningEffort } : {}),
    ...(thinkingLevel ? { thinkingLevel } : {}),
    ...(serviceTier ? { serviceTier } : {}),
    ...(typeof temperature === 'number' ? { temperature } : {}),
    ...chat,
  };
  return Object.keys(all).length > 0 ? all : chat;
}

const VALID_EFFORTS = new Set<string>([
  'off',
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
]);

const VALID_THINKING_LEVELS = new Set<GeminiThinkingLevel>([
  'minimal',
  'low',
  'medium',
  'high',
]);

const VALID_SERVICE_TIERS = new Set<ModelServiceTier>(['default', 'priority']);

export type ValidateOverridesResult =
  | { ok: true; value: ConversationModelOverrides | undefined }
  | { ok: false; error: string };

/**
 * Validate raw JSON input for conversation model overrides before capability
 * filtering. Accepts `null` or `{}` to clear all overrides.
 */
export function validateConversationModelOverrides(raw: unknown): ValidateOverridesResult {
  if (raw === null || raw === undefined) {
    return { ok: true, value: undefined };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'modelOverrides must be an object or null' };
  }
  const record = raw as Record<string, unknown>;
  const out: ConversationModelOverrides = {};

  if (record.reasoningEffort !== undefined && record.reasoningEffort !== null && record.reasoningEffort !== '') {
    if (typeof record.reasoningEffort !== 'string' || !VALID_EFFORTS.has(record.reasoningEffort as ModelReasoningEffort)) {
      return { ok: false, error: 'Invalid reasoningEffort override' };
    }
    out.reasoningEffort = record.reasoningEffort as ModelReasoningEffort;
  }

  if (record.thinkingLevel !== undefined && record.thinkingLevel !== null && record.thinkingLevel !== '') {
    if (typeof record.thinkingLevel !== 'string' || !VALID_THINKING_LEVELS.has(record.thinkingLevel as GeminiThinkingLevel)) {
      return { ok: false, error: 'Invalid thinkingLevel override' };
    }
    out.thinkingLevel = record.thinkingLevel as GeminiThinkingLevel;
  }

  if (record.serviceTier !== undefined && record.serviceTier !== null && record.serviceTier !== '') {
    if (typeof record.serviceTier !== 'string' || !VALID_SERVICE_TIERS.has(record.serviceTier as ModelServiceTier)) {
      return { ok: false, error: 'Invalid serviceTier override' };
    }
    out.serviceTier = record.serviceTier as ModelServiceTier;
  }

  if (record.temperature !== undefined && record.temperature !== null && record.temperature !== '') {
    const parsed = typeof record.temperature === 'number'
      ? record.temperature
      : typeof record.temperature === 'string'
        ? Number(record.temperature)
        : NaN;
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 2) {
      return { ok: false, error: 'Invalid temperature override' };
    }
    out.temperature = parsed;
  }

  if (record.maxTokens !== undefined && record.maxTokens !== null && record.maxTokens !== '') {
    const parsed = typeof record.maxTokens === 'number'
      ? record.maxTokens
      : typeof record.maxTokens === 'string'
        ? Number(record.maxTokens)
        : NaN;
    const normalized = normalizeMaxTokens(parsed);
    if (normalized === undefined) {
      return { ok: false, error: 'maxTokens override must be a positive integer' };
    }
    out.maxTokens = normalized;
  }

  return { ok: true, value: Object.keys(out).length > 0 ? out : undefined };
}

function sharedLevels<Level>(lists: Array<Level[] | undefined>): Level[] | undefined {
  const offered = lists.filter((list): list is Level[] => list !== undefined);
  const shared = offered[0]?.filter((level) => offered.every((list) => list.includes(level)));
  return shared?.length ? shared : undefined;
}

/**
 * The settings a person can change for `model` in a chat. A fallback group has
 * a setting when one of its members has it, with only the levels and the range
 * that all members with that setting accept, so a choice holds whichever
 * member answers.
 */
export function getConversationModelCapabilities(model: Model, models: Model[]): ModelConfigurationCapabilities {
  if (!model.fallbackPolicy) {
    return getModelConfigurationCapabilities(model.provider, model.adapter, model.name, model.reasoningEffortOptions);
  }
  const members = model.fallbackPolicy.modelIds
    .flatMap((id) => models.find((candidate) => candidate.id === id) ?? [])
    .map((member) => getModelConfigurationCapabilities(member.provider, member.adapter, member.name, member.reasoningEffortOptions));
  const ranges = members.flatMap((member) => member.creativity ?? []);
  const effortLevels = sharedLevels(members.map((member) => member.effortLevels));
  const thinkingLevels = sharedLevels(members.map((member) => member.thinkingLevels));
  return {
    ...(ranges.length ? {
      creativity: {
        min: Math.max(...ranges.map((range) => range.min)),
        max: Math.min(...ranges.map((range) => range.max)),
        step: Math.max(...ranges.map((range) => range.step)),
      },
    } : {}),
    ...(effortLevels ? { effortLevels } : {}),
    ...(thinkingLevels ? { thinkingLevels } : {}),
    ...(members.some((member) => member.priority) ? { priority: true } : {}),
    maxOutputTokens: members.some((member) => member.maxOutputTokens),
  };
}

/**
 * Narrow overrides to the settings actually supported by `model`.
 * For a fallback policy (which dispatches heterogeneous member models), all
 * syntactically valid overrides are kept and filtered per member at dispatch.
 */
export function sanitizeConversationModelOverrides(
  overrides: ConversationModelOverrides | undefined,
  model: Pick<Model, 'provider' | 'adapter' | 'name' | 'fallbackPolicy' | 'reasoningEffortOptions'> | null | undefined,
): ConversationModelOverrides | undefined {
  if (!overrides || typeof overrides !== 'object') return undefined;
  const caps = !model || model.fallbackPolicy
    ? null
    : getModelConfigurationCapabilities(model.provider, model.adapter, model.name ?? '', model.reasoningEffortOptions);

  const out: ConversationModelOverrides = {};

  if (overrides.reasoningEffort !== undefined) {
    if (!caps || caps.effortLevels?.includes(overrides.reasoningEffort)) {
      out.reasoningEffort = overrides.reasoningEffort;
    }
  }

  if (overrides.thinkingLevel !== undefined) {
    if (!caps || caps.thinkingLevels?.includes(overrides.thinkingLevel)) {
      out.thinkingLevel = overrides.thinkingLevel;
    }
  }

  if (overrides.serviceTier !== undefined) {
    if (!caps || caps.priority) {
      out.serviceTier = overrides.serviceTier;
    }
  }

  if (overrides.temperature !== undefined) {
    if (
      typeof overrides.temperature === 'number'
      && Number.isFinite(overrides.temperature)
      && (
        !caps
        || (
          caps.creativity !== undefined
          && overrides.temperature >= caps.creativity.min
          && overrides.temperature <= caps.creativity.max
        )
      )
    ) {
      out.temperature = overrides.temperature;
    }
  }

  if (overrides.maxTokens !== undefined) {
    const normalized = normalizeMaxTokens(overrides.maxTokens);
    if (normalized !== undefined && (!caps || caps.maxOutputTokens)) {
      out.maxTokens = normalized;
    }
  }

  return Object.keys(out).length > 0 ? out : undefined;
}

const ALL_LEVELS: readonly string[] = [...VALID_EFFORTS];

function nearestLevel<Level extends string>(levels: readonly Level[], asked: string): Level | undefined {
  const same = levels.find((level) => level === asked);
  if (same || !ALL_LEVELS.includes(asked)) return same;
  const distance = (level: Level) => Math.abs(ALL_LEVELS.indexOf(level) - ALL_LEVELS.indexOf(asked));
  return levels.filter((level) => ALL_LEVELS.includes(level)).sort((a, b) => distance(a) - distance(b))[0];
}

/**
 * How much a program wants the AI to think, as the nearest level this AI has.
 * Nothing when FLUJO does not know that the AI has levels: an OpenAI-compatible
 * service that has none refuses a request with one.
 */
export function overridesForEffort(model: Model, asked: string): ConversationModelOverrides | undefined {
  const { effortLevels, thinkingLevels } = getModelConfigurationCapabilities(
    model.provider, model.adapter, model.name, model.reasoningEffortOptions,
  );
  const thinkingLevel = nearestLevel(thinkingLevels ?? [], asked);
  if (thinkingLevel) return { thinkingLevel };
  const adapter = resolveModelAdapter(model.provider, model.adapter);
  const isKnownToThink = !(isOpenAiCompatibleAdapter(adapter) || adapter === 'openrouter-agent')
    || Boolean(model.reasoningEffortOptions?.length)
    || isOpenAiReasoningModel(model.name)
    || model.supportedParameters?.some((parameter) => parameter === 'reasoning' || parameter === 'reasoning_effort');
  const reasoningEffort = isKnownToThink ? nearestLevel(effortLevels ?? [], asked) : undefined;
  return reasoningEffort ? { reasoningEffort } : undefined;
}

/**
 * Return a shallow copy of `model` with capability-compatible conversation
 * overrides applied. Never mutates `model` (safe on frozen catalog admissions).
 */
export function applyModelOverrides(
  model: Model,
  overrides?: ConversationModelOverrides,
): Model {
  if (!overrides || model.fallbackPolicy) return model;
  const sanitized = sanitizeConversationModelOverrides(overrides, model);
  if (!sanitized) return model;
  return {
    ...model,
    ...(sanitized.reasoningEffort !== undefined ? { reasoningEffort: sanitized.reasoningEffort } : {}),
    ...(sanitized.thinkingLevel !== undefined ? { thinkingLevel: sanitized.thinkingLevel } : {}),
    ...(sanitized.serviceTier !== undefined ? { serviceTier: sanitized.serviceTier } : {}),
    ...(sanitized.temperature !== undefined ? { temperature: String(sanitized.temperature) } : {}),
    ...(sanitized.maxTokens !== undefined ? { maxTokens: sanitized.maxTokens } : {}),
  };
}
