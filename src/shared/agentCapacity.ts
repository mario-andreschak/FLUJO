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

/** The range a person may type into each field. */
export const AGENT_CAPACITY_RANGES: Readonly<Record<AgentCapacityField, { min: number; max: number }>> = {
  maxRuns: { min: 1, max: 4096 },
  maxWorkspaceRuns: { min: 1, max: 4096 },
  maxWorkspaceStreams: { min: 1, max: 1024 },
  maxHelpers: { min: 1, max: 256 },
  stallMinutes: { min: 1, max: 24 * 60 },
};

export interface MachineFacts {
  totalMemoryBytes: number;
  processors: number;
}

export interface EffectiveAgentCapacity extends Required<Omit<AgentCapacitySettings, 'workflowSize'>> {
  /** Live chat views across all workspaces; follows the per-workspace number. */
  maxProcessStreams: number;
}

const GiB = 1024 ** 3;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.floor(value)));
}

/**
 * The automatic numbers for a machine. They never fall below what FLUJO used
 * before they grew with the machine (64 runs, 32 per workspace, 16 live views
 * per workspace), and helpers follow Claude Code's default of up to 16 at once,
 * fewer on small machines.
 */
export function automaticAgentCapacity(facts: MachineFacts): Required<Pick<AgentCapacitySettings, AgentCapacityField>> {
  const memoryGiB = Math.max(0, facts.totalMemoryBytes) / GiB;
  const processors = Math.max(1, facts.processors);
  const maxRuns = clamp(memoryGiB * 4, 64, 1024);
  return {
    maxRuns,
    maxWorkspaceRuns: clamp(maxRuns / 2, 32, 512),
    maxWorkspaceStreams: clamp(memoryGiB, 16, 256),
    maxHelpers: clamp(Math.min(memoryGiB / 2, processors * 2), 2, 16),
    stallMinutes: 20,
  };
}

/** Saved choices over the automatic numbers. */
export function effectiveAgentCapacity(settings: AgentCapacitySettings, facts: MachineFacts): EffectiveAgentCapacity {
  const automatic = automaticAgentCapacity(facts);
  const pick = (field: AgentCapacityField): number => {
    const value = settings[field];
    const range = AGENT_CAPACITY_RANGES[field];
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= range.min && value <= range.max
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

/** A patch sets whole numbers in range, or `null` to go back to the automatic value. */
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
    const range = AGENT_CAPACITY_RANGES[field];
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < range.min || value > range.max) {
      return { ok: false, error: `Use a whole number from ${range.min} to ${range.max}, or leave it empty for automatic.`, field };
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
