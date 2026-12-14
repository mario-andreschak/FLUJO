/**
 * A FACTORY cloud-lite fleet (a swarm of agent teams on cloud machines) as the Waves "FACTORY" view shows it,
 * read from FACTORY's fleet view server (`factory operator present`, FACTORY FLEET_OPERATOR.md). Read only.
 */

export type FactoryFleetColumn = 'todo' | 'doing' | 'review' | 'done';
/** working: a machine is up; resting: every machine stopped, the operator waits for work; not-reporting: no recent round. */
export type FactoryFleetState = 'working' | 'starting' | 'resting' | 'retired' | 'not-reporting' | 'unavailable';
export type FactoryFleetMemberState = 'working' | 'waiting' | 'starting' | 'broken' | 'asleep';

export interface FactoryFleetMember {
  name: string;
  machine: string;
  role: 'lead' | 'builder' | 'reviewer';
  state: FactoryFleetMemberState;
  task: string | null;
  note: string | null;
  problem?: string;
}

export interface FactoryFleetTask {
  taskId: string;
  title: string;
  assignee: string | null;
  reviewer: string | null;
  status: string;
  column: FactoryFleetColumn;
  checklist?: string;
  round?: number;
}

export interface FactoryFleetMessage { messageId: string; from: string; to: string; text: string; at: string | null }

export interface FactoryFleet {
  fleetId: string;
  observedAt: string;
  state: FactoryFleetState;
  fleet: { app: string | null; machines: number; agentsPerMachine: number | null; model: string | null; reasoningEffort: string | null; goal: string | null };
  operator: { reporting: boolean; lastRoundAt: string | null; problems: string[] };
  intake: { queue: number | null; active: number; byStatus: Record<string, number> } | null;
  boardSeenAt: string | null;
  machines: Array<{ name: string; state: string; failing?: boolean; parked?: boolean }>;
  members: FactoryFleetMember[];
  working: number;
  board: { counts: Record<FactoryFleetColumn, number>; total: number; tasks: FactoryFleetTask[] };
  messages: FactoryFleetMessage[];
  feed: Array<{ at: string; text: string }>;
}

export interface FactoryFleets { observedAt: string; fleets: FactoryFleet[] }
