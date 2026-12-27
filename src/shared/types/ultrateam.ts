import type { FleetErrorCode } from '@/shared/types/fleet';

/** An Ultrateam as the chat's team card, the status tool and the page Machines show it (#1706 step 5). */

export type UltrateamViewRole = 'lead' | 'builder' | 'reviewer';
export type UltrateamViewStatus = 'working' | 'paused' | 'finished' | 'stopped' | 'failed';

/**
 * working: a turn is running; waiting: no AI in use until the board has something for it; failed: it stopped after
 * failing again and again (Replace gives its seat a fresh agent); retired: it left the team.
 */
export type UltrateamViewMemberState = 'working' | 'waiting' | 'done' | 'stopped' | 'failed' | 'retired';

/** An agent that sat in a member's seat before the current one (#1880). */
export interface UltrateamViewFormerOccupant {
  childConversationId: string;
  reason: 'replaced' | 'failed' | 'model-changed' | 'machine-changed';
  endedAt: number;
  model?: string;
  machineId?: string;
  turns: number;
}

export interface UltrateamViewMember {
  name: string;
  role: UltrateamViewRole;
  state: UltrateamViewMemberState;
  /** The current agent's conversation (Open chat). */
  childConversationId: string;
  model?: string;
  /** The reasoning effort the member's AI uses; default: the AI's saved setting. */
  effort?: string;
  /** The linked machine running this member's turns; absent: this machine. */
  machineId?: string;
  instructions?: string;
  /** Failed turns in a row. */
  failures?: number;
  formerOccupants?: UltrateamViewFormerOccupant[];
  /** Set for an outside Claude Code or Codex worker. */
  outside?: 'claude' | 'codex';
  turns: number;
  usage?: { inputTokens: number; outputTokens: number };
  lastError?: string;
  /** The code of the last error, where the person gets words of their own for it. */
  lastProblem?: FleetErrorCode;
  unread: number;
}

/** The board's task for the whole job; every other task is a part of it. */
export const ULTRATEAM_GOAL_TASK = 'goal';

/** What counts as done for a whole job without a checklist. */
export const goalAcceptance = (goal: string): string => `The goal is met in full: ${goal}`;

/** Whether what counts as done only repeats what should be done. Then a new text changes both. */
export function repeatsText({ taskId, problem, acceptance }: { taskId: string; problem: string; acceptance: string }): boolean {
  return acceptance === problem || (taskId === ULTRATEAM_GOAL_TASK && acceptance === goalAcceptance(problem));
}

export interface UltrateamViewTask {
  taskId: string;
  title: string;
  /** Left out while nobody has the task. */
  assignee?: string;
  reviewer: string;
  status: string;
  column: 'todo' | 'doing' | 'review' | 'done';
  parentTask?: string;
  /** "3 of 5 done" */
  checklist?: string;
  round?: number;
  /** The task's own tests on the current hand-in: FLUJO runs them once the reviewer accepted it. */
  tests?: 'waiting' | 'asking' | 'declined' | 'running' | 'passed' | 'failed';
  /** The commands of the tests it has now. */
  testCommands?: string[];
  /** The whole task as the board has it, for the task's details. */
  problem?: string;
  acceptance?: string;
  checklistItems?: Array<{ content: string; status: 'pending' | 'in_progress' | 'done' | 'cancelled' }>;
  /** The reviewer's last words on the current hand-in. */
  reviewNote?: string;
  reviewAccepted?: boolean;
  /** Which hand-in it has now; a new one after each round. */
  handedIn?: string;
  /** What was handed in last. Only for the task that was asked for (`?changesOf=`). */
  handIn?: UltrateamHandIn;
  /** When it was last changed after it was given out. */
  changedAt?: number;
  /** Every change since it was given out, newest first. Only for the task that was asked for (`?changesOf=`). */
  changes?: UltrateamTaskChange[];
  /** The accepted task this one was made from, because its text was changed after it was done. */
  madeFrom?: string;
}

/**
 * What a member handed in for a task. A file without `text` and `base64` is a picture or the like, or long: it is read
 * when somebody opens it (`?changesOf=<taskId>&file=<path>`).
 */
export interface UltrateamHandInFile {
  path: string;
  text?: string;
  /** What is no text, of the file that was asked for. */
  base64?: string;
}
export interface UltrateamHandIn {
  summary: string;
  files: UltrateamHandInFile[];
}

/** Who changed a task: a member of the team, the person on the team's machine, the AI of the team's chat, or a linked machine. */
export type UltrateamChangeMaker = { kind: 'member' | 'machine'; name: string } | { kind: 'person' | 'chat' };

/** One change of a task that was already given out (#1918). */
export interface UltrateamTaskChange {
  at: number | null;
  /** Left out when it is not known. */
  by?: UltrateamChangeMaker;

  what: Array<'given_out' | 'text' | 'tests' | 'no_tests' | 'assignee' | 'taken_back' | 'brought_back'>;
  reason?: string;
  /** Who got it, when it went to somebody. */
  assignee?: string;
  /** The text before this change, when the text changed. */
  before?: { problem: string; acceptance: string };
  /** The commands of the tests before this change, when the tests changed. */
  testsBefore?: string[];
  /** The task got a text back that it had before, so what was handed in for that text counts again. */
  countsAgain?: true;
}

