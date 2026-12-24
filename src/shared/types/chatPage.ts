import type { FlujoChatMessage, McpAppModelContextMap } from './chat';
import type { ExecutionEvent, RecoveryRecord } from './execution/events';

export type ChatState = 'needs-you' | 'working' | 'paused' | 'done' | 'failed';
export type ChatWaitingFor = 'question' | 'form' | 'approval' | 'decision';
export type ChatRunStatus =
  | 'running'
  | 'awaiting_tool_approval'
  | 'paused_debug'
  | 'completed'
  | 'error'
  | 'capped';

export interface ConversationListItem {
  id: string;
  title: string;
  flowId: string | null;
  createdAt: number;
  updatedAt: number;
  lastUserMessageAt?: number | null;
  status?: ChatRunStatus;
  recovery?: RecoveryRecord;
  source?: 'chat' | 'api' | 'schedule' | 'subflow' | 'meeting' | null;
  plannedExecutionId?: string | null;
  parentConversationId?: string | null;
  rootConversationId?: string | null;
  sessionKey?: string;
  waitingFor?: ChatWaitingFor;
  waitingSince?: number;
  waitingText?: string;
  activity?: string;
  finishedAt?: number;
  helpers?: {
    total: number;
    working: number;
    waiting: number;
  };
  folder?: {
    path: string;
    name: string;
    branch?: string;
  };
  ai?: string;
  agentName?: string;
  machine?: string;
  resumesAt?: number;
  pinned?: boolean;
  archivedAt?: number;
  seenAt?: number;
}

export function chatStateOf(row: ConversationListItem): ChatState {
  if (row.waitingFor === 'decision' && (
    row.status === 'error'
    || row.recovery?.classification === 'permanent_failure'
    || row.recovery?.manualActionRequired === true
  )) return 'failed';
  if (row.waitingFor !== undefined) return 'needs-you';
  if (row.resumesAt !== undefined || row.status === 'paused_debug' || row.recovery?.classification === 'paused') {
    return 'paused';
  }
  if (row.status === 'running' || row.status === 'awaiting_tool_approval'
    || row.recovery?.classification === 'running' || row.recovery?.classification === 'retryable_failure') {
    return 'working';
  }
  if (row.status === 'error' || row.recovery?.classification === 'permanent_failure') return 'failed';
  return 'done';
}

export function isUnread(row: ConversationListItem): boolean {
  const changedAt = Math.max(row.finishedAt ?? Number.NEGATIVE_INFINITY, row.waitingSince ?? Number.NEGATIVE_INFINITY);
  return changedAt > (row.seenAt ?? 0);
}

export interface ChatListResponse {
  groups: {
    needsYou: number;
    working: number;
  };
  rows: ConversationListItem[];
  nextCursor?: string;
  total: number;
  version: number;
}

export interface ChatSetup {
  answerer: {
    kind: 'ai' | 'agent' | 'memory' | 'choice';
    id: string;
    name: string;
    version?: string;
  };
  instructions?: string;
  apps: Array<{
    server: string;
    tools?: string[];
  }>;
  folder?: {
    path: string;
    name: string;
    branch?: string;
  };
  level: 'ask' | 'matters' | 'never';
  options?: {
    effort?: string;
    speed?: string;
    startAt?: string;
  };
  newerVersion?: boolean;
}

export type StepKind = 'read' | 'write' | 'run' | 'search' | 'ask' | 'helper' | 'app' | 'think';
export type StepState = 'waiting' | 'working' | 'done' | 'failed';

export interface StepLine {
  id: string;
  kind: StepKind;
  text: string;
  values: Record<string, string | number>;
  startedAt: number;
  endedAt?: number;
  state: StepState;
  helperChat?: string;
  toolCallId?: string;
}

export interface StepToolCall {
  id: string;
  name: string;
  arguments?: unknown;
  startedAt: number;
  endedAt?: number;
  state?: StepState;
  helperChat?: string;
  toolCallId?: string;
}

const stepKinds: Array<[StepKind, RegExp]> = [
  ['think', /think|reason|plan/i],
  ['helper', /helper|subflow|agent|delegate/i],
  ['ask', /ask|question|elicitation|approval/i],
  ['search', /search|find|grep|query/i],
  ['write', /write|edit|create|delete|remove|patch|move|rename/i],
  ['read', /read|get|list|open|inspect/i],
  ['run', /run|exec|shell|bash|command|test|build/i],
];

