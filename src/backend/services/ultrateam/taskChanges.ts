import type { FactoryTeam } from 'flujo-factory/team';
import type { TaskHistory } from 'flujo-factory/workflows';
import type { UltrateamTaskChange, UltrateamView } from '@/shared/types/ultrateam';
import { UltrateamActionError } from './teamErrors';
import { liveRecord, memberWhoTakesWork } from './teamMembers';
import { withUltrateamBoard } from './teamRunner';
import { goalAcceptance } from './teamSpec';
import { ULTRATEAM_GOAL_TASK, keepUltrateamGoal } from './teamStore';

/**
 * Changing a task that is already on a team's board (#1918): its text, who has it, or whether it is still to be done.
 * FACTORY keeps what was there before and tells every member it concerns; the runner ends the turn of a member whose
 * work ended with the change. Used by the team API, the chat's team tools and linked machines.
 */

export interface TaskChangeInput {
  taskId?: unknown;
  /** What should be done. */
  text?: unknown;
  /** What counts as done. Left out, it follows the text where it only repeated it. */
  acceptance?: unknown;
  /** Who has it from now on; null for nobody. */
  name?: unknown;
  /** true: it is no longer to be done; false: it is again. */
  takenBack?: unknown;
}

interface BoardTask { taskId: string; problem: string; acceptance: string }

function words(value: unknown, what: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !value.trim()) throw new UltrateamActionError(`${what}, in words.`);
  return value.trim();
}

/** Changes the task; the answer is the new task made from it when it was done already. */
export async function changeUltrateamTask(teamId: string, input: TaskChangeInput): Promise<BoardTask> {
  const record = await liveRecord(teamId);
  const taskId = words(input.taskId, 'taskId is the task on the team\'s board');
  if (!taskId) throw new UltrateamActionError('taskId is the task on the team\'s board.');
  const problem = words(input.text, 'text is what should be done');
  let acceptance = words(input.acceptance, 'acceptance is what counts as done');
  if (input.takenBack !== undefined && typeof input.takenBack !== 'boolean') throw new UltrateamActionError('takenBack is true or false.');
  const assignee = input.name === undefined || input.name === null ? input.name : memberWhoTakesWork(record, input.name).name;
  if (taskId === ULTRATEAM_GOAL_TASK && (assignee !== undefined || input.takenBack !== undefined)) {
    throw new UltrateamActionError('The whole job stays with the lead. You can change its text, or stop the team.', 409);
  }
  return withUltrateamBoard(teamId, async (team) => {
    const board = team.supervisor();
    const now: BoardTask | null = await board.call('factory_workflow', { action: 'get', taskId }).catch(() => null);
    if (!now) throw new UltrateamActionError(`There is no task ${taskId} on the team's board.`, 404);
    if (problem && !acceptance) {
      if (now.acceptance === now.problem) acceptance = problem;
      else if (taskId === ULTRATEAM_GOAL_TASK && now.acceptance === goalAcceptance(now.problem)) acceptance = goalAcceptance(problem);
    }
    let changed: BoardTask;
    try {
      changed = await board.call('factory_change_task', { taskId, problem, acceptance, assignee, takenBack: input.takenBack });
    } catch (error) {
      throw new UltrateamActionError(`The task was not changed: ${error instanceof Error ? error.message : String(error)}`, 409);
    }
    if (taskId === ULTRATEAM_GOAL_TASK) await keepUltrateamGoal(teamId, changed.problem);
    return changed;
  });
}

/** What happened to each changed task, newest first, with the text it had before. */
export async function addTaskChanges(view: UltrateamView, team: FactoryTeam): Promise<void> {
  const root = team.supervisor();
  for (const task of [...view.tasks, ...(view.takenBack ?? [])]) {
    if (!task.changedAt) continue;
    const { changes }: TaskHistory = await root.call('factory_workflow', { action: 'history', taskId: task.taskId });
    task.changes = changes.slice(1).map((change, index): UltrateamTaskChange => {
      const { problem, acceptance } = changes[index];
      return {
        at: change.at, what: change.what, ...(change.by && change.by !== 'root' ? { by: change.by } : {}), ...(change.reason ? { reason: change.reason } : {}),
        ...(change.what.includes('assignee') && change.assignee ? { assignee: change.assignee } : {}),
        ...(change.what.includes('text') ? { before: { problem, acceptance } } : {}),
      };
    }).reverse();
  }
}
