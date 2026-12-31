import { modelHasStructuredOutput } from '@/backend/execution/flow/helperAgents/startHelper';
import { getHarnessExecution } from '@/backend/services/harness/executionScope';
import {
  ignoredParamsOfThinking,
  mustAnswerInJson,
  withWordsForModel,
  type RequestedAnthropicThinking,
  type RequestedResponseFormat,
  type RequestedThinking,
} from '@/shared/requestSettings';
import type { Model } from '@/shared/types/model';
import {
  claudeHasStructuredOutput,
  claudeTakesEffort,
  claudeTakesThinkingBudget,
  claudeThinksAdaptively,
  isOpenAiReasoningModel,
} from '@/shared/types/model/modelGenerations';
import {
  getModelConfigurationCapabilities,
  normalizeReasoningEffortOptions,
  resolveModelAdapter,
  type GeminiThinkingLevel,
  type KnownModelReasoningEffort,
  type ModelAdapter,
  type ModelReasoningEffort,
} from '@/shared/types/model/provider';
import { isRecord, propertyOf } from '@/shared/utils/records';
import { createLogger } from '@/utils/logger';
import { isAntigravityProblem } from './antigravityAcpErrors';
import { resolveCompletionAdapterRoute } from './completionRoute';
import { isContextOverflowText } from './contextOverflow';
import { resolveOpenRouterMediaRoute } from './openrouterMediaRouting';
import type { CompletionAdapter, CompletionInput, CompletionResult, ModelStreamDelta } from './types';

const log = createLogger('backend/services/model/adapters/requestCapabilities');

const REASONING_PARAMETERS = new Set(['reasoning', 'include_reasoning', 'reasoning_effort']);

const EFFORT_RANKS: Readonly<Record<string, number>> = {
  off: 0,
  none: 0,
  minimal: 1,
  low: 2,
  medium: 3,
  high: 4,
  xhigh: 5,
  max: 6,
  ultra: 7,
};

const rejectedThinkingModels = new Set<string>();
const knownModelEffortLevels = new Map<string, readonly string[]>();

function thinkingModelKey(model: Pick<Model, 'provider' | 'adapter' | 'baseUrl' | 'name'>): string {
  const adapter = resolveModelAdapter(model.provider, model.adapter);
  return `${model.provider ?? 'openai'}|${adapter}|${model.baseUrl ?? ''}|${model.name}`;
}

export function __resetRequestCapabilityNegotiation(): void {
  rejectedThinkingModels.clear();
  knownModelEffortLevels.clear();
}

function hasReasoningParameter(supportedParameters: readonly string[] | undefined): boolean {
  return Boolean(supportedParameters?.some(parameter => REASONING_PARAMETERS.has(parameter)));
}

export function budgetToEffort(budgetTokens: number): KnownModelReasoningEffort {
  if (budgetTokens <= 2048) return 'low';
  if (budgetTokens <= 8192) return 'medium';
  if (budgetTokens <= 24576) return 'high';
  return 'xhigh';
}

export function nearestEffortLevel(requested: string, allowed: readonly string[]): string | undefined {
  const trimmed = requested.trim();
  if (!trimmed || allowed.length === 0) return undefined;
  const lower = trimmed.toLowerCase();
  const exact = allowed.find(option => option.toLowerCase() === lower);
  if (exact) return exact;
  const targetRank = EFFORT_RANKS[lower];
  if (targetRank === undefined) return undefined;
  let best: string | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  let bestRank = -1;
  for (const option of allowed) {
    const rank = EFFORT_RANKS[option.toLowerCase()];
    if (rank === undefined) continue;
    const distance = Math.abs(rank - targetRank);
    if (distance < bestDistance || (distance === bestDistance && rank > bestRank)) {
      best = option;
      bestDistance = distance;
      bestRank = rank;
    }
  }
  return best;
}

function rawEffortOf(
  requested: RequestedThinking,
  fallbackAdaptiveEffort: string | undefined,
): string {
  if (requested.kind === 'effort') return requested.effort;
  if (requested.thinking.type === 'disabled') return 'none';
  if (requested.effort) return requested.effort;
  if (requested.thinking.type === 'enabled') return budgetToEffort(requested.thinking.budget_tokens);
  return fallbackAdaptiveEffort || 'medium';
}

