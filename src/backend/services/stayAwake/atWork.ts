import { runsGoingOn } from '@/backend/execution/flow/cancellationCoordinator';
import { chatRunOf } from '@/backend/execution/flow/chatWork';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { everyCallWaits } from '@/backend/execution/flow/runParking';
import { DEFAULT_IDLE_MINUTES, lastIncomingFleetCallAt } from '@/backend/services/fleet/activity';
import { isTeamWorkingElsewhere } from '@/backend/services/ultrateam/teamRunner';
import { runWithWorkspace } from '@/utils/workspace';

const A_DAY_MS = 24 * 60 * 60_000;

/** A run works unless it only waits for a person, or for an AI whose plan is used up for longer than a day. */
function isRunAtWork(conversationId: string | undefined, now: number): boolean {
  if (!conversationId) return true;
  const state = getConversationStates().get(conversationId);
  if (state && everyCallWaits(state)) return false;
  return (chatRunOf(conversationId)?.retryAt ?? now) - now < A_DAY_MS;
}

/** The agent of a linked machine may think for a while between two calls to this one. */
const helpsAnotherMachine = (now: number): boolean => now - (lastIncomingFleetCallAt() ?? -Infinity) < DEFAULT_IDLE_MINUTES * 60_000;

/** Whether anything goes on in this FLUJO, in any workspace, that needs the computer. Looks only into memory. */
export function isAnythingAtWork(now = Date.now()): boolean {
  return runsGoingOn().some(({ workspace, conversationId }) => runWithWorkspace(workspace, () => isRunAtWork(conversationId, now)))
    || isTeamWorkingElsewhere()
    || helpsAnotherMachine(now);
}
