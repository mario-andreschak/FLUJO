import { apiNameToStore, freeName, withApiNames } from '@/shared/apiNames';
import type { Model } from './model';

const fold = (name: string) => name.toLowerCase();

/** A program asks for a model by the name a person gave it, and for a fallback policy by its alias. */
const programName = (model: Model): string =>
  ((!model.fallbackPolicy && model.displayName?.trim()) || model.name || '').trim();

/** What follows `model-` when a program asks for this model; the whole name for a fallback policy. */
export const modelApiName = (model: Model): string => model.apiName ?? programName(model);

export const withModelApiNames = (models: readonly Model[]): Model[] => withApiNames(models, programName, fold);

/** `next` as it is stored: a taken name stays as the person wrote it, only the name for programs gets a number. */
export function withModelApiName(next: Model, stored: readonly Model[]): Model {
  if (next.fallbackPolicy) {
    const taken = new Set(stored.filter(model => model.id !== next.id).map(model => fold(model.name)));
    return { ...next, name: freeName(next.name, candidate => taken.has(fold(candidate))) };
  }
  const { apiName: _given, ...named } = next;
  void _given;
  const apiName = apiNameToStore<Model>(named, stored, programName, fold);
  return apiName ? { ...named, apiName } : named;
}
