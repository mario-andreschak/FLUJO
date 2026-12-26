import { z } from 'zod';
import { findPromptRefs } from '@/utils/shared/promptRefs';
import { HarnessTargetSchema, type HarnessRuntimeSnapshot, type HarnessToolReplay } from './harnessIntegration';
import { FLOW_INVOCATION_SOURCES } from './execution/invocation';

/** What a person can put right in a test before it starts. */
export const HARNESS_PROBLEMS = {
  instructions: 'Write the instructions as plain text, or choose a saved agent.',
  learn: 'At least one example must be there to learn from.',
  different: 'Every example must be different.',
  conflict: 'An answer cannot have to contain a text that it must not contain.',
} as const;
const words = z.string().trim().min(1);
const checks = z.array(words);
export const HarnessPromptSchema = words.refine(value => !value.includes('${') && findPromptRefs(value).length === 0,
  'Instructions without a saved agent are plain text. Remove variables, resources and tools from them.');
export const HarnessCaseSchema = z.object({
  id: words,
  split: z.enum(['train', 'holdout']),
  input: words,
  required: checks.default([]),
  forbidden: checks.default([]),
  source: z.enum(FLOW_INVOCATION_SOURCES).optional(),
  tools: z.array(z.object({ name: words, arguments: z.record(z.string(), z.unknown()), output: z.string(), recordingId: words.optional() }).strict()).optional(),
  /** What a tool answers in this example, by tool name. A list answers call by call and then keeps its last entry. */
  answers: z.record(words, z.union([z.string(), z.array(z.string()).min(1)])).optional(),
  /** The answered message of a saved chat this example stands for. FLUJO takes what came before it and its tool results from there. */
  from: z.object({ conversationId: words, messageId: words }).strict().optional(),
}).strict();
const HarnessPermissionShape = {
  /** Tools the person lets really run in this test, as `app::tool`. */
  realTools: z.array(words).default([]),
  /** Whether attached documents are read from their apps. Each one is read once and then reused. */
  realReads: z.boolean().default(true),
};

export const HarnessInputSchema = z.object({
  name: words,
  domain: z.string().trim().default(''),
  modelId: words,
  basePrompt: z.string().trim(),
  rounds: z.number().int().min(1).default(1),
  cases: z.array(HarnessCaseSchema).min(1),
  reuseLessons: z.boolean().default(true),
  target: HarnessTargetSchema.optional(),
  rubric: z.string().trim().min(1).optional(),
  ...HarnessPermissionShape,
}).strict().superRefine((value, ctx) => {
  if (!value.target && !HarnessPromptSchema.safeParse(value.basePrompt).success) {
    ctx.addIssue({ code: 'custom', message: HARNESS_PROBLEMS.instructions, path: ['basePrompt'] });
  }
  if (!value.cases.some(item => item.split === 'train')) {
    ctx.addIssue({ code: 'custom', message: HARNESS_PROBLEMS.learn, path: ['cases'] });
  }
  if (new Set(value.cases.map(item => item.id)).size !== value.cases.length
    || new Set(value.cases.map(item => normalizeHarnessTask(item.input))).size !== value.cases.length) {
    ctx.addIssue({ code: 'custom', message: HARNESS_PROBLEMS.different, path: ['cases'] });
  }
  value.cases.forEach((example, index) => {
    const forbidden = example.forbidden.map(normalizeHarnessTask);
    if (example.required.map(normalizeHarnessTask).some(value => forbidden.some(blocked => value.includes(blocked)))) {
      ctx.addIssue({ code: 'custom', message: HARNESS_PROBLEMS.conflict, path: ['cases', index] });
    }
  });
});

/** Every second example is kept back for the final check; a single one can only be learned from. */
export const harnessSplitAt = (index: number): HarnessCase['split'] => index % 2 ? 'holdout' : 'train';

/** A test needs an example to learn from, also after the person took some out. */
export const withHarnessLearning = (cases: HarnessCase[]): HarnessCase[] => cases.some(item => item.split === 'train') ? cases
  : cases.map((item, index) => index ? item : { ...item, split: 'train' });

