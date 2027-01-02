import type {
  PersonaActivitySourceKind,
  PersonaConversationSummary,
  PersonaHistoryEntry,
  PersonaMemoryUpkeepResult,
  PersonaMailboxItem,
  PersonaPresentationOrigin,
  PersonaPresentationOutcome,
  PersonaPresentationRecordLink,
  PersonaPresentationSummary,
  PersonaTaskDisplayState,
  PersonaTaskSummary,
  PersonaWorkItem,
} from '@/shared/types/enduringAgent';

import { stableEnduringAgentId } from './ids';
import type { PersonaActivityIndexEntry } from './indexing';

/** `asksPerson`: its chat waits for an answer, also while its run is still there. */
type Activity = PersonaActivityIndexEntry & { asksPerson?: boolean };

/** The work of a Persona, whole records or what the indexes say of them. */
export interface PersonaWork {
  workItems: readonly PersonaWorkItem[];
  activities: readonly Activity[];
  /** Those that wait or are being worked on; more of them change nothing. */
  mailboxItems: readonly PersonaMailboxItem[];
}

const PRIORITY_RANK = { urgent: 0, high: 1, normal: 2, low: 3 } as const;
const TASK_STATE_RANK: Record<PersonaTaskDisplayState, number> = {
  in_progress: 0,
  waiting: 1,
  overdue: 2,
  ready: 3,
  blocked: 4,
  completed: 5,
  cancelled: 6,
};

/** Nobody works on it yet. */
function waitsForItsTurn(item: PersonaMailboxItem): boolean {
  return item.status === 'queued' || item.deliveryStatus === 'pending';
}

function isPendingMailboxItem(item: PersonaMailboxItem): boolean {
  return item.status === 'claimed' || waitsForItsTurn(item);
}

function presentationOrigin(source: PersonaActivitySourceKind): PersonaPresentationOrigin {
  switch (source) {
    case 'chat': return 'user_chat';
    case 'assignment': return 'assignment';
    case 'schedule': return 'automation';
    case 'trigger': return 'trigger';
    case 'meeting': return 'meeting';
    case 'voice': return 'voice';
    case 'api': return 'api';
    case 'maintenance': return 'maintenance';
    default: return 'unknown';
  }
}

function presentationOutcome(
  activity: Activity,
  byWorkItemId?: ReadonlyMap<string, PersonaWorkItem>,
): PersonaPresentationOutcome {
  switch (activity.status) {
    case 'queued': return 'queued';
    case 'running': return activity.asksPerson ? 'waiting' : 'working';
    case 'waiting': return 'waiting';
    case 'completed':
      if (activity.kind === 'maintenance' || !activity.outcome) return 'completed';
      if (activity.outcome.resolution === 'partial' && !activity.outcome.blockerKind
        && activity.kind === 'assignment' && activity.source.kind === 'assignment') {
        const task = activity.source.sourceId ? byWorkItemId?.get(activity.source.sourceId) : undefined;
        const goal = task?.goal ? task : task?.parentGoalId ? byWorkItemId?.get(task.parentGoalId) : undefined;
        if (task?.personaId === activity.personaId && goal?.personaId === activity.personaId && goal.goal) {
          return 'progress';
        }
      }
      return (activity.outcome.resolution === 'succeeded' || activity.outcome.resolution === 'unknown') && !activity.outcome.blockerKind
        ? 'completed'
        : 'needs_attention';
    case 'cancelled': return 'cancelled';
    case 'error': return 'needs_attention';
  }
}

function activityTime(activity: Activity): number {
  return activity.completedAt ?? activity.startedAt ?? activity.updatedAt ?? activity.createdAt;
}

function activitySummary(
  activity: Activity,
  byWorkItemId?: ReadonlyMap<string, PersonaWorkItem>,
): string {
  switch (activity.kind) {
    case 'interactive_chat': return 'Conversation';
    case 'assignment': return activity.source.sourceId
      ? byWorkItemId?.get(activity.source.sourceId)?.title ?? 'Assigned task'
      : 'Assigned task';
    case 'scheduled': return 'Scheduled work';
    case 'triggered': return 'Triggered work';
    case 'meeting': return 'Meeting';
    case 'voice': return 'Voice conversation';
    case 'maintenance': return 'Maintenance';
  }
}

