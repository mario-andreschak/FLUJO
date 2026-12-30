import type { Model } from './model';

/** Where the questions to this AI go on to, when the Ollama that is asked does not answer them itself. */
export const passedOnTo = ({ passedOnTo: host }: Pick<Model, 'passedOnTo'>): string | undefined => host || undefined;
