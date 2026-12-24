import { isOwnerCredentialBoundModel, type Model } from './model';

/** Why `model` cannot have the stand-in it names, or undefined when it can. */
export function validateStandIn(model: Model, models: readonly Model[]): string | undefined {
  if (model.standInId === undefined) return undefined;
  if (typeof model.standInId !== 'string' || !model.standInId.trim()) return 'standInId must be the id of an AI model';
  if (model.standInId === model.id) return 'An AI model cannot stand in for itself';
  const standIn = models.find(candidate => candidate.id === model.standInId);
  if (isOwnerCredentialBoundModel(model) || (standIn && isOwnerCredentialBoundModel(standIn))) {
    return 'Owner-bound models cannot have or be a stand-in';
  }
  return undefined;
}

/**
 * The AI that answers while `isAway` says which ones cannot: `model` itself, else its stand-in,
 * else the stand-in of that one. Undefined when none of them can.
 */
export function answeringModel(
  model: Model,
  models: readonly Model[],
  isAway: (candidate: Model) => boolean,
  allowed?: readonly string[],
): Model | undefined {
  const asked = new Set<string>();
  let candidate: Model | undefined = model;
  while (candidate && !asked.has(candidate.id)) {
    if (!isAway(candidate)) return candidate;
    asked.add(candidate.id);
    const next: string | undefined = candidate.standInId;
    candidate = models.find(({ id }) => id === next && (!allowed || allowed.includes(id)));
    if (candidate && isOwnerCredentialBoundModel(candidate)) return undefined;
  }
  return undefined;
}
