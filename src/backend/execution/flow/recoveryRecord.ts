// How the recovery record of a run changes with what the run does. The run itself and the log of a run
// that was cut off go through the same steps, so both end at the same record.
import type { ExecutionEvent, RecoveryCheckpointRef, RecoveryRecord, RecoveryToolEffect, StepMemory } from '@/shared/types/execution/events';
import type { SharedState } from './types';

/** The calls that began and of which nobody has written down yet how they ended. */
function startedTools(before: RecoveryToolEffect[] = [], { phase, tools = [], createdAt }: RecoveryCheckpointRef): RecoveryToolEffect[] | undefined {
  if (phase === 'node:before') return before.filter(({ goesOn }) => goesOn);
  const named = new Set(tools.map(({ toolCallId }) => toolCallId));
  const others = before.filter(({ toolCallId }) => !named.has(toolCallId));
  if (phase === 'tool:after') {
    const goOn = new Set(tools.flatMap(({ toolCallId, goesOn }) => goesOn ? [toolCallId] : []));
    return [...others, ...before.filter(({ toolCallId }) => goOn.has(toolCallId)).map((tool) => ({ ...tool, goesOn: true as const }))];
  }
  if (phase !== 'tool:before') return before;
  return [...others, ...tools.filter(({ idempotent }) => !idempotent).map((tool) => ({ startedAt: createdAt, ...tool }))];
}

/** The variables a step has set, compared with those it began with. */
export function variablesSince(before: SharedState['variables'], { variables = {}, variableSources = {} }: SharedState): StepMemory | undefined {
  const changed = Object.keys(variables).filter((name) => variables[name] !== before?.[name]);
  if (changed.length === 0) return undefined;
  const of = <T>(from: Record<string, T>) => Object.fromEntries(changed.flatMap((name) => Object.hasOwn(from, name) ? [[name, from[name]]] : []));
  return { variables: of(variables), variableSources: of(variableSources) };
}

export function withCheckpoint(recovery: RecoveryRecord, { remembers: _remembers, ...checkpoint }: RecoveryCheckpointRef): RecoveryRecord {
  return {
    ...recovery,
    currentCheckpoint: checkpoint,
    ...(checkpoint.safe ? { lastSafeCheckpoint: checkpoint } : {}),
    startedTools: startedTools(recovery.startedTools, checkpoint),
    folders: checkpoint.phase === 'node:before' ? undefined : recovery.folders,
    updatedAt: checkpoint.createdAt,
  };
}

export function noteFolder(recovery: RecoveryRecord, root: string, snapshotId: string): void {
  recovery.folders = { ...recovery.folders, [root]: snapshotId };
}

/**
 * Brings the record of a loaded chat, and the step it stands at, up to what its log says after the last save.
 * `savedUpTo`: the last line of the log the saved chat holds. Only a chat of FLUJO 3.51.4 or older does not say it,
 * and there the clock tells what is newer.
 */
export function foldRecoveryEvent(state: SharedState, event: ExecutionEvent, savedUpTo?: number): void {
  const { recovery } = state;
  if (!recovery || event.depth) return;
  if (savedUpTo === undefined ? event.timestamp < recovery.updatedAt : event.seq <= savedUpTo) return;
  if (event.type === 'node:snapshot' && event.phase === 'before') noteFolder(recovery, event.root, event.snapshotId);
  if (event.type === 'tool:output') {
    const call = recovery.startedTools?.find(({ toolCallId }) => toolCallId === event.toolCallId);
    if (call) call.output = event.output;
  }
  if (event.type === 'recovery:checkpoint') {
    state.recovery = withCheckpoint(recovery, event.checkpoint);
    const { phase, nodeId, remembers } = event.checkpoint;
    const { variables, variableSources, staticHold, handoffInput, pendingSubflowReturn } = remembers ?? {};
    if (phase === 'node:before') {
      Object.assign(state, { currentNodeId: nodeId, debugPendingAction: undefined });
      if (remembers) Object.assign(state, { handoffInput, pendingSubflowReturn, handoffRequested: undefined });
    }
    if (phase === 'node:after') state.staticHold = undefined;
    if (staticHold) state.staticHold = staticHold;
    if (variables) state.variables = { ...state.variables, ...variables };
    if (variableSources) state.variableSources = { ...state.variableSources, ...variableSources };
  }
  if (event.type === 'recovery:transition') {
    const { ownerId, runId, startedTools: started } = event.recovery;
    state.recovery = {
      ...event.recovery,
      owner: ownerId === recovery.ownerId ? recovery.owner : undefined,
      // Whoever takes a run over asks about these in the chat file. Until that is saved, they are still open.
      startedTools: started ?? (runId === recovery.runId ? recovery.startedTools : undefined),
    };
  }
}
