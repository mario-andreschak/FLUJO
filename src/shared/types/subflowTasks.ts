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
  failureReason?: 'child-error' | 'cancelled' | 'process-restart' | 'timeout';
  expiresAt?: number;
  cancelRequestedAt?: number;
  /** The runtime limit the job started with; missing for older jobs and jobs with no limit. */
  maxRuntimeMs?: number;
}

export interface SubflowTaskSettings {
  maxConcurrentDetachedJobs: number;
  retentionAgeDays: number;
  defaultPollIntervalMs: number;
  maxJobRuntimeMs: number;
}

export const DEFAULT_SUBFLOW_TASK_SETTINGS: SubflowTaskSettings = {
  maxConcurrentDetachedJobs: 4,
  retentionAgeDays: 7,
  defaultPollIntervalMs: 2_000,
  maxJobRuntimeMs: 30 * 60 * 1_000,
};
