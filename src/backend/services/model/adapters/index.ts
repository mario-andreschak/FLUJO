import type { Model } from '@/shared/types/model';
import { guardHarnessAdapter, keepHarnessRequestsInside, recordHarnessRequests } from '@/backend/services/harness/executionScope';
import { getModelConfigurationCapabilities, resolveModelAdapter } from '@/shared/types/model/provider';
import type { CompletionAdapter, CompletionInput } from './types';
import { OpenAiAdapter } from './openaiAdapter';
import { OpenAiResponsesAdapter } from './openaiResponsesAdapter';
import { OpenRouterAgentAdapter } from './openrouterAgentAdapter';
import { AzureOpenAiAdapter } from './azureOpenAiAdapter';
import { AnthropicAdapter } from './anthropicAdapter';
import { GeminiAdapter } from './geminiAdapter';
import { ClaudeSubscriptionAdapter } from './claudeSubscriptionAdapter';
import { CodexAdapter } from './codexAdapter';
import { AntigravityCliAdapter } from './antigravityCliAdapter';
import { OpenRouterMediaAdapter } from './openrouterMediaAdapter';
import { resolveOpenRouterMediaRoute } from './openrouterMediaRouting';
import { FallbackAdapter } from './fallbackAdapter';
import { FleetAdapter } from './fleetAdapter';
import { A2AAdapter } from './a2aAdapter';
import { countCalls } from './countedCalls';
import { guardCutOffToolCalls } from './cutOffReply';
import { withRequestedCapabilities } from './requestCapabilities';
import { resolveCompletionAdapterRoute, type CompletionAdapterRoute } from './completionRoute';
import { assertOwnerCredentialAdapterRoute, ExecutionExtensionError } from '@/backend/execution/extensions';
import { assertHostedCustomerMayRun } from '@/backend/services/security/hostedCustomer';

function denyAssessment(adapter: CompletionAdapter): CompletionAdapter {
  // Preserve the adapter instance and its method receiver for ordinary calls.
  const createCompletion = adapter.createCompletion.bind(adapter);
  adapter.createCompletion = input => {
    if (input.readOnlyAssessment) throw new Error('This adapter does not support read-only assessment.');
    return createCompletion(input);
  };
  if (adapter.createStreamCompletion) {
    const createStreamCompletion = adapter.createStreamCompletion.bind(adapter);
    adapter.createStreamCompletion = input => {
      if (input.readOnlyAssessment) throw new Error('This adapter does not support read-only assessment.');
      return createStreamCompletion(input);
    };
  }
  return adapter;
}

export * from './types';
export { OpenAiAdapter } from './openaiAdapter';
export { OpenAiResponsesAdapter } from './openaiResponsesAdapter';
export { OpenRouterAgentAdapter } from './openrouterAgentAdapter';
export { AzureOpenAiAdapter } from './azureOpenAiAdapter';
export { AnthropicAdapter } from './anthropicAdapter';
export { GeminiAdapter } from './geminiAdapter';
export { ClaudeSubscriptionAdapter } from './claudeSubscriptionAdapter';
export { CodexAdapter } from './codexAdapter';
export { AntigravityCliAdapter } from './antigravityCliAdapter';
export { OpenRouterMediaAdapter } from './openrouterMediaAdapter';
export { FleetAdapter } from './fleetAdapter';
export {
  resolveOpenRouterMediaRoute,
  normalizeOutputModalities,
} from './openrouterMediaRouting';
export type {
  OpenRouterMediaKind,
  OpenRouterMediaRoute,
} from './openrouterMediaRouting';

/**
 * Pick the completion adapter for a model based on its `adapter` field.
 * Gateway profiles also resolve older Chat Completions records to Responses.
 */
export function getCompletionAdapter(model: Model, requiredRoute?: CompletionAdapterRoute): CompletionAdapter {
  const adapter = checkedAdapter(model, requiredRoute);
  return model.fallbackPolicy ? keepHarnessRequestsInside(adapter) : guardHarnessAdapter(adapter);
}

function checkedAdapter(model: Model, requiredRoute?: CompletionAdapterRoute): CompletionAdapter {
  const adapter = guardCutOffToolCalls(
    withRequestedCapabilities(model, withoutUnusedTemperature(model, createCompletionAdapter(model, requiredRoute))),
  );
  return model.fallbackPolicy ? adapter : countCalls(adapter);
}

/** One AI of a choice. That it does not answer is not the end: the next one is asked. */
const adapterOfMember = (model: Model): CompletionAdapter => recordHarnessRequests(checkedAdapter(model), true);

/**
 * A model without a Creativity control never receives a temperature, whoever
 * asked for one: OpenAI's reasoning models refuse it. A fallback policy passes
 * each member's own value to that member's adapter, which is guarded too.
 */
