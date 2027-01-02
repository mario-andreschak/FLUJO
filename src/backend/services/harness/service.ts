import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { withWorkspaceRuntimeLock } from '@/backend/services/enduringAgents/runtimeLock';
import { flowService } from '@/backend/services/flow';
import { resolveCompletionAdapterRoute } from '@/backend/services/model/adapters/completionRoute';
import { moveToTrash } from '@/backend/services/trash';
import { deleteCollectionItem } from '@/utils/storage/backend';
import {
  HarnessInputSchema, normalizeHarnessTask, type HarnessExampleEvidence, type HarnessProbe, type HarnessRun, type HarnessRunView,
} from '@/shared/types/harness';
import { DEFAULT_HARNESS_RUBRIC } from '@/shared/types/harnessIntegration';
import type { Flow } from '@/shared/types/flow';
import type { TrashEntry } from '@/shared/types/trash';
import { promptHash, testableHarnessCases } from './engine';
import { harnessMetrics } from './evaluation';
import { getHarnessModel, modelFingerprint } from './model';
import { captureHarnessTarget, harnessTargetId, harnessTargetPrompt } from './targets';
import { configureHarnessProfile, publishHarnessVersion, syncHarnessProfile } from './profiles';
import { findRecordedTurn, type RecordedTurn } from './examples';
import { harnessDigest } from './executionScope';
import { assertHarnessEnabled, HarnessError } from './errors';
import { deleteHarnessRunFiles, findHarnessRunRow, listHarnessRunRows, loadHarnessRun, saveHarnessRun } from './runStore';
import { harnessLessons, hasSeenHarnessTask, initializeHarnessHistory, keepHarnessLesson, LESSONS, lessonId, reserveHarnessTasks } from './history';
import { drivenHarnessRun, driveHarnessRun, harnessRunLock, stopHarnessDriver } from './driver';

export async function getHarnessRun(id: string): Promise<HarnessRun> {
  const run = drivenHarnessRun(id) ?? await loadHarnessRun(z.uuid().parse(id));
  if (!run) throw new HarnessError('This test is no longer there.', 404, 'test-gone');
  return run;
}

export async function listHarnessRuns(options?: Parameters<typeof listHarnessRunRows>[0]) {
  await withWorkspaceRuntimeLock('harness-create', initializeHarnessHistory);
  return listHarnessRunRows(options);
}

/** `turns` are the recorded requests behind the examples, by example. Without them an example is only its text. */
export async function createHarnessRun(raw: unknown, automatic?: { profileId: string; turns: Record<string, Partial<RecordedTurn>> }) {
  await assertHarnessEnabled();
  const parsed = z.object({ id: z.uuid(), input: HarnessInputSchema }).strict().safeParse(raw);
  if (!parsed.success) throw new HarnessError(parsed.error.issues.map(issue => issue.message).join(' '));
  const { id, input } = parsed.data;
  // Tests are created one after the other, so that two of them never both take an example for new.
  return withWorkspaceRuntimeLock('harness-create', async lock => {
    const existing = await loadHarnessRun(id);
    if (existing) return existing;
    await initializeHarnessHistory();
    const model = await getHarnessModel(input.modelId);
    const turns = automatic?.turns ?? await recordedTurns(input.cases);
    const profileId = input.target ? harnessTargetId(input.target) : undefined;
    const profile = input.target ? await syncHarnessProfile(profileId!)
      ?? await configureHarnessProfile(input.target, { modelId: input.modelId }) : undefined;
    if (automatic && !profile?.policy.automatic) throw new HarnessError('Automatic improvement was switched off.', 409, 'stopped');
    const runtime = input.target ? await captureHarnessTarget(input.target, profile?.policy.maxModelCallsPerProbe) : undefined;
    const invocations = runtime && runtime.invocation !== 'flow'
      ? Object.fromEntries(Object.entries(turns).map(([key, turn]) => [key, turn.invocation ?? runtime.invocation])) : undefined;
    const runtimeVariants: HarnessRun['runtimeVariants'] = {};
    for (const invocation of new Set(Object.values(invocations ?? {}))) {
      if (invocation === 'flow' || invocation === runtime!.invocation) continue;
      runtimeVariants[invocation] = await captureHarnessTarget(input.target!, profile?.policy.maxModelCallsPerProbe, 'evaluation', invocation);
    }
    if (runtime) input.basePrompt = harnessTargetPrompt(runtime.flow, runtime.target.nodeId);
    input.domain ||= input.name;
    if (input.cases.some(item => !item.required.length && !item.forbidden.length)) input.rubric ??= DEFAULT_HARNESS_RUBRIC;
    const seen = await Promise.all(input.cases.map(async item => item.split === 'holdout' && await hasSeenHarnessTask(item.input) ? [item.id] : []));
    const lessonScope = harnessDigest({ target: runtime?.target, domain: runtime ? undefined : normalizeHarnessTask(input.domain),
      model: modelFingerprint(model), models: runtime?.modelFingerprints, rubric: input.rubric });
    const byExample = <T>(pick: (turn: Partial<RecordedTurn>) => T | undefined) => Object.fromEntries(
      Object.entries(turns).flatMap(([key, turn]) => { const value = pick(turn); return value === undefined ? [] : [[key, value]]; })) as Record<string, T>;
    const run: HarnessRun = {
      schemaVersion: 1, id, createdAt: Date.now(), updatedAt: 0, status: 'pending', input,
      model: { id: model.id, name: model.name, adapter: resolveCompletionAdapterRoute(model), contextWindow: model.contextWindow },
      modelFingerprint: modelFingerprint(model), lessonScope, lessons: input.reuseLessons ? await harnessLessons(lessonScope) : [],
      frontierIds: [], callsStarted: 0, callsCompleted: 0,
      runtime, runtimeVariants, caseInvocations: invocations, casePersonaToolPolicies: byExample(turn => turn.personaToolPolicy),
      profileId, origin: automatic ? 'automatic' : 'manual', seenBefore: seen.flat(),
      caseMessages: byExample(turn => turn.messages), caseInputs: byExample(turn => turn.executionInputs),
      toolReplays: Object.fromEntries(input.cases.map(item => [item.id, [...item.tools ?? [], ...turns[item.id]?.tools ?? []]])),
      modelCallsStarted: 0, modelCallsCompleted: 0,
      totalTokens: 0, unknownUsageCalls: 0, modelTimeMs: 0,
      candidates: [{ id: 'baseline', round: 0, scope: 'baseline', prompt: input.basePrompt,
        promptHash: promptHash(input.basePrompt), rationale: '', probes: [] }],
    };
    await lock.assertOwned();
    await reserveHarnessTasks(run);
    await saveHarnessRun(run);
    return run;
  });
}

