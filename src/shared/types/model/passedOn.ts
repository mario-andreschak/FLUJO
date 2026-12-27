import type { Model } from './model';

/** How Ollama names the models of its own cloud, such as "gemma4:cloud" and "gpt-oss:120b-cloud", also in the copies FLUJO made of them. */
const CLOUD_NAME = /:(?:[^:/]+-)?cloud(?:-flujo)?$/i;

/** Where the questions to this AI go on to, when the Ollama that is asked does not answer them itself. */
export const passedOnTo = (model: Pick<Model, 'name' | 'passedOnTo'>): string | undefined =>
  model.passedOnTo ?? (CLOUD_NAME.test(model.name) ? 'ollama.com' : undefined);
