import { randomUUID } from 'node:crypto';
import type { SharedState } from '@/backend/execution/flow/types';
import { withWorkspaceRuntimeLock } from '@/backend/services/enduringAgents/runtimeLock';
import { getCurrentWorkspace, runWithWorkspace, workspaceCacheKey } from '@/utils/workspace';
import { deleteCollection, deleteCollectionItem, loadCollectionItem, saveCollectionItem } from '@/utils/storage/backend';
import { createLogger } from '@/utils/logger';
import { isWorkerMode } from '@/backend/services/workspace/workerMode';
import type { HarnessObservation, HarnessProfile } from '@/shared/types/harnessIntegration';
import { harnessSplitAt, normalizeHarnessTask, type HarnessErrorCode, type HarnessRun } from '@/shared/types/harness';
import { isFlowInvocationSource, type FlowInvocationSource } from '@/shared/types/execution/invocation';
import {
  deleteHarnessProfile, getHarnessProfile, harnessProfilesForTarget, listHarnessProfiles, updateHarnessProfile, type HarnessOwner,
} from './profiles';
import { assertHarnessEnabled, HarnessError } from './errors';
import { createHarnessRun, deleteHarnessRunsOfProfile, promoteHarnessRun } from './service';
import { driveHarnessRun } from './driver';
import { loadHarnessRun } from './runStore';
import { findRecordedTurn, isRequest, recordedTurn, turnContext } from './examples';
import { hasSeenHarnessTask } from './history';
import { getHarnessExecution, harnessDigest } from './executionScope';

const log = createLogger('backend/services/harness/worker');

interface Queue { pending: string[]; job?: { id: string; observations: string[] }; nextRunAt?: number; failures?: number; waitingForTarget?: boolean }
/** So many new requests make one round of improvement; half of them are kept back for the check. */
const ROUND = 4;
const queues = 'harness-queues';
const observations = (profileId: string) => `harness-observations/${profileId}`;
const getQueue = (id: string) => loadCollectionItem<Queue>(queues, id, { pending: [] });
const withQueue = <T>(id: string, task: (queue: Queue) => Promise<T>) =>
  withWorkspaceRuntimeLock(harnessDigest({ lock: 'queue', id }), async () => task(await getQueue(id)));
/** Call it under `withQueue`. What was at work when its agent was deleted leaves nothing behind. */
const saveQueue = async (id: string, queue: Queue) => { if (await getHarnessProfile(id)) await saveCollectionItem(queues, id, queue); };

/** Durable admission after an actual conversation turn. Evaluations never enqueue themselves. */
export async function observeHarnessConversation(state: SharedState, admission: { completedBehaviorCall?: boolean; variables?: Record<string, string>; source?: FlowInvocationSource } = {}) {
  if (isWorkerMode() || getHarnessExecution() || (!admission.completedBehaviorCall && (state.ephemeral || (state.runDepth ?? 0) > 0))
    || !['completed', 'error', 'capped'].includes(state.status ?? '')) return;
  // A scheduled conversation may have been resumed interactively. Its saved
  // origin cannot tell us how this turn ran; require the trusted call-site input.
  if (!isFlowInvocationSource(admission.source)) return;
  try { await assertHarnessEnabled(); } catch { return; }
  const messages = state.messages ?? [];
  const userIndex = messages.findLastIndex(isRequest);
  if (userIndex < 0) return;
  const revision = state.personaAttribution?.behaviorRevisionId
    ? await (await import('@/backend/services/enduringAgents/store')).getBehaviorRevision(state.personaAttribution.behaviorRevisionId) : null;
  const owner = state.personaAttribution
    ? revision && { kind: 'persona' as const, personaId: state.personaAttribution.personaId, behaviorId: revision.behaviorId }
    : state.flowId && { kind: 'flow' as const, flowId: state.flowId };
  if (!owner) return;
  const profiles = (await harnessProfilesForTarget(owner)).filter(profile => profile.policy.automatic);
  if (!profiles.length) return;
  const turn = state.ephemeral ? recordedTurn(state, userIndex, admission.variables)
    : { ...turnContext(state, userIndex, admission.variables), from: { conversationId: state.conversationId!, messageId: messages[userIndex].id } };
  if (await hasSeenHarnessTask(turn.input)) return;
  let queuedEvidence = false;
  for (const profile of profiles) {
    const sourceRunId = state.logicalRunId ?? `${state.conversationId}:${messages[userIndex].id}`;
    const id = harnessDigest({ profile: profile.id, task: normalizeHarnessTask(turn.input) });
    const queued = await withQueue(profile.id, async queue => {
      if (await loadCollectionItem(observations(profile.id), id, null) || !await getHarnessProfile(profile.id)) return false;
      const observation: HarnessObservation = { id, profileId: profile.id, sourceRunId, createdAt: Date.now(), ...turn, source: admission.source };
      await saveCollectionItem(observations(profile.id), id, observation);
      queue.pending.push(id);
      delete queue.waitingForTarget;
      // Leave the same post-conversation quiet period for Persona memory maintenance.
      if (queue.pending.length === ROUND && !queue.job) queue.nextRunAt = Math.max(queue.nextRunAt ?? 0, Date.now() + profile.policy.cooldownMinutes * 60000);
      await saveQueue(profile.id, queue);
      return true;
    });
    queuedEvidence ||= queued;
  }
  if (queuedEvidence) startHarnessWorker();
}