/** Finds repetitions that differ only in case and spaces, not the same question in other words. */
export function normalizeHarnessTask(input: string): string {
  return input.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** A revision may preserve existing authority-bearing bindings, never add or remove one. */
export function harnessBindingsUnchanged(before: string, after: string): boolean {
  const bindings = (value: string) => [...value.matchAll(/\$\{[^}]*\}/g)].map(match => match[0]).sort();
  const known = (value: string) => findPromptRefs(value).map(ref => ref.fullMatch).sort();
  return JSON.stringify(bindings(before)) === JSON.stringify(bindings(after)) && JSON.stringify(known(before)) === JSON.stringify(known(after));
}

export type HarnessInput = z.infer<typeof HarnessInputSchema>;
export type HarnessInputDraft = z.input<typeof HarnessInputSchema>;
export type HarnessCase = z.infer<typeof HarnessCaseSchema>;
export type HarnessScope = 'baseline' | 'general' | 'domain' | 'composed';
/** Where the answer to a tool call came from. Older records only say whether there was one. */
export type HarnessAnswerSource = 'recorded' | 'given' | 'real' | 'flujo' | 'stand-in';
export interface HarnessToolTrace { name: string; arguments: Record<string, unknown>; matched: boolean; answeredBy?: HarnessAnswerSource }
export interface HarnessProbe {
  caseId: string;
  split: 'train' | 'holdout';
  promptHash: string;
  output: string;
  quality: number;
  compliance: number;
  missing: string[];
  violations: string[];
  /** With a choice between several AIs: the names of those that answered. */
  answeredBy?: string[];
  durationMs: number;
  tokens: number | null;
  evaluatorReason?: string;
  evaluationFailure?: string;
  systemPrompts?: Array<{ nodeId: string; hash: string; text: string }>;
  replayedTools?: number;
  toolTrace?: HarnessToolTrace[];
}
export interface HarnessCandidate {
  id: string;
  parentId?: string;
  round: number;
  scope: HarnessScope;
  prompt: string;
  promptHash: string;
  rationale: string;
  probes: HarnessProbe[];
}
export interface HarnessLesson {
  sourceId: string;
  domain: string;
  text: string;
}
export interface HarnessRun {
  schemaVersion: 1;
  id: string;
  createdAt: number;
  updatedAt: number;
  status: 'pending' | 'completed' | 'failed' | 'cancelled';
  input: HarnessInput;
  model: { id: string; name: string; adapter: string; contextWindow?: number };
  modelFingerprint: string;
  candidates: HarnessCandidate[];
  lessons: HarnessLesson[];
  selectedId?: string;
  frontierIds: string[];
  /** `checked`: new examples the better version was compared on. Older records have English sentences as reasons. */
  decision?: { eligible: boolean; reasons: string[]; checked?: number };
  lesson?: string;
  lessonScope?: string;
  /** The step at work. Still set when a run is loaded, FLUJO ended in the middle of it. */
  pendingOperation?: string;
  /** The person paused the run, or a try did not end after a real tool may have run and FLUJO asks before it repeats that try. */
  paused?: 'person' | 'real-tools';
  /** The AI is busy or its plan is used up; the run goes on by itself at `until`. */
  waiting?: { reason: 'plan' | 'busy'; until: number; tries: number };
  /** Answers in a row that FLUJO could not use. */
  unusableAnswers?: number;
  /** An answer of the agent that still has to be judged. It is kept, so that a wait for the judging AI never repeats it. */
  unjudged?: { candidateId: string; probe: HarnessProbe };
  /** Examples the present version could not be tried on, with the tool that had no answer. */
  untestable?: Record<string, string>;
  /** Examples on which the present version ended with an error, with what the error said. They are left out too. */
  stoppedOn?: Record<string, string>;
  /** The longest silence of the AIs of this test. It says how long the next one may be. */
  quiet?: { longestMs: number };
  /** Examples kept back for the check that an earlier test had already seen. */
  seenBefore?: string[];
  callsStarted: number;
  callsCompleted: number;
  totalTokens: number;
  unknownUsageCalls: number;
  modelTimeMs: number;
  error?: string;
  errorCode?: HarnessErrorCode;
  promotedFlowId?: string;
  promotedPromptHash?: string;
  runtime?: HarnessRuntimeSnapshot;
  runtimeVariants?: Partial<Record<HarnessRuntimeSnapshot['invocation'], HarnessRuntimeSnapshot>>;
  caseInvocations?: Record<string, HarnessRuntimeSnapshot['invocation']>;
  casePersonaToolPolicies?: Record<string, import('./harnessIntegration').HarnessPersonaToolPolicy>;
  toolReplays?: Record<string, HarnessToolReplay[]>;
  profileId?: string;
  activatedVersionId?: string;
  origin?: 'manual' | 'automatic';
  modelCallsStarted?: number;
  modelCallsCompleted?: number;
  caseMessages?: Record<string, import('@/shared/types/chat').FlujoChatMessage[]>;
  caseInputs?: Record<string, import('./execution/flowInputs').FlowReplayInputs>;
  /** Read-only resource responses frozen by the first probe and reused by every candidate. */
  resourceSnapshots?: Record<string, unknown>;
}

