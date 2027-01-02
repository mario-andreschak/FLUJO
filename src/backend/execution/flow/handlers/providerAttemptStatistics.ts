// Statistics for each provider attempt of one logical model call.
import { type Model } from '@/shared/types/model';
import { classifyStatisticsError, createStatisticsEvent, recordStatisticsEvent } from '@/backend/services/statistics';
import { callsWithoutRun } from '@/backend/services/statistics/callsWithoutRun';
import { statisticsAttemptId, statisticsCacheOutcomeFromUsage, statisticsRevisionId } from '@/backend/services/statistics/metadata';
import { noteModelAnswer } from '@/backend/services/model/goneModels';
import { noteKeyAnswer } from '@/backend/services/model/refusedKeys';
import { serviceNameOf } from '@/shared/types/model/serviceNames';
import type { StatisticsRevisions } from '@/shared/types/statistics';
import type { ModelCaller } from '@/backend/services/model/adapters/types';
import type { GuidanceLevel } from '@/shared/types/model/guidanceChoice';

/** Token usage a provider result reports (Chat Completions or Responses names), or undefined. */
export function usageFromProviderResult(value: unknown, contextWindow: number | undefined) {
  if (!value || typeof value !== 'object') return undefined;
  const raw = (value as { usage?: Record<string, unknown> }).usage;
  if (!raw || typeof raw !== 'object') return undefined;
  const inputTokens = raw.prompt_tokens ?? raw.input_tokens;
  const outputTokens = raw.completion_tokens ?? raw.output_tokens;
  const totalTokens = raw.total_tokens;
  const promptDetails = raw.prompt_tokens_details as Record<string, unknown> | undefined;
  const inputDetails = raw.input_tokens_details as Record<string, unknown> | undefined;
  const cachedInputTokens = promptDetails?.cached_tokens ?? inputDetails?.cached_tokens;
  const cacheWriteTokens = promptDetails?.cache_write_tokens ?? inputDetails?.cache_write_tokens;
  const numeric = (candidate: unknown) => typeof candidate === 'number' && Number.isFinite(candidate)
    ? candidate
    : undefined;
  const usage = {
    inputTokens: numeric(inputTokens),
    outputTokens: numeric(outputTokens),
    totalTokens: numeric(totalTokens),
    cachedInputTokens: numeric(cachedInputTokens),
    cacheWriteTokens: numeric(cacheWriteTokens),
    contextWindow,
    // OpenRouter reports what the call cost; nothing is estimated here (#1701).
    reportedCostUsd: numeric(raw.cost),
  };
  return Object.values(usage).some(item => item !== undefined) ? usage : undefined;
}

/** One measured provider attempt, as the statistics record it. */
export type ProviderAttemptObservation = {
  durationMs: number;
  outcome: 'completed' | 'error' | 'cancelled';
  result?: unknown;
  error?: unknown;
  usage?: ReturnType<typeof usageFromProviderResult>;
};

/** The logical provider call the attempts belong to. */
export type ProviderAttemptContext = {
  /** Undefined for a call that belongs to no run; it counts for whoever asked. */
  runId: string | undefined;
  nodeId?: string;
  caller?: ModelCaller;
  /** Shared by every retry of one logical call; each attempt gets its own attempt id. */
  invocationId: string;
  /** The bound model's window, used when a result reports usage without one. */
  contextWindow?: number;
  /** The fallback member and credential currently in use. */
  routing: () => { model: Model; credentialId?: string };
  /** The request's messages and tools; their system prompt and tool list are fingerprinted. */
  revisionMaterial?: { messages: readonly { role: string; content?: unknown }[]; tools?: unknown };
  /** The guidance level of the step's instructions (#1701). */
  guidance?: GuidanceLevel;
};

/**
 * Opaque fingerprints of the system prompt and tool list a call sent, so runs
 * can be grouped by the exact FLUJO text a model saw (#1701). Never the text.
 */
export async function wireRevisions(material: NonNullable<ProviderAttemptContext['revisionMaterial']>): Promise<StatisticsRevisions | undefined> {
  const systemPrompt = material.messages.filter((message) => message.role === 'system').map((message) => message.content);
  const [promptRevisionId, toolDefinitionRevisionId] = await Promise.all([
    systemPrompt.length > 0 ? statisticsRevisionId('prompt', systemPrompt) : undefined,
    Array.isArray(material.tools) && material.tools.length > 0 ? statisticsRevisionId('tools', material.tools) : undefined,
  ]);
  const revisions = {
    ...(promptRevisionId ? { promptRevisionId } : {}),
    ...(toolDefinitionRevisionId ? { toolDefinitionRevisionId } : {}),
  };
  return Object.keys(revisions).length > 0 ? revisions : undefined;
}

/**
 * Records `model.attempt` statistics for one logical provider call. Attempts
 * are numbered in order. Recording never affects the provider call: any
 * failure is swallowed. What the attempt says about the key of the AI, and
 * whether its service still has the model, is remembered with it.
 */
export function createProviderAttemptRecorder(context: ProviderAttemptContext): (observation: ProviderAttemptObservation) => void {
  let providerAttemptOrdinal = 0;
  // Fingerprinting finishes long before a provider answers; an attempt that
  // ends sooner is recorded without it rather than waiting.
  let revisions: StatisticsRevisions | undefined;
  if (context.revisionMaterial) {
    void wireRevisions(context.revisionMaterial).then((value) => { revisions = value; }, () => undefined);
  }
  return (observation) => {
    const errorClass = observation.outcome === 'error' ? classifyStatisticsError(observation.error) : undefined;
    const { model: routingModel, credentialId } = context.routing();
    if (credentialId) {
      void noteKeyAnswer(routingModel.id, credentialId, errorClass === 'authentication' ? 'refused' : observation.outcome === 'completed' ? 'works' : 'unknown');
    }
    void noteModelAnswer(routingModel, observation);
    try {
      const providerId = routingModel.provider || routingModel.adapter || 'unknown';
      const attemptOrdinal = ++providerAttemptOrdinal;
      const attemptUsage = observation.usage ?? usageFromProviderResult(observation.result, context.contextWindow)
        ?? (routingModel.contextWindow ? { contextWindow: routingModel.contextWindow } : undefined);
      recordStatisticsEvent(createStatisticsEvent({
        type: 'model.attempt',
        ...(context.runId ? { runId: context.runId } : callsWithoutRun(context.caller === 'outside-app' ? 'api' : 'internal')),
        node: context.nodeId ? { id: context.nodeId } : undefined,
        model: { id: routingModel.id, name: routingModel.displayName || routingModel.name },
        provider: { id: providerId, name: serviceNameOf(providerId) },
        credentialId,
        attempt: attemptOrdinal,
        invocationId: context.invocationId,
        attemptId: statisticsAttemptId(context.invocationId, attemptOrdinal),
        outcome: observation.outcome,
        durationMs: observation.durationMs,
        // Provider phase == the measured provider/network call for THIS
        // attempt. Nothing is inferred when a boundary is unavailable.
        phases: { provider: observation.durationMs },
        errorClass,
        // Cache semantics are only claimed for a completed call: a failed or
        // cancelled attempt reports no cache outcome at all.
        cacheOutcome: observation.outcome === 'completed'
          ? statisticsCacheOutcomeFromUsage(attemptUsage)
          : undefined,
        usage: attemptUsage,
        ...(context.guidance ? { guidance: context.guidance } : {}),
        ...(revisions ? { revisions } : {}),
      }));
    } catch {
      // Metadata instrumentation is never allowed to affect a provider call.
    }
  };
}
