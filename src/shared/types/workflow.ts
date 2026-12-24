/**
 * Ultracode workflows (#1706): an AI writes a short script that runs many
 * helper agents. These are the shapes the engine stores, sends on the
 * execution event bus and shows in the chat.
 */
import type { SaveProblem } from './waitingSave';

export interface WorkflowPhaseMeta {
  title: string;
  detail?: string;
}

/** The pure literal a workflow script starts with: `export const meta = { … }`. */
export interface WorkflowMeta {
  name: string;
  description?: string;
  phases?: WorkflowPhaseMeta[];
}

export type WorkflowRunStatus =
  | 'running'
  /** No new helper starts until it is continued (or `pausedUntil` passes). */
  | 'paused'
  /** It started as many helpers as it may without a go-ahead; one click or message lets it go on. */
  | 'waiting_for_go_ahead'
  | 'completed'
  | 'failed'
  /** Stopped by a person; continuing replays the finished part from the run log. */
  | 'stopped';

export type WorkflowHelperState = 'waiting' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface WorkflowUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface WorkflowHelperView {
  /** The order in which the script asked for it in the current execution. */
  position: number;
  kind: 'agent' | 'tool';
  label?: string;
  phase?: string;
  state: WorkflowHelperState;
  childConversationId?: string;
  startedAt?: number;
  endedAt?: number;
  usage?: WorkflowUsage;
  /** Its result came from the run log instead of a new helper. */
  replayed?: boolean;
  error?: string;
}

export interface WorkflowRunView {
  runId: string;
  conversationId: string;
  name: string;
  description?: string;
  phases: WorkflowPhaseMeta[];
  /** Phases the script entered, in order (may include ones not in meta). */
  enteredPhases: string[];
  status: WorkflowRunStatus;
  /** Why the run log is not stored yet; FLUJO keeps trying. */
  saveProblem?: SaveProblem;
  pauseReason?: string;
  pausedUntil?: number;
  helpers: WorkflowHelperView[];
  helperCount: number;
  usage: WorkflowUsage;
  logs: Array<{ at: number; message: string }>;
  createdAt: number;
  updatedAt: number;
  finishedAt?: number;
  error?: string;
  /** The script's return value, when it finished. */
  result?: unknown;
}

export type WorkflowUpdateChange = 'started' | 'phase' | 'helper' | 'log' | 'status' | 'finished';

/** How large workflows the AI is advised to write; advice only, nothing is refused. */
export type WorkflowSizeGuide = 'small' | 'medium' | 'large' | 'none';

export const WORKFLOW_SIZE_GUIDES: readonly WorkflowSizeGuide[] = ['small', 'medium', 'large', 'none'];

/** The step property and FlowSpec field: whether the step offers `run_workflow`. */
export type UltracodeSetting = 'off' | 'when-asked' | 'always';

export const ULTRACODE_SETTINGS: readonly UltracodeSetting[] = ['off', 'when-asked', 'always'];

export function normalizeUltracodeSetting(value: unknown): UltracodeSetting {
  return value === 'when-asked' || value === 'always' ? value : 'off';
}

/** The code-registered tool set a step with this setting offers (src/backend/execution/flow/toolSets.ts). */
export const ULTRACODE_TOOL_SET_PREFIX = 'ultracode:';

export function ultracodeToolSetName(mode: Exclude<UltracodeSetting, 'off'>): string {
  return `${ULTRACODE_TOOL_SET_PREFIX}${mode}`;
}
