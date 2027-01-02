import type { StatusState } from '@/frontend/components/ui';
import type { Translator } from '@/frontend/i18n/core';
import type { TranslationKey } from '@/frontend/i18n/messages';
import { ownWords } from '@/frontend/i18n/ownWords';
import type { AgentState, PersonaPresentationOutcome, PersonaTaskSummary, PersonaWorkItem } from '@/shared/types/enduringAgent';
import { hasGoalEnded } from '@/shared/utils/agentWork';

export interface AgentStatus {
  state: StatusState;
  key: TranslationKey;
}

/** With the goal the task belongs to, when there is one. */
export function taskStatus(task: PersonaTaskSummary, goal?: PersonaWorkItem): AgentStatus | null {
  if (task.interrupted && !hasGoalEnded(goal)) return { state: 'needs-you', key: 'agentPage.interrupted' };
  if (task.paused) return { state: 'paused', key: 'agentPage.state.paused' };
  if (goal?.goal && goal.goal.state !== 'active' && (task.state === 'ready' || task.state === 'overdue')) {
    return hasGoalEnded(goal) ? null : { state: 'paused', key: 'agentPage.task.waitsForGoal' };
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

/** Nothing for an agent that is free: only what differs from that is said. */
export const AGENT_STATUS: Record<AgentState, AgentStatus | null> = {
  asks: { state: 'needs-you', key: 'agentPage.state.asks' },
  stuck: { state: 'needs-you', key: 'agentPage.task.stuck' },
  failed: { state: 'failed', key: 'agentPage.state.failed' },
  working: { state: 'working', key: 'agentPage.state.working' },
  free: null,
  paused: { state: 'paused', key: 'agentPage.state.paused' },
  off: { state: 'paused', key: 'agentPage.state.off' },
};