export interface UltrateamViewMessage {
  messageId: string;
  from: string;
  /** An agent id, "team" or "root" (the chat). */
  to: string;
  text: string;
  kind?: 'question' | 'answer' | 'progress' | 'blocker' | 'handoff';
  mentions?: string[];
  /** The message this one answers. */
  replyTo?: string;
  at: string;
}

export type UltrateamSink =
  | { kind: 'chat'; conversationId: string }
  | { kind: 'meeting'; meetingId: string; requestedByParticipantId?: string; motionId?: string };

export interface UltrateamView {
  teamId: string;
  conversationId: string;
  sink?: UltrateamSink;
  title?: string;
  goal: string;
  status: UltrateamViewStatus;
  /** Where it works, `null` for no folder. An older machine does not say it. */
  folder?: { path: string; name: string; branch?: string } | null;
  pausedBy?: 'person' | 'chat-stopped' | 'chat-deleted';
  createdAt: number;
  finishedAt?: number;
  result?: string;
  checklist?: string;
  members: UltrateamViewMember[];
  tasks: UltrateamViewTask[];
  /** Tasks that are no longer to be done; each can be brought back. */
  takenBack?: UltrateamViewTask[];
  /** The tool calls and tests the team's chat asks the person about right now, by id. */
  waitingCalls?: string[];
}

export interface UltrateamSettings {
  /** Outside members (Claude Code or Codex) get full access to this computer: off unless the person switches it on. */
  outsideAllowed: boolean;
  /** The folder outside members work in when the proposal names none. */
  outsideFolder?: string;
}

/** An AI a member can use on one machine, with the reasoning efforts it takes (#1889). */
/** A machine a team's member can be placed on besides the team's own, as the team's machine names it (#1894). */
export interface UltrateamMachineChoice {
  machineId: string;
  name: string;
}

/** `GET /api/ultrateam/models`: what a team on one machine can use. */
export interface UltrateamChoices {
  models: UltrateamModelChoice[];
  /** The folders a team started there can work in. An older machine does not say them and cannot take one. */
  folders?: Array<{ path: string; name: string }>;
}

export interface UltrateamModelChoice {
  id: string;
  name: string;
  efforts: string[];
  /** The effort saved on the AI itself (used when the member names none). */
  savedEffort?: string;
}

/** One member as POST /api/ultrateam, add-member and team_start take it. */
export interface UltrateamMemberInput {
  name: string;
  role: UltrateamViewRole;
  model?: string;
  effort?: string;
  machineId?: string;
  instructions?: string;
}

export interface UltrateamStartRequest {
  goal: string;
  members: UltrateamMemberInput[];
  checklist?: string[];
  title?: string;
  /** The chat the team reports to, in whose folder it works; a new chat is created when it is left out (unless meetingId is provided). */
  conversationId?: string;
  /** The folder a new chat works in, and with it the team. Left out: none. */
  folder?: string;
  /** Optional meeting or consult the team reports to as a breakout team. */
  meetingId?: string;
}

export interface UltrateamStartResponse {
  teamId: string;
  conversationId: string;
  meetingId?: string;
}

/** PATCH /api/ultrateam/[teamId]. A field left out keeps its value; null (or "") clears model, effort, machine or instructions. */
export type UltrateamAction =
  | { action: 'pause' }
  | { action: 'resume' }
  | { action: 'stop' }
  | { action: 'stop-member'; member: string }
  | { action: 'message'; text: string; taskId?: string }
  | { action: 'add-task'; name: string; text: string; operationId?: string }
  | { action: 'change-task'; taskId: string; text?: string; acceptance?: string; name?: string | null; takenBack?: boolean }
  | { action: 'add-member'; member: UltrateamMemberInput }
  | { action: 'set-member'; name: string; model?: string | null; effort?: string | null; machineId?: string | null; instructions?: string | null }
  | { action: 'replace-member'; name: string; model?: string | null; effort?: string | null; machineId?: string | null }
  | { action: 'retire-member'; name: string };

/** One event of a team's board, as GET /api/ultrateam/[teamId]/events pages them. */
export type UltrateamEvent =
  | { topic: 'task' | 'review'; type: string; taskId: string | null; agentId: string | null; details: Record<string, unknown>; at: string }
  | { topic: 'message'; type: 'message_sent'; messageId: string; from: string; to: string; audience: 'direct' | 'team'; text: string; kind?: UltrateamViewMessage['kind']; replyTo?: string; groupId?: string; mentions?: string[]; taskId?: string; at: string }
  | { topic: 'message'; type: 'messages_read'; agentId: string; count: number; messageIds: string[]; at: string }
  | { topic: 'worker'; type: 'worker_state'; agentId: string; state: string; turns: number; reason?: string; error?: string; at: string }
  | { topic: 'team'; type: 'paused' | 'resumed'; at: string };

export interface UltrateamEventsPage {
  events: UltrateamEvent[];
  /** Give it as `after` for the next page. */
  cursor: string;
  /** More events wait after this page. */
  more: boolean;
}
