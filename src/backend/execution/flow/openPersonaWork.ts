const FINISHED = new Set(['completed', 'cancelled', 'error']);

export interface OpenPersonaWork {
  personaId: string;
  dispatchId: string;
  activityId?: string;
  conversationId?: string;
}

/** What agents with memory do or still have to do, of one of them or of all. A damaged record is left out, so it holds nothing else up. */
export async function openPersonaWork(personaId?: string): Promise<OpenPersonaWork[]> {
  const { listPersonaFlowDispatches } = await import('@/backend/services/enduringAgents');
  const open = await listPersonaFlowDispatches(personaId, ({ state }) => state === 'open', { leaveOutUnreadable: true });
  return open.filter(({ state }) => !FINISHED.has(state)).map(({ id, personaId: owner, activityId, outcome, flowInput }) => ({
    personaId: owner, dispatchId: id, activityId, conversationId: outcome?.conversationId ?? flowInput?.conversationId,
  }));
}
