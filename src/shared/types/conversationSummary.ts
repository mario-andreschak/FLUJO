import type { ChatRunStatus, ConversationListItem } from './chatPage';
import type { NormalizedChatError } from './execution/errors';
import type { RecoveryRecord } from './execution/events';
import type { FlowInvocationSource } from './execution/invocation';

/**
 * Persisted conversation-list sidecar version, shared by its writer and recovery.
 * Version 12 adds the meeting a chat belongs to. Sidecars of
 * other versions are shown until their chat has been read again.
 */
export const CONVERSATION_SUMMARY_VERSION = 12;

export type ConversationStatus = ChatRunStatus;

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
  waitingFor?: ConversationListItem['waitingFor'];
  waitingSince?: number;
  waitingText?: string;
  waitingAbout?: ConversationListItem['waitingAbout'];
  finishedAt?: number;
  folder?: ConversationListItem['folder'];
  ai?: string;
  agentName?: string;
  machine?: string;
  /** The chat of a meeting: up to which of its events it stands here. */
  meetingHeardUpTo?: number;
  lastError?: {
    message: string;
    code?: string;
    errorClass?: NormalizedChatError['errorClass'];
  };
}