function withoutUnusedTemperature(model: Model, adapter: CompletionAdapter): CompletionAdapter {
  if (resolveCompletionAdapterRoute(model) === 'fallback-policy'
    || getModelConfigurationCapabilities(model.provider, model.adapter, model.name).creativity) return adapter;
  const strip = <T extends CompletionInput>({ temperature: _temperature, temperatureOverride: _override, ...input }: T) => input;
  const createCompletion = adapter.createCompletion.bind(adapter);
  adapter.createCompletion = input => createCompletion(strip(input));
  if (adapter.createStreamCompletion) {
    const createStreamCompletion = adapter.createStreamCompletion.bind(adapter);
    adapter.createStreamCompletion = input => createStreamCompletion(strip(input));
  }
  return adapter;
}

function createCompletionAdapter(model: Model, requiredRoute?: CompletionAdapterRoute): CompletionAdapter {
  // Resolve once for this factory call. A protected ModelHandler supplies the
  // qualified route after its async preparation, before any native adapter can run.
  const route = resolveCompletionAdapterRoute(model);
  assertOwnerCredentialAdapterRoute(model, route);
  assertHostedCustomerMayRun(model);
  if (requiredRoute && route !== requiredRoute) {
    throw new ExecutionExtensionError('execution_single_attempt_adapter_unsupported');
  }
  switch (route) {
    case 'fallback-policy':
      return denyAssessment(new FallbackAdapter(adapterOfMember));
    case 'openrouter-media':
      return denyAssessment(new OpenRouterMediaAdapter());
    case 'azure':
      return new AzureOpenAiAdapter();
    case 'openai-responses':
      return new OpenAiResponsesAdapter();
    case 'openrouter-agent':
      return denyAssessment(new OpenRouterAgentAdapter());
    case 'anthropic':
      return new AnthropicAdapter();
    case 'gemini':
      return new GeminiAdapter();
    case 'claude-cli':
      return denyAssessment(new ClaudeSubscriptionAdapter());
    case 'codex-cli':
      return denyAssessment(new CodexAdapter());
    case 'antigravity-cli':
      return denyAssessment(new AntigravityCliAdapter());
    case 'fleet':
      return denyAssessment(new FleetAdapter());
    case 'a2a':
      return denyAssessment(new A2AAdapter());
    case 'openai':
    default:
      return new OpenAiAdapter();
  }
}

/** Adapter identifier + endpoint description, used by the model-card diagnostics UI. */
export interface ResolvedAdapterInfo {
  adapterId: 'openrouter-media' | 'fallback-policy' | NonNullable<Model['adapter']>;
  endpoint: string;
  reason: string;
}

/**
 * Describe which adapter/endpoint `getCompletionAdapter` will select for this
 * model, without instantiating it. Derived from the exact same branches as
 * `getCompletionAdapter` so the two can never disagree.
 */
export function describeCompletionAdapter(model: Model): ResolvedAdapterInfo {
  if (model.fallbackPolicy) return {
    adapterId: 'fallback-policy', endpoint: 'ordered model adapters', reason: 'Routes through saved models in priority order.',
  };
  const mediaRoute = resolveOpenRouterMediaRoute(model);
  if (mediaRoute.useMediaRoute) {
    return {
      adapterId: 'openrouter-media',
      endpoint: mediaRoute.kind === 'videos' ? '/videos' : '/images',
      reason: mediaRoute.reason,
    };
  }
  switch (resolveModelAdapter(model.provider, model.adapter)) {
    case 'azure':
      return {
        adapterId: 'azure',
        endpoint: '/openai/deployments/{deployment}/chat/completions',
        reason: mediaRoute.reason,
      };
    case 'openai-responses':
      return { adapterId: 'openai-responses', endpoint: '/responses', reason: mediaRoute.reason };
    case 'openrouter-agent':
      return { adapterId: 'openrouter-agent', endpoint: '/responses (Agent SDK)', reason: mediaRoute.reason };
    case 'anthropic':
      return { adapterId: 'anthropic', endpoint: 'native SDK', reason: mediaRoute.reason };
    case 'gemini':
      return { adapterId: 'gemini', endpoint: 'native SDK', reason: mediaRoute.reason };
    case 'claude-cli':
      return { adapterId: 'claude-cli', endpoint: 'local CLI', reason: mediaRoute.reason };
    case 'codex-cli':
      return { adapterId: 'codex-cli', endpoint: 'local CLI', reason: mediaRoute.reason };
    case 'antigravity-cli':
      return { adapterId: 'antigravity-cli', endpoint: 'local CLI (ACP)', reason: mediaRoute.reason };
    case 'fleet':
      return { adapterId: 'fleet', endpoint: 'another machine of the fleet', reason: mediaRoute.reason };
    case 'a2a':
      return { adapterId: 'a2a', endpoint: 'the outside agent', reason: mediaRoute.reason };
    case 'openai':
    default:
      return { adapterId: 'openai', endpoint: '/chat/completions', reason: mediaRoute.reason };
  }
}