function recordLinks(activity: Activity): PersonaPresentationRecordLink[] {
  return [
    ...(activity.conversationId
      ? [{ kind: 'conversation' as const, id: activity.conversationId }]
      : []),
    ...(activity.meetingId
      ? [{ kind: 'meeting' as const, id: activity.meetingId }]
      : []),
  ];
}

/** What came of finished work, by its Activity. */
export interface ActivityResults {
  resultByActivityId?: ReadonlyMap<string, string>;
  memoryUpkeepByActivityId?: ReadonlyMap<string, PersonaMemoryUpkeepResult>;
}

/** Opaque: it names an entry of the history without giving away the Activity's id. */
export function personaHistoryKey({ id, personaId }: Pick<Activity, 'id' | 'personaId'>): string {
  return stableEnduringAgentId('history', { purpose: 'persona-history-presentation-v1', personaId, activityId: id });
}

function historyEntry(
  activity: Activity,
  byWorkItemId: ReadonlyMap<string, PersonaWorkItem>,
  { resultByActivityId, memoryUpkeepByActivityId }: ActivityResults = {},
): PersonaHistoryEntry {
  const resultSummary = resultByActivityId?.get(activity.id);
  const memoryUpkeep = memoryUpkeepByActivityId?.get(activity.id);
  return {
    key: personaHistoryKey(activity),
    kind: activity.kind,
    origin: presentationOrigin(activity.source.kind),
    outcome: presentationOutcome(activity, byWorkItemId),
    occurredAt: activityTime(activity),
    summary: activitySummary(activity, byWorkItemId),
    ...(activity.kind === 'assignment' && activity.source.sourceId && byWorkItemId?.has(activity.source.sourceId)
      ? {}
      : { summaryKind: activity.kind }),
    ...(resultSummary ? { resultSummary } : {}),
    ...(memoryUpkeep ? { memoryUpkeep } : {}),
    recordLinks: recordLinks(activity),
    advanced: {
      activityKind: activity.kind,
      sourceKind: activity.source.kind,
      status: activity.status,
    },
  };
}

function taskDisplayState(
  item: PersonaWorkItem,
  byId: ReadonlyMap<string, PersonaWorkItem>,
  mailboxItems: readonly PersonaMailboxItem[],
  now: number,
  currentTaskId?: string,
): PersonaTaskDisplayState {
  if (item.status === 'completed') return 'completed';
  if (item.status === 'cancelled') return 'cancelled';
  if (
    item.status === 'blocked'
    || item.dependencyIds.some((id) => byId.get(id)?.status !== 'completed')
  ) return 'blocked';
  if (item.id === currentTaskId) return 'in_progress';
  if (item.deadline !== undefined && item.deadline < now) return 'overdue';
  if (item.status === 'in_progress') return 'in_progress';
  if (mailboxItems.some((mailboxItem) => (
    mailboxItem.source.kind === 'assignment'
    && mailboxItem.source.sourceId === item.id
    && isPendingMailboxItem(mailboxItem)
  ))) return 'waiting';
  return 'ready';
}

const byIdOf = ({ workItems }: PersonaWork): ReadonlyMap<string, PersonaWorkItem> => new Map(workItems.map((item) => [item.id, item]));

function latestBy(activities: readonly Activity[], keyOf: (activity: Activity) => string | undefined): Map<string, Activity> {
  const latest = new Map<string, Activity>();
  for (const activity of activities) {
    const key = keyOf(activity);
    if (!key) continue;
    const known = latest.get(key);
    if (!known || activityTime(activity) > activityTime(known)) latest.set(key, activity);
  }
  return latest;
}

