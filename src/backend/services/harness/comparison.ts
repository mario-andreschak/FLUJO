/**
 * Comparison runs: the same examples against several flows or models, with fixed checks.
 *
 * Experiments improve one instruction on one fixed model, and they need a model to
 * propose and to judge. A comparison changes nothing and asks no model for an opinion,
 * so the answer to "which is the smallest model that gets this right?" costs only the
 * runs themselves. It uses the same evaluation scope as experiments: the run goes through
 * the real engine, and no tool has a real effect.
 */
import { z } from 'zod';
import { createLogger } from '@/utils/logger';
import { flowService } from '@/backend/services/flow';
import { modelService } from '@/backend/services/model';
import { runFlow } from '@/backend/execution/flow/runFlow';
import { acquireFlowRunAdmissionWhenAvailable, isFlowRunPressureError, withFlowRunAdmission, type FlowRunAdmissionPermit } from '@/backend/execution/flow/runAdmission';
import type { Flow } from '@/shared/types/flow';
import {
  assertSafeCollectionId,
  deleteCollectionItem,
  listCollectionItemEntriesStrict,
  loadCollectionItem,
  saveCollectionItem,
} from '@/utils/storage/backend';
import {
  HarnessComparisonInputSchema,
  type HarnessComparison,
  type HarnessComparisonCase,
  type HarnessComparisonGroupSummary,
  type HarnessComparisonResult,
  type HarnessComparisonVariantSummary,
} from '@/shared/types/harnessComparison';
import type { HarnessRuntimeSnapshot } from '@/shared/types/harnessIntegration';
import type { HarnessCase } from '@/shared/types/harness';
import { isUnattendedFlowInvocation } from '@/shared/types/execution/invocation';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { isHandoffToolCall } from '@/backend/execution/flow/stagedHandoff';
import { scoreHarnessOutput } from './evaluation';
import { withHarnessExecution, type HarnessExecutionScope } from './executionScope';
import {
  addCall, addCost, addUsage, comparisonRunsToolForReal, costPerPassed, emptyCost, emptyUsage,
  FIRST_QUIET_ALLOWANCE_MS, QUIET_FACTOR, watchQuiet, type QuietRecord,
} from './comparisonTools';
import { assertHarnessEnabled, HarnessError } from './service';
import type { GuidanceLevel } from '@/shared/types/model/guidanceChoice';

const log = createLogger('backend/services/harness/comparison');

const COLLECTION = 'harness-comparisons';
const MAX_OUTPUT_CHARS = 16_000;
const NOT_RUN_RESULT = 'This is a comparison run, so the tool did not run and returned nothing.';

/** Runs in this process. A saved `running` record that is not here was cut off by a restart. */
const root = globalThis as typeof globalThis & {
  __flujoHarnessComparisons?: Map<string, { controller: AbortController; done: Promise<void> }>;
};
const active = root.__flujoHarnessComparisons ??= new Map();

const sanitizeToolName = (name: string) => name.replace(/[^a-zA-Z0-9_-]/g, '_');

/**
 * Turns the name a tool call arrived under into the tool's own name. Depending on the
 * path that is `mcp_<tool>_<hash>`, `server::tool` or, in a self-orchestrating adapter,
 * `server__tool`.
 */
function toolNameFromCall(name: string): string {
  if (name.includes('::')) return name.slice(name.lastIndexOf('::') + 2);
  const encoded = /^mcp_(.+)_[a-z0-9]+$/.exec(name);
  if (encoded) return encoded[1];
  if (name.includes('__')) return name.slice(name.lastIndexOf('__') + 2);
  return name;
}

/** A long name is cut short when it is encoded, so the called name can be a prefix. */
function isSameTool(called: string, wanted: string): boolean {
  const clean = sanitizeToolName(wanted);
  return called === wanted || called === clean || (called.length >= 40 && clean.startsWith(called));
}

