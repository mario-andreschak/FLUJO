import type { ReactNode } from 'react';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ExecutionEvent } from '@/shared/types/execution/events';

export type StepKind = 'read' | 'write' | 'run' | 'search' | 'ask' | 'helper' | 'app' | 'think';
export type StepState = 'working' | 'done' | 'failed';

export interface StepLine {
  id: string;
  kind: StepKind;
  toolName?: string;
  arguments?: string;
  startedAt: number;
  endedAt?: number;
  state: StepState;
  helperChat?: string;
  helperName?: string;
  children: StepLine[];
  error?: string;
}

export type TalkSlot =
  | { id: string; kind: 'question'; event: Extract<ExecutionEvent, { type: 'run:awaiting_question' }> }
  | { id: string; kind: 'approval'; event: Extract<ExecutionEvent, { type: 'run:awaiting_approval' }> }
  | { id: string; kind: 'files'; files: Array<{ path: string; status: string }> }
  | { id: string; kind: 'workflow'; event: Extract<ExecutionEvent, { type: 'workflow:update' }> }
  | { id: string; kind: 'app'; message: FlujoChatMessage };

export interface TurnWork {
  state: 'none' | 'working' | 'finished' | 'failed';
  startedAt?: number;
  endedAt?: number;
  steps: StepLine[];
  changedFiles: Array<{ path: string; status: string }>;
  error?: string;
}

export interface TalkTurn {
  id: string;
  startedAt: number;
  request?: FlujoChatMessage;
  answers: FlujoChatMessage[];
  work: TurnWork;
  slots: TalkSlot[];
  signature: string;
}

export interface TalkPage {
  id: string;
  messages: FlujoChatMessage[];
  events?: ExecutionEvent[];
  byteSize: number;
  before?: string;
  after?: string;
}

export type MessageAction =
  | 'copy'
  | 'edit'
  | 'go-back'
  | 'branch'
  | 'leave-out'
  | 'copy-link'
  | 'open-request';

export interface MessageActionRequest {
  action: MessageAction;
  message: FlujoChatMessage;
}

export interface ReadingPlace {
  messageId: string;
  offset: number;
}

export interface ReadingColumnProps {
  conversationId: string;
  pages: readonly TalkPage[];
  openMessage?: FlujoChatMessage;
  runEvents?: readonly ExecutionEvent[];
  seenMessageId?: string;
  seenAt?: number;
  initialReadingPlace?: ReadingPlace;
  expandedWork?: ReadonlySet<string>;
  totalMessages?: number;
  renderSlot?: (slot: TalkSlot) => ReactNode;
  onLoadBefore?: (cursor: string) => void | Promise<void>;
  onLoadAfter?: (cursor: string) => void | Promise<void>;
  onReadingPlace?: (place: ReadingPlace) => void;
  onToggleWork?: (turnId: string, open: boolean) => void;
  onMessageAction?: (request: MessageActionRequest) => void;
}

export type TalkTranslator = (
  key: string,
  values?: Record<string, string | number>,
) => string;
