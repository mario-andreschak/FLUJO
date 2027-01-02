import type { StatusState } from '@/frontend/components/ui';
import type { Translator } from '@/frontend/i18n/core';
import type { TranslationKey } from '@/frontend/i18n/messages';
import { ownWords } from '@/frontend/i18n/ownWords';
import type { PersonaDetail } from '@/frontend/services/personas';
import type { PersonaPresentationOutcome, PersonaTaskSummary, PersonaWorkItem } from '@/shared/types/enduringAgent';

export interface AgentStatus {
  state: StatusState;
  key: TranslationKey;
}

export const isGoalOpen = (item: PersonaWorkItem) => (
  Boolean(item.goal) && item.goal!.state !== 'completed' && item.goal!.state !== 'stopped'
);

export const isTurnedOff = ({ persona }: PersonaDetail) => (
  persona.lifecycleState === 'disabled' || persona.lifecycleState === 'error'
);

/** The goal a task belongs to. */
export const goalOf = (item: PersonaWorkItem | undefined, detail: PersonaDetail) => (
  item?.parentGoalId ? detail.workItems.find(({ id }) => id === item.parentGoalId) : undefined
);

const hasEnded = (goal: PersonaWorkItem | undefined) => Boolean(goal?.goal) && !isGoalOpen(goal!);

/** What only the person can say how to go on with; nothing of a goal that has ended. */
export const interruptedWork = (detail: PersonaDetail): PersonaTaskSummary[] => detail.presentation.tasks.filter((task) => (
  task.interrupted && !hasEnded(goalOf(detail.workItems.find(({ id }) => id === task.id), detail))
));

/**
 * Tasks nobody but the person can move on. One that only waits for another task, or that the person paused, is not
 * among them.
 */
export function tasksThatNeedYou(detail: PersonaDetail): PersonaTaskSummary[] {
  const items = new Map(detail.workItems.map((item) => [item.id, item]));
  return detail.presentation.tasks.filter((task) => {
    const item = items.get(task.id);
    if (item?.goal || item?.parentGoalId) return false;
    return task.state === 'overdue' || (task.state === 'blocked' && !task.paused && task.blockerTitles.length === 0);
  });
}

/** Nothing for an agent that is free: only what differs from that is said. */
export function agentStatus(detail: PersonaDetail): AgentStatus | null {
  switch (detail.persona.lifecycleState) {
    case 'busy': return OUTCOME_STATUS[detail.presentation.current?.outcome === 'waiting' ? 'waiting' : 'working'];
    case 'waiting': return { state: 'needs-you', key: 'agentPage.state.needsYou' };
    case 'error': return { state: 'failed', key: 'agentPage.state.failed' };
    case 'sleeping': return { state: 'paused', key: 'agentPage.state.paused' };
    case 'disabled': return { state: 'paused', key: 'agentPage.state.off' };
    default:
  }
  return tasksThatNeedYou(detail).length > 0 || interruptedWork(detail).length > 0 || detail.workItems.some((item) => item.goal?.state === 'needs_input')
    ? { state: 'needs-you', key: 'agentPage.state.needsYou' }
    : null;
}

/** With the goal the task belongs to, when there is one. */
export function taskStatus(task: PersonaTaskSummary, goal?: PersonaWorkItem): AgentStatus | null {
  if (task.interrupted && !hasEnded(goal)) return { state: 'needs-you', key: 'agentPage.interrupted' };
  if (task.paused) return { state: 'paused', key: 'agentPage.state.paused' };
  if (goal?.goal && goal.goal.state !== 'active' && (task.state === 'ready' || task.state === 'overdue')) {
    return hasEnded(goal) ? null : { state: 'paused', key: 'agentPage.task.waitsForGoal' };
  }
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

/** What comes next for a task. Nobody knows it when the agent got stuck without saying so. */
export const nextStepOf = ({ nextAction, state, paused, blockerTitles }: PersonaTaskSummary, t: Translator): string | undefined =>
  ownWords(nextAction, t) ?? (state === 'blocked' && !paused && blockerTitles.length === 0 ? t('own.task-has-no-next-step') : undefined);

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
