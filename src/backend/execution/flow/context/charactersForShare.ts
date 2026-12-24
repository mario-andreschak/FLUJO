import type OpenAI from 'openai';
import type { ContextBudget } from './budget';

/**
 * How many characters of plain text fit in a share of the budget, using the
 * tightest limit's cost per character for this text.
 */
export function charactersForShare(budget: ContextBudget, share: number, sample: string): number {
  if (share <= 0) return 0;
  const probe = sample.length >= 64 ? sample : sample.padEnd(64, ' ');
  const message: OpenAI.ChatCompletionMessageParam = { role: 'assistant', content: probe };
  const perCharacter = Math.max(...budget.limits.map(limit =>
    Math.max(0, limit.measure([message]) - limit.measure([])) / probe.length / limit.limit));
  return perCharacter > 0 ? Math.floor(share / perCharacter) : Number.MAX_SAFE_INTEGER;
}
