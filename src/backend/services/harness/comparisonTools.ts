/**
 * What a test runs for real, and what a call costs.
 *
 * FLUJO's own tools only read or change the run they belong to, so a comparison and a
 * test of an agent's instructions run them as a real run would: tool search and the calls it makes (whose MCP calls the MCP
 * service answers from the case), stored results, MCP resource lists and the task list.
 * `question` runs only where nobody watches, since it then answers at once instead of
 * waiting for a person. Sub-agent, Persona, meeting and skill tools answer from the case.
 */
import { isToolLoadingToolName } from '@/backend/execution/flow/toolLoading/toolLoadingExecutors';
import { isRunResourceToolName } from '@/backend/execution/flow/handlers/runResourceTools';
import { isMCPResourceToolName } from '@/backend/execution/flow/handlers/mcpResourceTools';
import { isTodoToolName } from '@/backend/execution/flow/handlers/todoTool';
import { isQuestionToolName } from '@/backend/execution/flow/handlers/runQuestionTool';
import type { Model } from '@/shared/types/model';
import { passedOnTo } from '@/shared/types/model/passedOn';
import type {
  HarnessComparisonCost,
  HarnessComparisonCostSource,
  HarnessComparisonUsage,
} from '@/shared/types/harnessComparison';
import type { HarnessComparisonCall } from './executionScope';
import { isReportProblemToolName } from '@/backend/execution/flow/handlers/reportProblemTool';

export function evaluationRunsToolForReal(name: string, unattended: boolean): boolean {
  return isToolLoadingToolName(name) || isRunResourceToolName(name) || isMCPResourceToolName(name)
    || isTodoToolName(name) || isReportProblemToolName(name) || (unattended && isQuestionToolName(name));
}

type UsageBlock = Record<string, unknown>;

const record = (value: unknown): UsageBlock | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as UsageBlock : undefined;

const amount = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;

/** Providers on this machine: their calls cost nothing. A gateway such as LiteLLM may pass calls on, so it is not one. */
const LOCAL_PROVIDERS: ReadonlySet<Model['provider']> = new Set(['ollama']);
/** Sign-in plans with no price per call. */
const SUBSCRIPTION_PROVIDERS: ReadonlySet<Model['provider']> = new Set(['codex', 'claude-subscription', 'antigravity-cli']);

/** Where a call's money figure comes from, and the figure when there is one. Never makes up a 0. */
export function callCost(call: Pick<HarnessComparisonCall, 'model' | 'usage' | 'sdkEstimateUsd'>): {
  source: HarnessComparisonCostSource;
  usd?: number;
} {
  const reported = amount(record(call.usage)?.cost);
  if (reported !== undefined) return { source: 'provider-reported', usd: reported };
  if (call.sdkEstimateUsd !== undefined && amount(call.sdkEstimateUsd) !== undefined) {
    return { source: 'sdk-estimate', usd: call.sdkEstimateUsd };
  }
  if (SUBSCRIPTION_PROVIDERS.has(call.model.provider)) return { source: 'subscription' };
  if (LOCAL_PROVIDERS.has(call.model.provider) && !passedOnTo(call.model)) return { source: 'local', usd: 0 };
  return { source: 'unknown' };
}

export const emptyUsage = (): HarnessComparisonUsage => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, callsWithoutUsage: 0 });
export const emptyCost = (): HarnessComparisonCost => ({ usd: null, calls: {} });

/** Adds one adapter call's reported tokens and money to a case's totals. */
export function addCall(usage: HarnessComparisonUsage, cost: HarnessComparisonCost, call: HarnessComparisonCall): void {
  const block = record(call.usage);
  const input = amount(block?.prompt_tokens);
  const output = amount(block?.completion_tokens);
  if (input === undefined && output === undefined) {
    usage.callsWithoutUsage += call.dispatched;
  } else {
    const details = record(block?.prompt_tokens_details);
    usage.input += input ?? 0;
    usage.output += output ?? 0;
    usage.cacheRead += amount(details?.cached_tokens) ?? 0;
    usage.cacheWrite += amount(details?.cache_write_tokens) ?? 0;
  }
  const priced = callCost(call);
  cost.calls[priced.source] = (cost.calls[priced.source] ?? 0) + call.dispatched;
  if (priced.usd !== undefined) cost.usd = (cost.usd ?? 0) + priced.usd;
}

