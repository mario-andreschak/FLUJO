import type { Model } from './model';
import type { NormalizedModel } from './response';

/** Everything the provider says about one model. A model chosen from the list drops what was known about the one before. */
export function factsOfListed(model: NormalizedModel, isChosen: boolean): Partial<Model> {
  const { contextWindow, maxTokens, passedOnTo, supportsTools, supportedParameters, inputModalities, outputModalities, visionInputCapability } = model;
  const facts = { supportsTools, supportedParameters, inputModalities, outputModalities, visionInputCapability };
  const limits = { contextWindow, maxTokens, passedOnTo };
  const known = (values: Partial<Model>) => Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
  return { ...known(facts), ...(isChosen ? limits : known(limits)) };
}
