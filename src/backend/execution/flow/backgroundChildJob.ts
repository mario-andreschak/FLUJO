import { createLogger } from '@/utils/logger';
import type { SubflowTaskRecord } from '@/shared/types/subflowTasks';
import { getTask, patchTask } from '@/backend/services/subflowTasks';
import { acquireBackgroundPlace, BackgroundPlaceStopped, type BackgroundPlace } from './backgroundPlaces';
import { startStallWatch } from './stallWatch';
import { combineAbortSignals } from './combineAbortSignals';
import { BACKGROUND_CHILD_STALLED_REASON, isCancelledByAncestry } from './cancellation';
import { getConversationStates } from './conversationStateRegistry';
import { publishSubflowCompletion } from './subflowCommunication';

/**
 * Runs one background child to its end (#1706): `start_subflow_*` children and
 * helpers started from a prompt share it. The child first waits for a free
 * place (it never gets "limit reached"), then runs. A child that shows no
 * progress for the stall time is stopped and continued once; if it stalls again
 * it ends with a message that says so. The place is always given back, and the
 * task record always gets a terminal status, so nothing stays blocked until a
 * restart.
 */

const log = createLogger('backend/execution/flow/backgroundChildJob');

export const WAITING_FOR_A_PLACE = 'waiting for a free place';
const STALLED = BACKGROUND_CHILD_STALLED_REASON;

export type BackgroundAttemptResult =
  | { status: 'completed'; outputText?: string }
  | { status: 'failed'; error: string }
  | { status: 'cancelled' };

export interface BackgroundAttempt {
  /** Aborted when the job is stopped or this attempt stalled. */
  signal: AbortSignal;
  /** Report progress the stall check cannot see in the saved state (a live event); `quietUntil` is the end of an announced wait. */
  touch(quietUntil?: number): void;
  /** True for the attempt that continues a stalled child. */
  restart: boolean;
}

export type BackgroundJobState = 'waiting' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface BackgroundJobSpec {
  task: SubflowTaskRecord;
  /** Fairness group in the waiting line: the chat whose work this is. */
  owner: string;
  /** Provider share in the waiting line. */
  provider?: string;
  /** Stops the whole job (Stop, the parent stopping, task cancel). */
  controller: AbortController;
  stallMs: number;
  /** The chat that shows this child's approval cards. */
  approvalConversationId?: string;
  run(attempt: BackgroundAttempt): Promise<BackgroundAttemptResult>;
  /** Whether a stalled child may be continued; defaults to yes. */
  canRestart?(): Promise<boolean>;
  /** Send the result to the parent conversation like any background child's. */
  deliverToParent: boolean;
  /** Gives a promise while the child may not start (a paused workflow); it settles when to ask again. */
  heldBack?(signal: AbortSignal): Promise<void> | undefined;
  onState?(state: BackgroundJobState, task: SubflowTaskRecord): void;
}

function minutes(ms: number): number {
  return Math.max(1, Math.round(ms / 60_000));
}

export async function runBackgroundChildJob(spec: BackgroundJobSpec): Promise<SubflowTaskRecord> {
  const { task, controller } = spec;
  let current = task;
  const report = (state: BackgroundJobState) => {
    try { spec.onState?.(state, current); } catch (error) { log.warn('A background child progress listener failed', { taskId: task.taskId, error }); }
  };
  const stopped = (): boolean => controller.signal.aborted
    || isCancelledByAncestry(task.originConversationId, getConversationStates());
  const terminal = async (patch: Parameters<typeof patchTask>[1]): Promise<SubflowTaskRecord> => {
    const updated = await patchTask(task.taskId, { ...patch, statusMessage: undefined, waitingSince: undefined }, { ifStatus: 'working' });
    current = updated ?? { ...current, ...patch } as SubflowTaskRecord;
    if (spec.deliverToParent && updated && ['completed', 'failed', 'cancelled'].includes(updated.status)) {
      try { await publishSubflowCompletion(updated); }
      catch (error) { log.warn('Could not notify the parent of a finished background child', { taskId: task.taskId, error }); }
    }
    report(current.status === 'completed' ? 'completed' : current.status === 'cancelled' ? 'cancelled' : 'failed');
    return current;
  };
  const cancelledRecord = () => terminal({ status: 'cancelled', failureReason: 'cancelled', cancelRequestedAt: Date.now() });

  let place: BackgroundPlace | undefined;
  let waitedInLine = false;
  try {
    let held = spec.heldBack?.(controller.signal);
    for (;;) {
      while (held) {
        report('waiting');
        await held;
        if (stopped()) return await cancelledRecord();
        held = spec.heldBack?.(controller.signal);
      }
      try {
        place = await acquireBackgroundPlace({
          owner: spec.owner,
          provider: spec.provider,
          signal: controller.signal,
          onWaiting: () => {
            waitedInLine = true;
            report('waiting');
            void patchTask(task.taskId, { statusMessage: WAITING_FOR_A_PLACE, waitingSince: Date.now() }, { ifStatus: 'working' })
              .then(updated => { if (updated) current = updated; });
          },
        });
      } catch (error) {
        if (error instanceof BackgroundPlaceStopped) return await cancelledRecord();
        throw error;
      }
      if (stopped() || (await getTask(task.taskId))?.status === 'cancelled') return await cancelledRecord();
      held = spec.heldBack?.(controller.signal);
      if (!held) break;
      place.release();
      place = undefined;
    }
    if (waitedInLine) {
      const updated = await patchTask(task.taskId, { statusMessage: undefined, waitingSince: undefined }, { ifStatus: 'working' });
      if (updated) current = updated;
    }
    report('running');

    for (let attempt = 0; ; attempt++) {
      const attemptController = new AbortController();
      let stalled = false;
      const watch = startStallWatch({
        conversationId: task.childConversationId,
        stallMs: spec.stallMs,
        approvalConversationId: spec.approvalConversationId,
        onStall: () => {
          stalled = true;
          log.warn('A background child shows no progress; stopping this attempt', { taskId: task.taskId, attempt });
          attemptController.abort(STALLED);
        },
      });
      let result: BackgroundAttemptResult;
      try {
        result = await spec.run({
          signal: combineAbortSignals(controller.signal, attemptController.signal) ?? attemptController.signal,
          touch: watch.touch,
          restart: attempt > 0,
        });
      } catch (error) {
        result = { status: 'failed', error: error instanceof Error ? error.message : String(error) };
      } finally {
        watch.stop();
      }
      if (stopped() || (await getTask(task.taskId))?.status === 'cancelled') return await cancelledRecord();
      if (stalled) {
        if (attempt === 0 && (await spec.canRestart?.() ?? true)) {
          log.info('Continuing a stalled background child once', { taskId: task.taskId });
          continue;
        }
        return await terminal({
          status: 'failed',
          failureReason: 'stalled',
          error: `The helper showed no progress for ${minutes(spec.stallMs)} minutes${attempt > 0 ? ', was continued once and stalled again' : ''}, so it was stopped. Its conversation keeps what it did so far.`,
        });
      }
      if (result.status === 'completed') return await terminal({ status: 'completed', outputText: result.outputText });
      if (result.status === 'cancelled') return await cancelledRecord();
      return await terminal({ status: 'failed', failureReason: 'child-error', error: result.error });
    }
  } catch (error) {
    log.warn('A background child ended with an unexpected error', { taskId: task.taskId, error });
    if (stopped()) return await cancelledRecord();
    return await terminal({ status: 'failed', failureReason: 'child-error', error: error instanceof Error ? error.message : String(error) });
  } finally {
    place?.release();
  }
}
