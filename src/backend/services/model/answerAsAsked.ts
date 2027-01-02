import { applyModelOverrides, modelHasStructuredOutput, overridesForEffort, type Model } from '@/shared/types/model';
import { cannotAnswerNow } from '@/backend/execution/flow/handlers/providerRecovery';
import { createLogger } from '@/utils/logger';
import type { CompletionInput } from './adapters/types';

const log = createLogger('backend/services/model/answerAsAsked');

export interface AskedOfTheAi {
  /** How much the AI should think, as the program wrote it. */
  effort?: unknown;
  /** The schema of the answer. The messages ask for it in words too, so it may be left out. */
  outputSchema?: Record<string, unknown>;
  /** The AI does not get the effort of this request: its saved one applies. */
  onEffortLeftOut?: () => void;
}

type Attempt = Pick<CompletionInput, 'model' | 'outputSchema'>;

const ASKED_AGAIN_AFTER_MS = 60 * 60_000;

/** Until when an AI is not asked for an effort it refused. */
const refusedUntil = new Map<string, number>();

const isStopped = (error: unknown): boolean => error instanceof Error && error.name === 'AbortError';

/**
 * Asks with the thinking and the schema the program wants, as far as this AI is known to take them. An AI that refuses
 * them after all is asked again without, so neither ever costs the program its answer.
 */
export async function answerAsAsked<Answer>(
  model: Model,
  { effort, outputSchema, onEffortLeftOut }: AskedOfTheAi,
  ask: (attempt: Attempt) => Promise<Answer>,
  mayAskAgain: () => boolean,
): Promise<Answer> {
  const overrides = typeof effort === 'string' ? overridesForEffort(model, effort) : undefined;
  const effortKey = JSON.stringify([model.provider, model.baseUrl, model.name, overrides]);
  const asWanted = Date.now() < (refusedUntil.get(effortKey) ?? 0) ? model : applyModelOverrides(model, overrides);

  const attempt = async ([next, ...simpler]: Attempt[]): Promise<Answer> => {
    const isEffortLeftOut = effort !== undefined && next.model === model;
    if (isEffortLeftOut) onEffortLeftOut?.();
    try {
      const answer = await ask(next);
      if (isEffortLeftOut && asWanted !== model) refusedUntil.set(effortKey, Date.now() + ASKED_AGAIN_AFTER_MS);
      return answer;
    } catch (error) {
      if (simpler.length === 0 || !mayAskAgain() || isStopped(error) || cannotAnswerNow(error)) throw error;
      log.warn('The AI refused the request; asking again without what the program wished for', { model: model.name });
      return attempt(simpler);
    }
  };
  return attempt([
    ...(outputSchema && modelHasStructuredOutput(model) ? [{ model: asWanted, outputSchema }] : []),
    ...(asWanted !== model ? [{ model: asWanted }] : []),
    { model },
  ]);
}
