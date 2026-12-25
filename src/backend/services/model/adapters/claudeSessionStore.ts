/**
 * Per-(conversation, node) Claude Agent SDK session registry (issue #154).
 *
 * BACKGROUND. By default the Claude Subscription adapter spawns a fresh
 * `query()` (a new `claude` subprocess, no `resume`) for every node call and
 * re-sends the ENTIRE prior conversation flattened into one user message (see
 * `buildUserMessage` in claudeSubscriptionAdapter.ts). Only the `systemPrompt` +
 * tool definitions form a cacheable prefix, so cumulative input grows ~O(n^2)
 * with conversation length. The efficient fix is to REUSE the SDK session across
 * turns of the same single-node Flow via the SDK's `resume` option
 * (`options.resume?: string` loads a persisted session's history) and send only
 * the per-turn delta. That fix is wired through this registry and is on for
 * every full-history Claude subscription node (#1449).
 *
 * WHY A REGISTRY. A session is only safe to resume while the reusable prefix is
 * stable: each Process/MCP node has its OWN systemPrompt + tool set, so the key
 * must be `(conversationId, nodeId)`, and the entry must be invalidated the
 * moment the resolved system prompt or tool list changes, or the client-side
 * conversation history is pruned/diverges from what the session last saw, or the
 * run errors / hands off (each starts fresh context).
 *
 * SCOPE OF THIS MODULE. Workspace-scoped durable metadata with content and
 * accounting checkpoints and process/session leases. The adapter READS it (to
 * decide whether to `resume` this turn) and WRITES it (recording the captured
 * session id + watermark after a successful run). The actual send-path behaviour
 * change lives in the adapter (`CompletionInput.sessionResume`); this module
 * stays behaviour-agnostic.
 */

import { getCurrentWorkspace } from '@/utils/workspace';
import { createHash } from 'crypto';
import { loadClaudeSessions, saveClaudeSession, removeClaudeSession, acquireDurableClaudeSession, sessionValueHash, canonicalSessionValue, CLAUDE_SESSION_TTL_MS } from './claudeSessionPersistence';
import type { ClaudeUsageCheckpoint } from './claudeUsageTracker';
import type { ClaudeTranscriptCheckpoint } from './claudeSessionPersistence';
import { MESSAGE_NORMALIZATION_POLICY_VERSION } from './messageNormalization';

/** A session the adapter may be able to resume on a later turn. */
export interface StoredSession {
  /** SDK session UUID captured from the run's system/result messages. */
  sessionId: string;
  /** Hash of the reusable prefix (systemPrompt + tool set) the session was built with. */
  prefixHash: string;
  /**
   * How many conversation messages the session's persisted history reflects —
   * the run's INPUT messages PLUS everything the SDK generated that turn (which
   * the caller appends to the conversation verbatim). The next turn's delta is
   * exactly `messages.slice(seenMessageCount)`. Also used to detect divergence:
   * a current history SHORTER than this means the client pruned/reset it, so the
   * session can no longer be safely resumed.
   */
  seenMessageCount: number;
  /** Number of contiguous leading system messages when this watermark was recorded. */
  leadingSystemMessageCount: number;
  /** Last time this entry was written (for TTL/eviction bookkeeping). */
  updatedAt: number;
  /** Provider-visible consumed history, excluding the authoritative leading system block. */
  historyHash?: string;
  usageCheckpoint?: ClaudeUsageCheckpoint;
  transcriptCheckpoint?: ClaudeTranscriptCheckpoint;
}

/** Details needed to record/refresh a session entry. */
export interface SessionObservation {
  sessionId: string;
  prefixHash: string;
  seenMessageCount: number;
  leadingSystemMessageCount: number;
  historyHash?: string;
  usageCheckpoint?: ClaudeUsageCheckpoint;
  transcriptCheckpoint?: ClaudeTranscriptCheckpoint;
}

