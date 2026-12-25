import { randomUUID } from 'node:crypto';
import type { ToolDecision } from '@/shared/types/approval';
import { SEND_KEYS, type FleetAgentCall, type FleetTransferItem, type SendKeysQuestion } from '@/shared/types/fleet';
import { combineAbortSignals } from '@/backend/execution/flow/combineAbortSignals';
import { liveRunState } from '@/backend/execution/flow/handlers/reportProblemTool';
import { createLiveToolApproval, ToolApprovalUnavailableError } from '@/backend/execution/flow/toolApprovalGate';
import { toolCallInFlightOf } from '@/backend/services/mcp/toolCallsInFlight';
import { FleetError } from './errors';

function askingRun({ run }: FleetAgentCall) {
  const [, kind, id] = /^(run|conversation):(.+)$/.exec(run ?? '') ?? [];
  if (!id) return undefined;
  return liveRunState(kind === 'run' ? { runId: id } : { conversationId: id });
}

/**
 * An agent copies to another machine (#1917): keys leave only after the person said yes in the chat of the run that
 * asks, whatever that chat's approval setting is. The card names the machine and every key that would go.
 */
export async function askToSendKeys(agent: FleetAgentCall, machine: string, items: readonly FleetTransferItem[], signal?: AbortSignal): Promise<void> {
  const keys = items.flatMap(item => (item.secrets ?? []).map(key => ({ of: item.name, key })));
  if (keys.length === 0) return;
  const state = askingRun(agent);
  const run = { conversationId: state?.conversationId, runId: state?.logicalRunId };
  const call = state && toolCallInFlightOf(run, 'fleet_copy');
  const approve = createLiveToolApproval({
    conversationId: state?.approvalConversationId ?? state?.conversationId,
    askedBy: run,
    level: 'ask',
    onApprovalRequired: state?.onApprovalRequired,
    signal: combineAbortSignals(signal, state?.abortSignal),
  });
  const goOn = call?.pauseLimit();
  let decision: ToolDecision;
  try {
    decision = await approve({
      id: randomUUID(), name: SEND_KEYS, args: { machine, keys } satisfies SendKeysQuestion, asks: { tool: SEND_KEYS, reason: 'secret', about: machine }, forToolCallId: call?.toolCallId,
    });
  } catch (error) {
    if (!(error instanceof ToolApprovalUnavailableError)) throw error;
    throw FleetError.of('INVALID_REQUEST', 'Keys leave this machine only when the person says yes, and nobody can be asked here. Nothing was copied.', {
      action: `Copy again without keys, or ask the person to copy it to ${machine} on the page Machines.`,
    });
  } finally {
    goOn?.();
  }
  if (!decision.approved) {
    throw FleetError.of('INVALID_REQUEST', `The person did not allow these keys to go to ${machine}. Nothing was copied.${decision.said ? ` They said: ${decision.said}` : ''}`, {
      action: 'Copy again without keys if the rest is still useful.',
    });
  }
}
