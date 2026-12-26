import type { BesideTeam } from 'flujo-factory/team';
import type { FleetSwarmMemberState, FleetSwarmMemberSummary } from '@/shared/types/fleet';
import type { UltrateamView, UltrateamViewMember, UltrateamViewMemberState, UltrateamViewTask } from '@/shared/types/ultrateam';
import { commandLine, type GatedTask } from './teamGates';
import { ULTRATEAM_GOAL_TASK, type UltrateamFleetSummary, type UltrateamRecord } from './teamStore';

const COLUMN: Record<string, UltrateamViewTask['column']> = {
  ready: 'todo', waiting_dependency: 'todo', paused: 'todo',
  running: 'doing', revision_required: 'doing',
  review: 'review', verification: 'review',
  accepted: 'done', delivered: 'done',
};

export const isDoneOnBoard = (status: string): boolean => COLUMN[status] === 'done';

interface BoardTask extends Pick<GatedTask, 'gates' | 'verifications'> {
  taskId: string;
  problem: string;
  acceptance?: string;
  assignee: string | null;
  reviewerId: string;
  status: string;
  changedAt?: number;
  context?: { madeFrom?: { taskId: string } };
  parentTask?: string | null;
  candidate?: { id: string; round?: number } | null;
  checklist?: { summary: string; items?: Array<{ content: string; status: NonNullable<UltrateamViewTask['checklistItems']>[number]['status'] }> };
  review?: { accepted: boolean; rationale?: string } | null;
}

const ENDED_MEMBER: Partial<Record<UltrateamRecord['status'], UltrateamViewMemberState>> = { finished: 'done', stopped: 'stopped', failed: 'failed' };

type TestsState = NonNullable<UltrateamViewTask['tests']>;

/** Where a task's tests stand for its current hand-in; undefined without tests, or while they are not due yet. */
function testsOf(task: BoardTask, stateNow: () => TestsState): TestsState | undefined {
  const results = task.verifications ?? [];
  if (!task.gates?.length || !task.candidate) return undefined;
  if (results.some((result) => result.outcome !== 'passed')) return 'failed';
  if (results.length >= task.gates.length) return 'passed';
  return task.status === 'verification' ? stateNow() : undefined;
}