// Process-memory registry, keyed by `${conversationId}::${nodeId}`. Mirrors the
// existing global-map pattern used elsewhere in the backend (e.g. the MCP
// clients map). One entry per (conversation, node); overwritten in place, so it
// stays small. Entries are dropped on error/handoff/divergence (see below); a
// broader end-of-conversation eviction is a Phase-1 follow-up.
const sessionsByWorkspace = new Map<string, Promise<Map<string, StoredSession>>>();

function sessions(): Promise<Map<string, StoredSession>> {
  const workspace = getCurrentWorkspace();
  let value = sessionsByWorkspace.get(workspace);
  if (!value) {
    value = loadClaudeSessions();
    sessionsByWorkspace.set(workspace, value);
  }
  return value;
}

/** Stable registry key for a conversation's node. */
export function sessionKey(conversationId: string, nodeId: string): string {
  return JSON.stringify([conversationId, nodeId]);
}

/**
 * Hash the reusable prefix: the system prompt plus the node's tool set. Tool
 * names are sorted so the hash is order-independent — the same tools in any
 * order describe the same reusable session (prefix byte-stability for caching is
 * a separate concern handled at send time). Any change to the system prompt or
 * the set of tools yields a different hash, which invalidates reuse.
 */
export function computePrefixHash(
  systemPrompt: string | undefined,
  toolDefinitions: readonly unknown[],
  configuration: Record<string, unknown> = {},
): string {
  return sessionValueHash({ version: 2, projection: MESSAGE_NORMALIZATION_POLICY_VERSION,
    systemPrompt: configuration.systemPromptPolicy === 'per-turn' ? undefined : systemPrompt ?? '',
    tools: toolDefinitions.map(canonicalSessionValue).sort(), configuration });
}

/** Ignores transport ids/timestamps; retains content, tool identity, media and ordering. */
/** The message fields a session's history hash covers. */
export interface SessionHistoryMessage {
  role: string;
  content?: unknown;
  tool_calls?: unknown;
  tool_call_id?: unknown;
  name?: unknown;
  media?: unknown;
}

export function computeHistoryHash(messages: readonly SessionHistoryMessage[], leadingSystems = 0): string {
  const hash = createHash('sha256').update('claude-history-v2\0');
  for (let index = leadingSystems; index < messages.length; index++) {
    const message = messages[index];
    hash.update(canonicalSessionValue({ role: message.role, content: message.content ?? null,
      tool_calls: message.tool_calls, tool_call_id: message.tool_call_id, name: message.name, media: message.media }));
    hash.update('\0');
  }
  return hash.digest('hex');
}

/**
 * Return a session that can be safely resumed for this call, or `undefined` when
 * the caller must fall back to a fresh full-flatten run. Reuse is allowed only
 * when an entry exists AND its prefix still matches AND the current conversation
 * is not shorter than what the session last saw (a shorter history means the
 * client pruned/reset it, so the persisted session would diverge), and the
 * contiguous leading system-message count has not changed. The latter protects
 * the positional watermark from future context transformations that alter the
 * message-array head. Entries missing this metadata are treated as stale.
 * `onMiss` learns why a stored session cannot be continued (#1096), so the
 * request record says why a turn started a new session.
 */
export async function findReusableSession(
  key: string,
  prefixHash: string,
  currentMessages: readonly SessionHistoryMessage[],
  currentLeadingSystemMessageCount: number,
  onMiss?: (reason: SessionReuseMiss) => void,
): Promise<StoredSession | undefined> {
  const miss = (reason: SessionReuseMiss): undefined => { onMiss?.(reason); return undefined; };
  const existing = (await sessions()).get(key);
  if (!existing) return miss('no-session');
  if (Date.now() - existing.updatedAt > CLAUDE_SESSION_TTL_MS) { await invalidateSession(key); return miss('expired'); }
  if (existing.prefixHash !== prefixHash) return miss('instructions-tools-or-settings-changed');
  if (existing.leadingSystemMessageCount === undefined) return miss('outdated-record');
  if (existing.leadingSystemMessageCount !== currentLeadingSystemMessageCount) return miss('leading-system-messages-changed');
  const currentMessageCount = currentMessages.length;
  if (currentMessageCount < existing.seenMessageCount) return miss('history-shrank');
  if (!existing.historyHash
    || existing.historyHash !== computeHistoryHash(currentMessages.slice(0, existing.seenMessageCount), currentLeadingSystemMessageCount)) {
    return miss('history-changed');
  }
  return existing;
}

