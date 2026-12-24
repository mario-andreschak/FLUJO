// How the recovery record of a run changes with what the run does. The run itself and the log of a run
// that was cut off go through the same steps, so both end at the same record.
import type { ExecutionEvent, RecoveryCheckpointRef, RecoveryRecord, RecoveryToolEffect } from '@/shared/types/execution/events';
import type { SharedState } from './types';

/** The calls that began and of which nobody has written down yet how they ended. */
function startedTools(before: RecoveryToolEffect[] = [], { phase, tools = [], createdAt }: RecoveryCheckpointRef): RecoveryToolEffect[] | undefined {
  if (phase === 'node:before') return undefined;
  const named = new Set(tools.map(({ toolCallId }) => toolCallId));
  const others = before.filter(({ toolCallId }) => !named.has(toolCallId));
  if (phase === 'tool:after') return others;
  if (phase !== 'tool:before') return before;
  return [...others, ...tools.filter(({ idempotent }) => !idempotent).map((tool) => ({ startedAt: createdAt, ...tool }))];
}

export function withCheckpoint(recovery: RecoveryRecord, checkpoint: RecoveryCheckpointRef): RecoveryRecord {
  return {
    ...recovery,
    currentCheckpoint: checkpoint,
    ...(checkpoint.safe ? { lastSafeCheckpoint: checkpoint } : {}),
    startedTools: startedTools(recovery.startedTools, checkpoint),
    updatedAt: checkpoint.createdAt,
  };
}

/** Brings the record of a loaded chat, and the step it stands at, up to what its log says after the last save. */
export function foldRecoveryEvent(state: SharedState, event: ExecutionEvent): void {
  const { recovery } = state;
  if (!recovery || event.depth) return;
  if (event.type === 'recovery:checkpoint' && event.checkpoint.createdAt >= recovery.updatedAt) {
    state.recovery = withCheckpoint(recovery, event.checkpoint);
    if (event.checkpoint.phase === 'node:before') state.currentNodeId = event.checkpoint.nodeId;
    if (event.checkpoint.phase === 'node:after') state.staticHold = undefined;
  }
  if (event.type === 'recovery:transition' && event.recovery.updatedAt >= recovery.updatedAt) {
    const { ownerId } = event.recovery;
    state.recovery = { ...event.recovery, owner: ownerId === recovery.ownerId ? recovery.owner : undefined };
  }
}