function modelKnowsOpenAiEffort(model: Model): boolean {
  const custom = normalizeReasoningEffortOptions(model.reasoningEffortOptions);
  if (custom.ok && custom.value?.length) return true;
  if (typeof model.reasoningEffort === 'string' && model.reasoningEffort.trim()) return true;
  if (model.supportedParameters !== undefined) {
    return hasReasoningParameter(model.supportedParameters);
  }
  if (isOpenAiReasoningModel(model.name)) return true;
  if (
    model.provider === 'anthropic'
    || model.provider === 'openrouter'
    || model.provider === 'requesty'
    || model.provider === 'litellm'
  ) {
    return claudeTakesEffort(model.name) || claudeTakesThinkingBudget(model.name);
  }
  return false;
}

function modelKnowsOpenRouterAgentEffort(model: Model): boolean {
  if (model.supportedParameters !== undefined) {
    return hasReasoningParameter(model.supportedParameters);
  }
  if (typeof model.reasoningEffort === 'string' && model.reasoningEffort.trim()) return true;
  return (
    isOpenAiReasoningModel(model.name)
    || claudeTakesEffort(model.name)
    || claudeTakesThinkingBudget(model.name)
  );
}

export interface ResolvedThinkingState {
  model: Model;
  anthropicThinking?: RequestedAnthropicThinking;
  sentThinking: boolean;
  ignoredSettings: string[];
}

