import { withWorkspaceRuntimeLock } from '@/backend/services/enduringAgents/runtimeLock';
import { acquireBackgroundPlace, providerPlaceKey } from '@/backend/execution/flow/backgroundPlaces';
import {
  busyRetryDelayMs, extractRetryErrorFacts, isProviderBusyFailure, looksLikeUsageLimit, planAutomaticRetry, usageLimitResetAt, waitForRetryWindow,
} from '@/backend/execution/flow/retryAfter';
import { isWorkerMode } from '@/backend/services/workspace/workerMode';
import { isContextOverflowText } from '@/backend/services/model/adapters/contextOverflow';
import { workspaceCacheKey } from '@/utils/workspace';
import { createLogger } from '@/utils/logger';
import type { HarnessProbe, HarnessRun } from '@/shared/types/harness';
import { acceptHarnessLesson, acceptHarnessProposal, nextHarnessOperation, type HarnessOperation } from './engine';
import { scoreHarnessOutput } from './evaluation';
import { harnessAssessmentOperation, parseHarnessAssessment } from './assessment';
import type { HarnessAsked, HarnessEarlierAnswers } from './executionScope';
import { askHarnessModel, getHarnessModel } from './model';
import { HarnessAgentStopped, HarnessRealToolRan, HarnessUntestable, probeHarnessRuntime } from './runtimeProbe';
import { assertHarnessEnabled, HarnessError } from './errors';
import { keepHarnessLesson } from './history';
import { getHarnessProfile } from './profiles';
import { harnessRunChangedAt, loadHarnessRun, openHarnessRunIds, saveHarnessRun } from './runStore';

const log = createLogger('backend/services/harness/driver');

interface Driver { controller: AbortController; done: Promise<void>; run?: HarnessRun; earlier: { of?: string; begunAt: Date; answers: HarnessEarlierAnswers } }
const root = globalThis as typeof globalThis & { __flujoHarnessDrivers?: Map<string, Driver> };
const drivers = root.__flujoHarnessDrivers ??= new Map();
type Lock = Parameters<Parameters<typeof withWorkspaceRuntimeLock>[1]>[0];

export const harnessRunLock = <T>(id: string, task: (lock: Lock) => Promise<T>) => withWorkspaceRuntimeLock(`harness-${id}`, task);

/** The test as this process has it at work, without reading its files. */
export const drivenHarnessRun = (id: string) => drivers.get(workspaceCacheKey(id))?.run;

export async function stopHarnessDriver(id: string) {
  const driver = drivers.get(workspaceCacheKey(id));
  driver?.controller.abort();
  await driver?.done;
}

/** Works on a test until it is finished, paused or stopped. A second call joins the first. */
export function driveHarnessRun(id: string): Promise<void> {
  const key = workspaceCacheKey(id);
  const running = drivers.get(key);
  if (running && !running.controller.signal.aborted) return running.done;
  const driver: Driver = { controller: new AbortController(), done: Promise.resolve(), earlier: { begunAt: new Date(), answers: new Map() } };
  driver.done = (async () => {
    await running?.done;
    await drive(id, driver);
  })().finally(() => { if (drivers.get(key) === driver) drivers.delete(key); });
  drivers.set(key, driver);
  return driver.done;
}

/** Tests that were at work when FLUJO ended go on where they were. */
export async function resumeHarnessRuns() {
  if (isWorkerMode()) return;
  for (const id of await openHarnessRunIds()) void driveHarnessRun(id);
}

async function drive(id: string, driver: Driver) {
  const { signal } = driver.controller;
  let troubles = 0;
  while (!signal.aborted) {
    let wait = 0;
    try {
      const { provider, adapter, baseUrl } = driver.run ? await getHarnessModel(driver.run.input.modelId).catch(() => ({} as Record<string, undefined>)) : {};
      const place = await acquireBackgroundPlace({ owner: `improve:${driver.run?.profileId ?? id}`, signal,
        provider: providerPlaceKey({ provider, adapter, baseUrl }) });
      try { driver.run = await harnessRunLock(id, lock => step(id, driver, lock)); }
      finally { place.release(); }
      troubles = 0;
      if (!driver.run || driver.run.status !== 'pending' || driver.run.paused) return;
      wait = (driver.run.waiting?.until ?? 0) - Date.now();
    } catch (error) {
      if (signal.aborted) return;
      log.warn('A test of an agent cannot go on right now; it is tried again', { id, error });
      wait = busyRetryDelayMs(troubles++);
    }
    await waitForRetryWindow(wait, { signal });
  }
}