/** Read-only check whether a fresh Claude session checkpoint matches this durable history prefix. */
export async function canResumeClaudeHistory(
  key: string,
  currentMessages: readonly SessionHistoryMessage[],
  currentLeadingSystemMessageCount: number,
  now = Date.now(),
): Promise<boolean> {
  const existing = (await sessions()).get(key);
  if (!existing) return false;
  if (now - existing.updatedAt > CLAUDE_SESSION_TTL_MS) return false;
  if (existing.leadingSystemMessageCount === undefined || existing.leadingSystemMessageCount !== currentLeadingSystemMessageCount) return false;
  if (currentMessages.length <= existing.seenMessageCount) return false;
  if (!existing.historyHash) return false;
  return existing.historyHash === computeHistoryHash(currentMessages.slice(0, existing.seenMessageCount), currentLeadingSystemMessageCount);
}

/** Why `findReusableSession` found nothing to continue. */
export type SessionReuseMiss = 'no-session' | 'expired' | 'instructions-tools-or-settings-changed' | 'outdated-record'
  | 'leading-system-messages-changed' | 'history-shrank' | 'history-changed';

/** Record (or refresh) the session for a key after a successful run. */
export async function recordSession(key: string, observation: SessionObservation): Promise<void> {
  const entry = { ...observation, updatedAt: Date.now() };
  (await sessions()).set(key, entry);
  await saveClaudeSession(key, entry);
}

/** Drop the session for a key (on error, handoff, or detected divergence). */
export async function invalidateSession(key: string): Promise<void> {
  (await sessions()).delete(key);
  await removeClaudeSession(key);
}

/** Current number of tracked sessions (diagnostics/tests). */
export async function sessionCount(): Promise<number> {
  return (await sessions()).size;
}

/** Test-only: start the current workspace with an empty registry. */
export function _clearAllSessionsForTests(): void {
  sessionsByWorkspace.set(getCurrentWorkspace(), Promise.resolve(new Map()));
}

/** Test-only restart simulation: forget memory without erasing durable metadata. */
export function _reloadClaudeSessionsForTests(): void { sessionsByWorkspace.clear(); }

const sessionTails = new Map<string, Promise<void>>();
/** Serialize complete invocations, including prompt configuration and accounting. */
export async function acquireClaudeSession(key: string, signal?: AbortSignal): Promise<() => Promise<void>> {
  const scope = JSON.stringify([getCurrentWorkspace(), key]);
  // eslint-disable-next-line flujo/queue-through-helper -- the turn is held until it is given back, and who waits can leave
  const previous = sessionTails.get(scope) ?? Promise.resolve();
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const tail = previous.then(() => held);
  sessionTails.set(scope, tail);
  let onAbort: (() => void) | undefined;
  const cancelled = new Promise<never>((_, reject) => {
    onAbort = () => reject(new Error('Claude session wait cancelled.'));
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
  });
  try { await Promise.race([previous, cancelled]); }
  catch (error) { void previous.then(release); throw error; }
  finally { if (onAbort) signal?.removeEventListener('abort', onAbort); }
  let releaseDurable: () => Promise<void>;
  try { releaseDurable = await acquireDurableClaudeSession(key, signal); }
  catch (error) { release(); throw error; }
  // Refresh after obtaining the file lease, so another backend's successful
  // checkpoint cannot be shadowed by an older process-memory observation.
  if (process.env.NODE_ENV !== 'test' || process.env.FLUJO_TEST_CLAUDE_SESSION_DIR) sessionsByWorkspace.delete(getCurrentWorkspace());
  let released = false;
  return async () => {
    if (released) return;
    released = true;
    try { await releaseDurable(); } finally { release(); }
    void tail.then(() => { if (sessionTails.get(scope) === tail) sessionTails.delete(scope); });
  };
}
