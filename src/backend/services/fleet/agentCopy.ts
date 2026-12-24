import { randomUUID } from 'node:crypto';
import type { FleetAgentCall, FleetTransferItem } from '@/shared/types/fleet';
import { combineAbortSignals } from '@/backend/execution/flow/combineAbortSignals';
import { liveRunState } from '@/backend/execution/flow/handlers/reportProblemTool';
import { createLiveToolApproval, ToolApprovalUnavailableError } from '@/backend/execution/flow/toolApprovalGate';
import { FleetError } from './errors';

/** The name of the card that asks whether keys may go to another machine. */
export const SEND_KEYS = 'send_keys';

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
  const keys = items.flatMap(item => (item.secrets ?? []).map(secret => `${item.name}: ${secret}`));
  if (keys.length === 0) return;
  const state = askingRun(agent);
  const approve = createLiveToolApproval({
    conversationId: state?.approvalConversationId ?? state?.conversationId,
    requireApproval: true,
    onApprovalRequired: state?.onApprovalRequired,
    signal: combineAbortSignals(signal, state?.abortSignal),
  })!;
  let allowed: boolean;
  try {
    allowed = await approve({ id: randomUUID(), name: SEND_KEYS, args: { machine, keys }, needsPerson: true });
  } catch (error) {
    if (!(error instanceof ToolApprovalUnavailableError)) throw error;
    throw FleetError.of('INVALID_REQUEST', 'Keys leave this machine only when the person says yes, and nobody can be asked here. Nothing was copied.', {
      action: `Copy again without keys, or ask the person to copy it to ${machine} on the Fleet page.`,
    });
  }
  if (!allowed) {
    throw FleetError.of('INVALID_REQUEST', `The person did not allow these keys to go to ${machine}. Nothing was copied.`, {
      action: 'Copy again without keys if the rest is still useful.',
    });
  }
}
