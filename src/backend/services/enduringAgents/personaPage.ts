import { interruptedTasks } from '@/backend/services/originalOwner/interrupted';
import type {
  MemoryItem,
  PersonaActivityKind,
  PersonaAppGrant,
  PersonaHistory,
  PersonaPresentationOutcome,
  PersonaPresentationSummary,
} from '@/shared/types/enduringAgent';

import { activityIdForMailbox } from './ids';
import { getActivityIndex, getMailboxIndex } from './indexing';
import { readLatestNotes } from './personaNotes';
import {
  latestTaskActivities,
  projectConversations,
  projectCurrent,
  projectHistory,
  projectTasks,
  queuedInputCount,
  type PersonaWork,
} from './personaPresentation';
import { dispatchesToShow, resultsOf, sourcesAtWork } from './personaResults';
import { observeRuntime } from './runtimeObservability';
import {
  getPersonaLease,
  getPersonaSetup,
  listPersonaAppGrants,
  listPersonaMailboxItems,
  listPersonaWorkItems,
  inspectPersonaLease,
  type PersonaBundle,
  type PersonaSetup,
} from './store';

const LATEST_NOTES = 3;

export interface PersonaPage extends PersonaSetup, Pick<PersonaBundle, 'workItems' | 'lease'> {
  appGrants: PersonaAppGrant[];
  memory: { toLookAt: number; latest: MemoryItem[] };
  runtime: ReturnType<typeof observeRuntime>;
  presentation: Pick<PersonaPresentationSummary, 'tasks' | 'current' | 'queuedInputCount'>;
}

/** What the indexes say of the work, with the records of what waits. Work that has ended is not opened. */
async function readWork(personaId: string): Promise<PersonaWork> {
  const [workItems, activities, mailboxItems] = await Promise.all([
    listPersonaWorkItems(personaId),
    getActivityIndex(personaId).then(({ entries }) => (
      entries.toSorted((left, right) => right.updatedAt - left.updatedAt || left.id.localeCompare(right.id))
    )),
    listPersonaMailboxItems(personaId, { statuses: ['queued', 'claimed', 'coalesced'] }),
  ]);
  return { workItems, activities, mailboxItems };
}

async function observe(persona: PersonaSetup['persona'], work: PersonaWork, lease: PersonaBundle['lease']): Promise<PersonaPage['runtime']> {
  const opened = new Map(work.mailboxItems.map((item) => [item.id, item]));
  const { entries } = await getMailboxIndex(persona.id);
  /** Somebody works on it, and what it began with is not among what waits. */
  const endedEarly = lease?.status === 'active' && !work.mailboxItems.some(({ claimedActivityId }) => claimedActivityId === lease.activityId)
    ? lease.activityId : undefined;
  return observeRuntime({
    persona,
    lease,
    activities: work.activities,
    mailboxItems: entries.map((entry) => opened.get(entry.id) ?? {
      ...entry,
      status: entry.status as 'completed',
      claimedActivityId: endedEarly && activityIdForMailbox(entry.id) === endedEarly ? endedEarly : undefined,
    }),
  });
}

/** One Persona for its page. The page asks for its notes and its history apart, a part at a time. */
export async function readPersonaPage(personaId: string, { endedTasks }: { endedTasks: number }): Promise<PersonaPage | null> {
  const setup = await getPersonaSetup(personaId);
  if (!setup) return null;
  const [work, lease, appGrants, memory] = await Promise.all([
    readWork(personaId),
    getPersonaLease(personaId).then(inspectPersonaLease),
    listPersonaAppGrants(personaId),
    readLatestNotes(personaId, LATEST_NOTES),
  ]);
  const runtime = await observe(setup.persona, work, lease);
  const activeActivityId = runtime.projection.active?.activityId;

  const latest = latestTaskActivities(work);
  const shown = projectTasks(work, { activeActivityId }).filter(({ state }) => state === 'completed').slice(0, endedTasks);
  const dispatches = await dispatchesToShow(personaId, new Set(shown.flatMap(({ id }) => latest.get(id)?.id ?? [])));
  const atWork = sourcesAtWork(dispatches);
  const interruptedTaskIds = await interruptedTasks(personaId, work.workItems
    .filter(({ id, status }) => !atWork.has(id) && status !== 'completed' && status !== 'cancelled').map(({ id }) => id));
  return {
    ...setup,
    appGrants: appGrants.sort((left, right) => left.mcpServerName.localeCompare(right.mcpServerName) || left.id.localeCompare(right.id)),
    workItems: [...work.workItems],
    lease,
    memory,
    runtime,
    presentation: {
      tasks: projectTasks(work, { activeActivityId, interruptedTaskIds, ...resultsOf(dispatches) }),
      current: projectCurrent(work, activeActivityId),
      queuedInputCount: queuedInputCount(work),
    },
  };
}

export interface PersonaHistoryQuery {
  chats: number;
  entries: number;
  kind?: PersonaActivityKind;
  outcome?: PersonaPresentationOutcome;
  since?: number;
}

/** What a Persona did, `entries` of it and `chats` of its chats. Only the results of these are opened. */
export async function readPersonaHistory(personaId: string, query: PersonaHistoryQuery): Promise<PersonaHistory> {
  const work = await readWork(personaId);
  const { activities, entriesOf } = projectHistory(work);
  const found = activities.filter(({ kind, outcome, occurredAt }) => (
    (!query.kind || kind === query.kind) && (!query.outcome || outcome === query.outcome) && occurredAt >= (query.since ?? 0)
  ));
  const shown = found.slice(0, query.entries);
  const dispatches = await dispatchesToShow(personaId, new Set(shown.map(({ activity }) => activity.id)));
  return {
    chats: projectConversations(work, query.chats),
    total: activities.length,
    kinds: [...new Set(activities.map(({ kind }) => kind))],
    outcomes: [...new Set(activities.map(({ outcome }) => outcome))],
    count: found.length,
    entries: entriesOf(shown, resultsOf(dispatches)),
  };
}
