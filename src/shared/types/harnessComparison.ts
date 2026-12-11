import { z } from 'zod';
import { DEFAULT_AGENTIC_MAX_TURNS } from './model/model';

const Phrase = z.string().trim().min(1).max(500);
const ToolReply = z.string().max(32_000);

/** Where a case's run comes from. A meeting needs a real meeting, so it is not offered. */
export const COMPARISON_CASE_SOURCES = ['chat', 'api', 'schedule', 'trigger', 'subflow', 'mcp', 'internal'] as const;
export type HarnessComparisonCaseSource = typeof COMPARISON_CASE_SOURCES[number];

const ComparisonCaseSchema = z.object({
  id: z.string().trim().min(1).max(128).optional(),
  /** Cases with the same group are counted together in the summary. */
  group: z.string().trim().min(1).max(64).optional(),
  input: z.string().trim().min(1).max(8_000),
  /** Runs the case as if it came from here; anything but chat and api runs unattended. Default chat. */
  source: z.enum(COMPARISON_CASE_SOURCES).optional(),
  required: z.array(Phrase).max(20).default([]),
  forbidden: z.array(Phrase).max(20).default([]),
  expectedTools: z.array(Phrase).max(20).default([]),
  forbiddenTools: z.array(Phrase).max(20).default([]),
  /**
   * What an MCP or sub-agent tool answers in this case, by tool name. A list answers
   * call by call and then keeps giving its last entry. FLUJO's own tools run for real.
   */
  toolResults: z.record(z.string().min(1).max(200), z.union([ToolReply, z.array(ToolReply).min(1).max(50)])).optional(),
}).strict();

const ComparisonVariantSchema = z.object({
  flowId: z.string().trim().min(1).max(256),
  /** Runs every Process step of the flow on this model instead of its own. */
  modelId: z.string().trim().min(1).max(256).optional(),
  /** Runs every Process step at this guidance level instead of the one its model gets (#1701). Never saved. */
  guidance: z.enum(['full', 'light']).optional(),
  label: z.string().trim().min(1).max(200).optional(),
}).strict();

export const HarnessComparisonInputSchema = z.object({
  name: z.string().trim().min(1).max(200),
  variants: z.array(ComparisonVariantSchema).min(1).max(8),
  cases: z.array(ComparisonCaseSchema).min(1).max(200),
  maxModelCallsPerCase: z.number().int().min(1).max(DEFAULT_AGENTIC_MAX_TURNS).default(8),
  /** Runs every case this many times per variant, to see how much results move by chance. Default 1. */
  repeats: z.number().int().min(1).max(10).optional(),
}).strict();

export type HarnessComparisonInput = z.output<typeof HarnessComparisonInputSchema>;
export type HarnessComparisonCase = HarnessComparisonInput['cases'][number];

export type HarnessComparisonStatus = 'running' | 'completed' | 'cancelled' | 'interrupted' | 'failed';

/** Tokens as the providers reported them. Cache reads and writes are part of `input`. */
export interface HarnessComparisonUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** Model calls whose provider reported no usage: their tokens are missing above, not zero. */
  callsWithoutUsage: number;
}

/**
 * Where a call's money figure comes from. `provider-reported` is the provider's own bill
 * (OpenRouter's cost), `sdk-estimate` the Claude Agent SDK's estimate, `subscription` a
 * sign-in plan with no price per call, `local` a model on this machine (0), and `unknown`
 * a provider that reported nothing. Unknown is never counted as 0.
 */
export const COMPARISON_COST_SOURCES = ['provider-reported', 'sdk-estimate', 'subscription', 'local', 'unknown'] as const;
export type HarnessComparisonCostSource = typeof COMPARISON_COST_SOURCES[number];

export interface HarnessComparisonCost {
  /** US dollars from the calls that had a figure; null when none had one. */
  usd: number | null;
  /** Model calls by where their figure came from. */
  calls: Partial<Record<HarnessComparisonCostSource, number>>;
}

/** Characters sent to the model, summed over its calls. Author text is the same in every variant. */
export interface HarnessComparisonSentChars {
  /** System and developer text: the step's instructions plus FLUJO's own sections. */
  system: number;
  /** Tool names, descriptions and schemas. */
  tools: number;
}

export interface HarnessComparisonResult {
  variant: number;
  caseId: string;
  group?: string;
  /** 1 for the first run of a case, up to `repeats`. */
  repeat?: number;
  source?: HarnessComparisonCaseSource;
  /** `error` means the run itself did not finish, so its checks say nothing. */
  status: 'passed' | 'failed' | 'error';
  output: string;
  missing: string[];
  violations: string[];
  missingTools: string[];
  forbiddenToolsCalled: string[];
  toolsCalled: string[];
  /** Calls per tool name, FLUJO's own tools included. */
  toolCalls?: Record<string, number>;
  /** FLUJO model ids this case used. */
  modelsUsed: string[];
  /** Model names the providers reported, which can differ from what was asked for. */
  reportedModels: string[];
  modelCalls: number;
  tokens: number | null;
  usage?: HarnessComparisonUsage;
  cost?: HarnessComparisonCost;
  sentChars?: HarnessComparisonSentChars;
  durationMs: number;
  error?: { message: string; code?: string };
}

export interface HarnessComparisonGroupSummary {
  passed: number;
  failed: number;
  errors: number;
}

export interface HarnessComparisonVariantSummary {
  variant: number;
  label: string;
  flowId: string;
  modelId?: string;
  guidance?: 'full' | 'light';
  passed: number;
  failed: number;
  errors: number;
  modelCalls: number;
  tokens: number;
  usage?: HarnessComparisonUsage;
  cost?: HarnessComparisonCost;
  /** Dollars per passed run, only when every call had a dollar figure and at least one run passed. */
  costPerPassed?: number | null;
  sentChars?: HarnessComparisonSentChars;
  toolCalls?: Record<string, number>;
  groups?: Record<string, HarnessComparisonGroupSummary>;
  durationMs: number;
}

export interface HarnessComparison {
  schemaVersion: 1;
  id: string;
  createdAt: number;
  updatedAt: number;
  finishedAt?: number;
  status: HarnessComparisonStatus;
  input: HarnessComparisonInput;
  /** One entry per variant, repeat and case, added as each finishes. */
  results: HarnessComparisonResult[];
  summary: HarnessComparisonVariantSummary[];
  error?: string;
}
