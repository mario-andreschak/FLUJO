import { createProviderAttemptRecorder } from '@/backend/execution/flow/handlers/providerAttemptStatistics';
import { credentialFingerprint } from '@/backend/services/statistics';
import { newStatisticsInvocationId } from '@/backend/services/statistics/metadata';
import { modelCallerOf } from './modelCaller';
import type { CompletionAdapter, CompletionInput, CompletionResult } from './types';

type Call<Input extends CompletionInput> = (input: Input) => Promise<CompletionResult>;

function counted<Input extends CompletionInput>(call: Call<Input>): Call<Input> {
  return async input => {
    if (input.onProviderAttempt) return call(input);
    const credentialId = await credentialFingerprint(input.apiKey).catch(() => undefined);
    const record = createProviderAttemptRecorder({
      runId: input.runId,
      nodeId: input.nodeId,
      caller: modelCallerOf(input),
      invocationId: newStatisticsInvocationId(),
      contextWindow: input.model.contextWindow,
      routing: () => ({ model: input.model, credentialId }),
      revisionMaterial: input,
    });
    const startedAt = performance.now();
    let isRecorded = false;
    const recordWhole = (observation: Pick<Parameters<typeof record>[0], 'outcome' | 'result' | 'error'>) => {
      if (!isRecorded) record({ ...observation, durationMs: Math.round(performance.now() - startedAt) });
    };
    try {
      const result = await call({ ...input, onProviderAttempt: observation => { isRecorded = true; record(observation); } });
      recordWhole({ outcome: 'completed', result: result.completion });
      return result;
    } catch (error) {
      recordWhole({ outcome: input.signal?.aborted ? 'cancelled' : 'error', error });
      throw error;
    }
  };
}

/** Usage counts every call to an AI: here, unless whoever calls counts it (`onProviderAttempt`). */
export function countCalls(adapter: CompletionAdapter): CompletionAdapter {
  adapter.createCompletion = counted(adapter.createCompletion.bind(adapter));
  if (adapter.createStreamCompletion) adapter.createStreamCompletion = counted(adapter.createStreamCompletion.bind(adapter));
  return adapter;
}
