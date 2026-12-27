import { useSetupServices } from '@/frontend/chat/setup/services';
import { useReading } from '@/frontend/hooks/useReading';
import { DEFAULT_FLUJO_AGENT_ID } from '@/shared/flujoAgent';
import type { Flow } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import { answersNewChats, newChatAiOf } from '@/shared/types/model/newChats';

const WHAT_COUNTS = ['agents', 'chats', 'models'] as const;

/** The AI a new chat of this person begins with. Nobody while another agent answered their last one. */
export function useNewChatAi(models: readonly Model[], agents: readonly Flow[]): { ai: Model | undefined; readAgain: () => Promise<void> } {
  const { newChat } = useSetupServices();
  const { value, readAgain } = useReading('new-chat', () => newChat(), WHAT_COUNTS);
  const answerer = value?.answerer;
  const isAnotherAgent = !answerer || answerer.kind === 'memory' || (answerer.kind === 'agent' && answerer.id !== DEFAULT_FLUJO_AGENT_ID);
  return { ai: isAnotherAgent ? undefined : answersNewChats(models, answerer.id, newChatAiOf(agents)), readAgain };
}
