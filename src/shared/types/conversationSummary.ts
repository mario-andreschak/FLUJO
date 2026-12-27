import type { Person } from './accounts';
import type { BroughtIn } from './broughtChats';
import type { ChatRunStatus, ConversationListItem } from './chatPage';
import type { ChangedFileInTalk } from './earlierFiles';
import type { RecoveryRecord } from './execution/events';
import type { FlowInvocationSource } from './execution/invocation';

/**
 * Persisted conversation-list sidecar version, shared by its writer and recovery.
 * Version 16 says for which person a chat was at work last. Sidecars of other versions are shown until their chat has
 * been read again.
 */
export const CONVERSATION_SUMMARY_VERSION = 16;

export type ConversationStatus = ChatRunStatus;

/** Where a meeting began: the id of the chat or the meeting, or the name of the machine. */
export type MeetingOrigin = { chat: string } | { machine: string };

/** Where a chat began that a person made out of another one: that chat with its name then, and its last message that was taken along. */
export interface BranchOf {
  chat: string;
  title: string;
  upTo: string;
}

/**
 * The chat goes on where a message of `chat` was corrected. All chats with the same `first` are versions of that one
 * chat. `message`: what stands here in place of the message `replaces`. `again`: the same words, to get another answer.
 */
export interface VersionOf {
  first: string;
  chat: string;
  replaces: string;
  message?: string;
  again?: true;
  /** Files changed by the answer that is being asked again. */
  answerAgainFiles?: ChangedFileInTalk[];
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
  /** A run of an automation in which a person went on. */
  hasPerson?: true;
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
  isMemoryUpkeep?: true;
  isTry?: true;
  activityId?: string;
  behaviorRevisionId?: string;
  waitingFor?: ConversationListItem['waitingFor'];
  waitingSince?: number;
  waitingText?: string;
  resumesAt?: number;
  /** It has ended, and an agent has not heard yet what it came to. */
  owesResult?: true;
  waitingAbout?: ConversationListItem['waitingAbout'];
  finishedAt?: number;
  folder?: ConversationListItem['folder'];
  ai?: string;
  agentName?: string;
  machine?: string;
  /** The chat of a meeting: up to which of its events it stands here. */
  meetingHeardUpTo?: number;
  meetingFrom?: MeetingOrigin;
  lastError?: ConversationListItem['lastError'];
  broughtIn?: BroughtIn;
  branchOf?: BranchOf;
  versionOf?: VersionOf;
  author?: Person;
  /** The person it was at work for last, in a FLUJO with several people. */
  startedBy?: string;
}
