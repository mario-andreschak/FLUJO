import { claudeTakesEffort } from '@/shared/types/model/modelGenerations';

/**
 * Anthropic counts the model's thinking inside `max_tokens`. A reasoning model
 * that thinks until the cap ends the turn with `stop_reason: max_tokens` and no
 * text, so the cap has to leave room for thinking as well as the answer.
 *
 * The Messages API requires `max_tokens`, so when nobody configured one this is
 * the value sent. It grows with the configured thinking level. A model that
 * takes Effort thinks on its own when none is set (Claude 5 models think
 * adaptively by default), so it gets the room of the `high` level; only an older
 * model without Effort keeps the plain 8192.
 */
export const ANTHROPIC_PLAIN_MAX_TOKENS = 8192;

const MAX_TOKENS_BY_EFFORT: Readonly<Record<string, number>> = {
  low: 16_000,
  medium: 16_000,
  high: 32_000,
  xhigh: 64_000,
  max: 64_000,
};

const UNKNOWN_EFFORT_MAX_TOKENS = 16_000;

/** The largest default above, and the most a default is ever raised to. */
export const ANTHROPIC_LARGEST_DEFAULT_MAX_TOKENS = 64_000;

export function anthropicDefaultMaxTokens(reasoningEffort: string | undefined, modelName = ''): number {
  if (!reasoningEffort) return claudeTakesEffort(modelName) ? MAX_TOKENS_BY_EFFORT.high : ANTHROPIC_PLAIN_MAX_TOKENS;
  return thinkingRoomTokens(reasoningEffort);
}

/** The output room a thinking level needs, on any provider that counts thinking inside the output cap. */
export function thinkingRoomTokens(level: string | undefined): number {
  return (level ? MAX_TOKENS_BY_EFFORT[level] : undefined) ?? UNKNOWN_EFFORT_MAX_TOKENS;
}

/**
 * The cap to send after a reply ended at the output cap with no answer: twice
 * what the model just used, so thinking that filled the old cap has room to
 * finish. `ceiling` is the largest value this model can be asked for.
 */
export function raisedOutputCap(usedTokens: number, ceiling: number): number | undefined {
  if (!Number.isFinite(usedTokens) || usedTokens <= 0) return undefined;
  const raised = Math.min(Math.floor(usedTokens) * 2, ceiling);
  return raised > usedTokens ? raised : undefined;
}
