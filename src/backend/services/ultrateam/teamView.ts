import type { TeamEvent } from 'flujo-factory/team';
import type { UltrateamView, UltrateamViewMember, UltrateamViewTask } from '@/shared/types/ultrateam';
import { busyUltrateamMembers, recentUltrateamEvents, runningTestsState, withUltrateamBoard } from './teamRunner';
import { listPendingToolCalls } from '@/backend/execution/flow/toolApprovalRegistry';
import type { GatedTask } from './teamGates';
import { ULTRATEAM_GOAL_TASK, type UltrateamRecord } from './teamStore';

/**
 * What a team looks like right now (#1706 step 5): its members and what each is
 * doing, the board's tasks in four columns, and the latest messages. Read from
 * the team's FACTORY board, so it is the same after a restart.
 */

const COLUMN: Record<string, UltrateamViewTask['column']> = {
  ready: 'todo', waiting_dependency: 'todo', paused: 'todo',
  running: 'doing', revision_required: 'doing',
  review: 'review', verification: 'review',
  accepted: 'done', delivered: 'done',
};
const MESSAGES_SHOWN = 50;

interface BoardTask extends Pick<GatedTask, 'gates' | 'verifications'> {
  taskId: string; problem: string; acceptance?: string; assignee: string; reviewerId: string; status: string; parentTask?: string | null;
  candidate?: { id: string; round?: number } | null;
  checklist?: { summary: string; items?: Array<{ content: string; status: NonNullable<UltrateamViewTask['checklistItems']>[number]['status'] }> };
  review?: { accepted: boolean; rationale?: string } | null;
}

const NOTE_CHARACTERS = 2_000;

/** Where a task's tests stand for its current hand-in; undefined without tests, or while they are not due yet. */
function testsOf(teamId: string, task: BoardTask): UltrateamViewTask['tests'] {
  const results = task.verifications ?? [];
  if (!task.gates?.length || !task.candidate) return undefined;
  if (results.some((result) => result.outcome !== 'passed')) return 'failed';
  if (results.length >= task.gates.length) return 'passed';
  return task.status === 'verification' ? runningTestsState(teamId, task) : undefined;
}

export async function viewUltrateam(record: UltrateamRecord): Promise<UltrateamView> {
  const busy = busyUltrateamMembers(record.teamId);
  return withUltrateamBoard(record.teamId, async (team) => {
    const root = team.supervisor();
    const { tasks } = await root.call('factory_workflow', { action: 'list' }).catch(() => ({ tasks: [] as BoardTask[] })) as { tasks: BoardTask[] };
    const workers = ((await root.call('factory_workers', { lines: 1 }).catch(() => ({ workers: [] }))).workers ?? []) as Array<{ agentId: string; state: string }>;
    const status = await root.call('factory_status').catch(() => ({})) as { unreadMessages?: Record<string, number> };
    const members: UltrateamViewMember[] = record.members.map((member) => {
      let state: UltrateamViewMember['state'];
      if (member.retired) state = 'retired';
      else if (member.failed) state = 'failed';
      else if (member.stopped) state = 'stopped';
      else if (member.outside) {
        const worker = workers.find((candidate) => candidate.agentId === member.name)?.state;
        state = worker === 'running' ? 'working' : worker === 'waiting' || worker === 'starting' ? 'waiting' : worker ? 'done' : 'waiting';
      } else if (busy.has(member.name)) state = 'working';
      else {
        let done = false;
        try { done = team.member(member.name).pending().done; } catch { done = false; }
        state = done || record.status === 'finished' ? 'done' : 'waiting';
      }
      return {
        name: member.name, role: member.role, state, childConversationId: member.childConversationId,
        ...(member.model ? { model: member.model } : {}), ...(member.effort ? { effort: member.effort } : {}),
        ...(member.machineId ? { machineId: member.machineId } : {}), ...(member.instructions ? { instructions: member.instructions } : {}),
        ...(member.outside ? { outside: member.outside.program } : {}),
        ...(member.failures ? { failures: member.failures } : {}),
        ...(member.formerOccupants?.length ? { formerOccupants: member.formerOccupants } : {}),
        turns: member.turns ?? 0, ...(member.usage ? { usage: member.usage } : {}),
        ...(member.failed ? { lastError: member.failed.error } : member.lastError ? { lastError: member.lastError } : {}),
        unread: status.unreadMessages?.[member.name] ?? 0,
      };
    });
    const viewTasks: UltrateamViewTask[] = tasks.map((task) => ({
      taskId: task.taskId, title: String(task.problem ?? '').split('\n')[0].slice(0, 200), assignee: task.assignee, reviewer: task.reviewerId,
      status: task.status, column: COLUMN[task.status] ?? 'todo', ...(task.parentTask ? { parentTask: task.parentTask } : {}),
      ...(task.checklist ? { checklist: task.checklist.summary } : {}), ...(task.candidate?.round ? { round: task.candidate.round } : {}),
      tests: testsOf(record.teamId, task),
      ...(task.problem ? { problem: String(task.problem).slice(0, NOTE_CHARACTERS) } : {}),
      ...(task.acceptance ? { acceptance: String(task.acceptance).slice(0, NOTE_CHARACTERS) } : {}),
      ...(task.checklist?.items?.length ? { checklistItems: task.checklist.items.map((item) => ({ content: item.content, status: item.status })) } : {}),
      ...(task.review ? { reviewAccepted: task.review.accepted, ...(task.review.rationale ? { reviewNote: task.review.rationale.slice(0, NOTE_CHARACTERS) } : {}) } : {}),
    }));
    const messages = (await recentUltrateamEvents(record.teamId))
      .filter((event): event is Extract<TeamEvent, { type: 'message_sent' }> => event.topic === 'message' && event.type === 'message_sent')
      // A team message is one row per recipient on the board; show it once.
      .filter((event, index, all) => !event.groupId || all.findIndex((other) => other.groupId === event.groupId) === index)
      .slice(-MESSAGES_SHOWN)
      .map((event) => ({ messageId: event.groupId ?? event.messageId, from: event.from, to: event.audience === 'team' ? 'team' : event.to, text: event.text,
        ...(event.kind ? { kind: event.kind } : {}), ...(event.mentions?.length ? { mentions: event.mentions } : {}),
        ...(event.replyTo ? { replyTo: event.replyTo } : {}), at: event.at }));
    const goal = viewTasks.find((task) => task.taskId === ULTRATEAM_GOAL_TASK);
    return {
      teamId: record.teamId, conversationId: record.conversationId, ...(record.title ? { title: record.title } : {}), goal: record.goal, status: record.status,
      ...(record.pausedBy ? { pausedBy: record.pausedBy } : {}), createdAt: record.createdAt,
      ...(record.finishedAt ? { finishedAt: record.finishedAt } : {}), ...(record.result ? { result: record.result } : {}),
      ...(goal?.checklist ? { checklist: goal.checklist } : {}),
      members, tasks: viewTasks, messages, waitingCalls: listPendingToolCalls(record.conversationId).map((call) => call.id),
    };
  });
}