export function resolveRequestedThinking(
  model: Model,
  requested: RequestedThinking | undefined,
  maxTokens?: number,
): ResolvedThinkingState {
  if (!requested) return { model, sentThinking: false, ignoredSettings: [] };
  const allParams = ignoredParamsOfThinking(requested);
  if (resolveOpenRouterMediaRoute(model).useMediaRoute || rejectedThinkingModels.has(thinkingModelKey(model))) {
    return { model, sentThinking: false, ignoredSettings: allParams };
  }

  const resolvedAdapter = resolveModelAdapter(model.provider, model.adapter);
  if (resolvedAdapter === 'fleet' || resolvedAdapter === 'a2a') {
    return { model, sentThinking: false, ignoredSettings: allParams };
  }

  const caps = getModelConfigurationCapabilities(
    model.provider,
    model.adapter,
    model.name,
    model.reasoningEffortOptions,
  );

  if (resolvedAdapter === 'anthropic') {
    const takesEffort = Boolean(caps.effortLevels?.length);
    const adaptiveOnly = claudeThinksAdaptively(model.name);
    const takesBudget = !adaptiveOnly && (
      claudeTakesThinkingBudget(model.name)
      || (model.provider === 'openrouter' && hasReasoningParameter(model.supportedParameters))
    );

    if (requested.kind === 'effort') {
      const lower = requested.effort.trim().toLowerCase();
      if (lower === 'none' || lower === 'off') {
        if (!takesEffort && !adaptiveOnly && !takesBudget) {
          return { model, sentThinking: false, ignoredSettings: allParams };
        }
        return {
          model: { ...model, reasoningEffort: undefined },
          anthropicThinking: { type: 'disabled' },
          sentThinking: true,
          ignoredSettings: [],
        };
      }
      if (!takesEffort || !caps.effortLevels?.length) {
        return { model, sentThinking: false, ignoredSettings: allParams };
      }
      const mapped = nearestEffortLevel(requested.effort, caps.effortLevels);
      if (!mapped) return { model, sentThinking: false, ignoredSettings: allParams };
      return {
        model: { ...model, reasoningEffort: mapped as ModelReasoningEffort },
        sentThinking: true,
        ignoredSettings: [],
      };
    }

    const { thinking } = requested;
    if (thinking.type === 'disabled') {
      if (!takesEffort && !adaptiveOnly && !takesBudget) {
        return { model, sentThinking: false, ignoredSettings: allParams };
      }
      return {
        model: { ...model, reasoningEffort: undefined },
        anthropicThinking: { type: 'disabled' },
        sentThinking: true,
        ignoredSettings: requested.effortParam ? [requested.effortParam] : [],
      };
    }

    if (thinking.type === 'adaptive') {
      if (!takesEffort && !adaptiveOnly) {
        return { model, sentThinking: false, ignoredSettings: allParams };
      }
      if (!requested.effort) {
        return {
          model,
          anthropicThinking: { type: 'adaptive' },
          sentThinking: true,
          ignoredSettings: [],
        };
      }
      const lower = requested.effort.trim().toLowerCase();
      if (lower === 'none' || lower === 'off') {
        return {
          model: { ...model, reasoningEffort: undefined },
          anthropicThinking: { type: 'disabled' },
          sentThinking: true,
          ignoredSettings: [],
        };
      }
      const mapped = caps.effortLevels?.length ? nearestEffortLevel(requested.effort, caps.effortLevels) : undefined;
      if (!mapped) {
        return {
          model,
          anthropicThinking: { type: 'adaptive' },
          sentThinking: true,
          ignoredSettings: requested.effortParam ? [requested.effortParam] : [],
        };
      }
      return {
        model: { ...model, reasoningEffort: mapped as ModelReasoningEffort },
        anthropicThinking: { type: 'adaptive' },
        sentThinking: true,
        ignoredSettings: [],
      };
    }

    if (adaptiveOnly) {
      const levels = caps.effortLevels ?? ['low', 'medium', 'high', 'xhigh', 'max'];
      const explicitMapped = requested.effort ? nearestEffortLevel(requested.effort, levels) : undefined;
      const mapped = explicitMapped ?? nearestEffortLevel(budgetToEffort(thinking.budget_tokens), levels) ?? 'medium';
      return {
        model: { ...model, reasoningEffort: mapped as ModelReasoningEffort },
        anthropicThinking: { type: 'adaptive' },
        sentThinking: true,
        ignoredSettings: requested.effort && !explicitMapped && requested.effortParam ? [requested.effortParam] : [],
      };
    }

    if (takesBudget) {
      const budgetTokens = Math.max(1024, thinking.budget_tokens);
      if (typeof maxTokens === 'number' && maxTokens <= 1024) {
        if (requested.effort && takesEffort && caps.effortLevels?.length) {
          const mapped = nearestEffortLevel(requested.effort, caps.effortLevels);
          if (mapped) {
            return {
              model: { ...model, reasoningEffort: mapped as ModelReasoningEffort },
              sentThinking: true,
              ignoredSettings: requested.thinkingParam ? [requested.thinkingParam] : [],
            };
          }
        }
        return { model, sentThinking: false, ignoredSettings: allParams };
      }
      if (requested.effort && takesEffort && caps.effortLevels?.length) {
        const mapped = nearestEffortLevel(requested.effort, caps.effortLevels);
        return {
          model: mapped ? { ...model, reasoningEffort: mapped as ModelReasoningEffort } : model,
          anthropicThinking: { type: 'enabled', budget_tokens: budgetTokens },
          sentThinking: true,
          ignoredSettings: !mapped && requested.effortParam ? [requested.effortParam] : [],
        };
      }
      return {
        model: takesEffort ? model : { ...model, reasoningEffort: undefined },
        anthropicThinking: { type: 'enabled', budget_tokens: budgetTokens },
        sentThinking: true,
        ignoredSettings: requested.effortParam ? [requested.effortParam] : [],
      };
    }

    return { model, sentThinking: false, ignoredSettings: allParams };
  }

  if (resolvedAdapter === 'gemini') {
    if (!caps.thinkingLevels?.length) {
      return { model, sentThinking: false, ignoredSettings: allParams };
    }
    const raw = rawEffortOf(requested, model.thinkingLevel);
    const mapped = nearestEffortLevel(raw, caps.thinkingLevels);
    if (!mapped) return { model, sentThinking: false, ignoredSettings: allParams };
    return {
      model: { ...model, thinkingLevel: mapped as GeminiThinkingLevel },
      sentThinking: true,
      ignoredSettings: [],
    };
  }

  let knowsEffort = false;
  let allowedLevels: readonly string[] = caps.effortLevels ?? [];
  const learnedLevels = knownModelEffortLevels.get(thinkingModelKey(model));
  if (learnedLevels !== undefined) {
    knowsEffort = learnedLevels.length > 0;
    allowedLevels = learnedLevels;
  } else if (resolvedAdapter === 'openrouter-agent') {
    knowsEffort = modelKnowsOpenRouterAgentEffort(model);
    allowedLevels = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
  } else if (caps.customEffortConfig) {
    knowsEffort = modelKnowsOpenAiEffort(model);
  } else {
    knowsEffort = Boolean(caps.effortLevels?.length);
  }

  if (!knowsEffort || allowedLevels.length === 0) {
    return { model, sentThinking: false, ignoredSettings: allParams };
  }

  const raw = rawEffortOf(requested, model.reasoningEffort);
  const mapped = nearestEffortLevel(raw, allowedLevels);
  if (!mapped) return { model, sentThinking: false, ignoredSettings: allParams };
  return {
    model: { ...model, reasoningEffort: mapped as ModelReasoningEffort },
    sentThinking: true,
    ignoredSettings: [],
  };
}