/** A list of replies answers call by call, then keeps giving its last entry. */
function resultForTool(example: HarnessComparisonCase, called: string, served: Map<string, number>): string {
  const match = Object.entries(example.toolResults ?? {}).find(([name]) => isSameTool(called, name));
  if (!match) return NOT_RUN_RESULT;
  const [name, reply] = match;
  if (typeof reply === 'string') return reply;
  const index = served.get(name) ?? 0;
  served.set(name, index + 1);
  return reply[Math.min(index, reply.length - 1)];
}

/** The flow as this variant runs it, leaving the saved flow untouched. */
function variantFlow(flow: Flow, modelId: string | undefined): Flow {
  const copy = structuredClone(flow);
  if (!modelId) return copy;
  for (const node of copy.nodes) {
    if (node.type === 'process') node.data.properties = { ...node.data.properties, boundModel: modelId };
  }
  return copy;
}

function caseId(example: HarnessComparisonCase, index: number): string {
  return example.id ?? `case-${index + 1}`;
}

interface CaseRun {
  flow: Flow;
  example: HarnessComparisonCase;
  variant: number;
  guidance?: GuidanceLevel;
  id: string;
  repeat: number;
  maxModelCalls: number;
  quiet: QuietRecord;
  signal: AbortSignal;
}

/**
 * How long a case waits for FLUJO to admit its run when runs or memory are full. Nobody watches a
 * comparison case live, so it waits longer than a chat; at the deadline it ends with the same
 * retryable refusal, recorded as the case's error, and the next case waits afresh.
 */
const CASE_ADMISSION_WAIT_MS = 10 * 60_000;

/** A case waits for its run to be admitted before its quiet clock starts, so the wait never reads as a quiet model. */
async function runCase(run: CaseRun): Promise<HarnessComparisonResult> {
  const waitStarted = Date.now();
  let permit: FlowRunAdmissionPermit;
  try {
    permit = await acquireFlowRunAdmissionWhenAvailable({ prompt: run.example.input, flowDefinition: run.flow },
      { deadline: waitStarted + CASE_ADMISSION_WAIT_MS, signal: run.signal });
  } catch (error) {
    return notAdmitted(run, error, Date.now() - waitStarted);
  }
  return withFlowRunAdmission(permit, () => runAdmittedCase(run));
}

function notAdmitted({ example, variant, id, repeat }: CaseRun, error: unknown, durationMs: number): HarnessComparisonResult {
  return {
    variant, caseId: id, ...(example.group ? { group: example.group } : {}), repeat, source: example.source ?? 'chat',
    status: 'error', output: '', missing: [], violations: [], missingTools: [], forbiddenToolsCalled: [], toolsCalled: [],
    toolCalls: {}, modelsUsed: [], reportedModels: [], modelCalls: 0, tokens: null, usage: emptyUsage(), cost: emptyCost(),
    sentChars: { system: 0, tools: 0 }, durationMs,
    error: { message: error instanceof Error ? error.message : String(error), ...(isFlowRunPressureError(error) ? { code: error.code } : {}) },
  };
}

