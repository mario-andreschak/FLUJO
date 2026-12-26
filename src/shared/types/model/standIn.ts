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
 * Who answers when `model` cannot, one after the other: its stand-in, then the stand-in of that one. `isCircle` when the
 * last one leads back to one that was asked already.
 */
export function standInsOf(model: Model, models: readonly Model[], allowed?: readonly string[]): { standIns: Model[]; isCircle: boolean } {
  const standIns: Model[] = [];
  for (let next = model.standInId; next !== undefined;) {
    if (next === model.id || standIns.some(({ id }) => id === next)) return { standIns, isCircle: true };
    const standIn = models.find(({ id }) => id === next && (!allowed || allowed.includes(id)));
    if (!standIn || isOwnerCredentialBoundModel(standIn)) break;
    standIns.push(standIn);
    next = standIn.standInId;
  }
  return { standIns, isCircle: false };
}

/**
 * The AI that answers while `isAway` says which ones cannot: `model` itself, else its stand-in,
 * else the stand-in of that one. Undefined when none of them can.
 */
export function modelNotAway(
  model: Model,
  models: readonly Model[],
  isAway: (candidate: Model) => boolean,
  allowed?: readonly string[],
): Model | undefined {
  return [model, ...standInsOf(model, models, allowed).standIns].find(candidate => !isAway(candidate));
}