async function isTargetReady(profile: HarnessProfile, checkSource = false): Promise<boolean> {
  if (profile.target.kind === 'persona') {
    const persona = await (await import('@/backend/services/enduringAgents/store')).getPersona(profile.target.personaId);
    if (!persona || ['disabled', 'error'].includes(persona.lifecycleState)) return false;
  }
  if (!checkSource) return true;
  const { captureHarnessTarget } = await import('./targets');
  return captureHarnessTarget(profile.target, undefined, 'source').then(() => true, () => false);
}

/**
 * One round for one step: a test with the newest requests, and its better version put to use when it has one.
 * Older requests wait for a round of their own.
 * Returns false when the round is still open and has to be looked at again later.
 */
export async function drainHarnessProfile(profile: HarnessProfile): Promise<boolean> {
  if (!profile.policy.automatic) return true;
  if (profile.target.kind === 'persona' && !(await isTargetReady(profile))) {
    await withQueue(profile.id, async queue => { queue.waitingForTarget = true; await saveQueue(profile.id, queue); });
    return true;
  }
  const job = await withQueue(profile.id, async queue => {
    if ((queue.nextRunAt ?? 0) > Date.now()) return undefined;
    delete queue.waitingForTarget;
    if (!queue.job && queue.pending.length >= ROUND) {
      queue.job = { id: randomUUID(), observations: queue.pending.splice(-ROUND) };
      await saveQueue(profile.id, queue);
    }
    return queue.job;
  });
  if (!job) return true;
  try {
    if (await loadHarnessRun(job.id) || await createRound(profile, job)) {
      await updateHarnessProfile(profile.id, current => { current.runningExperimentId = job.id; current.lastErrorCode = undefined; });
      await driveHarnessRun(job.id);
      const run = await loadHarnessRun(job.id);
      if (run?.status === 'pending') return false;
      if (run) await endRound(profile.id, run);
    }
  } catch (error) {
    if (error instanceof HarnessError && (error.code === 'agent-gone' || error.code === 'step-gone') && !(await loadHarnessRun(job.id))) {
      await withQueue(profile.id, async queue => {
        if (queue.job?.id === job.id) {
          queue.pending.push(...job.observations);
          delete queue.job;
        }
        queue.waitingForTarget = true;
        await saveQueue(profile.id, queue);
      });
      return true;
    }
    await updateHarnessProfile(profile.id, current => { current.lastErrorCode = error instanceof HarnessError ? error.code : undefined; });
    throw error;
  }
  await withQueue(profile.id, async queue => {
    if (queue.job?.id !== job.id) return;
    await saveQueue(profile.id, { pending: queue.pending, nextRunAt: Date.now() + profile.policy.cooldownMinutes * 60000 });
  });
  return true;
}

/** A waiting request with its history, or nothing when the person deleted that chat or message since. */
async function withHistory(item: HarnessObservation | null): Promise<HarnessObservation | null> {
  if (!item?.from) return item;
  const turn = await findRecordedTurn(item.from);
  return turn ? { ...item, input: turn.input, tools: turn.tools, messages: turn.messages } : null;
}

async function createRound(profile: HarnessProfile, job: NonNullable<Queue['job']>): Promise<boolean> {
  const found = (await Promise.all(job.observations.map(async id =>
    withHistory(await loadCollectionItem<HarnessObservation | null>(observations(profile.id), id, null)))))
    .filter((item): item is HarnessObservation => item !== null && isFlowInvocationSource(item.source));
  if (found.length) {
    await createHarnessRun({ id: job.id, input: {
      name: new Date().toISOString().slice(0, 16).replace('T', ' '), target: profile.target, modelId: profile.policy.modelId, basePrompt: '',
      rounds: profile.policy.rounds, rubric: profile.policy.rubric,
      cases: found.map((item, index) => ({ id: item.id, split: harnessSplitAt(index), input: item.input, source: item.source })),
    } }, { profileId: profile.id, turns: Object.fromEntries(found.map(item => [item.id, item])) });
  }
  for (const id of job.observations) await deleteCollectionItem(observations(profile.id), id);
  return found.length > 0;
}

