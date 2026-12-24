import { WORKFLOW_SIZE_GUIDES, type WorkflowSizeGuide } from './types/workflow';

/**
 * How much work FLUJO runs at once (#1706). Every number grows with the
 * machine unless the person sets it in Settings; a field left empty goes back
 * to the automatic value. Nothing here refuses work: callers wait for a free
 * place when a number is reached, and a released place lets the next one in.
 */

export interface AgentCapacitySettings {
  /** Runs FLUJO handles at once, all workspaces together. */
  maxRuns?: number;
  /** Runs one workspace handles at once. */
  maxWorkspaceRuns?: number;
  /** Live chat views one workspace keeps open at once. */
  maxWorkspaceStreams?: number;
  /** Helpers and background child agents working at once; more wait for a free place. */
  maxHelpers?: number;
  /** Minutes a helper with nothing under way may stay quiet before it is continued. */
  stallMinutes?: number;
  /** How large workflows the AI is advised to write (advice only); default medium. */
  workflowSize?: WorkflowSizeGuide;
}

export type AgentCapacityField = Exclude<keyof AgentCapacitySettings, 'workflowSize'>;

export const AGENT_CAPACITY_FIELDS: readonly AgentCapacityField[] = [
  'maxRuns', 'maxWorkspaceRuns', 'maxWorkspaceStreams', 'maxHelpers', 'stallMinutes',
];

/** Settings take any whole number from here on. */
export const LEAST_AGENT_CAPACITY = 1;

export interface MachineFacts {
  totalMemoryBytes: number;
  processors: number;
}

export interface EffectiveAgentCapacity extends Required<Omit<AgentCapacitySettings, 'workflowSize'>> {
  /** Live chat views across all workspaces; follows the per-workspace number. */
  maxProcessStreams: number;
}

const GiB = 1024 ** 3;

/**
 * The automatic numbers for a machine. They never fall below what FLUJO used
 * before they grew with the machine (64 runs, 32 per workspace, 16 live views
 * per workspace), and nothing else holds them down: a helper counts for 2 GB of
 * memory and half a processor.
 */
export function automaticAgentCapacity(facts: MachineFacts): Required<Pick<AgentCapacitySettings, AgentCapacityField>> {
  const memoryGiB = Math.max(0, facts.totalMemoryBytes) / GiB;
  const processors = Math.max(1, facts.processors);
  const maxRuns = Math.max(64, Math.floor(memoryGiB * 4));
  return {
    maxRuns,
    maxWorkspaceRuns: Math.max(32, Math.floor(maxRuns / 2)),
    maxWorkspaceStreams: Math.max(16, Math.floor(memoryGiB)),
    maxHelpers: Math.max(2, Math.floor(Math.min(memoryGiB / 2, processors * 2))),
    stallMinutes: 20,
  };
}

/** Saved choices over the automatic numbers. */
export function effectiveAgentCapacity(settings: AgentCapacitySettings, facts: MachineFacts): EffectiveAgentCapacity {
  const automatic = automaticAgentCapacity(facts);
  const pick = (field: AgentCapacityField): number => {
    const value = settings[field];
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= LEAST_AGENT_CAPACITY
      ? value
      : automatic[field];
  };
  const maxWorkspaceStreams = pick('maxWorkspaceStreams');
  return {
    maxRuns: pick('maxRuns'),
    maxWorkspaceRuns: pick('maxWorkspaceRuns'),
    maxWorkspaceStreams,
    maxHelpers: pick('maxHelpers'),
    stallMinutes: pick('stallMinutes'),
    maxProcessStreams: Math.max(64, maxWorkspaceStreams * 4),
  };
}

export type AgentCapacityPatch = { [K in AgentCapacityField]?: number | null } & { workflowSize?: WorkflowSizeGuide | null };

export type AgentCapacityValidation =
  | { ok: true; patch: AgentCapacityPatch }
  | { ok: false; error: string; field?: AgentCapacityField };

/** A patch sets whole numbers, or `null` to go back to the automatic value. */
export function validateAgentCapacityPatch(body: unknown): AgentCapacityValidation {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, error: 'Send an object.' };
  const patch: AgentCapacityPatch = {};
  for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
    if (key === 'workflowSize') {
      if (value !== null && !WORKFLOW_SIZE_GUIDES.includes(value as WorkflowSizeGuide)) {
        return { ok: false, error: `Use one of ${WORKFLOW_SIZE_GUIDES.join(', ')}.` };
      }
      patch.workflowSize = value as WorkflowSizeGuide | null;
      continue;
    }
    if (!(AGENT_CAPACITY_FIELDS as readonly string[]).includes(key)) return { ok: false, error: `Unknown field "${key}".` };
    const field = key as AgentCapacityField;
    if (value === null) { patch[field] = null; continue; }
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < LEAST_AGENT_CAPACITY) {
      return { ok: false, error: `Use a whole number from ${LEAST_AGENT_CAPACITY} up, or leave it empty for automatic.`, field };
    }
    patch[field] = value;
  }
  return { ok: true, patch };
}

/** Apply a validated patch: `null` removes the saved choice. */
export function applyAgentCapacityPatch(current: AgentCapacitySettings, patch: AgentCapacityPatch): AgentCapacitySettings {
  const next: AgentCapacitySettings = { ...current };
  if ('workflowSize' in patch) {
    if (patch.workflowSize) next.workflowSize = patch.workflowSize;
    else delete next.workflowSize;
  }
  for (const field of AGENT_CAPACITY_FIELDS) {
    if (!(field in patch)) continue;
    const value = patch[field];
    if (value === null || value === undefined) delete next[field];
    else next[field] = value;
  }
  return next;
}