/** An example whose chat was deleted since is asked as the text it shows. */
async function recordedTurns(cases: HarnessRun['input']['cases']) {
  const found = await Promise.all(cases.map(async item => [item.id, item.from && await findRecordedTurn(item.from)] as const));
  return Object.fromEntries(found.flatMap(([key, turn]) => turn ? [[key, turn] as const] : []));
}

/** Creates a test and starts it. It goes on by itself, also when nobody looks and after a restart. */
export async function startHarnessRun(raw: unknown) {
  const run = await createHarnessRun(raw);
  void driveHarnessRun(run.id);
  return run;
}

/** Stops what the test does now, lets `change` have it and goes on if the test is still open. */
async function changeHarnessRun(id: string, change: (run: HarnessRun) => void | Promise<void>) {
  await stopHarnessDriver(id);
  const run = await harnessRunLock(id, async lock => {
    const current = await getHarnessRun(id);
    await change(current);
    await lock.assertOwned();
    await saveHarnessRun(current);
    return current;
  });
  if (run.status === 'pending' && !run.paused) void driveHarnessRun(id);
  return run;
}

export const pauseHarnessRun = (id: string) => changeHarnessRun(id, run => {
  // An automatic one stops with the switch of its agent.
  if (run.status === 'pending' && run.origin !== 'automatic') run.paused = 'person';
});

/** Goes on after a pause, a failure or a stop with everything that is already there, and ends a wait early. */
export const continueHarnessRun = (id: string) => changeHarnessRun(id, async run => {
  if (run.status === 'completed') return;
  await assertHarnessEnabled();
  Object.assign(run, { status: 'pending', paused: undefined, waiting: undefined, unusableAnswers: undefined,
    pendingOperation: undefined, error: undefined, errorCode: undefined });
});

export const cancelHarnessRun = (id: string) => changeHarnessRun(id, run => {
  if (run.status === 'pending') Object.assign(run, { status: 'cancelled', paused: undefined, waiting: undefined, pendingOperation: undefined });
});

/** Deletes a test by its place in the list, also when its files are damaged or already gone. */
export async function deleteHarnessRun(id: string) {
  await stopHarnessDriver(id);
  await harnessRunLock(id, async () => {
    const row = await findHarnessRunRow(id);
    if (row?.lessonScope) await deleteCollectionItem(`${LESSONS}/${row.lessonScope}`, lessonId(row));
    await deleteHarnessRunFiles(id, row ?? undefined);
  });
}

/** What a person deletes can be brought back. Only a test that cannot be read any more goes for good. */
export async function putHarnessRunInTrash(id: string): Promise<TrashEntry | undefined> {
  await stopHarnessDriver(id);
  const run = await loadHarnessRun(id).catch(() => undefined);
  if (!run) {
    await deleteHarnessRun(id);
    return undefined;
  }
  return moveToTrash({ kind: 'harness-run', itemId: id, label: run.input.name, ownerId: run.profileId, payload: run }, async (entry) => {
    await deleteHarnessRun(id);
    return entry;
  });
}

/** A test that was at work goes on. */
export async function restoreHarnessRun(run: HarnessRun): Promise<void> {
  await harnessRunLock(run.id, async () => {
    await saveHarnessRun(run);
    await keepHarnessLesson(run);
  });
  if (run.status === 'pending' && !run.paused) void driveHarnessRun(run.id);
}

