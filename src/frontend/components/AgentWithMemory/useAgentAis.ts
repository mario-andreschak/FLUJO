"use client";

import { useAis } from '@/frontend/components/Agents/useAgentsData';
import { useReading } from '@/frontend/hooks/useReading';
import { personasService } from '@/frontend/services/personas';
import { useAgentPage } from './AgentContext';
import { aisOfAgent } from './agentAis';

/** Which AIs this agent thinks with. Missing until it is known. */
export function useAgentAis() {
  const { id } = useAgentPage();
  const { models } = useAis();
  const { value: composition, readAgain } = useReading(`parts of ${id}`, () => personasService.getComposition(id), ['personas', 'agents']);
  return { models, used: composition && models ? aisOfAgent(composition, models) : undefined, readAgain };
}
