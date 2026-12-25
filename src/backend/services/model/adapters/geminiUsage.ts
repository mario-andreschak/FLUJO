import type OpenAI from 'openai';
import type { Interactions } from '@google/genai';
import { contextUsageFromCompletion } from './contextUsage';

/** Interactions counts thinking separately from visible output; cached input is a subset. */
export function mapInteractionUsage(usage?: Interactions.Usage): OpenAI.Completions.CompletionUsage | undefined {
  if (!usage) return undefined;
  const prompt = usage.total_input_tokens ?? 0;
  const reasoning = usage.total_thought_tokens ?? 0;
  const output = (usage.total_output_tokens ?? 0) + reasoning;
  return {
    prompt_tokens: prompt, completion_tokens: output, total_tokens: usage.total_tokens ?? prompt + output,
    ...(usage.total_cached_tokens !== undefined ? { prompt_tokens_details: { cached_tokens: usage.total_cached_tokens } } : {}),
    ...(usage.total_thought_tokens !== undefined ? { completion_tokens_details: { reasoning_tokens: reasoning } } : {}),
  };
}

/** Continuation hops sum their billing; the input window uses the first hop's prompt. */
export function interactionContextUsage(usage?: Interactions.Usage, contextWindow?: number) {
  const snapshot = mapInteractionUsage(usage);
  if (snapshot && usage?.initial_input_tokens !== undefined) snapshot.prompt_tokens = usage.initial_input_tokens;
  return contextUsageFromCompletion(snapshot, contextWindow, true);
}