async function runAdmittedCase({ flow, example, variant, guidance, id, repeat, maxModelCalls, quiet, signal }: CaseRun): Promise<HarnessComparisonResult> {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal.addEventListener('abort', cancel, { once: true });
  let tokens: number | null = null;
  const reportedModels = new Set<string>();
  const source = example.source ?? 'chat';
  const unattended = isUnattendedFlowInvocation(source);
  const served = new Map<string, number>();
  const usage = emptyUsage();
  const cost = emptyCost();
  const sentChars = { system: 0, tools: 0 };
  const watch = watchQuiet(quiet, (allowanceMs) => {
    scope.failed ??= `The case went quiet: nothing happened for ${Math.round(allowanceMs / 1000)} s, the longer of `
      + `${FIRST_QUIET_ALLOWANCE_MS / 1000} s and ${QUIET_FACTOR} times the longest quiet stretch seen in this comparison.`;
    controller.abort();
  });
  const scope: HarnessExecutionScope = {
    runtime: {
      target: { kind: 'flow', flowId: flow.id, nodeId: '' },
      flow,
      baseRevision: '',
      contextHash: '',
      modelFingerprints: {},
      invocation: 'flow',
      maxModelCallsPerProbe: maxModelCalls,
    } as HarnessRuntimeSnapshot,
    tools: [],
    calls: 0,
    replayed: 0,
    prompts: [],
    trace: [],
    signal: controller.signal,
    beforeCall: async () => { controller.signal.throwIfAborted(); },
    afterCall: async (used) => { if (used !== null) tokens = (tokens ?? 0) + used; },
    authorize: async () => { controller.signal.throwIfAborted(); },
    comparison: {
      toolResult: (name) => resultForTool(example, toolNameFromCall(name), served),
      reportedModels,
      runsForReal: (name) => comparisonRunsToolForReal(name, unattended),
      recordCall: (call) => {
        addCall(usage, cost, call);
        sentChars.system += call.systemChars;
        sentChars.tools += call.toolChars;
      },
      activity: watch.activity,
      ...(guidance ? { guidance } : {}),
    },
  };

  const started = Date.now();
  // Hand-offs route the run instead of reaching the tool layer, so they are read from the transcript.
  const measured = (messages: FlujoChatMessage[] = []) => {
    const handoffs = messages.flatMap((message) => (message.role === 'assistant' ? message.tool_calls ?? [] : []))
      .filter(isHandoffToolCall).map((call) => call.function.name);
    const names = [...scope.trace.map((call) => toolNameFromCall(call.name)), ...handoffs];
    const toolCalls: Record<string, number> = {};
    for (const name of names) toolCalls[name] = (toolCalls[name] ?? 0) + 1;
    return { toolsCalled: [...new Set(names)], toolCalls, modelCalls: scope.calls, tokens, usage, cost, sentChars, durationMs: Date.now() - started };
  };
  const base = {
    variant,
    caseId: id,
    ...(example.group ? { group: example.group } : {}),
    repeat,
    source,
    missing: [],
    violations: [],
    missingTools: [],
    forbiddenToolsCalled: [],
    reportedModels: [] as string[],
    modelsUsed: [] as string[],
  };
  try {
    const result = await withHarnessExecution(scope, () => runFlow({
      flowDefinition: flow,
      prompt: example.input,
      source,
      mode: 'ephemeral',
      abortSignal: controller.signal,
      requireApproval: false,
    }));
    const shared = {
      ...base,
      ...measured(result.messages),
      output: result.outputText.slice(0, MAX_OUTPUT_CHARS),
      modelsUsed: result.modelsUsed ?? [],
      reportedModels: [...reportedModels],
    };
    const { toolsCalled } = shared;
    if (result.status !== 'completed' || scope.failed) {
      return {
        ...shared,
        status: 'error',
        error: {
          message: scope.failed ?? result.error?.message ?? `The run ended as ${result.status}.`,
          ...(result.error?.details?.code ? { code: String(result.error.details.code) } : {}),
        },
      };
    }
    const scored = scoreHarnessOutput(
      { required: example.required, forbidden: example.forbidden } as HarnessCase,
      result.outputText,
    );
    const missingTools = example.expectedTools.filter((wanted) => !toolsCalled.some((called) => isSameTool(called, wanted)));
    const forbiddenToolsCalled = example.forbiddenTools.filter((wanted) => toolsCalled.some((called) => isSameTool(called, wanted)));
    const passed = scored.missing.length === 0 && scored.violations.length === 0
      && missingTools.length === 0 && forbiddenToolsCalled.length === 0;
    return {
      ...shared,
      status: passed ? 'passed' : 'failed',
      missing: scored.missing,
      violations: scored.violations,
      missingTools,
      forbiddenToolsCalled,
    };
  } catch (error) {
    return {
      ...base,
      ...measured(),
      status: 'error',
      output: '',
      reportedModels: [...reportedModels],
      error: { message: scope.failed ?? (error instanceof Error ? error.message : String(error)) },
    };
  } finally {
    watch.stop();
    signal.removeEventListener('abort', cancel);
  }
}