function stepTarget(value: unknown): string {
  if (typeof value === 'string') {
    try {
      return stepTarget(JSON.parse(value));
    } catch {
      return value;
    }
  }
  if (!value || typeof value !== 'object') return '';
  const input = value as Record<string, unknown>;
  for (const key of ['path', 'file', 'command', 'query', 'prompt', 'url', 'name']) {
    if (typeof input[key] === 'string') return input[key];
  }
  return '';
}

export function stepLineOf(toolCall: StepToolCall): StepLine {
  const kind = stepKinds.find(([, pattern]) => pattern.test(toolCall.name))?.[0] ?? 'app';
  const target = stepTarget(toolCall.arguments);
  return {
    id: toolCall.id,
    kind,
    text: `chat.step.${kind}`,
    values: {
      name: toolCall.name,
      target: target || toolCall.name,
    },
    startedAt: toolCall.startedAt,
    ...(toolCall.endedAt !== undefined ? { endedAt: toolCall.endedAt } : {}),
    state: toolCall.state ?? (toolCall.endedAt === undefined ? 'working' : 'done'),
    ...(toolCall.helperChat ? { helperChat: toolCall.helperChat } : {}),
    ...(toolCall.toolCallId ? { toolCallId: toolCall.toolCallId } : {}),
  };
}

export interface FileReference {
  id: string;
  name: string;
  size?: number;
  mimeType?: string;
  uri?: string;
  href?: string;
}

export interface SendMessage {
  clientId: string;
  text: string;
  files?: FileReference[];
  when: 'now' | 'after';
  setup?: ChatSetup;
  skills?: string[];
  appContexts?: McpAppModelContextMap;
}

export interface OutboxEntry {
  clientId: string;
  text: string;
  files?: FileReference[];
  when: 'now' | 'after';
  state: 'waiting' | 'delivered' | 'failed';
  reason?: string;
  acceptedAt: number;
}

export interface MatterAction {
  id: string;
  kind: string;
  label: string;
}

export interface Matter {
  id: string;
  kind: 'question' | 'form' | 'approval' | 'decision' | 'task' | 'ticket';
  source: 'chat' | 'automation' | 'persona' | 'meeting' | 'machine';
  chat: string;
  helper?: string;
  title: string;
  text: string;
  why?: string;
  options?: unknown[];
  schema?: Record<string, unknown>;
  actions: MatterAction[];
  askedAt: number;
}

export interface MatterAnswer {
  action: string;
  value?: unknown;
}

export interface ChatSnapshot {
  row: ConversationListItem;
  setup: ChatSetup;
  messages: FlujoChatMessage[];
  before?: string;
  after?: string;
  open?: {
    message: FlujoChatMessage;
  };
  run?: {
    id: string;
    startedAt: number;
    steps: StepLine[];
    retryAt?: number;
    resumesAt?: number;
  };
  outbox: OutboxEntry[];
  matters: Matter[];
  seq: number;
  seen?: {
    messageId: string;
    at: number;
  };
}

export interface MessagePage {
  messages: FlujoChatMessage[];
  before?: string;
  after?: string;
}

export interface DraftFile {
  id: string;
  name: string;
  size: number;
  type: string;
  bytes?: Uint8Array;
  reference?: FileReference;
}

export interface ChatDraft {
  chat: string;
  text: string;
  files: DraftFile[];
  setup?: ChatSetup;
  updatedAt: number;
  writerId: string;
}

export interface ChatProblem {
  key: string;
  values?: Record<string, string | number>;
  detail?: string;
}

export type ChatPageStreamEvent =
  | {
      type: 'list';
      data: {
        version: number;
        rows: ConversationListItem[];
        removed: string[];
      };
    }
  | {
      type: 'list-reset';
      data: Record<string, never>;
    }
  | {
      type: 'matters';
      data: {
        version: number;
        opened: Matter[];
        closed: string[];
      };
    }
  | {
      type: 'chat';
      data: ExecutionEvent;
    }
  | {
      type: 'chat-reset';
      data: {
        reason: string;
      };
    }
  | {
      type: 'outbox';
      data: {
        chat: string;
        entries: OutboxEntry[];
      };
    }
  | {
      type: 'ping';
      data: Record<string, never>;
    };