export const HARNESS_ERROR_CODES = ['ai-unusable', 'ai-sign-in', 'ai-refused', 'answers-unusable', 'agent-gone',
  'agent-changed', 'step-gone', 'step-without-ai', 'locked', 'test-gone', 'no-better-version', 'version-gone', 'not-saved', 'stopped'] as const;
export type HarnessErrorCode = typeof HARNESS_ERROR_CODES[number];

export const HARNESS_REASONS = ['nothing-testable', 'agent-stopped', 'present-is-best', 'worse-on-learned', 'worse-on-new', 'no-gain', 'better'] as const;

/** The fewest questions to an AI this test needs; every tool an agent uses adds one or more. */
export function harnessRequestCount(input: Pick<HarnessInput, 'cases' | 'rounds' | 'rubric'>): number {
  const training = input.cases.filter(item => item.split === 'train').length;
  const holdout = input.cases.length - training;
  const tries = training + input.rounds * 3 * training + 2 * holdout;
  return tries * (input.rubric ? 2 : 1) + 3 * input.rounds + 1;
}

/**
 * In how many of 100 other requests the better version could still be worse although it was not worse in any of
 * `checked` new ones (95% certainty). The honest limit of a small test: 95 after one example, 26 after ten.
 */
export const harnessUnprovenShare = (checked: number) => Math.ceil(100 * (1 - 0.05 ** (1 / checked)));

export interface HarnessRunRow {
  id: string;
  name: string;
  status: HarnessRun['status'];
  paused?: HarnessRun['paused'];
  waiting?: HarnessRun['waiting'];
  createdAt: number;
  profileId?: string;
  lessonScope?: string;
  origin?: HarnessRun['origin'];
  eligible: boolean;
  used: boolean;
}
export interface HarnessRunPage { runs: HarnessRunRow[]; next: string | null }

export interface HarnessExample {
  from: { conversationId: string; messageId: string };
  chat: string;
  at: number;
  input: string;
  /** Tools with a recorded answer. */
  tools: string[];
}
export interface HarnessExamplePage { examples: HarnessExample[]; next: string | null }

/** What the page shows of a run. The full texts of one example are asked for when it is opened. */
export interface HarnessRunView extends Pick<HarnessRun, 'id' | 'createdAt' | 'updatedAt' | 'status' | 'paused' | 'waiting' | 'errorCode' | 'error'
  | 'model' | 'profileId' | 'origin' | 'selectedId' | 'decision' | 'lesson' | 'untestable' | 'stoppedOn' | 'seenBefore' | 'promotedFlowId' | 'activatedVersionId'
  | 'totalTokens' | 'modelCallsStarted' | 'modelTimeMs'> {
  used: boolean;
  input: Pick<HarnessInput, 'name' | 'target' | 'rounds' | 'rubric' | 'basePrompt' | 'realTools' | 'realReads'>;
  candidates: Array<Pick<HarnessCandidate, 'id' | 'round' | 'scope' | 'prompt' | 'rationale'> & { quality: number; compliance: number; tried: number }>;
  examples: Array<{ id: string; split: HarnessCase['split']; input: string; before?: number; after?: number }>;
}
/** One example with everything each version answered. */
export interface HarnessExampleEvidence { case: HarnessCase; probes: Array<HarnessProbe & { candidateId: string }> }
