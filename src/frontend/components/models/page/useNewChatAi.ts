import { useLastSetup } from '@/frontend/chat/store/newChatSetup';
import { DEFAULT_FLUJO_AGENT_ID } from '@/shared/flujoAgent';
import type { Flow } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import { answersNewChats, newChatAiOf } from '@/shared/types/model/newChats';

/** The AI a new chat begins with in this browser. Nobody while another agent answered the last one. */
export function useNewChatAi(models: readonly Model[], agents: readonly Flow[]): Model | undefined {
  const { answerer } = useLastSetup();
  const isAnotherAgent = answerer?.kind === 'memory'
    || (answerer?.kind === 'agent' && answerer.id !== DEFAULT_FLUJO_AGENT_ID && agents.some(({ id }) => id === answerer.id));
  if (isAnotherAgent) return undefined;
  return answersNewChats(models, answerer?.kind === 'ai' ? answerer.id : undefined, newChatAiOf(agents));
}