/** One question to an AI, or one try of the agent, with its answer saved. */
async function step(id: string, { run: known, controller: { signal }, earlier }: Driver, lock: Lock): Promise<HarnessRun | undefined> {
  const current = known && await harnessRunChangedAt(id) === known.updatedAt;
  const run = current ? known : await loadHarnessRun(id) ?? undefined;
  if (!run) return undefined;
  const save = async () => { await lock.assertOwned(); await saveHarnessRun(run); };
  if (run.status !== 'pending' || run.paused || (run.waiting?.until ?? 0) > Date.now()) {
    // FLUJO may have ended when the test was saved and its row in the list was not.
    if (!known) await save();
    return run;
  }
  await assertHarnessEnabled();
  if (run.origin === 'automatic' && !(await getHarnessProfile(run.profileId!))?.policy.automatic) {
    run.status = 'cancelled';
    run.pendingOperation = undefined;
    await save();
    return run;
  }
  // Only a FLUJO that ended leaves this behind. Asking an AI again does no harm; a tool that really ran could.
  if (run.pendingOperation?.startsWith('probe:') && run.input.realTools.length) {
    run.paused = 'real-tools';
    run.pendingOperation = undefined;
    await save();
    return run;
  }
  const operation = run.unjudged ? judgement(run) : nextHarnessOperation(run);
  if (!operation) { await save(); return run; }
  if (earlier.of !== operation.key) {
    earlier.of = operation.key;
    earlier.begunAt = new Date();
    earlier.answers.clear();
  }
  const asked: HarnessAsked = {};
  run.pendingOperation = operation.key;
  run.callsStarted++;
  await save();
  try {
    await perform(run, operation, { signal, asked, earlier }, save);
    run.standIn = asked.standIn;
    run.callsCompleted++;
    run.waiting = undefined;
    run.unusableAnswers = undefined;
    // What is chosen is fixed before anyone sees how it does on the examples kept back.
    if (!run.unjudged) nextHarnessOperation(run);
  } catch (error) {
    if (!signal.aborted) settleFailure(run, operation, error, asked);
  }
  run.pendingOperation = undefined;
  await save();
  if (operation.key === 'reflect') await keepHarnessLesson(run);
  return run;
}

function judgement(run: HarnessRun): HarnessOperation {
  const { candidateId, probe } = run.unjudged!;
  const example = run.input.cases.find(item => item.id === probe.caseId)!;
  return harnessAssessmentOperation(run, example, probe.output, { toolTrace: probe.toolTrace,
    originalSystemPrompts: candidateId === 'baseline' ? probe.systemPrompts
      : run.candidates[0].probes.find(item => item.caseId === probe.caseId)?.systemPrompts });
}

/** The AI answered, but not in the form it was asked for. */
class UnusableAnswer extends Error {}
function understood<T>(read: () => T): T {
  try { return read(); }
  catch (error) { throw new UnusableAnswer(error instanceof Error ? error.message : String(error)); }
}

