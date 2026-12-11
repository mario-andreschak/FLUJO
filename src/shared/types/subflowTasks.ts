import type { FlujoChatMessage } from './chat';
import type { ModelMediaPart } from './model/media';

export const SUBFLOW_TASK_SCHEME = 'flujo://task/';

export type SubflowTaskStatus =
  | 'working'
  | 'input_required'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface SubflowTaskHandle {
  version: 1;
  taskId: string;
  uri: string;
  status: SubflowTaskStatus;
  pollInterval: number;
  createdAt: number;
  updatedAt: number;
  completedAt?: number;
  /** What a working task is doing right now, e.g. "waiting for a free place" (#1706). */
  statusMessage?: string;
}

/** A helper started from a prompt rather than a saved agent's Subflow step (#1706). */
export interface HelperTaskDetails {
  label?: string;
  /** FLUJO tool sets registered by code that the helper's step offers. */
  toolSets?: string[];
  /** The JSON Schema its answer must match. */
  outputSchema?: Record<string, unknown>;
  checklist?: string[];
  /** Whether the result goes to the parent conversation like a background child's. */
  deliverToParent: boolean;
}

export interface SubflowTaskRecord extends SubflowTaskHandle {
  /** Trusted immutable child graph and audit triple captured before admission. */
  flowSnapshot?: import('./flow').Flow;
  personaAttribution?: import('./enduringAgent').PersonaAttribution;
  /** Local launch provenance. Installation identity is never part of a workspace snapshot. */
  launchOwner?: {
    installationId: string;
    workspace: string;
    recoveryOwnerId: string;
    processInstanceId: string;
    pid: number;
    processBirthMarkerV2?: string;
  };
  interruption?: {
    childConversationId: string;
    recoveryOwnerId: string;
    terminalAt: number;
    reconciledAt: number;
    classification: 'interrupted';
    manualActionRequired: true;
  };
  originConversationId: string;
  originNodeId?: string;
  originLogicalRunId?: string;
  flowId: string;
  flowName?: string;
  childConversationId: string;
  input: { prompt: string } | { messages: FlujoChatMessage[] };
  outputText?: string;
  outputMedia?: ModelMediaPart[];
  outputResourceUris?: string[];
  error?: string;
  /** `timeout` is kept for records written before the stall check replaced the 30-minute stop. */
  failureReason?: 'child-error' | 'cancelled' | 'process-restart' | 'timeout' | 'stalled';
  expiresAt?: number;
  cancelRequestedAt?: number;
  /** The runtime limit an older job started with; jobs now have a stall check instead (#1706). */
  maxRuntimeMs?: number;
  /** Set while the task waits in line for a free place. */
  waitingSince?: number;
  helper?: HelperTaskDetails;
}

/**
 * How many background children run at once and how long a quiet one may stay
 * quiet now live in the capacity settings (`src/shared/agentCapacity.ts`): they
 * grow with the machine, and extra children wait instead of being refused.
 */
export interface SubflowTaskSettings {
  retentionAgeDays: number;
  defaultPollIntervalMs: number;
}

export const DEFAULT_SUBFLOW_TASK_SETTINGS: SubflowTaskSettings = {
  retentionAgeDays: 7,
  defaultPollIntervalMs: 2_000,
};
