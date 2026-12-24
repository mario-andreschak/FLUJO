import { createLogger } from '@/utils/logger';
import type { SubflowTaskRecord } from '@/shared/types/subflowTasks';
import { getTask, patchTask } from '@/backend/services/subflowTasks';
import { acquireBackgroundPlace, BackgroundPlaceStopped, type BackgroundPlace } from './backgroundPlaces';
import { startStallWatch } from './stallWatch';
import { combineAbortSignals } from './combineAbortSignals';
import { BACKGROUND_CHILD_STALLED_REASON, isCancelledByAncestry } from './cancellation';
import { getConversationStates } from './conversationStateRegistry';
import { publishSubflowCompletion } from './subflowCommunication';
import { waitForRetryWindow } from './retryAfter';

/**
 * Runs one background child to its end (#1706): `start_subflow_*` children and
 * helpers started from a prompt share it. The child first waits for a free
 * place (it never gets "limit reached"), then runs. A child that shows no
 * progress is continued after growing pauses. Work ends only when it finishes,
 * the person stops it, or the same tool call returns the same result again.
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
  onState?(state: BackgroundJobState, task: SubflowTaskRecord): void;
}

type ToolCycle = { signature: string; messageCount: number };

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>)
    .filter(([key]) => key !== 'id' && key !== 'timestamp' && key !== 'tool_call_id')
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, child]) => [key, stableValue(child)]));
}

function toolCycle(conversationId: string): ToolCycle | undefined {
  const messages = getConversationStates().get(conversationId)?.messages ?? [];
  let assistantIndex = messages.length - 1;
  while (assistantIndex >= 0 && messages[assistantIndex].role !== 'assistant') assistantIndex -= 1;
  if (assistantIndex < 0) return undefined;
  const assistant = messages[assistantIndex];
  if (!assistant.tool_calls?.length) return undefined;
  const results = messages.slice(assistantIndex + 1).filter(message => message.role === 'tool');
  if (results.length === 0) return undefined;
  const calls = assistant.tool_calls.map(call => ({ type: call.type, function: stableValue(call.function) }));
  const output = results.map(result => stableValue({ content: result.content }));
  return { signature: JSON.stringify({ calls, output }), messageCount: messages.length };
}

function continuationPauseMs(stallMs: number, attempt: number): number {
  return Math.min(stallMs, Math.max(250, Math.min(1_000, stallMs / 4)) * 2 ** attempt);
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
  try {
    try {
      place = await acquireBackgroundPlace({
        owner: spec.owner,
        provider: spec.provider,
        signal: controller.signal,
        onWaiting: () => {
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
    if (place.waitedMs > 0) {
      const updated = await patchTask(task.taskId, { statusMessage: undefined, waitingSince: undefined }, { ifStatus: 'working' });
      if (updated) current = updated;
    }
    report('running');

    let previousCycle: ToolCycle | undefined;
    for (let attempt = 0; ; attempt++) {
      const attemptController = new AbortController();
      let stalled = false;
      const watch = startStallWatch({
        conversationId: task.childConversationId,
        stallMs: spec.stallMs,
        approvalConversationId: spec.approvalConversationId,
        onStall: () => {
          void Promise.resolve(spec.canRestart?.() ?? true).then((canRestart) => {
            if (!canRestart || stopped()) return;
            stalled = true;
            log.warn('A background child shows no progress; continuing it after a pause', { taskId: task.taskId, attempt });
            attemptController.abort(STALLED);
          }).catch(error => log.warn('Could not check whether a background child can continue', { taskId: task.taskId, error }));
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
        const currentCycle = toolCycle(task.childConversationId);
        if (currentCycle && previousCycle
          && currentCycle.signature === previousCycle.signature
          && currentCycle.messageCount > previousCycle.messageCount) {
          return await terminal({
            status: 'failed',
            failureReason: 'stalled',
            error: 'The same tool call returned the same result again without moving forward, so FLUJO stopped the circle. The helper conversation keeps its work.',
          });
        }
        previousCycle = currentCycle;
        const wait = await waitForRetryWindow(continuationPauseMs(spec.stallMs, attempt), { signal: controller.signal });
        if (wait === 'aborted' || stopped()) return await cancelledRecord();
        continue;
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