function summarize(comparison: HarnessComparison): HarnessComparisonVariantSummary[] {
  return comparison.input.variants.map((variant, index) => {
    const results = comparison.results.filter((result) => result.variant === index);
    const usage = emptyUsage();
    const cost = emptyCost();
    const sentChars = { system: 0, tools: 0 };
    const toolCalls: Record<string, number> = {};
    const groups: Record<string, HarnessComparisonGroupSummary> = {};
    for (const result of results) {
      addUsage(usage, result.usage);
      addCost(cost, result.cost);
      sentChars.system += result.sentChars?.system ?? 0;
      sentChars.tools += result.sentChars?.tools ?? 0;
      for (const [name, calls] of Object.entries(result.toolCalls ?? {})) toolCalls[name] = (toolCalls[name] ?? 0) + calls;
      if (result.group) {
        const group = groups[result.group] ??= { passed: 0, failed: 0, errors: 0 };
        if (result.status === 'passed') group.passed++;
        else if (result.status === 'failed') group.failed++;
        else group.errors++;
      }
    }
    const passed = results.filter((result) => result.status === 'passed').length;
    return {
      variant: index,
      label: variant.label ?? (variant.modelId ? `${variant.flowId} on ${variant.modelId}` : variant.flowId),
      flowId: variant.flowId,
      ...(variant.modelId ? { modelId: variant.modelId } : {}),
      ...(variant.guidance ? { guidance: variant.guidance } : {}),
      passed,
      failed: results.filter((result) => result.status === 'failed').length,
      errors: results.filter((result) => result.status === 'error').length,
      modelCalls: results.reduce((sum, result) => sum + result.modelCalls, 0),
      tokens: results.reduce((sum, result) => sum + (result.tokens ?? 0), 0),
      usage,
      cost,
      costPerPassed: costPerPassed(cost, passed),
      sentChars,
      toolCalls,
      ...(Object.keys(groups).length ? { groups } : {}),
      durationMs: results.reduce((sum, result) => sum + result.durationMs, 0),
    };
  });
}

/** A missed save must not stop the run: the next case saves everything again. */
async function saveProgress(comparison: HarnessComparison): Promise<void> {
  comparison.updatedAt = Date.now();
  comparison.summary = summarize(comparison);
  try {
    await saveCollectionItem(COLLECTION, comparison.id, comparison);
  } catch (error) {
    log.warn(`Could not save comparison ${comparison.id}; the next case saves it again`, error);
  }
}

/**
 * Repeats go round all variants in turn, so a provider that slows down for a while
 * slows every variant, not only the one that happened to run then.
 */
async function runComparison(comparison: HarnessComparison, flows: Flow[], signal: AbortSignal): Promise<void> {
  const quiet: QuietRecord = { longestMs: 0 };
  try {
    for (let repeat = 1; repeat <= (comparison.input.repeats ?? 1); repeat++) {
      for (let variant = 0; variant < flows.length; variant++) {
        for (let index = 0; index < comparison.input.cases.length; index++) {
          signal.throwIfAborted();
          const example = comparison.input.cases[index];
          comparison.results.push(await runCase({
            flow: flows[variant], example, variant, guidance: comparison.input.variants[variant]?.guidance, id: caseId(example, index), repeat,
            maxModelCalls: comparison.input.maxModelCallsPerCase, quiet, signal,
          }));
          await saveProgress(comparison);
        }
      }
    }
    comparison.status = 'completed';
  } catch (error) {
    if (signal.aborted) {
      comparison.status = 'cancelled';
    } else {
      comparison.status = 'failed';
      comparison.error = error instanceof Error ? error.message : String(error);
      log.error(`Comparison ${comparison.id} failed`, error);
    }
  }
  comparison.finishedAt = Date.now();
  await saveProgress(comparison);
}

