import type { ChatSetup } from '@/shared/types/chatPage';
import type { Model } from '@/shared/types/model';

export type Answerer = ChatSetup['answerer'];

/** Stands in the setup of a new chat until the person has an AI. */
export const NOBODY: Answerer = { kind: 'ai', id: '', name: '' };

/** Several answer, one after the other. Who they are stands in `ChatSetup.meeting`. */
export const MEETING: Answerer = { kind: 'meeting', id: 'meeting', name: '' };

export const isMeeting = ({ kind }: Answerer): boolean => kind === 'meeting';

export const isSomebody = (answerer: Answerer): boolean => answerer.id !== '';

export const isAi = ({ kind }: Answerer): boolean => kind === 'ai' || kind === 'choice';

/** An agent can be made of what the AI of this chat has. A chat with an agent has one already. */
export const canBecomeAgent = (answerer: Answerer): boolean => isAi(answerer) && isSomebody(answerer);

export const nameOfAi = (model: Model): string => model.displayName || model.name;

export const isFirstThisThenThat = (model: Model): boolean => model.fallbackPolicy !== undefined;

export const answererOfAi = (model: Model): Answerer => ({
  kind: isFirstThisThenThat(model) ? 'choice' : 'ai',
  id: model.id,
  name: nameOfAi(model),
});
