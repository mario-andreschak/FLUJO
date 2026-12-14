/**
 * A FACTORY cloud-lite fleet (a swarm of agent teams on cloud machines) as the Waves "FACTORY" view shows it,
 * read from FACTORY's fleet view server (`factory operator present`, FACTORY FLEET_OPERATOR.md). With a control token
 * the owner can also change it through the server's control door (see FactoryFleetRequestKind).
 */

export type FactoryFleetColumn = 'todo' | 'doing' | 'review' | 'done';
/** working: a machine is up; resting: every machine stopped, the operator waits for work; paused: on purpose; not-reporting: no recent round. */
export type FactoryFleetState = 'working' | 'starting' | 'resting' | 'paused' | 'retired' | 'not-reporting' | 'unavailable';
export type FactoryFleetMemberState = 'working' | 'waiting' | 'starting' | 'broken' | 'asleep';

/** The kinds of change the control door takes (FACTORY FLEET_OPERATOR.md, "The control door"). */
export const FACTORY_FLEET_REQUEST_KINDS = ['pause', 'resume', 'resize', 'rollout', 'clear', 'pause-intake', 'resume-intake',
  'set-goal', 'set-priority', 'cancel-task', 'retry-task'] as const;
export type FactoryFleetRequestKind = typeof FACTORY_FLEET_REQUEST_KINDS[number];
/** waiting: filed, not taken yet; the operator takes requests about once a minute. */
export type FactoryFleetRequestStatus = 'waiting' | 'queued' | 'running' | 'retry' | 'done' | 'failed' | 'refused';
export const FACTORY_FLEET_REQUEST_FINAL: readonly FactoryFleetRequestStatus[] = ['done', 'failed', 'refused'];

export interface FactoryFleetRequest { id: string; kind: string; by: string | null; requestedAt: string | null; status: FactoryFleetRequestStatus; text: string }

/** What a button needs: whether the change can be made now and, if not, why (plain words). */
export interface FactoryFleetControl {
  available: boolean;
  why?: string;
  /** rollout: the efforts the model offers and the current one. */
  efforts?: string[] | null;
  reasoningEffort?: string | null;
  /** resize: the planned size. */
  machines?: number;
  /** clear: the failing machines. */
  failing?: string[];
  /** cancel-task / retry-task: the task ids it applies to. */
  taskIds?: string[];
  /** set-priority: the current order. */
  issues?: number[];
}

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
  /** For a piece of the issue intake: its GitHub issue number and where the piece stands. */
  issue?: number;
  piece?: string;
}

export interface FactoryFleetMessage { messageId: string; from: string; to: string; text: string; at: string | null }

export interface FactoryFleet {
  fleetId: string;
  observedAt: string;
  state: FactoryFleetState;
  paused: { since: string | null; why: string | null; by: string | null; stopped: boolean; resuming: boolean } | null;
  fleet: {
    app: string | null; machines: number; agentsPerMachine: number | null; model: string | null; reasoningEffort: string | null;
    goal: string | null; goalSetAt?: string | null; goalBy?: string | null;
  };
  operator: { reporting: boolean; lastRoundAt: string | null; problems: string[]; job?: string | null };
  intake: { queue: number | null; active: number; byStatus: Record<string, number>; paused?: string | false; label?: string; priority?: number[] } | null;
  boardSeenAt: string | null;
  machines: Array<{ name: string; state: string; failing?: boolean; failingWhy?: string; parked?: boolean }>;
  members: FactoryFleetMember[];
  working: number;
  board: { counts: Record<FactoryFleetColumn, number>; total: number; tasks: FactoryFleetTask[] };
  messages: FactoryFleetMessage[];
  feed: Array<{ at: string; text: string; by?: string }>;
  /** Present only when this FLUJO holds the fleet server's control token (else the view is read only). */
  controls?: Partial<Record<FactoryFleetRequestKind, FactoryFleetControl>> & { addWork?: { label: string; how: string } };
  /** The FLUJO fallback policy the fleet's models come from, when the fleet setting names one. */
  modelPolicy?: { name: string; modelId: string | null; members: string[] };
  /** The GitHub repository (owner/name) of its issues, when the fleet setting names one. */
  repo?: string;
}

export interface FactoryFleets {
  observedAt: string;
  fleets: FactoryFleet[];
  /** Whether this FLUJO can change the fleets (it holds a control token and the server offers the control door). */
  control: boolean;
  /** Who requests are filed as (shown on the fleet's feed). */
  by: string | null;
}

/** The fleet connection as the settings form sees it: never the tokens themselves. */
export interface FactoryFleetSettingsView {
  source: 'setting' | 'environment' | 'none';
  url: string;
  hasViewerToken: boolean;
  hasControlToken: boolean;
  by: string;
  /** Per fleet name: the FLUJO fallback policy its models come from and the GitHub repository its issues are in. */
  fleets: Record<string, FactoryFleetLinks>;
}

export interface FactoryFleetLinks { policy?: string; repo?: string }

/** What the settings form sends; a token left out (or empty) keeps the stored one, `null` removes it. */
export interface FactoryFleetSettingsInput {
  url: string;
  viewerToken?: string | null;
  controlToken?: string | null;
  by?: string;
  fleets?: Record<string, FactoryFleetLinks>;
}