async function perform(run: HarnessRun, operation: HarnessOperation, { signal, asked, earlier }: { signal: AbortSignal; asked: HarnessAsked; earlier: Driver['earlier'] }, save: () => Promise<void>) {
  const beforeCall = async () => {
    signal.throwIfAborted();
    run.modelCallsStarted = (run.modelCallsStarted ?? 0) + 1;
    await save();
  };
  const afterCall = async (tokens: number | null, completedCalls = 1) => {
    run.modelCallsCompleted = (run.modelCallsCompleted ?? 0) + completedCalls;
    if (tokens === null) run.unknownUsageCalls += completedCalls; else run.totalTokens += tokens;
  };
  const result: Pick<HarnessProbe, 'output' | 'durationMs' | 'tokens'> & Partial<HarnessProbe> = operation.kind === 'probe' && run.runtime
    ? await probeHarnessRuntime(run, operation, { signal, asked, earlier: earlier.answers, begunAt: earlier.begunAt, beforeCall, afterCall })
    : await askHarnessModel(run.input.modelId, operation, { signal, asked, beforeCall, afterCall });
  run.modelTimeMs += result.durationMs;
  if (operation.kind === 'probe') {
    const candidate = run.candidates.find(item => item.id === operation.candidateId)!;
    const probe: HarnessProbe = { ...result, caseId: operation.example.id, split: operation.example.split,
      promptHash: candidate.promptHash, ...scoreHarnessOutput(operation.example, result.output) };
    const failure = result.evaluationFailure ?? (result.output.trim() ? undefined : 'The answer was empty.');
    if (failure) candidate.probes.push({ ...probe, quality: 0, compliance: 0, evaluatorReason: failure });
    else if (run.input.rubric) run.unjudged = { candidateId: candidate.id, probe };
    else candidate.probes.push(probe);
  } else if (operation.kind === 'propose') {
    understood(() => acceptHarnessProposal(run, operation, result.output));
  } else if (run.unjudged) {
    const { candidateId, probe } = run.unjudged;
    const judged = understood(() => parseHarnessAssessment(result.output));
    run.candidates.find(item => item.id === candidateId)!.probes.push({ ...probe, evaluatorReason: judged.evaluatorReason,
      quality: Math.min(probe.quality, judged.quality), compliance: Math.min(probe.compliance, judged.compliance) });
    run.unjudged = undefined;
  } else {
    run.lesson = understood(() => acceptHarnessLesson(result.output));
  }
}

/** After this many answers in a row that cannot be used, the same question will not help. The person can still go on. */
const UNUSABLE_ANSWERS = 3;

/** Asking the same again brings the same: the request itself is refused, or the agent ends with an error on it. */
const failsForGood = (error: unknown, { status, message }: ReturnType<typeof extractRetryErrorFacts>) =>
  error instanceof HarnessAgentStopped || [400, 413, 422].includes(status ?? 0) || isContextOverflowText(message);

function settleFailure(run: HarnessRun, operation: HarnessOperation, thrown: unknown, { notAnswering }: HarnessAsked) {
  const realToolRan = thrown instanceof HarnessRealToolRan;
  const error = realToolRan ? thrown.cause : thrown;
  if (error instanceof HarnessUntestable) {
    run.untestable = { ...run.untestable, [(operation as Extract<HarnessOperation, { kind: 'probe' }>).example.id]: error.missing };
    return;
  }
  if (error instanceof UnusableAnswer) {
    run.unusableAnswers = (run.unusableAnswers ?? 0) + 1;
    if (run.unusableAnswers < UNUSABLE_ANSWERS) return;
    // A lesson is only a hint for later tests; the result of this one is complete without it.
    if (operation.key === 'reflect') { run.lesson = ''; return; }
    fail(run, 'answers-unusable', error);
    return;
  }
  const tries = run.waiting?.tries ?? 0;
  const facts = extractRetryErrorFacts(error);
  const retry = planAutomaticRetry(error, { retriesUsed: tries });
  const usedUp = looksLikeUsageLimit(facts) && !isProviderBusyFailure(error);
  if (retry || usedUp) {
    if (realToolRan) { run.paused = 'real-tools'; return; }
    run.waiting = { reason: usedUp ? 'plan' : 'busy', tries: tries + 1,
      ...(notAnswering ? { ai: notAnswering.displayName || notAnswering.name } : {}),
      until: retry?.retryAt ?? usageLimitResetAt(facts.message) ?? Date.now() + busyRetryDelayMs(tries) };
    return;
  }
  if (operation.kind === 'probe' && failsForGood(error, facts)) {
    const { example, candidateId } = operation;
    if (candidateId === 'baseline') run.stoppedOn = { ...run.stoppedOn, [example.id]: facts.message };
    else {
      const candidate = run.candidates.find(item => item.id === candidateId)!;
      candidate.probes.push({ caseId: example.id, split: example.split, promptHash: candidate.promptHash, output: facts.message,
        evaluationFailure: facts.message, evaluatorReason: facts.message, quality: 0, compliance: 0, missing: [], violations: [],
        durationMs: 0, tokens: null });
    }
    return;
  }
  fail(run, facts.status === 401 || facts.status === 403 ? 'ai-sign-in'
    : error instanceof HarnessError && error.code ? error.code : 'ai-refused', error);
}

function fail(run: HarnessRun, code: NonNullable<HarnessRun['errorCode']>, error: unknown) {
  run.status = 'failed';
  run.waiting = undefined;
  run.errorCode = code;
  run.error = error instanceof Error ? error.message : String(error);
}
