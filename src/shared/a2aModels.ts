/**
 * An outside agent as an AI of this FLUJO: a program somewhere else that speaks the A2A protocol. The model adapter
 * sends it the chat and shows its answer; the agent's address and access key are looked up when it is asked.
 */
import type { Model } from '@/shared/types/model';
import { isFleetModel } from '@/shared/fleetModels';

export const A2A_MODEL_PROVIDER = 'a2a' as const;

/** The model status event while FLUJO keeps trying to reach an outside agent. */
export const A2A_UNREACHABLE_STATUS = 'a2a_unreachable';

/** The saved outside agent a model stands for, and the one skill of it, when the person picked one. */
export interface A2AModelOrigin {
  peerId: string;
  skillId?: string;
}

export function isA2AModel(model: Pick<Model, 'provider'> | null | undefined): boolean {
  return model?.provider === A2A_MODEL_PROVIDER;
}

/**
 * True for a model that runs on another machine or in an outside agent. It works with the tools it has there, and it
 * uses the access of the person at this FLUJO, so no other program and no linked machine reaches it through this one.
 */
export function runsElsewhere(model: Pick<Model, 'provider' | 'id' | 'baseUrl'> | null | undefined): boolean {
  return isFleetModel(model) || isA2AModel(model);
}
