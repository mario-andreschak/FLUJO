import type { Persona, PersonaGoalState, PersonaPresentationSummary, PersonaTaskSummary, PersonaWorkItem } from './enduringAgent';

/** `asks`: a question, a form or an approval waits. `stuck`: nothing goes on, and only the person can say how. */
export type AgentState = 'asks' | 'stuck' | 'failed' | 'working' | 'free' | 'paused' | 'off';

export const AGENT_GROUPS = ['needs-you', 'working', 'resting', 'paused'] as const;
export type AgentGroup = (typeof AGENT_GROUPS)[number];

/** The first ones of a list, and how many there are. */
export interface FirstOf<Item> {
  count: number;
  first: Item[];
}

/** A goal with what it may still do. */
export interface PersonaCardGoal extends Pick<PersonaWorkItem, 'id' | 'title'> {
  goal: Pick<PersonaGoalState,
    'state' | 'nextRunAt' | 'pendingTaskId' | 'rounds' | 'maxRounds' | 'roundsInWindow' | 'dailyWindowStartedAt' | 'maxRoundsPerDay' | 'interventionReason'>;
}

/** One agent with memory at one look: what it needs, what it does, what comes next and what it did. */
export interface PersonaCard {
  persona: Pick<Persona, 'id' | 'name' | 'mission' | 'presentation' | 'favorite' | 'folder' | 'lifecycleState' | 'provisioningState'>;
  /** What its template is called, when that is not its own name. */
  role?: string;
  state: AgentState;
  /** The first one is where it stands. */
  groups: AgentGroup[];
  /** The ids of the open matters of its chats that ask the person now. */
  asks: string[];
  /** Work that only the person can move on. Of a goal it also says why. */
  stuck: FirstOf<PersonaTaskSummary & { goal?: PersonaCardGoal['goal'] }>;
  current: PersonaPresentationSummary['current'];
  /** The name of the chat it works in. */
  chatTitle?: string;
  /** The task it works on, and the goal when it is one. */
  task?: PersonaTaskSummary;
  goals: PersonaCardGoal[];
  /** What starts next by itself. */
  next?: { kind: 'automation' | 'goal'; id: string; title: string; at: number };
  /** What waits for its turn, and what the person paused. */
  toCome: FirstOf<PersonaTaskSummary>;
  /** What it finished last. */
  last?: { kind: 'task' | 'chat'; id: string; title: string; at: number };
  counts: { notes: number; notesToLookAt: number; apps: number; abilities: number };
}

export interface PersonaOverview {
  /** How many agents with memory there are, whatever was searched for. */
  total: number;
  /** How many of those with the searched words stand in each group; one may stand in two. */
  counts: Record<AgentGroup | 'all', number>;
  /** The first ones of the chosen group, who needs the person first. */
  agents: PersonaCard[];
  /** Agents whose files cannot be read now. */
  unread: { id: string; name?: string }[];
}