function withoutModelThinking(model: Model): Model {
  if (!model.reasoningEffort && !model.thinkingLevel && model.thinkingBudget === undefined) return model;
  return {
    ...model,
    reasoningEffort: undefined,
    thinkingLevel: undefined,
    thinkingBudget: undefined,
  };
}

function schemaOf(format: RequestedResponseFormat): Record<string, unknown> | undefined {
  return format.type === 'json_schema' ? format.json_schema.schema : undefined;
}

function messagesMentionJson(messages: CompletionInput['messages']): boolean {
  return /\bjson\b/i.test(JSON.stringify(messages));
}

function withFormatWords(
  resolvedAdapter: ModelAdapter,
  messages: CompletionInput['messages'],
  words: readonly string[],
): CompletionInput['messages'] {
  if (words.length === 0 || messages.length === 0) return messages;
  if (resolvedAdapter !== 'fleet') return withWordsForModel(messages, words);
  const note = words.join('\n\n');
  for (let index = messages.length - 1; index >= 0; index--) {
    const msg = messages[index];
    if (msg.role !== 'user') continue;
    const updated = typeof msg.content === 'string'
      ? { ...msg, content: msg.content ? `${msg.content}\n\n${note}` : note }
      : Array.isArray(msg.content)
        ? { ...msg, content: [...msg.content, { type: 'text' as const, text: note }] }
        : undefined;
    if (updated) {
      return [...messages.slice(0, index), updated, ...messages.slice(index + 1)];
    }
  }
  return withWordsForModel(messages, words);
}

interface ResolvedFormatState {
  messages: CompletionInput['messages'];
  responseFormat?: RequestedResponseFormat;
  outputSchema?: Record<string, unknown>;
  sentNativeFormat: boolean;
}

function resolveRequestedFormat(
  model: Model,
  messages: CompletionInput['messages'],
  responseFormat: RequestedResponseFormat,
  existingOutputSchema: Record<string, unknown> | undefined,
): ResolvedFormatState {
  const resolvedAdapter = resolveModelAdapter(model.provider, model.adapter);
  if (!resolveOpenRouterMediaRoute(model).useMediaRoute) {
    const azureStructured = resolvedAdapter === 'azure' && Boolean(model.supportedParameters?.includes('structured_outputs'));
    if (modelHasStructuredOutput(model) || azureStructured) {
      if (model.adapter === 'codex-cli') {
        if (responseFormat.type === 'json_schema') {
          return {
            messages,
            responseFormat: undefined,
            outputSchema: responseFormat.json_schema.schema,
            sentNativeFormat: true,
          };
        }
      } else {
        const ensuredMessages = responseFormat.type === 'json_object' && !messagesMentionJson(messages)
          ? withFormatWords(resolvedAdapter, messages, [mustAnswerInJson()])
          : messages;
        return {
          messages: ensuredMessages,
          responseFormat,
          outputSchema: existingOutputSchema,
          sentNativeFormat: true,
        };
      }
    } else if (
      resolvedAdapter === 'anthropic'
      && responseFormat.type === 'json_schema'
      && (claudeHasStructuredOutput(model.name) || Boolean(model.supportedParameters?.includes('structured_outputs')))
    ) {
      return {
        messages,
        responseFormat,
        outputSchema: existingOutputSchema,
        sentNativeFormat: true,
      };
    }
  }

  return {
    messages: withFormatWords(resolvedAdapter, messages, [mustAnswerInJson(schemaOf(responseFormat))]),
    responseFormat: undefined,
    outputSchema: existingOutputSchema,
    sentNativeFormat: false,
  };
}

