import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ModelContextUsage } from '@/shared/types/model/contextUsage';
import { toApiMessages } from '../buildNodeContext';
import type { ContextBudget } from './budget';

/**
 * How far the provider's own token count may exceed FLUJO's estimate. Text full
 * of digits, code or other scripts runs at about twice the estimate; beyond
 * eight times, the count belongs to something other than this history.
 */
export const MAX_TOKENS_PER_ESTIMATE = 8;

interface ReportedUsage {
  index: number;
  usage: ModelContextUsage;
}

/** The newest reply carrying the provider's count of its request, from this step when one is named. */
export function lastReportedUsage(messages: readonly FlujoChatMessage[], nodeId?: string): ReportedUsage | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.role !== 'assistant') continue;
    if (nodeId && message.processNodeId && message.processNodeId !== nodeId) continue;
    const usage = message.contextUsage;
    if (usage && Number.isFinite(usage.promptTokens) && usage.promptTokens > 0) return { index, usage };
  }
  return undefined;
}

/** The window the model reported about itself with its newest count: null when it named none, undefined without a count. */
export function runtimeWindow(messages: readonly FlujoChatMessage[], nodeId?: string): number | null | undefined {
  const usage = lastReportedUsage(messages, nodeId)?.usage;
  if (!usage) return undefined;
  return usage.contextWindowSource === 'runtime' && Number.isSafeInteger(usage.contextWindow) && usage.contextWindow! > 0
    ? usage.contextWindow! : null;
}

/**
 * A CLI knows its model's window better than a catalogue default. A configured
 * window still wins when it is smaller, since the person may have set it on purpose.
 */
export function windowOf(configured: number | undefined, runtime: number | null | undefined): number | undefined {
  if (!runtime) return configured;
  return configured ? Math.min(configured, runtime) : runtime;
}

/**
 * The budget in the provider's own units: when the last reply says its request
 * held more tokens than FLUJO estimated for the same messages, the model-window
 * limit shrinks by that ratio. It never grows past the estimate, so a count
 * that is off cannot let a request overflow.
 */
export function calibrateBudget(budget: ContextBudget, view: readonly FlujoChatMessage[], nodeId?: string): ContextBudget {
  const reported = lastReportedUsage(view, nodeId);
  const window = budget.limits.find(limit => limit.name === 'model-window');
  if (!reported || !window || reported.index === 0) return budget;
  const estimate = window.measure(toApiMessages(view.slice(0, reported.index)));
  if (!(estimate > 0)) return budget;
  const ratio = Math.min(MAX_TOKENS_PER_ESTIMATE, reported.usage.promptTokens / estimate);
  if (!(ratio > 1)) return budget;
  return {
    limits: budget.limits.map(limit => (limit === window ? { ...limit, limit: Math.max(1, Math.floor(limit.limit / ratio)) } : limit)),
  };
}
