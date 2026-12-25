// One round of the tool calls an AI asked for. Each call is written down before the round begins, and each result as
// soon as it is there, so a FLUJO that is closed in between goes on with everything that had ended.
import type { FlujoChatMessage } from '@/shared/types/chat';
import { createLogger } from '@/utils/logger';
import { combineAbortSignals } from './combineAbortSignals';
import { addToolResult } from './conversationMessages';
import { countStepNotice, pushStepNotice } from './flujoControlMessage';
import { ModelHandler } from './handlers/ModelHandler';
import { describeToolEffects } from './recoveryCheckpoint';
import { withoutWaitingCalls } from './runToolApproval';
import { applyToolRepeatGuard, TOOL_REPEAT_TEMPERATURE } from './toolRepeatGuard';
import { withToolRoundNotice } from './toolRoundNotice';
import type { RunRecord, SharedState, ToolCallInfo } from './types';

const log = createLogger('backend/execution/flow/runToolRound');

type RoundInput = Parameters<typeof ModelHandler.processToolCalls>[0];

export interface ToolRound {
  state: SharedState;
  record: RunRecord;
  signal?: AbortSignal;
  /** How often each step has called tools in this run. */
  roundsByStep: ReadonlyMap<string, number>;
}

/** Tells the AI when it makes the same call again and again. Returns what was added to the talk. */
export function noteRepeats(state: SharedState, logicalRunId: string, calls: readonly ToolCallInfo[] | undefined): FlujoChatMessage[] {
  if (state.toolRepeatGuard?.logicalRunId !== logicalRunId) state.toolRepeatGuard = { logicalRunId, entries: [] };
  const { raiseTemperature, hints } = applyToolRepeatGuard(state.toolRepeatGuard, calls);
  if (raiseTemperature) {
    state.temperatureOverrideOnce = TOOL_REPEAT_TEMPERATURE;
    countStepNotice(state, 'repeat_temperature');
  }
  return hints.map((content) => pushStepNotice(state, 'repeat_hint', content));
}

export async function runToolRound(
  { state, record, signal, roundsByStep }: ToolRound, input: RoundInput,
): ReturnType<typeof ModelHandler.processToolCalls> {
  const { toolCalls } = input;
  const given = new Set<string>();
  let running = toolCalls.length;

  const give = (result: FlujoChatMessage): boolean => {
    if (result.role !== 'tool' || given.has(result.tool_call_id)) return false;
    if (withoutWaitingCalls([result], state, signal).length === 0) return false;
    given.add(result.tool_call_id);
    const message: FlujoChatMessage = { ...result, id: crypto.randomUUID(), timestamp: Date.now(), processNodeId: state.currentNodeId };
    const isLast = result.tool_call_id === toolCalls.at(-1)?.id;
    addToolResult(state.messages, isLast ? withToolRoundNotice(message, state, roundsByStep) : message);
    return true;
  };
  const ended = (id: string) => record.toolCalls(toolCalls.filter((call) => call.id === id), 'completed', { durability: 'logged' })
    .catch((error) => log.warn('Could not write down the end of a call yet; the end of its round does it', { error }));

  await record.toolCalls(toolCalls, 'before');
  let outcome: Awaited<ReturnType<typeof ModelHandler.processToolCalls>>;
  try {
    outcome = await ModelHandler.processToolCalls({
      ...input,
      signal: combineAbortSignals(input.signal, signal),
      onToolEnd: async (id, result) => {
        if (result) {
          running -= 1;
          // The end of the round writes down the last one.
          if (running === 0 || !give(result)) return;
        } else if (state.status !== 'running' || state.logicalRunId !== input.runId) return;
        await ended(id);
      },
    });
  } catch (error) {
    await record.toolCalls(toolCalls, 'unknown');
    throw error;
  }
  if (!outcome.success) {
    await record.toolCalls(toolCalls, 'unknown');
    return outcome;
  }
  const { toolCallMessages, processedToolCalls, stillRunning } = outcome.value;
  toolCallMessages.forEach(give);
  noteRepeats(state, state.logicalRunId ?? '', processedToolCalls);
  const effects = describeToolEffects(state, toolCalls);
  await record.toolCalls(toolCalls, 'completed', {
    effects: effects.map((effect) => stillRunning?.includes(effect.toolCallId) ? { ...effect, goesOn: true } : effect),
  });
  return outcome;
}