const OPENROUTER_PARAMETER_ENDPOINT_MISS = /no endpoints found.*requested parameters/i;

function isCodexRpcParamRejection(err: unknown): boolean {
  return (
    isRecord(err)
    && (err.code === -32602 || err.code === -32600)
    && typeof err.message === 'string'
    && err.message.toLowerCase().includes('codex rejected the request')
  );
}

interface ErrorInspection {
  status?: number;
  param?: string;
  haystack: string;
}

function inspectError(err: unknown): ErrorInspection | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const record = err as Record<string, unknown>;
  const nestedError = isRecord(record.error) ? record.error : undefined;
  const innerError = nestedError && isRecord(nestedError.error) ? nestedError.error : nestedError;
  const details = isRecord(record.details) ? record.details : undefined;

  const message = typeof record.message === 'string' ? record.message : '';
  const haystack = [
    message,
    JSON.stringify(record.error ?? ''),
    JSON.stringify(record.details ?? ''),
  ].join(' ').toLowerCase();

  if (isContextOverflowText(haystack)) return undefined;

  const rawStatus = record.status ?? record.statusCode ?? details?.status ?? innerError?.code;
  const status = typeof rawStatus === 'number' && Number.isInteger(rawStatus) ? rawStatus : undefined;
  if (status !== undefined && status !== 400 && status !== 422
    && !(status === 404 && OPENROUTER_PARAMETER_ENDPOINT_MISS.test(haystack))) {
    return undefined;
  }

  if (status === undefined && !/\b400\b|\b422\b|invalid_request|invalid schema|unsupported parameter|unrecognized request argument|codex run failed|claude subscription run failed|openrouter agent sdk/i.test(haystack)) {
    return undefined;
  }

  const rawParam = record.param ?? innerError?.param ?? details?.param;
  const param = typeof rawParam === 'string' ? rawParam.trim().toLowerCase() : undefined;
  return { status, param, haystack };
}

const REFUSAL_WORDS = [
  'unsupported',
  'unknown',
  'unrecognized',
  'not supported',
  'does not support',
  'not allowed',
  'not permitted',
  'extra',
  'additional',
  'unexpected',
  'invalid',
  'input should be',
  'must be',
  'cannot',
  'rejected',
];

function hasRefusalWord(haystack: string): boolean {
  return REFUSAL_WORDS.some(word => haystack.includes(word));
}

function isExclusivelyFormatMention(info: ErrorInspection): boolean {
  if (info.param && (
    info.param === 'response_format'
    || info.param.startsWith('response_format.')
    || info.param.startsWith('text.format')
    || info.param.startsWith('output_config.format')
  )) {
    return true;
  }
  return (
    (info.haystack.includes('output_config.format') || info.haystack.includes('response_format') || info.haystack.includes('text.format'))
    && !info.haystack.includes('effort')
    && !info.haystack.includes('thinking')
    && !info.haystack.includes('reasoning')
  );
}

export function isThinkingRejection(err: unknown, sentFormatToo = false): boolean {
  if (isAntigravityProblem(err) && err.code === 'effort_unavailable') return true;
  const info = inspectError(err);
  if (!info || isExclusivelyFormatMention(info)) return false;
  const { param, haystack } = info;
  if (!sentFormatToo && OPENROUTER_PARAMETER_ENDPOINT_MISS.test(haystack)) return true;
  if (param && (
    param === 'thinking'
    || param.startsWith('thinking.')
    || param === 'reasoning'
    || param.startsWith('reasoning.')
    || param === 'reasoning_effort'
    || param === 'output_config.effort'
    || param === 'thinking_level'
    || param.startsWith('chat_template_kwargs')
    || (param === 'output_config' && !sentFormatToo)
  )) {
    return true;
  }
  if (
    haystack.includes('reasoning_effort')
    || haystack.includes('reasoning.effort')
    || haystack.includes('output_config.effort')
    || haystack.includes('thinking_level')
    || haystack.includes('thinking.type')
    || haystack.includes('thinking.budget_tokens')
    || haystack.includes('budget_tokens')
    || haystack.includes('chat_template_kwargs')
  ) {
    return true;
  }
  if (!sentFormatToo && haystack.includes('output_config') && hasRefusalWord(haystack)) {
    return true;
  }
  return /\b(?:thinking|reasoning|effort)\b/.test(haystack) && hasRefusalWord(haystack);
}