export async function createHarnessComparison(raw: unknown): Promise<HarnessComparison> {
  await assertHarnessEnabled();
  const parsed = z.object({ id: z.uuid(), input: HarnessComparisonInputSchema }).strict().safeParse(raw);
  if (!parsed.success) throw new HarnessError(parsed.error.issues.map((issue) => issue.message).join(' '));
  const { id, input } = parsed.data;

  // The client reuses one id while retrying, so a repeated request does not run twice.
  const existing = await loadCollectionItem<HarnessComparison | null>(COLLECTION, id, null);
  if (existing) {
    if (JSON.stringify(existing.input) !== JSON.stringify(input)) throw new HarnessError('Comparison ID already used.', 409);
    return existing;
  }

  const ids = input.cases.map(caseId);
  if (new Set(ids).size !== ids.length) throw new HarnessError('Example IDs must be distinct.');

  const flows: Flow[] = [];
  for (const variant of input.variants) {
    const flow = await flowService.getFlow(variant.flowId);
    if (!flow) throw new HarnessError(`Flow "${variant.flowId}" was not found.`, 404);
    if (variant.modelId && !(await modelService.getModel(variant.modelId))) {
      throw new HarnessError(`Model "${variant.modelId}" was not found.`, 404);
    }
    flows.push(variantFlow(flow, variant.modelId));
  }

  const now = Date.now();
  const comparison: HarnessComparison = {
    schemaVersion: 1, id, createdAt: now, updatedAt: now, status: 'running', input, results: [], summary: [],
  };
  comparison.summary = summarize(comparison);
  await saveCollectionItem(COLLECTION, id, comparison);

  const controller = new AbortController();
  const done = runComparison(comparison, flows, controller.signal)
    .catch((error) => log.error(`Comparison ${id} stopped unexpectedly`, error))
    .finally(() => active.delete(id));
  active.set(id, { controller, done });
  return comparison;
}

/** A `running` record with no run in this process was cut off by a restart, so it says so. */
async function settleOrphan(comparison: HarnessComparison): Promise<HarnessComparison> {
  if (comparison.status !== 'running' || active.has(comparison.id)) return comparison;
  comparison.status = 'interrupted';
  comparison.finishedAt = Date.now();
  await saveProgress(comparison);
  return comparison;
}

export async function getHarnessComparison(id: string): Promise<HarnessComparison> {
  await assertHarnessEnabled();
  try { assertSafeCollectionId(id); } catch { throw new HarnessError('Invalid comparison ID.'); }
  const comparison = await loadCollectionItem<HarnessComparison | null>(COLLECTION, id, null);
  if (!comparison) throw new HarnessError('Comparison not found.', 404);
  return settleOrphan(comparison);
}

export async function listHarnessComparisons() {
  await assertHarnessEnabled();
  const entries = await listCollectionItemEntriesStrict<HarnessComparison>(COLLECTION);
  const comparisons = await Promise.all(entries.map((entry) => settleOrphan(entry.item)));
  return comparisons
    .sort((first, second) => second.createdAt - first.createdAt)
    .map(({ id, createdAt, finishedAt, status, input, summary }) => ({
      id, createdAt, finishedAt, status, name: input.name, cases: input.cases.length, summary,
    }));
}

/** Stops a comparison that is still running, and otherwise removes its record. */
export async function cancelOrDeleteHarnessComparison(id: string): Promise<{ status: 'cancelled' | 'deleted' }> {
  await assertHarnessEnabled();
  try { assertSafeCollectionId(id); } catch { throw new HarnessError('Invalid comparison ID.'); }
  const running = active.get(id);
  if (running) {
    running.controller.abort();
    await running.done;
    return { status: 'cancelled' };
  }
  if (!(await loadCollectionItem<HarnessComparison | null>(COLLECTION, id, null))) {
    throw new HarnessError('Comparison not found.', 404);
  }
  await deleteCollectionItem(COLLECTION, id);
  return { status: 'deleted' };
}

/** Resolves when a comparison running in this process has finished. */
export async function harnessComparisonFinished(id: string): Promise<void> {
  await active.get(id)?.done;
}
