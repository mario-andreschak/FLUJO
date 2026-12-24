import type { ChatSetup } from '@/shared/types/chatPage';
import type { Model } from '@/shared/types/model';

export type Answerer = ChatSetup['answerer'];

/** Stands in the setup of a new chat until the person has an AI. */
export const NOBODY: Answerer = { kind: 'ai', id: '', name: '' };

export const isSomebody = (answerer: Answerer): boolean => answerer.id !== '';

export const nameOfAi = (model: Model): string => model.displayName || model.name;

export const isFirstThisThenThat = (model: Model): boolean => model.fallbackPolicy !== undefined;

export const answererOfAi = (model: Model): Answerer => ({
  kind: isFirstThisThenThat(model) ? 'choice' : 'ai',
  id: model.id,
  name: nameOfAi(model),
});
