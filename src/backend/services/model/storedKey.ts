import { refusal } from '@/shared/refusal';
import { MASKED_API_KEY } from '@/shared/types/constants';
import type { Model } from '@/shared/types/model';
import { sameKeyDestination, type KeyDestination } from '@/shared/types/model/keyDestination';

export interface KeyRequest {
  /** The key as the request carries it; missing or masked means the key of `source`. */
  given?: string;
  /** The person chose this workspace variable for this address in the form. */
  chosenHere?: boolean;
  source?: Model;
  wanted: KeyDestination;
  models: readonly Model[];
}

export interface KeyForDestination {
  key: string;
  /** Set when a stored key stays home: a model it was saved for. */
  savedFor?: Model;
}

function variablesIn(key: string): string[] {
  return [...key.matchAll(/\$\{global:([^}]+)\}/g)].map(match => match[1]);
}

/**
 * The one decision about where a stored key may go. A key the person typed goes where they say. A key FLUJO holds,
 * encrypted in a model or in a workspace variable that models use, goes only to an origin and provider it was saved
 * for; for anywhere else the answer is no key, and the model it belongs to.
 */
export function keyForDestination({ given, chosenHere, source, wanted, models }: KeyRequest): KeyForDestination {
  const held = given === undefined || given === MASKED_API_KEY;
  const key = held ? source?.ApiKey ?? '' : given;
  const variables = variablesIn(key);
  if (!key || (!held && (variables.length > 0 ? chosenHere : !/^encrypted(_failed)?:/.test(key)))) return { key };
  const saved = source ? [...models, source] : models;
  const holders = variables.length > 0
    ? variables.map(name => saved.filter(model => variablesIn(model.ApiKey ?? '').includes(name)))
    : [saved.filter(model => model.ApiKey === key)];
  const elsewhere = holders.find(group => group.length > 0 && !group.some(model => sameKeyDestination(model, wanted)));
  if (!elsewhere) return { key };
  return { key: '', savedFor: elsewhere.find(model => model.id === source?.id) ?? elsewhere[0] };
}

/** The saved key stays where it belongs. */
export const keyNeededAt = (place: string) =>
  refusal('ai-key-needed', `The saved key belongs to ${place}. Enter the key to use here.`, { place });
