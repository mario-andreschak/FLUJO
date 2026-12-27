import { answersAgainAt, cannotAnswerNow } from '@/backend/execution/flow/handlers/providerRecovery';
import { modelService } from '@/backend/services/model';
import { isAway, markAway } from '@/backend/services/model/awayModels';
import { getCompletionAdapter } from '@/backend/services/model/adapters';
import type { CompletionResult } from '@/backend/services/model/adapters/types';
import { resolveCompletionAdapterRoute } from '@/backend/services/model/adapters/completionRoute';
import { harnessModelUsable } from '@/shared/harnessModelPolicy';
import { resolveModelAdapter, supportsLocalModelAuth } from '@/shared/types/model/provider';
import type { Model } from '@/shared/types/model';
import { modelNotAway } from '@/shared/types/model/standIn';
import type { HarnessRuntimeSnapshot } from '@/shared/types/harnessIntegration';
import { distinctModelNames } from '@/utils/shared/distinctNames';
import { internalOutputCap } from '@/backend/execution/flow/handlers/maxTokens';
import { ANTHROPIC_LARGEST_DEFAULT_MAX_TOKENS } from '@/backend/services/model/adapters/anthropicOutputCap';
import { createLogger } from '@/utils/logger';
import type { HarnessOperation } from './engine';
import { HarnessError } from './errors';
import { harnessDigest, withHarnessExecution, type HarnessAsked, type HarnessExecutionScope } from './executionScope';
import { placeOfModel } from '@/backend/services/sharedValues/places';

const log = createLogger('backend/services/harness/model');

/** Room for a judgement or a lesson at first; new instructions get room for their own length on top. An answer that needs more gets more. */
const ANSWER_TOKENS = 4096;

/** What decides how an AI answers. Its key, price or display name does not. */
export const modelFingerprint = (model: Model) => harnessDigest(
  [model.provider, model.adapter, model.name, model.baseUrl, model.reasoningEffort, model.fallbackPolicy]);

/** Tests of saved agents and the AI that improves them may use every AI that writes text and cannot act on its own. */
export async function getHarnessModel(modelId: string): Promise<Model> {
  const models = await modelService.loadModels();
  const model = models.find(item => item.id === modelId);
  if (!model || !harnessModelUsable(model, models)) {
    throw new HarnessError(model ? `${model.displayName || model.name} cannot be used in a test.` : 'This AI is no longer set up in FLUJO.', 409, 'ai-unusable');
  }
  return structuredClone(model);
}

function tokensOf({ completion }: CompletionResult): number | null {
  const tokens = completion.usage?.total_tokens;
  return typeof tokens === 'number' && Number.isFinite(tokens) && tokens >= 0 ? tokens : null;
}

/** One text answer without tools. `scope` counts the request and keeps the wait for the answer alive. */
export async function completeHarnessOperation(model: Model, operation: HarnessOperation,
  scope: Pick<HarnessExecutionScope, 'signal' | 'beforeCall' | 'afterCall' | 'activity' | 'asked'>) {
  const localSignIn = supportsLocalModelAuth(resolveModelAdapter(model.provider, model.adapter));
  const needsNoKey = Boolean(model.fallbackPolicy) || (localSignIn && !model.ApiKey?.trim());
  const apiKey = await modelService.resolveAndDecryptApiKey(model.ApiKey, placeOfModel(model)) || (needsNoKey ? '' : null);
  if (apiKey === null) throw new HarnessError(`The key of ${model.displayName || model.name} cannot be read.`, 409, 'ai-sign-in');
  const started = Date.now();
  const context: HarnessExecutionScope = { ...scope, runtime: {} as HarnessRuntimeSnapshot, tools: [], calls: 0, replayed: 0,
    prompts: [], trace: [], authorize: async () => scope.signal.throwIfAborted() };
  const answerIn = (maxTokens: number) => withHarnessExecution(context, () => getCompletionAdapter(model).createCompletion({
    model, apiKey, signal: scope.signal, maxTurns: 1, temperature: 0,
    messages: [{ role: 'system', content: operation.system }, { role: 'user', content: operation.user }],
    maxTokens,
  }));
  const mostTokens = model.contextWindow ? Math.floor(model.contextWindow / 4) : ANTHROPIC_LARGEST_DEFAULT_MAX_TOKENS;
  let room = internalOutputCap(model, ANSWER_TOKENS + ('answerTokens' in operation ? operation.answerTokens : 0));
  let result = await answerIn(room);
  let tokens = tokensOf(result);
  while (result.completion.choices[0]?.finish_reason === 'length' && room < mostTokens) {
    room = Math.min(room * 2, mostTokens);
    const larger = await answerIn(room).catch((error: unknown) => {
      scope.signal.throwIfAborted();
      log.warn('The AI gave no answer with more room; the shorter one is kept', { model: model.name, room, error });
      return undefined;
    });
    if (!larger) break;
    result = larger;
    const more = tokensOf(larger);
    tokens = tokens === null || more === null ? null : tokens + more;
  }
  const content = result.completion.choices[0]?.message?.content;
  return { output: typeof content === 'string' ? content : '', durationMs: Date.now() - started, tokens,
    ...(context.answeredBy ? { answeredBy: [...context.answeredBy] } : {}) };
}

/** Asks the AI of a test or, while that one cannot answer, the one that stands in for it, like a chat does. */
export async function askHarnessModel(modelId: string, operation: HarnessOperation,
  scope: Parameters<typeof completeHarnessOperation>[2] & { asked: HarnessAsked }) {
  const own = await getHarnessModel(modelId);
  const models = (await modelService.loadModels()).filter((model, _index, all) => harnessModelUsable(model, all));
  const answering = (besides?: Model) => modelNotAway(own, models, model => model.id === besides?.id || isAway(model));
  let model = answering() ?? own;
  for (;;) {
    if (model.id !== own.id) scope.asked.left ??= own;
    try {
      return await completeHarnessOperation(model, operation, scope);
    } catch (error) {
      const next = cannotAnswerNow(error) ? answering(model) : undefined;
      if (!next || scope.signal.aborted) throw error;
      markAway(model, answersAgainAt(error));
      model = next;
    }
  }
}

export async function harnessModelOptions() {
  const models = await modelService.loadModels();
  const names = distinctModelNames(models);
  return models.filter(model => harnessModelUsable(model, models)).map(model => ({
    id: model.id, name: model.name, label: names.get(model.id)!, adapter: resolveCompletionAdapterRoute(model),
  })).sort((a, b) => a.label.localeCompare(b.label));
}
