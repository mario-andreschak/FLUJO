import { useEffect, useState } from 'react';
import { useResetOnChange } from '@/frontend/hooks/useResetOnChange';
import { personasService } from '@/frontend/services/personas';
import type { PersonaComposition } from '@/shared/types/enduringAgent';

export interface Skill {
  /** Missing for the main work of the agent. */
  key?: string;
  name?: string;
  description?: string;
  flowId: string;
  isReady: boolean;
}

function skillsOf({ core, coreFlowRef, behaviorCards }: PersonaComposition): Skill[] {
  return [
    { flowId: core?.effectiveFlowRef ?? coreFlowRef ?? '', isReady: core?.readiness.state === 'ready' },
    ...behaviorCards.map(card => ({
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
  const [skills, setSkills] = useState<Skill[]>();
  const [isFailed, setIsFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useResetOnChange(id, () => { setSkills(undefined); setIsFailed(false); });
  useEffect(() => {
    if (!id) return undefined;
    let isShown = true;
    personasService.getComposition(id).then(
      composition => { if (isShown) { setSkills(skillsOf(composition)); setIsFailed(false); } },
      () => { if (isShown) setIsFailed(true); },
    );
    return () => { isShown = false; };
  }, [id, attempt]);
  return { skills, isFailed, readAgain: () => setAttempt(attempt + 1) };
}
