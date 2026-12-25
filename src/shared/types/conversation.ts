import type { OpenAI } from 'openai';
import type { ChatMessage } from '@/shared/chatAttachments/apiContent';
import type { McpAppModelContextMap } from './chat';
import type { DebuggerStateView } from './execution/debuggerState';
import type { NormalizedChatError } from './execution/errors';
import type { PendingInputSnapshot, RecoveryRecord } from './execution/events';
import type { ConversationContextInfo } from './model/contextUsage';
import type { ConversationModelOverrides } from './model/overrides';

/** What GET /v1/chat/conversations/{id} says about one chat. */
export interface Conversation {
  id: string;
  title: string;
  messages: ChatMessage[];
  /** Bounded initial hydration metadata. Full durable history is opt-in. */
  transcriptWindow?: {
    truncated: boolean;
    loadedCount: number;
    totalCount: number;
    source: 'snapshot' | 'durable-log';
  };
  flowId: string | null;
  /** Currently bound model id for Quick Chat conversations. */
  quickChatModelId?: string;
  /** Per-conversation generation overrides (Quick Chat composer controls). */
  modelOverrides?: ConversationModelOverrides;
  /** Trusted-local Persona target/attribution. Drafts expose only personaId. */
  personaId?: string;
  /** User-selected Main role (`primary`) or named Persona Behavior. */
  personaBehaviorSlotKey?: string;
  activityId?: string;
  behaviorRevisionId?: string;
  /** Read-only retained evidence after Persona identity anonymization. */
  personaArchived?: true;
  requireApproval?: boolean;
  createdAt: number;
  updatedAt: number;
  status?: 'running' | 'awaiting_tool_approval' | 'paused_debug' | 'completed' | 'error' | 'capped';
  /** Additive durable cancellation/interruption/failure metadata (issue #355). */
  recovery?: RecoveryRecord;
  pendingInputs?: PendingInputSnapshot;
  parentConversationId?: string | null;
  rootConversationId?: string | null;
  /** Node where execution currently sits (server truth). May reference a node
   *  of a previously selected flow after a flow switch — validate before use. */
  currentNodeId?: string;
  /** Aggregated token totals for the conversation (accumulated by the backend). */
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    costUsd?: number;
    /** Cache RE-READ tokens (subset of promptTokens) — shown as "cached", not fresh (#87). */
    cacheReadTokens?: number;
    /** Cache-write tokens (subset of promptTokens) — fresh, but called out separately. */
    cacheWriteTokens?: number;
    /** Model calls whose AI server sent no token counts; shown as "not reported", not 0. */
    unreportedCalls?: number;
    byNode?: Record<string, {
      promptTokens: number;
      completionTokens: number;
      totalTokens: number;
      costUsd?: number;
      cacheReadTokens?: number;
      cacheWriteTokens?: number;
      unreportedCalls?: number;
    }>;
  };
  /** Latest individual model request and effective runtime window, when known. */
  contextInfo?: ConversationContextInfo;
  /** Latest persisted future-turn context from each MCP App View. */
  mcpAppContexts?: McpAppModelContextMap;
  /** Issue #383: normalized terminal error, present when status === 'error'.
   *  Served by GET /v1/chat/conversations/[id] so the message + code survive
   *  a reload. */
  lastError?: NormalizedChatError;
  /** The calls a person still has to decide on, while status === 'awaiting_tool_approval'. */
  pendingToolCalls?: OpenAI.ChatCompletionMessageFunctionToolCall[];
}

export interface ChatApiResponse extends Partial<Conversation> {
  /** Set when nothing goes on in the chat after an answer: it came late, or a team asked for it (#1965). */
  chat_status?: Conversation['status'];
  /** Someone answered or stopped this before, and that counts. */
  repeat?: boolean;
  conversation_id?: string;
  pendingToolCalls?: OpenAI.ChatCompletionMessageFunctionToolCall[];
  debugState?: DebuggerStateView;
  error?: { message?: string };
  lastResponse?: DebuggerStateView['lastResponse'];
}

/** What GET /v1/chat/conversations says about each chat. */
export interface ConversationOverview {
  id: string;
  title: string;
  flowId: string | null;
  /** Currently bound model id for Quick Chat conversations (returned by PATCH). */
  quickChatModelId?: string;
  /** Per-conversation generation overrides (returned by PATCH). */
  modelOverrides?: ConversationModelOverrides;
  /** Trusted-local Persona target/attribution. Drafts expose only personaId. */
  personaId?: string;
  /** User-selected Main role (`primary`) or named Persona Behavior. */
  personaBehaviorSlotKey?: string;
  activityId?: string;
  behaviorRevisionId?: string;
  /** Read-only retained evidence after Persona identity anonymization. */
  personaArchived?: true;
  createdAt: number;
  updatedAt: number;
  /** Timestamp of the most recent user-role message; used for sidebar sort.
   *  Optional/null for legacy conversations (falls back to updatedAt). */
  lastUserMessageAt?: number | null;
  status?: 'running' | 'awaiting_tool_approval' | 'paused_debug' | 'completed' | 'error' | 'capped'; // 'capped' = graceful landing at turn cap (#253)
  /** The chat stands still until its AI takes work again, and goes on by itself then. */
  resumesAt?: number;
  recovery?: RecoveryRecord;
  /** Durable invocation origin recorded by runFlow. New UI-created
   *  conversations are seeded as `chat`; optional for legacy records. */
  source?: DebuggerStateView['source'] | null;
  /** Id of the scheduler planned-execution that originated this conversation
   *  (issue #181). Persisted on SharedState (#113); exposed read-only so the
   *  sidebar can group conversations by their Wave. null/undefined for ad-hoc
   *  chat/API conversations. */
  plannedExecutionId?: string | null;
  /** Conversation that spawned this one (subflow child conversations) -- issue
   *  #182. Absent/null => this conversation is a chain root. Used by the
   *  sidebar's "by chain" grouping to nest children under their parent. */
  parentConversationId?: string | null;
  /** Top-level conversation of this chain (computed at creation) -- issue #182.
   *  Lets the sidebar bucket a whole chain by its root in O(1). */
  rootConversationId?: string | null;
  /** Resolved display key for a persisted keyed child session. */
  sessionKey?: string;
  /** Internal stable correlation identity; never rendered in the chat UI. */
  sessionIdentity?: string;
  /** Issue #383: COMPACT error projection (message/code/class only, no
   *  redacted provider details/stack) so the sidebar's bulk listing stays
   *  small. Present when status === 'error'. */
  lastError?: { message: string; code?: string; errorClass?: NormalizedChatError['errorClass'] };
}