export function addUsage(total: HarnessComparisonUsage, part: HarnessComparisonUsage | undefined): void {
  if (!part) return;
  total.input += part.input;
  total.output += part.output;
  total.cacheRead += part.cacheRead;
  total.cacheWrite += part.cacheWrite;
  total.callsWithoutUsage += part.callsWithoutUsage;
}

export function addCost(total: HarnessComparisonCost, part: HarnessComparisonCost | undefined): void {
  if (!part) return;
  for (const [source, calls] of Object.entries(part.calls) as Array<[HarnessComparisonCostSource, number]>) {
    total.calls[source] = (total.calls[source] ?? 0) + calls;
  }
  if (part.usd !== null) total.usd = (total.usd ?? 0) + part.usd;
}

/** Dollars per passed run, only when every call had a dollar figure: a partial sum would look cheaper than it was. */
export function costPerPassed(cost: HarnessComparisonCost, passed: number): number | null {
  if (passed === 0 || cost.usd === null || cost.calls.unknown || cost.calls.subscription) return null;
  return cost.usd / passed;
}

/**
 * A case stops only when it has gone quiet: no reply, call or tool for three times the
 * longest quiet stretch seen so far in its comparison. The first allowance is the least
 * it waits, so a slow first reply on a local model is not cut short before anything has
 * been measured, and a slow model raises the allowance for every case after it.
 */
export const FIRST_QUIET_ALLOWANCE_MS = 180_000;
export const QUIET_FACTOR = 3;

/** Longest quiet stretch seen in one comparison or test. */
export interface QuietRecord { longestMs: number }
/** Runs something that is not the AI's work, such as a tool; the time it takes is not the AI's silence. */
export type OutsideWork = <T>(work: () => Promise<T>) => Promise<T>;

export function watchQuiet(record: QuietRecord, onQuiet: (allowanceMs: number) => void) {
  let last = Date.now();
  let outside = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const allowance = () => Math.max(FIRST_QUIET_ALLOWANCE_MS, QUIET_FACTOR * record.longestMs);
  const check = () => {
    const quiet = outside ? 0 : Date.now() - last;
    const limit = allowance();
    if (quiet >= limit) onQuiet(limit);
    else timer = setTimeout(check, limit - quiet);
  };
  timer = setTimeout(check, allowance());
  const activity = () => {
    const now = Date.now();
    if (!outside) record.longestMs = Math.max(record.longestMs, now - last);
    last = now;
  };
  const outsideWork: OutsideWork = async work => {
    activity();
    outside++;
    try { return await work(); }
    finally { last = Date.now(); outside--; }
  };
  return {
    activity,
    outsideWork,
    stop: () => clearTimeout(timer),
  };
}

/** Nothing came from an AI for much longer than it usually takes; asking again later may help. */
export class HarnessQuiet extends Error {
  constructor(allowanceMs: number) { super(`Nothing happened for ${Math.round(allowanceMs / 1000)} seconds.`); }
}

/**
 * Runs a task for as long as it shows activity, and stops it when it goes quiet. A silence that was cut counts as
 * seen, so the next try may be quiet for longer and an AI that is only slow gets its answer through.
 */
export async function whileActive<T>(signal: AbortSignal, record: QuietRecord,
  task: (signal: AbortSignal, activity: () => void, outsideWork: OutsideWork) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const cancel = () => controller.abort(signal.reason);
  if (signal.aborted) cancel();
  signal.addEventListener('abort', cancel, { once: true });
  let quiet: HarnessQuiet | undefined;
  const watch = watchQuiet(record, allowanceMs => {
    record.longestMs = Math.max(record.longestMs, allowanceMs);
    quiet = new HarnessQuiet(allowanceMs);
    controller.abort(quiet);
  });
  try { return await task(controller.signal, watch.activity, watch.outsideWork); }
  catch (error) { throw quiet ?? error; }
  finally {
    watch.stop();
    signal.removeEventListener('abort', cancel);
  }
}
