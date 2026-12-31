import { useReading } from '@/frontend/hooks/useReading';
import { personasService } from '@/frontend/services/personas';
import type { PersonaComposition } from '@/shared/types/enduringAgent';
import { MEMORY_UPKEEP_ROLE } from '@/shared/types/enduringAgent/memoryUpkeepRole';

export interface Skill {
  /** Missing for the main work of the agent. */
  key?: string;
  name?: string;
  description?: string;
  flowId: string;
  isReady: boolean;
}

export const skillKeyOf = (behaviorSlotKey: string | undefined): string | undefined =>
  behaviorSlotKey === 'primary' ? undefined : behaviorSlotKey;

export function skillsOf({ core, coreFlowRef, behaviorCards }: PersonaComposition): Skill[] {
  const main = core ?? behaviorCards.find(({ slotKey }) => slotKey === 'primary');
  return [
    { flowId: main?.effectiveFlowRef ?? coreFlowRef ?? '', isReady: main?.readiness.state === 'ready' },
    ...behaviorCards
      .filter(({ slotKey }) => slotKey !== MEMORY_UPKEEP_ROLE && slotKey !== 'primary')
      .map(card => ({
        key: card.slotKey,
        name: card.name,
        description: card.description,
        flowId: card.effectiveFlowRef ?? '',
        isReady: card.readiness.state === 'ready',
      })),
  ];
}

export interface MemoryAgentSkills {
  /** Missing until they are known, and without an agent with memory. */
  skills?: Skill[];
  isFailed: boolean;
  readAgain: () => void;
}

/** What an agent with memory can be asked to do. */
export function useMemoryAgent(id: string | undefined): MemoryAgentSkills {
  const { value: skills, failure, readAgain } = useReading(id ?? null, async (agent) => skillsOf(await personasService.getComposition(agent)), ['personas']);
  return { skills, isFailed: Boolean(failure) && !skills, readAgain };
}