function shouldRememberThinkingRejection(err: unknown): boolean {
  const info = inspectError(err);
  if (!info) return false;
  if (info.haystack.includes('max_tokens') && info.haystack.includes('budget_tokens')) return false;
  if (info.haystack.includes('1024') && info.haystack.includes('budget_tokens')) return false;
  return [
    'unsupported',
    'unknown',
    'unrecognized',
    'not supported',
    'does not support',
    'not allowed',
    'not permitted',
    'extra',
    'additional',
    'unexpected',
  ].some(word => info.haystack.includes(word));
}

export function isSchemaRejection(err: unknown): boolean {
  const info = inspectError(err);
  if (!info) return false;
  const { param, haystack } = info;
  if (OPENROUTER_PARAMETER_ENDPOINT_MISS.test(haystack)) return true;
  if (param?.startsWith('tools') || haystack.includes('input_schema') || /\btools(?:\[\d+\]|\.\d+)/.test(haystack)) {
    return false;
  }
  if (param && (
    param === 'response_format'
    || param.startsWith('response_format.')
    || param === 'text'
    || param.startsWith('text.format')
    || param === 'output_config'
    || param.startsWith('output_config.format')
    || param === 'output_schema'
    || param === 'outputschema'
  )) {
    return true;
  }
  if (
    haystack.includes('response_format')
    || haystack.includes('text.format')
    || haystack.includes('output_config.format')
    || haystack.includes('output_config')
    || haystack.includes('json_schema')
    || haystack.includes('json_object')
    || haystack.includes('structured_outputs')
    || haystack.includes('structured output')
    || haystack.includes('output_schema')
    || haystack.includes('outputschema')
    || haystack.includes('additionalproperties')
  ) {
    return true;
  }
  return /\bschema\b/.test(haystack) && hasRefusalWord(haystack);
}

function syntheticErrorFromInBandResult(result: CompletionResult): unknown {
  if (result.completion?.choices?.length) return undefined;
  const inBand = propertyOf(result.completion, 'error');
  if (!isRecord(inBand)) return undefined;
  const code = propertyOf(inBand, 'code');
  const status = typeof code === 'number' && Number.isInteger(code) ? code : 400;
  return Object.assign(new Error(typeof inBand.message === 'string' ? inBand.message : 'Provider rejected request'), {
    status,
    error: inBand,
    ...(typeof inBand.param === 'string' ? { param: inBand.param } : {}),
  });
}