/** The last Activity that worked on each of these tasks. */
export function latestTaskActivities({ activities, workItems }: Pick<PersonaWork, 'activities' | 'workItems'>): ReadonlyMap<string, Activity> {
  if (workItems.length === 0) return new Map();
  const asked = new Set<string | undefined>(workItems.map(({ id }) => id));
  return latestBy(activities, ({ source }) => (source.kind === 'assignment' && asked.has(source.sourceId) ? source.sourceId : undefined));
}

function currentActivity({ activities }: PersonaWork, activeActivityId?: string): Activity | undefined {
  return activeActivityId
    ? activities.find((activity) => activity.id === activeActivityId)
    : activities.find((activity) => activity.status === 'running' || activity.status === 'waiting');
}

export function projectTasks(
  work: PersonaWork,
  options: { activeActivityId?: string; now?: number } = {},
): PersonaTaskSummary[] {
  const now = options.now ?? Date.now();
  const byWorkItemId = byIdOf(work);
  const latestByTask = latestTaskActivities(work);
  const queuedAssignmentRank = new Map(
    work.mailboxItems
      .filter((item) => item.source.kind === 'assignment' && isPendingMailboxItem(item))
      .sort((left, right) => (
        PRIORITY_RANK[left.priority] - PRIORITY_RANK[right.priority]
        || left.sequence - right.sequence
        || (left.notBefore ?? left.createdAt) - (right.notBefore ?? right.createdAt)
        || left.id.localeCompare(right.id)
      ))
      .flatMap((item, index) => (
        item.source.sourceId ? [[item.source.sourceId, index] as const] : []
      )),
  );
  // An ongoing goal stays open across rounds. Its currently claimed assignment
  // is working, while separate queued child assignments still belong in Up next.
  const current = currentActivity(work, options.activeActivityId);
  const currentTaskId = current && (current.status === 'running' || current.status === 'waiting')
    ? (current.source.kind === 'assignment' ? current.source.sourceId : undefined)
      ?? work.mailboxItems.find((item) => item.claimedActivityId === current.id && item.source.kind === 'assignment')?.source.sourceId
    : undefined;

  return work.workItems.map((item) => {
    const latestActivity = latestByTask.get(item.id);
    const links = latestActivity ? recordLinks(latestActivity) : [];
    return {
      id: item.id,
      title: item.title,
      ...(item.description ? { description: item.description } : {}),
      state: taskDisplayState(item, byWorkItemId, work.mailboxItems, now, currentTaskId),
      priority: item.priority,
      ...(item.nextAction ? { nextAction: item.nextAction } : {}),
      ...(item.deadline !== undefined ? { deadline: item.deadline } : {}),
      blockerTitles: item.dependencyIds
        .filter((id) => byWorkItemId.get(id)?.status !== 'completed')
        .map((id) => byWorkItemId.get(id)?.title ?? 'Unavailable task'),
      ...(item.status === 'blocked' && item.goalControlState === 'paused' ? { paused: true as const } : {}),
      ...(item.completedAt !== undefined ? { completedAt: item.completedAt } : {}),
      ...(links.length > 0 ? { recordLinks: links } : {}),
      expectedUpdatedAt: item.updatedAt,
    };
  }).sort((left, right) => (
    TASK_STATE_RANK[left.state] - TASK_STATE_RANK[right.state]
    || Number(right.id === currentTaskId) - Number(left.id === currentTaskId)
    || (left.state === 'waiting' && right.state === 'waiting'
      ? (queuedAssignmentRank.get(left.id) ?? Number.MAX_SAFE_INTEGER)
        - (queuedAssignmentRank.get(right.id) ?? Number.MAX_SAFE_INTEGER)
      : 0)
    || (left.state === 'completed' && right.state === 'completed'
      ? (right.completedAt ?? right.expectedUpdatedAt)
        - (left.completedAt ?? left.expectedUpdatedAt)
      : 0)
    || PRIORITY_RANK[left.priority] - PRIORITY_RANK[right.priority]
    || (left.deadline ?? Number.MAX_SAFE_INTEGER)
      - (right.deadline ?? Number.MAX_SAFE_INTEGER)
    || right.expectedUpdatedAt - left.expectedUpdatedAt
  ));
}

