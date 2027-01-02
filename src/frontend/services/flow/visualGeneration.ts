'use client';

import type {
  StartVisualGenerationInput,
  VisualGenerationEvent,
  VisualGenerationResult,
} from '@/shared/types/flow/visualGeneration';
import type { NormalizedChatError } from '@/shared/types/execution/errors';
import { readJsonEventStream } from '@/frontend/utils/jsonEventReader';
import { answerOf } from '@/frontend/utils/request';

/** The AI did not do its part of the work. */
export class AiRefusedToBuild extends Error {
  constructor(readonly lastError: NormalizedChatError) {
    super(lastError.message);
  }
}

export async function startVisualGeneration(
  input: StartVisualGenerationInput,
  onEvent: (event: VisualGenerationEvent) => void | Promise<void>,
  signal?: AbortSignal,
): Promise<VisualGenerationResult> {
  const response = await fetch('/api/flow/generate/visual', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
    signal,
  });
  if (!response.ok) await answerOf(response);
  let result: VisualGenerationResult | null = null;
  let failed: Error | null = null;
  await readJsonEventStream<VisualGenerationEvent>(response, async (event) => {
    await onEvent(event);
    if (event.type === 'complete') result = event.result;
    if (event.type === 'error') failed = event.lastError ? new AiRefusedToBuild(event.lastError) : new Error(event.error);
  });
  if (failed) throw failed;
  if (!result) throw new Error('Visual generation ended without a completed draft.');
  return result;
}