async function endRound(profileId: string, run: HarnessRun) {
  let used = false;
  let errorCode: HarnessErrorCode | undefined = run.errorCode;
  // Nobody looks at it first, so it has to have been better on requests it was not made from.
  if (run.status === 'completed' && run.decision?.eligible && run.decision.checked) {
    try { used = Boolean((await promoteHarnessRun(run.id, true)).activatedVersionId); }
    catch (error) {
      if (!(error instanceof HarnessError) || error.status >= 500) throw error;
      errorCode = error.code;
    }
  }
  await updateHarnessProfile(profileId, current => {
    current.runningExperimentId = undefined;
    current.lastErrorCode = errorCode;
    current.events.push({ at: Date.now(), experimentId: run.id,
      action: used ? 'generation_accepted' : run.status === 'completed' ? 'generation_retained' : 'generation_stopped' });
  });
}

/** Forgets everything about improving an agent that was deleted. */
export async function deleteHarnessOwner(owner: HarnessOwner) {
  for (const { id } of await harnessProfilesForTarget(owner)) {
    await updateHarnessProfile(id, profile => { profile.policy.automatic = false; });
    await deleteHarnessRunsOfProfile(id);
    await withQueue(id, async () => {
      await deleteCollection(observations(id));
      await deleteCollectionItem(queues, id);
      // The profile goes last: when something fails before, deleting the agent again finds it and finishes the job.
      await deleteHarnessProfile(id);
    });
  }
}

const FIRST_RETRY_MS = 60_000;
const LONGEST_RETRY_MS = 60 * 60_000;
const LONGEST_TIMER_MS = 2 ** 31 - 1;
const retryPause = (failures: number) => Math.min(LONGEST_RETRY_MS, FIRST_RETRY_MS * 2 ** (failures - 1));

interface Worker { running: boolean; again: boolean; failures: number; timer?: ReturnType<typeof setTimeout> }
const root = globalThis as typeof globalThis & { __flujoHarnessWorkers?: Map<string, Worker>; __flujoHarnessRounds?: Set<string> };
const workers = root.__flujoHarnessWorkers ??= new Map();
const rounds = root.__flujoHarnessRounds ??= new Set();

/** When this profile has something to do, or undefined while it has to wait for new evidence. */
async function dueAt(profile: HarnessProfile): Promise<number | undefined> {
  const queue = await getQueue(profile.id);
  if (!(queue.job || queue.pending.length >= ROUND)) return undefined;
  if (queue.waitingForTarget && !(await isTargetReady(profile, true))) return undefined;
  return queue.nextRunAt ?? 0;
}

/** Every step works for itself, so one that waits for its AI holds up none of the others. */
function startRound(profile: HarnessProfile) {
  const key = workspaceCacheKey(profile.id);
  rounds.add(key);
  // Only this step is held, so that no other FLUJO on the same data works on the same round.
  void withWorkspaceRuntimeLock(harnessDigest({ lock: 'drain', id: profile.id }), () => drainHarnessProfile(profile)).catch(error => {
    log.warn('Automatic improvement could not work on a step; it is tried again', { profileId: profile.id, error });
    return false;
  }).then(async settled => {
    if (settled) return;
    await withQueue(profile.id, async queue => {
      queue.failures = (queue.failures ?? 0) + 1;
      queue.nextRunAt = Date.now() + retryPause(queue.failures);
      await saveQueue(profile.id, queue);
    });
  }).catch(error => log.warn('Automatic improvement could not note when to try again', { profileId: profile.id, error })).finally(() => {
    rounds.delete(key);
    startHarnessWorker();
  });
}

/** Starts what is due. Returns when the next round is due. */
async function startDueRounds(): Promise<number | undefined> {
  await assertHarnessEnabled();
  let next: number | undefined;
  for (const profile of (await listHarnessProfiles()).filter(item => item.policy.automatic)) {
    if (rounds.has(workspaceCacheKey(profile.id))) continue;
    const due = await dueAt(profile);
    if (due === undefined) continue;
    if (due <= Date.now()) startRound(profile);
    else next = Math.min(next ?? Infinity, due);
  }
  return next;
}

/** Works on what is due now and sleeps until the next round is due; without evidence it waits for the next call. */
export function startHarnessWorker() {
  if (isWorkerMode()) return;
  const workspace = getCurrentWorkspace();
  const worker = workers.get(workspace) ?? { running: false, again: false, failures: 0 };
  workers.set(workspace, worker);
  worker.again = true;
  if (worker.running) return;
  worker.running = true;
  clearTimeout(worker.timer);
  void runWithWorkspace(workspace, async () => {
    let next: number | undefined;
    try {
      while (worker.again) {
        worker.again = false;
        next = await startDueRounds();
      }
      worker.failures = 0;
    } catch (error) {
      log.info('Automatic improvement cannot work right now; it is tried again', error);
      next = Date.now() + retryPause(++worker.failures);
    }
    worker.running = false;
    if (next === undefined) return;
    worker.timer = setTimeout(() => runWithWorkspace(workspace, startHarnessWorker), Math.min(LONGEST_TIMER_MS, next - Date.now()));
    worker.timer.unref?.();
  });
}
export async function harnessQueueSummary(profileId: string) {
  const queue = await getQueue(profileId);
  return { pendingTasks: queue.pending.length, experimentId: queue.job?.id, nextRunAt: queue.nextRunAt };
}
