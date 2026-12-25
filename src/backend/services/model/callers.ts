import type { Model } from '@/shared/types/model';
import { usesAntigravitySignIn } from '@/shared/types/model/antigravitySignIn';
import { isA2AModel, runsElsewhere } from '@/shared/a2aModels';
import { isFleetModel } from '@/shared/fleetModels';
import type { ModelCaller } from './adapters/types';
import { outsideAppSignInError } from './adapters/antigravitySignIn';

/**
 * Which saved models a caller may reach. Outside apps never reach:
 *
 * - an Antigravity model that runs on the computer's Google sign-in: Google's terms forbid using it as a model for
 *   other software (see `antigravitySignIn.ts`);
 * - a Fleet model (#1954): it runs on another machine of this FLUJO's fleet, with that machine's tools and this
 *   machine's link to it, which is for the person on this machine only. A linked machine that calls this one is an
 *   outside app too, so it can never reach a third machine through this one;
 * - an outside agent (A2A) the person connected: FLUJO calls it with the person's access key, which is for the
 *   person's own chats and agents only.
 *
 * A fallback policy (its members are in `models`) is closed to them only when every member it names is one of
 * these; otherwise the policy skips those members for them.
 */
function onlyForFlujo(model: Model): boolean {
  return usesAntigravitySignIn(model) || runsElsewhere(model);
}

function membersOf(model: Model, models: readonly Model[]): Model[] {
  return (model.fallbackPolicy?.modelIds ?? [])
    .map(id => models.find(item => item.id === id))
    .filter((member): member is Model => member !== undefined);
}

export function callerMayUseModel(caller: ModelCaller, model: Model, models: readonly Model[]): boolean {
  if (caller === 'flujo') return true;
  if (!model.fallbackPolicy) return !onlyForFlujo(model);
  const members = membersOf(model, models);
  return !members.length || members.some(member => !onlyForFlujo(member));
}

export const FLEET_MODEL_NOT_FOR_OUTSIDE_APPS = 'fleet_model_not_for_outside_apps';

const RUNS_ON_ANOTHER_MACHINE = 'runs on another machine of this FLUJO\'s fleet, with that machine\'s tools. Only '
  + 'this FLUJO\'s own chats and agents may use it: other apps and connected machines cannot reach that machine through '
  + 'this one.';

export const A2A_MODEL_NOT_FOR_OUTSIDE_APPS = 'a2a_model_not_for_outside_apps';

/** Why an outside app may not use `model` (see `callerMayUseModel`), in plain words. */
export function outsideAppModelRefusal(model: Model, models: readonly Model[]): { message: string; code: string; status: number } {
  const policy = Boolean(model.fallbackPolicy);
  const members = policy ? membersOf(model, models) : [model];
  if (members.some(isA2AModel)) {
    return {
      message: policy
        ? 'Every model in this fallback policy runs somewhere else with this person\'s own access, so only this FLUJO\'s '
          + 'own chats and agents may use it. To use this policy from another app, add a model that runs on this machine to it.'
        : 'This model is an outside agent that the person connected to FLUJO. Only this FLUJO\'s own chats and agents may '
          + 'use it: connect the other app to the agent itself, or choose another model.',
      code: A2A_MODEL_NOT_FOR_OUTSIDE_APPS,
      status: 403,
    };
  }
  if (!members.some(isFleetModel)) {
    const refusal = outsideAppSignInError(policy);
    return { message: refusal.message, code: refusal.code, status: refusal.status };
  }
  return {
    message: policy
      ? 'Every model in this fallback policy runs on another machine of this FLUJO\'s fleet or on the Google sign-in '
        + 'of the computer running FLUJO, so only this FLUJO\'s own chats and agents may use it. To use this policy '
        + 'from another app, add a model that runs on this machine to it.'
      : `This model ${RUNS_ON_ANOTHER_MACHINE} To use it from another app or machine, use the model on the machine it `
        + 'runs on, or choose another model.',
    code: FLEET_MODEL_NOT_FOR_OUTSIDE_APPS,
    status: 403,
  };
}
