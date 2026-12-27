import { inShortTurns } from '@/utils/shortTurn';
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
  /** Missing unless it went well. */
  completedAt?: number;
  /** For an upkeep run: it left out a message no AI could read. */
  passedOver?: true;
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
    completedAt: record.state === 'completed' ? record.completedAt ?? 0 : undefined,
    passedOver: record.maintenancePlan?.read?.passedOver ? true : undefined,
    state: !ENDED.has(record.state!) ? 'open' : terminalProjectionsSettledAt === undefined ? 'ended' : 'settled',
  };
}, { outlivesUpdate: true });

/**
 * Tells by the id whether a dispatch has to be opened to answer a question. One that says nothing about itself, because
 * it is damaged, is opened too, so a strict read still stops at it. `atOnce`: without waiting until every file was looked
 * at after a start, for a page and for whoever leaves out only what is settled and so never changes again.
 */
export async function dispatchesWhere(
  isWanted: (facts: DispatchFacts) => boolean, { atOnce = false } = {},
): Promise<(id: string) => boolean> {
  const known = await (atOnce ? dispatchFacts.known() : dispatchFacts.checked());
  return (id) => {
    const facts = known.get(id);
    return !facts || isWanted(facts);
  };
}

/** The chats where a Persona still works or which it still has to read for its notes, and for each chat those in which it made its notes from it. */
export async function readingOfPersona(personaId: string): Promise<{ needed: Set<string>; notesFrom: Map<string, string[]> }> {
  const all = [...(await dispatchFacts.checked()).values()].filter((facts) => facts.personaId === personaId);
  const chatsOfWork = new Map(all.filter(({ maintains }) => maintains === undefined).map(({ activityId, chats }) => [activityId, chats]));
  const needed = new Set<string>();
  const notesFrom = new Map<string, string[]>();
  for (const { state, chats, maintains } of all) {
    const read = (maintains !== undefined && chatsOfWork.get(maintains)) || [];
    if (state !== 'settled') [...chats, ...read].forEach((chat) => needed.add(chat));
    for (const chat of read) notesFrom.set(chat, [...notesFrom.get(chat) ?? [], ...chats]);
  }
  return { needed, notesFrom };
}

const lastCompletion = (all: readonly DispatchFacts[]) => all.reduce((last, { completedAt = -1 }) => Math.max(last, completedAt), -1);

/**
 * What tells how far upkeep is with one chat of a Persona: the last work there that went well, and the upkeep runs that
 * read the chat. Of those that went well only the last ones and their work, so it is as few after 10,000 messages as after 10.
 */
export async function dispatchesOfUpkeep(personaId: string, conversationId: string): Promise<(id: string) => boolean> {
  const [works, everyRun]: [DispatchFacts[], DispatchFacts[]] = [[], []];
  await inShortTurns([...(await dispatchFacts.checked()).values()], (facts) => {
    if (facts.maintains !== undefined) everyRun.push(facts);
    else if (facts.personaId === personaId && facts.completedAt !== undefined && facts.chats.includes(conversationId)) works.push(facts);
  });
  const activities = new Set(works.map(({ activityId }) => activityId));
  const isRunThere = ({ maintains }: DispatchFacts) => maintains !== undefined && activities.has(maintains);
  const runs = everyRun.filter(isRunThere);
  const [lastWork, lastRun, lastPassedOver] = [works, runs, runs.filter(({ passedOver }) => passedOver)].map(lastCompletion);
  const saysMore = ({ completedAt, passedOver }: DispatchFacts) =>
    completedAt === undefined || completedAt >= lastRun || (passedOver === true && completedAt >= lastPassedOver);
  const read = new Set(runs.filter(saysMore).map(({ maintains }) => maintains));
  return dispatchesWhere((facts) => facts.personaId === personaId && (isRunThere(facts) ? saysMore(facts)
    : facts.maintains === undefined && activities.has(facts.activityId) && (facts.completedAt! >= lastWork || read.has(facts.activityId))));
}
