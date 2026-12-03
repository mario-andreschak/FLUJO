import type { Model } from '@/shared/types/model';
import { usesAntigravitySignIn } from '@/shared/types/model/antigravitySignIn';
import type { ModelCaller } from './adapters/types';

/**
 * Which saved models a caller may reach. Outside apps never reach an
 * Antigravity model that runs on the computer's Google sign-in: Google's terms
 * forbid using it as a model for other software (see `antigravitySignIn.ts`).
 * A fallback policy (its members are in `models`) is closed to them only when
 * every member it names runs on that sign-in; otherwise the policy skips those
 * members for them.
 */
export function callerMayUseModel(caller: ModelCaller, model: Model, models: readonly Model[]): boolean {
  if (caller === 'flujo') return true;
  if (!model.fallbackPolicy) return !usesAntigravitySignIn(model);
  const members = model.fallbackPolicy.modelIds
    .map(id => models.find(item => item.id === id))
    .filter((member): member is Model => member !== undefined);
  return !members.length || members.some(member => !usesAntigravitySignIn(member));
}