export interface TaskResults extends ActivityResults {
  interruptedTaskIds?: ReadonlySet<string>;
}

/** The tasks with what came of them. */
export function withResults(
  tasks: readonly PersonaTaskSummary[], work: PersonaWork, { interruptedTaskIds, resultByActivityId }: TaskResults,
): PersonaTaskSummary[] {
  const latestByTask = latestTaskActivities({ ...work, workItems: work.workItems.filter(({ status }) => status === 'completed') });
  return tasks.map((task) => {
    const latest = latestByTask.get(task.id);
    const resultSummary = latest && resultByActivityId?.get(latest.id);
    return {
      ...task,
      ...(interruptedTaskIds?.has(task.id) ? { interrupted: true as const } : {}),
      ...(resultSummary ? { resultSummary } : {}),
    };
  });
}

/** The chats of a Persona, the one it last worked in first; `shown` of them, or all. */
export function projectConversations(work: PersonaWork, shown?: number, activeActivityId?: string): { count: number; shown: PersonaConversationSummary[] } {
  const byWorkItemId = byIdOf(work);
  const current = currentActivity(work, activeActivityId);
  const latest = [...latestBy(work.activities, ({ kind, conversationId }) => (kind === 'maintenance' ? undefined : conversationId))]
    .sort(([, left], [, right]) => activityTime(right) - activityTime(left));
  return {
    count: latest.length,
    shown: latest.slice(0, shown).map(([conversationId, activity]) => ({
      conversationId,
      origin: presentationOrigin(activity.source.kind),
      outcome: presentationOutcome(activity, byWorkItemId),
      occurredAt: activityTime(activity),
      active: current?.conversationId === conversationId,
      queuedInputCount: work.mailboxItems.filter((item) => (
        item.source.kind === 'chat'
        && item.source.sourceId === conversationId
        && waitsForItsTurn(item)
      )).length,
    })),
  };
}

/** What a Persona did, the latest first. An entry is made only when somebody looks at it: `entriesOf` gives those asked for. */
export function projectHistory(work: PersonaWork) {
  const byWorkItemId = byIdOf(work);
  return {
    activities: work.activities.toSorted((left, right) => (
      activityTime(right) - activityTime(left) || left.id.localeCompare(right.id)
    )).map((activity) => ({
      kind: activity.kind, outcome: presentationOutcome(activity, byWorkItemId), occurredAt: activityTime(activity), activity,
    })),
    entriesOf: (activities: readonly { activity: Activity }[], results: ActivityResults = {}): PersonaHistoryEntry[] => (
      activities.map(({ activity }) => historyEntry(activity, byWorkItemId, results))
    ),
  };
}

export const queuedInputCount = ({ mailboxItems }: PersonaWork): number => mailboxItems.filter((item) => (
  item.source.kind === 'chat' && waitsForItsTurn(item)
)).length;

export function projectCurrent(work: PersonaWork, activeActivityId?: string, results?: ActivityResults): PersonaHistoryEntry | null {
  const activity = currentActivity(work, activeActivityId);
  return activity ? historyEntry(activity, byIdOf(work), results) : null;
}

/**
 * Build the default Persona product view from an explicit allowlist.
 *
 * Raw Activity ids, mailbox ids/sequences/payloads, leases, fencing data,
 * revisions, trace material, and internal error strings never enter this DTO.
 */
export function projectPersonaPresentation(
  work: PersonaWork,
  options: Parameters<typeof projectTasks>[1] & TaskResults = {},
): PersonaPresentationSummary {
  const history = projectHistory(work);
  return {
    conversations: projectConversations(work, undefined, options.activeActivityId).shown,
    tasks: withResults(projectTasks(work, options), work, options),
    history: history.entriesOf(history.activities, options),
    current: projectCurrent(work, options.activeActivityId, options),
    queuedInputCount: queuedInputCount(work),
  };
}
