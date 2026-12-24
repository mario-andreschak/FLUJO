import type {
  PersonaActivity,
  PersonaActivitySourceKind,
  PersonaHistoryEntry,
  PersonaMemoryUpkeepResult,
  PersonaMailboxItem,
  PersonaPresentationOrigin,
  PersonaPresentationOutcome,
  PersonaPresentationRecordLink,
  PersonaPresentationSummary,
  PersonaTaskDisplayState,
  PersonaWorkItem,
} from '@/shared/types/enduringAgent';

import { stableEnduringAgentId } from './ids';
import type { PersonaBundle } from './store';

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

function isPendingMailboxItem(item: PersonaMailboxItem): boolean {
  return item.status === 'queued'
    || item.status === 'claimed'
    || item.deliveryStatus === 'pending';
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
  activity: PersonaActivity,
  byWorkItemId?: ReadonlyMap<string, PersonaWorkItem>,
): PersonaPresentationOutcome {
  switch (activity.status) {
    case 'queued': return 'queued';
    case 'running': return 'working';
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
      return activity.outcome.resolution === 'succeeded'
        ? 'completed'
        : 'needs_attention';
    case 'cancelled': return 'cancelled';
    case 'error': return 'needs_attention';
  }
}

function activityTime(activity: PersonaActivity): number {
  return activity.completedAt ?? activity.startedAt ?? activity.updatedAt ?? activity.createdAt;
}

function activitySummary(
  activity: PersonaActivity,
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

function recordLinks(activity: PersonaActivity): PersonaPresentationRecordLink[] {
  return [
    ...(activity.conversationId
      ? [{ kind: 'conversation' as const, id: activity.conversationId }]
      : []),
    ...(activity.meetingId
      ? [{ kind: 'meeting' as const, id: activity.meetingId }]
      : []),
  ];
}

interface ActivityResults {
  resultByActivityId?: ReadonlyMap<string, string>;
  memoryUpkeepByActivityId?: ReadonlyMap<string, PersonaMemoryUpkeepResult>;
}

/** Opaque: it names an entry of the history without giving away the Activity's id. */
export function personaHistoryKey({ id, personaId }: Pick<PersonaActivity, 'id' | 'personaId'>): string {
  return stableEnduringAgentId('history', { purpose: 'persona-history-presentation-v1', personaId, activityId: id });
}

function historyEntry(
  activity: PersonaActivity,
  byWorkItemId: ReadonlyMap<string, PersonaWorkItem>,
  { resultByActivityId, memoryUpkeepByActivityId }: ActivityResults,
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

/**
 * Build the default Persona product view from an explicit allowlist.
 *
 * Raw Activity ids, mailbox ids/sequences/payloads, leases, fencing data,
 * revisions, trace material, and internal error strings never enter this DTO.
 */
export function projectPersonaPresentation(
  bundle: PersonaBundle,
  options: {
    activeActivityId?: string;
    now?: number;
    interruptedTaskIds?: ReadonlySet<string>;
  } & ActivityResults = {},
): PersonaPresentationSummary {
  const now = options.now ?? Date.now();
  const byWorkItemId = new Map(bundle.workItems.map((item) => [item.id, item]));
  const latestAssignmentByWorkItemId = new Map<string, PersonaActivity>();
  for (const activity of bundle.activities) {
    if (activity.source.kind !== 'assignment' || !activity.source.sourceId) continue;
    const current = latestAssignmentByWorkItemId.get(activity.source.sourceId);
    if (!current || activityTime(activity) > activityTime(current)) {
      latestAssignmentByWorkItemId.set(activity.source.sourceId, activity);
    }
  }
  const queuedAssignmentRank = new Map(
    bundle.mailboxItems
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
  const history = bundle.activities
    .map((activity) => historyEntry(activity, byWorkItemId, options))
    .sort((left, right) => right.occurredAt - left.occurredAt || left.key.localeCompare(right.key));

  const currentActivity = options.activeActivityId
    ? bundle.activities.find((activity) => activity.id === options.activeActivityId)
    : bundle.activities.find((activity) => (
      activity.status === 'running' || activity.status === 'waiting'
    ));
  const current = currentActivity
    ? historyEntry(currentActivity, byWorkItemId, options)
    : null;
  // An ongoing goal stays open across rounds. Its currently claimed assignment
  // is working, while separate queued child assignments still belong in Up next.
  const currentTaskId = currentActivity && (currentActivity.status === 'running' || currentActivity.status === 'waiting')
    ? (currentActivity.source.kind === 'assignment' ? currentActivity.source.sourceId : undefined)
      ?? bundle.mailboxItems.find((item) => item.claimedActivityId === currentActivity.id && item.source.kind === 'assignment')?.source.sourceId
    : undefined;

  const latestByConversation = new Map<string, PersonaActivity>();
  for (const activity of bundle.activities) {
    if (!activity.conversationId || activity.kind === 'maintenance') continue;
    const currentConversation = latestByConversation.get(activity.conversationId);
    if (!currentConversation || activityTime(activity) > activityTime(currentConversation)) {
      latestByConversation.set(activity.conversationId, activity);
    }
  }

  const conversations = [...latestByConversation.entries()].map(([conversationId, activity]) => ({
    conversationId,
    origin: presentationOrigin(activity.source.kind),
    outcome: presentationOutcome(activity, byWorkItemId),
    occurredAt: activityTime(activity),
    active: currentActivity?.conversationId === conversationId,
    queuedInputCount: bundle.mailboxItems.filter((item) => (
      item.source.kind === 'chat'
      && item.source.sourceId === conversationId
      && isPendingMailboxItem(item)
    )).length,
  })).sort((left, right) => right.occurredAt - left.occurredAt);

  const tasks = bundle.workItems.map((item) => {
    const latestActivity = latestAssignmentByWorkItemId.get(item.id);
    const links = latestActivity ? recordLinks(latestActivity) : [];
    const resultSummary = latestActivity
      ? options.resultByActivityId?.get(latestActivity.id)
      : undefined;
    return {
      id: item.id,
      title: item.title,
      ...(item.description ? { description: item.description } : {}),
      state: taskDisplayState(item, byWorkItemId, bundle.mailboxItems, now, currentTaskId),
      priority: item.priority,
      ...(item.nextAction ? { nextAction: item.nextAction } : {}),
      ...(item.deadline !== undefined ? { deadline: item.deadline } : {}),
      blockerTitles: item.dependencyIds
        .filter((id) => byWorkItemId.get(id)?.status !== 'completed')
        .map((id) => byWorkItemId.get(id)?.title ?? 'Unavailable task'),
      ...(options.interruptedTaskIds?.has(item.id) ? { interrupted: true as const } : {}),
      ...(item.status === 'blocked' && item.goalControlState === 'paused' ? { paused: true as const } : {}),
      ...(item.completedAt !== undefined ? { completedAt: item.completedAt } : {}),
      ...(item.status === 'completed' && resultSummary ? { resultSummary } : {}),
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

  return {
    conversations,
    tasks,
    history,
    current,
    queuedInputCount: bundle.mailboxItems.filter((item) => (
      item.source.kind === 'chat' && isPendingMailboxItem(item)
    )).length,
  };
}