/** Everything kept about tests of one step, when its agent is deleted. */
export async function deleteHarnessRunsOfProfile(profileId: string) {
  for (;;) {
    const { runs } = await listHarnessRuns({ profileId });
    if (!runs.length) return;
    for (const run of runs) await deleteHarnessRun(run.id);
  }
}

/** Uses the better instructions: in the agent they were made for, or as a new agent when there was none. */
export async function promoteHarnessRun(id: string, automatic = false) {
  await assertHarnessEnabled();
  const found = await getHarnessRun(id);
  if (!found.decision?.eligible || !found.selectedId) throw new HarnessError('This test found no better version.', 409, 'no-better-version');
  // Only the lesson for later tests can still be missing. It may take minutes, so nobody waits for it: it is written afterwards.
  await stopHarnessDriver(id);
  try {
    return await harnessRunLock(id, async lock => {
      const run = await getHarnessRun(id);
      if (run.promotedPromptHash) return run;
      const selected = run.candidates.find(candidate => candidate.id === run.selectedId)!;
      if (run.runtime) {
        const profile = await publishHarnessVersion(run, automatic);
        run.activatedVersionId = profile.versions.find(version => version.experimentId === run.id)!.id;
      } else {
        // The id is kept first, so that a second click after a lost answer does not make a second agent.
        if (!run.promotedFlowId) { run.promotedFlowId = randomUUID(); await saveHarnessRun(run); }
        if (!await flowService.readFlowExecutionSnapshot(run.promotedFlowId)) {
          const saved = await flowService.saveFlow(agentWith(run, run.promotedFlowId, selected.prompt));
          if (!saved.success) throw new HarnessError('The agent could not be saved. Try it again.', 500, 'not-saved');
        }
      }
      run.promotedPromptHash = selected.promptHash;
      await lock.assertOwned();
      await saveHarnessRun(run);
      await keepHarnessLesson(run);
      return run;
    });
  } finally {
    if (found.status === 'pending' && !found.paused) void driveHarnessRun(id);
  }
}

const agentWith = (run: HarnessRun, id: string, prompt: string): Flow => ({
  id, name: run.input.name,
  nodes: [
    { id: 'start', type: 'start', position: { x: 200, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
    { id: 'agent', type: 'process', position: { x: 200, y: 160 }, data: { label: run.input.name, type: 'process', properties: {
      boundModel: run.input.modelId, promptTemplate: prompt, excludeModelPrompt: true, excludeStartNodePrompt: true, excludeSystemPrompt: true,
    } } },
    { id: 'finish', type: 'finish', position: { x: 200, y: 320 }, data: { label: 'Finish', type: 'finish', properties: {} } },
  ],
  edges: [{ id: 'start-agent', source: 'start', target: 'agent' }, { id: 'agent-finish', source: 'agent', target: 'finish' }],
});

const mark = (probe: HarnessProbe | undefined) => probe && Math.min(probe.quality, probe.compliance);

export function harnessRunView(run: HarnessRun): HarnessRunView {
  const { input } = run, baseline = run.candidates[0];
  const selected = run.candidates.find(candidate => candidate.id === run.selectedId);
  const testable = testableHarnessCases(run);
  return {
    id: run.id, createdAt: run.createdAt, updatedAt: run.updatedAt, status: run.status, paused: run.paused, waiting: run.waiting, standIn: run.standIn,
    errorCode: run.errorCode, error: run.error, model: run.model, profileId: run.profileId, origin: run.origin, selectedId: run.selectedId,
    decision: run.decision, lesson: run.lesson, untestable: run.untestable, stoppedOn: run.stoppedOn, seenBefore: run.seenBefore, promotedFlowId: run.promotedFlowId,
    activatedVersionId: run.activatedVersionId, totalTokens: run.totalTokens, modelCallsStarted: run.modelCallsStarted, modelTimeMs: run.modelTimeMs,
    used: Boolean(run.promotedPromptHash),
    input: { name: input.name, target: input.target, rounds: input.rounds, rubric: input.rubric, basePrompt: input.basePrompt,
      realTools: input.realTools, realReads: input.realReads },
    candidates: run.candidates.map(({ id, round, scope, prompt, rationale, probes, ...candidate }) => {
      const { quality, compliance } = harnessMetrics({ id, round, scope, prompt, rationale, probes, ...candidate }, 'train');
      return { id, round, scope, prompt, rationale, quality, compliance, tried: probes.length };
    }),
    examples: input.cases.map(item => {
      const of = (candidate: typeof baseline | undefined) => mark(candidate?.probes.find(probe => probe.caseId === item.id));
      return { id: item.id, split: testable.find(({ id }) => id === item.id)?.split ?? item.split, input: item.input, before: of(baseline), after: selected === baseline ? undefined : of(selected) };
    }),
  };
}

export function harnessExampleEvidence(run: HarnessRun, exampleId: string): HarnessExampleEvidence {
  const example = run.input.cases.find(item => item.id === exampleId);
  if (!example) throw new HarnessError('This example is no longer there.', 404, 'test-gone');
  return { case: example, probes: run.candidates.flatMap(candidate => candidate.probes
    .filter(probe => probe.caseId === exampleId).map(probe => ({ ...probe, candidateId: candidate.id }))) };
}

