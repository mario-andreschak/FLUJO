/**
 * Read-only "chain chat" projection contract (issue #405).
 *
 * These types describe the ONLY conversation data the experimental chain-chat
 * page receives: recent chain topology plus one bounded, plain-text preview of
 * the latest displayable message per node. Full histories, tool payloads, model
 * context and provider errors are deliberately absent — the page is view-only
 * and must never become a second, weaker conversation-read path.
 */

/** Mirrors `SharedState['status']` plus the projected `'stopped'` state for user/workflow cancellations. */
export type ConversationChainNodeStatus =
  | 'running'
  | 'waiting'
  | 'awaiting_tool_approval'
  | 'paused_debug'
  | 'completed'
  | 'stopped'
  | 'error'
  | 'capped';

/** Hard cap on the message preview returned per node. */
export const CHAIN_MESSAGE_PREVIEW_MAX_CHARS = 240;

/** Bounded, plain-text projection of a node's latest displayable message. */
export interface ConversationChainMessagePreview {
  /** User, assistant, and compact tool activity can all anchor the preview. */
  role: 'user' | 'assistant' | 'tool';
  /** Whitespace-collapsed plain text, never HTML, never longer than the cap. */
  text: string;
  /** Friendly function name when the preview represents a tool call/result. */
  toolName?: string;
  /** Distinguishes a pending/invoked tool from its collapsed result marker. */
  toolKind?: 'call' | 'result';
  /** Consecutive invocations of the same tool represented by this preview. */
  repeatCount?: number;
  /** Message timestamp, 0 when the stored message has none. */
  timestamp: number;
  /** True when `text` was cut at the cap. */
  truncated: boolean;
}

export interface ConversationChainNode {
  id: string;
  title: string;
  /** Friendly Flow identity shown on the structural node when resolvable. */
  flowName?: string;
  status?: ConversationChainNodeStatus;
  /** True when the node's status is in the shared active allowlist. */
  active: boolean;
  createdAt: number;
  updatedAt: number;
  parentConversationId: string | null;
  rootConversationId: string | null;
  /** Number of displayable transcript steps, including tool calls/results. */
  messageCount?: number;
  /** Null when the conversation has no displayable message yet. */
  lastMessage: ConversationChainMessagePreview | null;
  /** True when the preview could not be resolved (oversized/unreadable snapshot). */
  previewUnavailable?: boolean;
}

export interface ConversationChainGraph {
  /** Id of the conversation at the top of this chain. */
  rootId: string;
  title: string;
  /** Most recent `updatedAt` across the chain's returned nodes. */
  updatedAt: number;
  activeNodeCount: number;
  /** Node count BEFORE the per-chain cap was applied. */
  totalNodeCount: number;
  /** True when nodes were dropped by the per-chain cap. */
  truncated: boolean;
  nodes: ConversationChainNode[];
}

export interface ConversationChainsResponse {
  chains: ConversationChainGraph[];
  /** Chain count BEFORE the chain cap was applied. */
  totalChains: number;
  /** True when chains were dropped by the chain cap. */
  truncated: boolean;
  /** The active-status allowlist actually used, so the UI can explain itself. */
  activeStatuses: string[];
  generatedAt: number;
}
