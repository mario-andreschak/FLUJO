import { runsGoingOn } from '@/backend/execution/flow/cancellationCoordinator';
import { chatRunOf } from '@/backend/execution/flow/chatWork';
import { pausedChatsGoOnAt } from '@/backend/execution/flow/conversationIndex';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { everyCallWaits } from '@/backend/execution/flow/runParking';
import { workflowsGoOnAt } from '@/backend/execution/flow/ultracode/workflowEngine';
import { chatGoalsGoOnAt } from '@/backend/services/chatGoals/chatGoalRuntime';
import { DEFAULT_IDLE_MINUTES, lastTaskOfMachineAt } from '@/backend/services/fleet/activity';
import { isAnyLastingJobAtWork } from '@/backend/services/lastingJobs';
import { isAnyTeamAtWork } from '@/backend/services/ultrateam/teamRunner';
import { runWithWorkspace } from '@/utils/workspace';

const A_DAY_MS = 24 * 60 * 60_000;
/** The look that comes every minute starts a paused chat whose time has come. One that did not start then cannot go on now. */
const TIME_TO_START_MS = 2 * 60_000;

/** When a run goes on by itself: now while it works, never while it only waits for a person. */
function runGoesOnAt(conversationId: string | undefined, now: number): number {
  if (!conversationId) return now;
  const state = getConversationStates().get(conversationId);
  if (state && everyCallWaits(state)) return Infinity;
  return chatRunOf(conversationId)?.retryAt ?? now;
}

/** The agent of a linked machine may think for a while between two calls to this one. */
const helpsAnotherMachine = (now: number): boolean => now - (lastTaskOfMachineAt(now) ?? -Infinity) < DEFAULT_IDLE_MINUTES * 60_000;

/**
 * Whether anything in this FLUJO, in any workspace, works now or goes on by itself within a day, so that it needs the
 * computer. Looks only into memory.
 */
export async function isAnythingAtWork(now = Date.now()): Promise<boolean> {
  if (isAnyTeamAtWork() || isAnyLastingJobAtWork() || helpsAnotherMachine(now)) return true;
  const isSoon = (at: number): boolean => at - now < A_DAY_MS;
  const runs = runsGoingOn().map(({ workspace, conversationId }) => runWithWorkspace(workspace, () => runGoesOnAt(conversationId, now)));
  const paused = pausedChatsGoOnAt().filter((at) => at > now - TIME_TO_START_MS);
  return [...runs, ...paused, ...workflowsGoOnAt(now)].some(isSoon) || (await chatGoalsGoOnAt()).some(isSoon);
}
