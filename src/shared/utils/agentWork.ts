import { chatOfEnd } from '@/shared/types/chatPage';
import type {
  AgentGroup, AgentState, Persona, PersonaGoalState, PersonaPresentationSummary, PersonaTaskSummary, PersonaWorkItem,
} from '@/shared/types/enduringAgent';

/**
 * How an agent with memory stands. Its page, its card among all the others and the server that counts and sorts them
 * ask here, so that none of them says anything else.
 */
export interface AgentWork {
  persona: Pick<Persona, 'lifecycleState'>;
  workItems: readonly PersonaWorkItem[];
  presentation: { tasks: readonly PersonaTaskSummary[]; current: Pick<NonNullable<PersonaPresentationSummary['current']>, 'outcome' | 'summaryKind'> | null };
  /** The ids of what its chats ask the person, and of its chats that could not finish and nobody has looked at. */
  asks: readonly string[];
}

const DAY_MS = 86_400_000;

export const isGoalOpen = (item: PersonaWorkItem) => (
  Boolean(item.goal) && item.goal!.state !== 'completed' && item.goal!.state !== 'stopped'
);

export const isTurnedOff = ({ lifecycleState }: Pick<Persona, 'lifecycleState'>) => lifecycleState === 'disabled' || lifecycleState === 'error';

/** The goal a task belongs to. */
export const goalOf = (item: PersonaWorkItem | undefined, { workItems }: Pick<AgentWork, 'workItems'>) => (
  item?.parentGoalId ? workItems.find(({ id }) => id === item.parentGoalId) : undefined
);

export const hasGoalEnded = (goal: PersonaWorkItem | undefined) => Boolean(goal?.goal) && !isGoalOpen(goal!);

/** How often it worked on a goal since its day began; after a day it starts anew. */
export const roundsOfDay = ({ roundsInWindow, dailyWindowStartedAt }: Pick<PersonaGoalState, 'roundsInWindow' | 'dailyWindowStartedAt'>, now: number) => (
  now - dailyWindowStartedAt >= DAY_MS ? 0 : roundsInWindow
);

/** What only the person can say how to go on with; nothing of a goal that has ended. */
export function interruptedWork({ workItems, presentation }: Pick<AgentWork, 'workItems' | 'presentation'>): PersonaTaskSummary[] {
  return presentation.tasks.filter((task) => (
    task.interrupted && !hasGoalEnded(goalOf(workItems.find(({ id }) => id === task.id), { workItems }))
  ));
}

/**
 * Tasks nobody but the person can move on. One that only waits for another task, or that the person paused, is not
 * among them.
 */
export function tasksThatNeedYou({ workItems, presentation }: Pick<AgentWork, 'workItems' | 'presentation'>): PersonaTaskSummary[] {
  const items = new Map(workItems.map((item) => [item.id, item]));
  return presentation.tasks.filter((task) => {
    const item = items.get(task.id);
    if (item?.goal || item?.parentGoalId) return false;
    return task.state === 'overdue' || (task.state === 'blocked' && !task.paused && task.blockerTitles.length === 0);
  });
}

/** All work, also goals and their tasks, that does not get any further without the person. */
export function stuckWork(work: Pick<AgentWork, 'workItems' | 'presentation'>): PersonaTaskSummary[] {
  const waitingGoals = new Set(work.workItems.filter(({ goal }) => goal?.state === 'needs_input').map(({ id }) => id));
  return [...new Set([
    ...interruptedWork(work), ...tasksThatNeedYou(work), ...work.presentation.tasks.filter(({ id }) => waitingGoals.has(id)),
  ])];
}

/** What it works on now: a task, or something else such as a chat. */
export function workOfNow<Current extends AgentWork['presentation']['current']>(
  { tasks, current }: { tasks: readonly PersonaTaskSummary[]; current: Current },
): { task?: PersonaTaskSummary; current: Current } {
  return { current, task: current?.summaryKind ? undefined : tasks.find(({ state }) => state === 'in_progress') };
}

/** What is still to come: what waits for its turn, and then what the person paused. Goals and their tasks are paused as one. */
export function tasksToCome({ workItems, presentation: { tasks } }: Pick<AgentWork, 'workItems' | 'presentation'>): PersonaTaskSummary[] {
  const ofGoals = new Set(workItems.filter(({ goal, parentGoalId }) => goal || parentGoalId).map(({ id }) => id));
  return [...tasks.filter(({ state }) => state === 'waiting'), ...tasks.filter(({ id, paused }) => paused && !ofGoals.has(id))];
}

/** The memory upkeep and everything the agent can call; its own steps stand apart. */
export const isAbility = (slotKey: string | undefined, hasOwnSteps: boolean) => slotKey !== 'primary' || !hasOwnSteps;

const isStuck = (work: AgentWork) => work.asks.some((id) => chatOfEnd(id)) || stuckWork(work).length > 0;

const isAsking = ({ persona, presentation, asks }: AgentWork) => (
  persona.lifecycleState === 'waiting' || presentation.current?.outcome === 'waiting' || asks.some((id) => !chatOfEnd(id))
);

export function agentState(work: AgentWork): AgentState {
  if (isAsking(work)) return 'asks';
  switch (work.persona.lifecycleState) {
    case 'busy': return 'working';
    case 'error': return 'failed';
    case 'sleeping': return 'paused';
    case 'disabled': return 'off';
    default: return isStuck(work) ? 'stuck' : 'free';
  }
}

/** Under which headline it stands, and then where else it counts: one that works may need the person as well. */
export function agentGroups(work: AgentWork): AgentGroup[] {
  const { lifecycleState } = work.persona;
  const rests = lifecycleState === 'sleeping' || lifecycleState === 'disabled';
  const needs = isAsking(work) || lifecycleState === 'error' || (!rests && isStuck(work));
  const does: AgentGroup | undefined = rests ? 'paused' : lifecycleState === 'busy' && work.presentation.current?.outcome !== 'waiting' ? 'working' : needs ? undefined : 'resting';
  return [...(needs ? ['needs-you' as const] : []), ...(does ? [does] : [])];
}
