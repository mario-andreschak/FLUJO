import { DEFAULT_FLUJO_AGENT_ID } from '@/shared/flujoAgent';
import type { Flow } from '@/shared/types/flow';
import { materializeFallbackPolicy } from './fallbackPolicy';
import type { Model } from './model';

/** A chat needs an AI that can use apps. */
export const canAnswerChats = (model: Model, models: readonly Model[]): boolean =>
  materializeFallbackPolicy(model, [...models]).supportsTools !== false;

/** The AI the FLUJO agent uses, which answers new chats when the person chose it there. */
export function newChatAiOfAgent(agent: Pick<Flow, 'nodes'> | undefined): string | undefined {
  const bound = agent?.nodes.find(({ type }) => type === 'process')?.data.properties?.boundModel;
  return typeof bound === 'string' && bound ? bound : undefined;
}

export const newChatAiOf = (agents: readonly Flow[]): string | undefined =>
  newChatAiOfAgent(agents.find(({ id }) => id === DEFAULT_FLUJO_AGENT_ID));

/** The AI that answers a new chat: the first of the `chosen` ones that is there and can, else the first of the list that can. */
export const answersNewChats = (models: readonly Model[], ...chosen: Array<string | undefined>): Model | undefined =>
  [...chosen.flatMap(wanted => models.find(({ id }) => id === wanted) ?? []), ...models].find(model => canAnswerChats(model, models));