export function withRequestedCapabilities(model: Model, adapter: CompletionAdapter): CompletionAdapter {
  if (resolveCompletionAdapterRoute(model) === 'fallback-policy') return adapter;

  const invoke = async (
    call: (input: CompletionInput) => Promise<CompletionResult>,
    input: CompletionInput,
  ): Promise<CompletionResult> => {
    if (!input.responseFormat && !input.requestedThinking) {
      input.onIgnoredSettings?.([]);
      return call(input);
    }

    const singleAttempt = Boolean(
      input.readOnlyAssessment
      || input.executionExtensionContext
      || getHarnessExecution(),
    );

    let dropThinking = false;
    let narrowedEffort = false;
    let fallbackSchemaToWords = false;

    for (let attempt = 0; attempt < 4; attempt++) {
      const thinkingState: ResolvedThinkingState = !input.requestedThinking
        ? { model: input.model, sentThinking: false, ignoredSettings: [] }
        : dropThinking
          ? {
              model: withoutModelThinking(input.model),
              sentThinking: false,
              ignoredSettings: ignoredParamsOfThinking(input.requestedThinking),
            }
          : resolveRequestedThinking(input.model, input.requestedThinking, input.maxTokens);

      const resolvedAdapter = resolveModelAdapter(thinkingState.model.provider, thinkingState.model.adapter);
      const formatState: ResolvedFormatState = !input.responseFormat
        ? {
            messages: input.messages,
            responseFormat: undefined,
            outputSchema: input.outputSchema,
            sentNativeFormat: false,
          }
        : fallbackSchemaToWords
          ? {
              messages: withFormatWords(resolvedAdapter, input.messages, [mustAnswerInJson(schemaOf(input.responseFormat))]),
              responseFormat: undefined,
              outputSchema: undefined,
              sentNativeFormat: false,
            }
          : resolveRequestedFormat(
              thinkingState.model,
              input.messages,
              input.responseFormat,
              input.outputSchema,
            );

      input.onIgnoredSettings?.(thinkingState.ignoredSettings);

      let emittedDelta = false;
      const onModelDelta = input.onModelDelta
        ? (delta: ModelStreamDelta) => {
            if (delta.contentDelta || delta.toolCallDelta || delta.mediaPart) emittedDelta = true;
            input.onModelDelta!(delta);
          }
        : undefined;

      const attemptInput: CompletionInput = {
        ...input,
        model: thinkingState.model,
        messages: formatState.messages,
        responseFormat: formatState.responseFormat,
        outputSchema: formatState.outputSchema,
        anthropicThinking: thinkingState.anthropicThinking,
        requestedThinking: undefined,
        onModelDelta,
      };

      try {
        const result = await call(attemptInput);
        const inBandError = !singleAttempt && !emittedDelta ? syntheticErrorFromInBandResult(result) : undefined;
        if (inBandError) {
          if (thinkingState.sentThinking && !dropThinking && isThinkingRejection(inBandError, formatState.sentNativeFormat)) {
            if (shouldRememberThinkingRejection(inBandError)) rejectedThinkingModels.add(thinkingModelKey(input.model));
            dropThinking = true;
            continue;
          }
          if (formatState.sentNativeFormat && !fallbackSchemaToWords && isSchemaRejection(inBandError)) {
            fallbackSchemaToWords = true;
            continue;
          }
        }
        return result;
      } catch (error) {
        if (singleAttempt || emittedDelta || input.signal?.aborted) throw error;
        if (thinkingState.sentThinking && !dropThinking && isAntigravityProblem(error) && error.code === 'effort_unavailable') {
          const key = thinkingModelKey(input.model);
          if (error.levels?.length && !narrowedEffort) {
            knownModelEffortLevels.set(key, error.levels);
            narrowedEffort = true;
            continue;
          }
          knownModelEffortLevels.set(key, []);
          rejectedThinkingModels.add(key);
          dropThinking = true;
          continue;
        }
        if (isCodexRpcParamRejection(error)) {
          if (thinkingState.sentThinking && !dropThinking) {
            rejectedThinkingModels.add(thinkingModelKey(input.model));
            dropThinking = true;
            continue;
          }
          if (formatState.sentNativeFormat && !fallbackSchemaToWords) {
            fallbackSchemaToWords = true;
            continue;
          }
        }
        if (thinkingState.sentThinking && !dropThinking && isThinkingRejection(error, formatState.sentNativeFormat)) {
          if (shouldRememberThinkingRejection(error)) {
            rejectedThinkingModels.add(thinkingModelKey(input.model));
          }
          log.warn('Provider rejected requested thinking setting; retrying without it', {
            provider: input.model.provider,
            adapter: input.model.adapter,
            model: input.model.name,
          });
          dropThinking = true;
          continue;
        }
        if (formatState.sentNativeFormat && !fallbackSchemaToWords && isSchemaRejection(error)) {
          log.warn('Provider rejected native response schema; retrying with prompt instructions', {
            provider: input.model.provider,
            adapter: input.model.adapter,
            model: input.model.name,
          });
          fallbackSchemaToWords = true;
          continue;
        }
        throw error;
      }
    }

    throw new Error('Provider rejected every supported format and thinking combination.');
  };

  const createCompletion = adapter.createCompletion.bind(adapter);
  adapter.createCompletion = input => invoke(createCompletion, input);
  if (adapter.createStreamCompletion) {
    const createStreamCompletion = adapter.createStreamCompletion.bind(adapter);
    adapter.createStreamCompletion = input => invoke(createStreamCompletion, input);
  }
  return adapter;
}
