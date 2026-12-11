/** An Ultrateam as the chat's team card, the status tool and the Waves "FACTORY" view show it (#1706 step 5). */

export type UltrateamViewRole = 'lead' | 'builder' | 'reviewer';
export type UltrateamViewStatus = 'working' | 'paused' | 'finished' | 'stopped' | 'failed';

export interface UltrateamViewMember {
  name: string;
  role: UltrateamViewRole;
  /** working: a turn is running; waiting: no AI in use until the board has something for it. */
  state: 'working' | 'waiting' | 'done' | 'stopped';
  childConversationId: string;
  model?: string;
  /** Set for an outside Claude Code or Codex worker. */
  outside?: 'claude' | 'codex';
  turns: number;
  usage?: { inputTokens: number; outputTokens: number };
  lastError?: string;
  unread: number;
}

export interface UltrateamViewTask {
  taskId: string;
  title: string;
  assignee: string;
  reviewer: string;
  status: string;
  column: 'todo' | 'doing' | 'review' | 'done';
  parentTask?: string;
  /** "3 of 5 done" */
  checklist?: string;
  round?: number;
}

export interface UltrateamViewMessage {
  messageId: string;
  from: string;
  /** An agent id, "team" or "root" (the chat). */
  to: string;
  text: string;
  kind?: 'question' | 'answer' | 'progress' | 'blocker' | 'handoff';
  mentions?: string[];
  at: string;
}

export interface UltrateamView {
  teamId: string;
  conversationId: string;
  goal: string;
  status: UltrateamViewStatus;
  pausedBy?: 'person' | 'chat-stopped';
  createdAt: number;
  finishedAt?: number;
  result?: string;
  checklist?: string;
  members: UltrateamViewMember[];
  tasks: UltrateamViewTask[];
  messages: UltrateamViewMessage[];
}

export interface UltrateamSettings {
  /** Outside members (Claude Code or Codex) get full access to this computer: off unless the person switches it on. */
  outsideAllowed: boolean;
  /** The folder outside members work in when the proposal names none. */
  outsideFolder?: string;
}
