import { collectionIndex } from '@/utils/storage/collectionIndex';

import { ENDURING_AGENT_COLLECTIONS } from './collections';
import type { PersonaFlowDispatchRecord } from './personaDispatcher';

/** What tells whether a dispatch has to be opened. Its owner never changes, and what has ended stays ended. */
interface DispatchFacts {
  personaId: string;
  chats: string[];
  activityId?: string;
  /** For an upkeep run: the Activity whose chat it reads. */
  maintains?: string;
  /** `settled`: nothing about it is left to do after a crash either. */
  state: 'open' | 'ended' | 'settled';
}

const ENDED = new Set(['completed', 'error', 'cancelled']);

const dispatchFacts = collectionIndex(ENDURING_AGENT_COLLECTIONS.flowDispatches, (record: Partial<PersonaFlowDispatchRecord> | null): DispatchFacts | undefined => {
  if (typeof record?.personaId !== 'string' || !record.admission) return undefined;
  const { personaId, admission, flowInput, outcome, terminalProjectionsSettledAt } = record;
  return {
    personaId,
    activityId: record.activityId ?? outcome?.activityId,
    chats: [...new Set([flowInput?.conversationId, outcome?.conversationId].filter((chat) => chat !== undefined))],
    maintains: admission.kind === 'maintenance' ? admission.source?.sourceId : undefined,
    state: !ENDED.has(record.state!) ? 'open' : terminalProjectionsSettledAt === undefined ? 'ended' : 'settled',
  };
});

/**
 * Tells by the id whether a dispatch has to be opened to answer a question. One that says nothing about itself, because
 * it is damaged, is opened too, so a strict read still stops at it. A page does not wait until every file was looked at
 * after a start.
 */
export async function dispatchesWhere(
  isWanted: (facts: DispatchFacts) => boolean, { forPage = false } = {},
): Promise<(id: string) => boolean> {
  const known = await (forPage ? dispatchFacts.known() : dispatchFacts.checked());
  return (id) => {
    const facts = known.get(id);
    return !facts || isWanted(facts);
  };
}

/** The work of a Persona in one chat, and the upkeep runs that read it. */
export async function dispatchesOfUpkeep(personaId: string, conversationId: string): Promise<(id: string) => boolean> {
  const isWorkThere = (facts: DispatchFacts) => facts.maintains === undefined && facts.chats.includes(conversationId);
  const activities = new Set([...(await dispatchFacts.checked()).values()].filter(isWorkThere).map(({ activityId }) => activityId));
  return dispatchesWhere((facts) => facts.personaId === personaId
    && (isWorkThere(facts) || (facts.maintains !== undefined && activities.has(facts.maintains))));
}
