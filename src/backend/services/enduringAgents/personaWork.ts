import maxBy from 'lodash/maxBy';
import omit from 'lodash/omit';

import { openConversationIndex } from '@/backend/execution/flow/conversationIndex';
import { asksPerson } from '@/shared/types/chatPage';
import type { PersonaWorkItem, PersonaWorkItemStatus } from '@/shared/types/enduringAgent';
import type { AgentWork } from '@/shared/utils/agentWork';

import { getActivityIndex, type PersonaActivityIndexEntry } from './indexing';
import type { PersonaFlowDispatchRecord } from './personaDispatcher';
import { projectCurrent, projectTasks, withResults, type PersonaWork } from './personaPresentation';
import { interruptedAmong, resultsOf } from './personaResults';
import { listPersonaMailboxItems, listPersonaWorkItems } from './store';

const OPEN: PersonaWorkItemStatus[] = ['open', 'in_progress', 'blocked'];

/** The tasks and goals that are not over, with the ones they belong to or wait for. */
async function openWorkItems(personaId: string): Promise<PersonaWork['workItems']> {
  const open = await listPersonaWorkItems(personaId, { statuses: OPEN });
  const known = new Set(open.map(({ id }) => id));
  const others = open.flatMap(({ dependencyIds, parentGoalId }) => [...dependencyIds, ...(parentGoalId ? [parentGoalId] : [])])
    .filter((id) => !known.has(id));
  return others.length > 0 ? [...open, ...await listPersonaWorkItems(personaId, { ids: others })] : open;
}

const LATEST = 4;
const finishedAt = ({ completedAt, updatedAt }: PersonaWorkItem) => completedAt ?? updatedAt;

/** The task it finished last. The index knows when each was changed last, and that is never before it was finished. */
export async function lastFinishedTask(personaId: string): Promise<PersonaWorkItem | undefined> {
  let last: PersonaWorkItem | undefined;
  for (let offset = 0; ; offset += LATEST) {
    const some = await listPersonaWorkItems(personaId, { statuses: ['completed'], limit: LATEST, offset });
    last = maxBy([...(last ? [last] : []), ...some], finishedAt);
    if (!last || some.length < LATEST || finishedAt(last) >= some[some.length - 1].updatedAt) return last;
  }
}

/** The index hands out the same entries until one of them changes. */
const sorted = new WeakMap<readonly PersonaActivityIndexEntry[], readonly PersonaActivityIndexEntry[]>();

function newestFirst(entries: readonly PersonaActivityIndexEntry[]): readonly PersonaActivityIndexEntry[] {
  const known = sorted.get(entries) ?? entries.toSorted((left, right) => right.updatedAt - left.updatedAt || left.id.localeCompare(right.id));
  sorted.set(entries, known);
  return known;
}

/**
 * What the indexes say of the work, with the records of what waits. Work that has ended is not opened, and a chat that
 * is gone is not named. `open`: only the tasks that are not over, so years of finished work cost nothing.
 */
export async function readWork(personaId: string, which: 'all' | 'open' = 'all'): Promise<PersonaWork> {
  const chats = await openConversationIndex();
  const [workItems, activities, mailboxItems] = await Promise.all([
    which === 'all' ? listPersonaWorkItems(personaId) : openWorkItems(personaId),
    getActivityIndex(personaId).then(({ entries }) => newestFirst(entries).map((activity) => {
      if (!activity.conversationId) return activity;
      const chat = chats.get(activity.conversationId);
      if (!chat) return omit(activity, 'conversationId');
      return asksPerson(chat) ? { ...activity, asksPerson: true } : activity;
    })),
    listPersonaMailboxItems(personaId, { statuses: ['queued', 'claimed', 'coalesced'] }),
  ]);
  return { workItems, activities, mailboxItems };
}

/** The tasks with what came of them, and what the Persona works on. `dispatches`: those that are not over, and those whose results are shown. */
export async function presentWork(
  personaId: string, work: PersonaWork, activeActivityId: string | undefined, dispatches: readonly PersonaFlowDispatchRecord[],
  tasks = projectTasks(work, { activeActivityId }),
) {
  const interruptedTaskIds = await interruptedAmong(personaId, work.workItems, dispatches);
  return {
    tasks: withResults(tasks, work, { interruptedTaskIds, ...resultsOf(dispatches) }),
    current: projectCurrent(work, activeActivityId),
  } satisfies AgentWork['presentation'];
}
