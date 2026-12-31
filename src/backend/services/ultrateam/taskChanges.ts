import type { BesideTeam } from 'flujo-factory/team';
import type { TaskHistory } from 'flujo-factory/workflows';
import { createLogger } from '@/utils/logger';
import { tellChange } from '@/utils/workspaceChanges';
import { goalAcceptance, repeatsText, type UltrateamChangeMaker, type UltrateamTaskChange, type UltrateamView } from '@/shared/types/ultrateam';
import { linkedMachineAtWork } from '@/backend/services/fleet/fleetCaller';
import { getLink } from '@/backend/services/fleet/links';
import { boardRefused, UltrateamActionError } from './teamErrors';
import { commandLine } from './teamGates';
import { memberWhoTakesWork, teamToChange } from './teamMembers';
import { withUltrateamBoard } from './teamRunner';
import { ULTRATEAM_GOAL_TASK, keepUltrateamGoal, mutateUltrateam, type UltrateamRecord } from './teamStore';

/**
 * Changing a task that is already on a team's board (#1918): its text, who has it, or whether it is still to be done.
 * FACTORY keeps what was there before and tells every member it concerns; the runner ends the turn of a member whose
 * work ended with the change. Used by the team API, the chat's team tools and linked machines.
 */

const log = createLogger('backend/services/ultrateam/taskChanges');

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

interface BoardTask { taskId: string; problem: string; acceptance: string; status: string; revision?: number }

/** FACTORY knows everybody who is not on the team as the board's supervisor, so the team's record names them by change. */
const changeKey = (taskId: string, revision: number) => `${taskId}/${revision}`;

function words(value: unknown, what: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !value.trim()) throw new UltrateamActionError(`${what}, in words.`, 400, 'team-says-something');
  return value;
}

/** Blank space around a text makes no new one, which would end the work on it. */
const unlessSame = (text: string | undefined, now: string) => (text?.trim() === now.trim() ? now : text);

async function keepChangeMaker(teamId: string, { taskId, revision }: BoardTask, by: 'person' | 'chat'): Promise<void> {
  if (!revision) return;
  const machineId = by === 'person' ? linkedMachineAtWork() : undefined;
  const maker: UltrateamChangeMaker = machineId ? { kind: 'machine', name: (await getLink(machineId))?.card.name ?? machineId } : { kind: by };
  const key = changeKey(taskId, revision);
  await mutateUltrateam(teamId, (current) => current.taskChangeMakers?.[key] ? undefined
    : { ...current, taskChangeMakers: { ...current.taskChangeMakers, [key]: maker } });
}

/** Changes the task for the person or the chat's agent; the answer is the new task made from it when it was done already. */
export async function changeUltrateamTask(teamId: string, input: TaskChangeInput, by: 'person' | 'chat'): Promise<BoardTask> {
  const { taskId, text, doneWhen, assignee } = await teamToChange(teamId, (team) => {
    const taskId = words(input.taskId, 'taskId is the task on the team\'s board')?.trim();
    if (!taskId) throw new UltrateamActionError('taskId is the task on the team\'s board.');
    const text = words(input.text, 'text is what should be done');
    const doneWhen = words(input.acceptance, 'acceptance is what counts as done');
    if (input.takenBack !== undefined && typeof input.takenBack !== 'boolean') throw new UltrateamActionError('takenBack is true or false.');
    const assignee = input.name === undefined || input.name === null ? input.name : memberWhoTakesWork(team, input.name).name;
    if (taskId === ULTRATEAM_GOAL_TASK && (assignee !== undefined || input.takenBack !== undefined)) {
      throw new UltrateamActionError('The whole job stays with the lead. You can change its text, or stop the team.', 409, 'team-job-stays');
    }
    return { taskId, text, doneWhen, assignee };
  });
  return withUltrateamBoard(teamId, async (team) => {
    const board = team.supervisor();
    const { tasks }: { tasks: BoardTask[] } = await board.call('factory_workflow', { action: 'list' });
    const now = tasks.find((task) => task.taskId === taskId);
    if (!now) throw new UltrateamActionError(`There is no task ${taskId} on the team's board.`, 404, 'team-task-gone');
    if (taskId === ULTRATEAM_GOAL_TASK && now.status === 'accepted') {
      throw new UltrateamActionError('The whole job is done and accepted, and the answer is on its way to the chat. Start a new team for something different.', 409, 'team-job-done');
    }
    const problem = unlessSame(text, now.problem);
    let acceptance = unlessSame(doneWhen, now.acceptance);
    if (problem && !acceptance && repeatsText(now)) acceptance = now.acceptance === now.problem ? problem : goalAcceptance(problem);
    let changed: BoardTask;
    try {
      changed = await board.call('factory_change_task', { taskId, problem, acceptance, assignee, takenBack: input.takenBack });
    } catch (error) {
      throw boardRefused('The task was not changed', error);
    }
    if (taskId === ULTRATEAM_GOAL_TASK) await keepUltrateamGoal(teamId, changed.problem);
    await keepChangeMaker(teamId, changed, by).catch((error) => log.warn('Who changed a task could not be noted; the change itself counts', { teamId, taskId, error }));
    tellChange('teams');
    return changed;
  });
}

/** Adds to one task of the view what was changed about it, newest first, with the text and the tests it had before. */
export async function addTaskChanges(view: UltrateamView, record: UltrateamRecord, team: BesideTeam, taskId: string): Promise<void> {
  const task = [...view.tasks, ...(view.takenBack ?? [])].find((one) => one.taskId === taskId);
  if (!task?.changedAt) return;
  const { changes }: TaskHistory = await team.supervisor().call('factory_workflow', { action: 'history', taskId });
  task.changes = changes.slice(1).map((change, index): UltrateamTaskChange => {
    const { problem, acceptance, gates } = changes[index];
    const by: UltrateamChangeMaker | undefined = change.by && change.by !== 'root' ? { kind: 'member', name: change.by } : record.taskChangeMakers?.[changeKey(taskId, change.revision)];
    return {
      at: change.at, what: change.what.map((what) => (what === 'tests' && change.gates.length === 0 ? 'no_tests' : what)), ...(by ? { by } : {}), ...(change.reason ? { reason: change.reason } : {}),
      ...(change.what.includes('assignee') && change.assignee ? { assignee: change.assignee } : {}),
      ...(change.what.includes('text') ? { before: { problem, acceptance } } : {}),
      ...(change.what.includes('tests') ? { testsBefore: gates.map(commandLine) } : {}),
      ...(change.countsAgain ? { countsAgain: true } : {}),
    };
  }).reverse();
}
