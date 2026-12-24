import type { NormalizedChatError } from './execution/errors';
import type { RecoveryRecord } from './execution/events';
import type { FlowInvocationSource } from './execution/invocation';

export const CONVERSATION_SUMMARY_VERSION = 11;

export type ConversationStatus =
  | 'running'
  | 'awaiting_tool_approval'
  | 'paused_debug'
  | 'completed'
  | 'error'
  | 'capped';

export type ConversationWaitingFor = 'question' | 'form' | 'approval' | 'decision';

export interface ConversationFolder {
  project: string;
  path: string;
  branch?: string | null;
}

export interface ConversationHelperCounts {
  total: number;
  working: number;
  waiting: number;
}

export interface ConversationSummary {
  id: string;
  title: string;
  flowId: string | null;
  status?: ConversationStatus;
  createdAt: number;
  updatedAt: number;
  lastUserMessageAt?: number | null;
  plannedExecutionId?: string | null;
  parentConversationId?: string | null;
  rootConversationId?: string | null;
  sessionKey?: string;
  sessionIdentity?: string;
  recovery?: RecoveryRecord;
  source?: FlowInvocationSource | null;
  personaOwned?: true;
  executionExtensionOwned?: true;
  personaArchived?: true;
  personaId?: string;
  personaBehaviorSlotKey?: string;
  activityId?: string;
  behaviorRevisionId?: string;
  waitingFor?: ConversationWaitingFor;
  waitingSince?: number;
  waitingText?: string;
  activity?: string;
  finishedAt?: number;
  helpers?: ConversationHelperCounts;
  folder?: ConversationFolder;
  ai?: string;
  agentName?: string;
  machine?: string;
  resumesAt?: number;
  deletedAt?: number;
  lastError?: {
    message: string;
    code?: string;
    errorClass?: NormalizedChatError['errorClass'];
  };
}

export interface ConversationMarks {
  pinned?: boolean;
  archivedAt?: number;
  snoozedUntil?: number;
  seenAt?: number;
}

export type ConversationMarksPatch = {
  [Key in keyof ConversationMarks]: ConversationMarks[Key] | null;
};

export interface ConversationListRow extends ConversationSummary {
  marks: ConversationMarks;
  unread: boolean;
}

export interface ConversationListQuery {
  view?: 'active' | 'archived' | 'deleted' | 'all';
  state?: ConversationStatus[];
  agent?: string;
  ai?: string;
  folder?: string;
  machine?: string;
  from?: number;
  to?: number;
  q?: string;
  limit?: number;
  cursor?: string;
}

export interface ConversationListResponse {
  groups: {
    needsYou: ConversationListRow[];
    working: ConversationListRow[];
  };
  rows: ConversationListRow[];
  nextCursor?: string;
  total: number;
  version: number;
}

export interface ConversationHelperNode extends ConversationSummary {
  children: ConversationHelperNode[];
}

export interface ConversationHelpersResponse {
  id: string;
  children: ConversationHelperNode[];
}

export type ConversationListChange =
  | { type: 'list:changed'; id: string; version: number }
  | { type: 'list:removed'; id: string; version: number };

export type ConversationListEvent =
  | { type: 'list:changed'; rows: ConversationListRow[]; version: number }
  | { type: 'list:removed'; ids: string[]; version: number }
  | { type: 'list:reset'; version: number };
