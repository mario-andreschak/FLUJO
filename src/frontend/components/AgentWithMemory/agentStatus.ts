import type { StatusState } from '@/frontend/components/ui';
import type { TranslationKey } from '@/frontend/i18n/messages';
import type { PersonaDetail } from '@/frontend/services/personas';
import type { PersonaPresentationOutcome, PersonaTaskSummary, PersonaWorkItem } from '@/shared/types/enduringAgent';

export interface AgentStatus {
  state: StatusState;
  key: TranslationKey;
}

export const isGoalOpen = (item: PersonaWorkItem) => (
  Boolean(item.goal) && item.goal!.state !== 'completed' && item.goal!.state !== 'stopped'
);

/** Tasks nobody but the person can move on. One that only waits for another task is not among them. */
export function tasksThatNeedYou(detail: PersonaDetail): PersonaTaskSummary[] {
  const items = new Map(detail.workItems.map((item) => [item.id, item]));
  return detail.presentation.tasks.filter((task) => {
    const item = items.get(task.id);
    if (item?.goal || item?.parentGoalId) return false;
    return task.state === 'overdue' || (task.state === 'blocked' && task.blockerTitles.length === 0);
  });
}

export const notesToLookAt = (detail: PersonaDetail) => (
  detail.memoryItems.filter((note) => note.status === 'candidate').length
);

/** Nothing for an agent that is free: only what differs from that is said. */
export function agentStatus(detail: PersonaDetail): AgentStatus | null {
  switch (detail.persona.lifecycleState) {
    case 'busy': return { state: 'working', key: 'agentPage.state.working' };
    case 'waiting': return { state: 'needs-you', key: 'agentPage.state.needsYou' };
    case 'error': return { state: 'failed', key: 'agentPage.state.failed' };
    case 'sleeping': return { state: 'paused', key: 'agentPage.state.paused' };
    case 'disabled': return { state: 'paused', key: 'agentPage.state.off' };
    default:
  }
  return tasksThatNeedYou(detail).length > 0 || detail.workItems.some((item) => item.goal?.state === 'needs_input')
    ? { state: 'needs-you', key: 'agentPage.state.needsYou' }
    : null;
}

export function taskStatus(task: PersonaTaskSummary): AgentStatus | null {
  switch (task.state) {
    case 'in_progress': return { state: 'working', key: 'agentPage.state.working' };
    case 'waiting': return { state: 'paused', key: 'agentPage.task.queued' };
    case 'overdue': return { state: 'needs-you', key: 'personas.taskState.overdue' };
    case 'blocked': return task.blockerTitles.length > 0
      ? { state: 'paused', key: 'agentPage.task.waitsForOther' }
      : { state: 'needs-you', key: 'agentPage.state.needsYou' };
    case 'completed': return { state: 'done', key: 'agentPage.state.done' };
    case 'cancelled': return { state: 'paused', key: 'agentPage.state.stopped' };
    default: return null;
  }
}

export const OUTCOME_STATUS: Record<PersonaPresentationOutcome, AgentStatus> = {
  queued: { state: 'paused', key: 'agentPage.task.queued' },
  working: { state: 'working', key: 'agentPage.state.working' },
  waiting: { state: 'needs-you', key: 'agentPage.state.needsYou' },
  progress: { state: 'done', key: 'personas.outcome.progress' },
  completed: { state: 'done', key: 'agentPage.state.done' },
  cancelled: { state: 'paused', key: 'agentPage.state.stopped' },
  needs_attention: { state: 'needs-you', key: 'agentPage.outcome.look' },
};

export const GOAL_STATUS: Record<NonNullable<PersonaWorkItem['goal']>['state'], AgentStatus> = {
  active: { state: 'working', key: 'agentPage.goal.active' },
  paused: { state: 'paused', key: 'agentPage.state.paused' },
  needs_input: { state: 'needs-you', key: 'agentPage.state.needsYou' },
  completed: { state: 'done', key: 'agentPage.goal.reached' },
  stopped: { state: 'paused', key: 'agentPage.state.stopped' },
};
