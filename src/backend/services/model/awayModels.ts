import { workspaceCacheKey } from '@/utils/workspace';
import type { Model } from '@/shared/types/model';

const awayUntil = new Map<string, number>();
const SHORTEST_PAUSE_MS = 60_000;

/** A new key, sign-in or address makes it another AI, which may answer at once. */
const keyOf = (model: Model) => workspaceCacheKey('away-model', model.id, model.name, model.baseUrl ?? '', model.ApiKey);

/** Its plan is used up or its provider does not answer, until the time the provider named. */
export function markAway(model: Model, retryAt = 0): void {
  const now = Date.now();
  for (const [key, until] of awayUntil) if (until <= now) awayUntil.delete(key);
  awayUntil.set(keyOf(model), Math.max(retryAt, now + SHORTEST_PAUSE_MS));
}

export function isAway(model: Model): boolean {
  return (awayUntil.get(keyOf(model)) ?? 0) > Date.now();
}