/** A team without its messages, read from its board. `boardRead` is false when the tasks could not be read and are missing. */
export async function readUltrateamSummaryView(
  record: UltrateamRecord, team: Pick<BesideTeam, 'overview'>, busy: Set<string>, testsNow: (teamId: string, task: GatedTask) => TestsState,
): Promise<{ view: UltrateamView; boardRead: boolean }> {
  const board = await team.overview().catch(() => null);
  const tasks: BoardTask[] = board?.tasks ?? [];
  const ended = ENDED_MEMBER[record.status];
  const onBoard = new Map(board?.agents.map((agent) => [agent.id, agent]));
  const hasNothingLeft = (name: string) => onBoard.get(name)?.done ?? false;
  const members: UltrateamViewMember[] = record.members.map((member) => {
    let state: UltrateamViewMember['state'];
    if (member.retired) state = 'retired';
    else if (member.failed) state = 'failed';
    else if (member.stopped) state = 'stopped';
    else if (ended) state = !member.outside && hasNothingLeft(member.name) ? 'done' : ended;
    else if (member.outside) {
      const worker = board?.workers.find((candidate) => candidate.agentId === member.name)?.state;
      state = worker === 'running' ? 'working' : worker === 'waiting' || worker === 'starting' ? 'waiting' : worker ? 'done' : 'waiting';
    } else if (busy.has(member.name)) state = 'working';
    else state = hasNothingLeft(member.name) ? 'done' : 'waiting';
    return {
      name: member.name, role: member.role, state, childConversationId: member.childConversationId,
      ...(member.model ? { model: member.model } : {}), ...(member.effort ? { effort: member.effort } : {}),
      ...(member.machineId ? { machineId: member.machineId } : {}), ...(member.instructions ? { instructions: member.instructions } : {}),
      ...(member.outside ? { outside: member.outside.program } : {}),
      ...(member.failures ? { failures: member.failures } : {}),
      ...(member.formerOccupants?.length ? { formerOccupants: member.formerOccupants } : {}),
      turns: member.turns ?? 0, ...(member.usage ? { usage: member.usage } : {}),
      ...(member.failed ? { lastError: member.failed.error } : member.lastError ? { lastError: member.lastError } : {}),
      ...(member.lastProblem ? { lastProblem: member.lastProblem } : {}),
      unread: onBoard.get(member.name)?.unread ?? 0,
    };
  });
  const viewTasks: UltrateamViewTask[] = tasks.map((task) => ({
    ...(task.candidate ? { handedIn: task.candidate.id } : {}),
    taskId: task.taskId, title: String(task.problem ?? '').split('\n')[0].slice(0, 200), ...(task.assignee ? { assignee: task.assignee } : {}), reviewer: task.reviewerId,
    status: task.status, column: COLUMN[task.status] ?? 'todo', ...(task.parentTask ? { parentTask: task.parentTask } : {}),
    ...(task.checklist ? { checklist: task.checklist.summary } : {}), ...(task.candidate?.round ? { round: task.candidate.round } : {}),
    tests: testsOf(task, () => testsNow(record.teamId, task)), ...(task.gates?.length ? { testCommands: task.gates.map(commandLine) } : {}),
    ...(task.problem ? { problem: task.problem } : {}), ...(task.acceptance ? { acceptance: task.acceptance } : {}),
    ...(task.changedAt ? { changedAt: task.changedAt } : {}), ...(task.context?.madeFrom ? { madeFrom: task.context.madeFrom.taskId } : {}),
    ...(task.checklist?.items?.length ? { checklistItems: task.checklist.items.map((item) => ({ content: item.content, status: item.status })) } : {}),
    ...(task.review ? { reviewAccepted: task.review.accepted, ...(task.review.rationale ? { reviewNote: task.review.rationale } : {}) } : {}),
  }));
  for (const { name, state } of members) {
    const theirs = viewTasks.filter(({ assignee }) => assignee === name);
    const begun = theirs.find(({ status }) => status === 'ready');
    if (state === 'working' && begun && !theirs.some(({ column }) => column === 'doing')) begun.column = 'doing';
  }
  const goal = viewTasks.find((task) => task.taskId === ULTRATEAM_GOAL_TASK);
  const takenBack = viewTasks.filter((task) => task.status === 'cancelled');
  const view: UltrateamView = {
    teamId: record.teamId, conversationId: record.conversationId, ...(record.sink ? { sink: record.sink } : {}), ...(record.title ? { title: record.title } : {}), goal: record.goal, status: record.status,
    ...(record.pausedBy ? { pausedBy: record.pausedBy } : {}), createdAt: record.createdAt,
    ...(record.finishedAt ? { finishedAt: record.finishedAt } : {}), ...(record.result ? { result: record.result } : {}),
    ...(goal?.checklist ? { checklist: goal.checklist } : {}),
    members, tasks: viewTasks.filter((task) => task.status !== 'cancelled'), ...(takenBack.length ? { takenBack } : {}), messages: [],
  };
  return { view, boardRead: Boolean(board) };
}

const ULTRATEAM_STATE: Record<UltrateamViewMemberState, FleetSwarmMemberState> = {
  working: 'working', waiting: 'waiting', done: 'done', stopped: 'stopped', failed: 'failed', retired: 'stopped',
};

export function fleetSummaryOf(view: UltrateamView): UltrateamFleetSummary {
  const tasks = { open: 0, working: 0, review: 0, done: 0 };
  for (const task of view.tasks) tasks[task.column === 'todo' ? 'open' : task.column === 'doing' ? 'working' : task.column]++;
  const members: FleetSwarmMemberSummary[] = view.members.filter((member) => member.state !== 'retired').map((member) => {
    const task = view.tasks.find((candidate) => candidate.assignee === member.name && candidate.column === 'doing')
      ?? view.tasks.find((candidate) => candidate.assignee === member.name && candidate.column !== 'done');
    return {
      name: member.name, role: member.role,
      state: view.status === 'paused' && ['working', 'waiting'].includes(member.state) ? 'paused' : ULTRATEAM_STATE[member.state],
      ...(member.model ? { model: member.model } : {}), ...(member.effort ? { effort: member.effort } : {}),
      ...(member.machineId ? { machineId: member.machineId } : {}),
      ...(task ? { currentTask: task.title } : {}), ...(member.lastError ? { lastError: member.lastError } : {}),
    };
  });
  return {
    swarmId: view.teamId, kind: 'ultrateam', title: view.title ?? view.goal.split('\n')[0].slice(0, 120), status: view.status,
    members, tasks, conversationId: view.conversationId,
  };
}
