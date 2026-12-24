'use client';

import { createLogger } from '@/utils/logger';
import type { RunResourceEntry } from '@/shared/types/runResources';
import type { ExecutionEvent } from '@/shared/types/execution/events';
import { EXECUTION_STREAM_CONTROL_EVENT, parseExecutionStreamControl, type ExecutionStreamControl } from '@/shared/types/execution/streamControl';
import type {
  Attachment,
  ChatMessage,
  Conversation,
  ConversationListItem,
  ChatApiResponse,
} from '@/frontend/components/Chat';
import type { Flow } from '@/shared/types/flow';
import type { ConversationModelOverrides } from '@/shared/types/model/overrides';
import type { ConversationChainsResponse } from '@/shared/types/conversationChain';
import type { WirePreviewResponse } from '@/shared/types/execution/modelInput';
import type { ManualCompactionResponse } from '@/shared/types/contextCompaction';
import type { ChatGoal, ChatGoalAction, ChatGoalResponse, ChatGoalUpdate } from '@/shared/types/chatGoal';
import type { ChatListQuery, ChatSearchAnswer } from '@/shared/types/chatPage';
import type { ModelTurnSnapshot, ModelTurnTimelineResponse } from '@/shared/types/modelTurn';
import { pause, RETRY_AFTER_MS } from '@/frontend/utils/uploadInParts';
import type { StoredAttachmentFile } from '@/shared/chatAttachments/limits';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { HumanAnswer } from '@/utils/shared/humanStep';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { readModelTurnInspection, type ModelTurnInspection } from './modelTurnInspection';

// Create a logger instance for this file
const log = createLogger('frontend/services/chat/index');

const PRESSURE_RETRY_DELAYS_MS = [250, 1000, 3000];

/** GET with a short retry when the server reports momentary pressure (429/503),
 * so a busy moment does not surface as a chat that failed to load. */
async function getWithPressureRetry(url: string, signal?: AbortSignal): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const response = signal ? await fetch(url, { signal }) : await fetch(url);
    const delay = PRESSURE_RETRY_DELAYS_MS[attempt];
    if ((response.status !== 429 && response.status !== 503) || delay === undefined || signal?.aborted) return response;
    const retryAfter = Number(response.headers?.get?.('Retry-After'));
    const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 5000) : delay;
    log.debug('Retrying a pressured read', { status: response.status, attempt: attempt + 1 });
    await new Promise<void>(resolve => {
      const timer = setTimeout(done, wait);
      function done() { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); }
      signal?.addEventListener('abort', done, { once: true });
    });
    if (signal?.aborted) return response;
  }
}

/**
 * Error thrown by chatService when the backend responds with a non-2xx status.
 * Carries the HTTP status and parsed body so callers can branch on e.g. 404
 * or surface the server's `error` message (mirrors how the component used to
 * read `axios` error responses).
 */
export class ChatApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  constructor(message: string, status: number, body: unknown) {
    super(message);
    this.name = 'ChatApiError';
    this.status = status;
    this.body = body;
  }
}

// Payload accepted by POST /v1/chat/conversations
export interface CreateConversationPayload {
  id: string;
  title: string;
  flowId: string | null;
  createdAt: number;
  updatedAt: number;
  /** Quick-Chats (issue #61): seed an in-memory flow snapshot onto the new
   *  conversation instead of referencing a stored flow. `flowId` is the
   *  snapshot's id (quickchat-<id>). */
  flowSnapshot?: Flow;
  /** Strict-local, non-authoritative target for a fresh Persona chat. */
  personaTargetId?: string;
  /** `primary` selects the Persona's Main role; another key selects a named Behavior. */
  personaBehaviorSlotKey?: string;
}

// Handlers for the live execution event stream (SSE).
export interface EventStreamHandlers {
  onEvent: (event: ExecutionEvent) => void;
  /** Source is closed before this callback. Reload an authoritative snapshot,
   * then create a fresh subscription; never treat a reset as an execution ACK. */
  onReset?: (control: ExecutionStreamControl) => void;
  onOpen?: () => void;
  onError?: (err: Event) => void;
  /** The browser gave up and will not reconnect (for example a refused
   * reconnect). Recover from a snapshot like after a reset. */
  onClosed?: () => void;
}

export interface EventReplayOptions {
  /** Rebuild run controls/lanes without replaying the transcript payload. */
  activityOnly?: boolean;
}

export interface RevertPreview {
  messageId: string;
  previewId: string;
  files: Array<{ path: string; status: string }>;
  diff: string;
  truncated: boolean;
  fileRestoreAvailable: boolean;
  fileRestoreUnavailableReason?:
    | 'no-snapshotted-file-changes'
    | 'multiple-roots'
    | 'unsafe-path';
  /** The selected message and every displayed message after it. */
  chatMessageCount: number;
}

export type RestoreMode = 'chat-and-files' | 'files-only' | 'chat-only';

export interface ConversationPage {
  items: ConversationListItem[];
  /** Saved pins and their descendants, independent of the regular page cursor. */
  pinnedItems?: ConversationListItem[];
  total: number;
  hasMore: boolean;
  nextCursor?: string;
}

export interface ConversationPageQuery {
  pinnedIds?: string[];
  limit?: number;
  cursor?: string;
  search?: string;
  dimension?: 'title' | 'content';
  origin?: 'chat' | 'schedule' | 'subflow' | 'meeting';
  /** Exact resolved session-key match. Session keys must not contain secrets. */
  sessionKey?: string;
  /** Return only transitive descendants of this conversation. */
  descendantsOf?: string;
  /** Cancels both the current page request and any all-pages traversal. */
  signal?: AbortSignal;
}

export interface SubflowRecoveryOptions {
  conversationId: string;
  parentConversationId?: string;
  invocationId?: string;
  laneId?: string;
  hasRecoverableFamily: boolean;
  incompleteSiblingCount: number;
  deepestFailedCount: number;
  canRetryBranch: boolean;
  canRetrySiblings: boolean;
  canRetryDeepest: boolean;
}

export type SubflowRecoveryScope = 'branch' | 'siblings' | 'deepest';

export interface SubflowRecoveryResult {
  scope: SubflowRecoveryScope;
  startedConversationIds: string[];
  completedConversationIds: string[];
  failed: Array<{ conversationId: string; error: string }>;
}

const BASE = '/v1/chat/conversations';
function attachStreamControl(es: EventSource, handlers: EventStreamHandlers): void {
  let resetting = false;
  es.addEventListener(EXECUTION_STREAM_CONTROL_EVENT, event => {
    try {
      const control = parseExecutionStreamControl(JSON.parse((event as MessageEvent<string>).data));
      if (!control || resetting) return;
      resetting = true;
      es.close();
      handlers.onReset?.(control);
      if (!handlers.onReset) handlers.onError?.(new Event('error'));
    } catch (error) { log.warn('Failed to parse execution stream control', { error }); }
  });
}
// Read-only chain projection for the experimental chain-chat page (#405).
const CHAINS_BASE = '/v1/chat/conversation-chains';

// Parse a fetch Response, throwing ChatApiError on non-2xx. For 204/empty
// bodies returns undefined.
async function parse<T>(response: Response): Promise<T> {
  if (response.status === 204) {
    return undefined as T;
  }
  let body: unknown = undefined;
  const text = await response.text();
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  if (!response.ok) {
    const bodyRecord = body && typeof body === 'object'
      ? body as Record<string, unknown>
      : undefined;
    const errorMessage = typeof bodyRecord?.error === 'string'
      ? bodyRecord.error
      : typeof bodyRecord?.message === 'string'
        ? bodyRecord.message
        : undefined;
    const message = errorMessage ?? `Request failed with status ${response.status}`;
    throw new ChatApiError(message, response.status, body);
  }
  // Issue #383 (gap 4): the OpenAI-compatible chat-completions envelope
  // returns HTTP 200 even on a provider/flow error, so a non-streaming
  // client stays spec-compliant. Detect that shape here (body.error present
  // AND no choices, so a legitimate completion whose CONTENT merely mentions
  // the word "error" is never mistaken for a failure) and throw the same
  // ChatApiError callers already handle for a non-2xx response.
  const bodyRecord = body && typeof body === 'object'
    ? body as Record<string, unknown>
    : undefined;
  const providerError = bodyRecord?.error && typeof bodyRecord.error === 'object'
    ? bodyRecord.error as Record<string, unknown>
    : undefined;
  if (providerError && !Array.isArray(bodyRecord?.choices)) {
    const message = typeof providerError.message === 'string' ? providerError.message : 'Request failed.';
    const status = typeof providerError.status === 'number' ? providerError.status : response.status;
    throw new ChatApiError(message, status, body);
  }
  return body as T;
}

/**
 * ChatService provides a client-side API for the Chat UI, wrapping the RESTful
 * /v1/chat/conversations endpoints. Mirrors the flow/mcp/model service pattern
 * (fetch-based, single exported singleton) so the Chat component no longer
 * issues HTTP calls inline.
 */
class ChatService {
  /** Cheap dashboard check that counts persisted conversation files only. */
  async countConversations(): Promise<number> {
    log.debug('countConversations: Entering method');
    const response = await fetch(`${BASE}?presence=1`);
    const result = await parse<{ count?: number }>(response);
    return typeof result?.count === 'number' && Number.isFinite(result.count)
      ? Math.max(0, result.count)
      : 0;
  }

  /** GET /v1/chat/conversations — list summaries (unsorted; caller sorts). */
  async listConversations(): Promise<ConversationListItem[]> {
    log.debug('listConversations: Entering method');
    const response = await getWithPressureRetry(BASE);
    return parse<ConversationListItem[]>(response);
  }

  /** GET /v1/chat/conversations/{id}. Pass messageLimit for fast Chat hydration. */
  async getConversation(
    id: string,
    options: { messageLimit?: number; signal?: AbortSignal } = {},
  ): Promise<Conversation> {
    log.debug('getConversation: Entering method', {
      conversationId: id,
      messageLimit: options.messageLimit,
    });
    const params = new URLSearchParams({ compactToolPayloads: '1' });
    if (options.messageLimit !== undefined) {
      params.set('messageLimit', String(options.messageLimit));
    }
    const url = `${BASE}/${encodeURIComponent(id)}?${params.toString()}`;
    const response = await getWithPressureRetry(url, options.signal);
    return parse<Conversation>(response);
  }

  /** Build a read-only current-state model-input preview for one selected node. */
  async getMessage(conversationId: string, messageId: string): Promise<FlujoChatMessage> {
    const { messages } = await parse<{ messages: FlujoChatMessage[] }>(await getWithPressureRetry(
      withWorkspaceUrl(`${BASE}/${encodeURIComponent(conversationId)}/messages?limit=1&around=${encodeURIComponent(messageId)}`),
    ));
    const message = messages.find(({ id }) => id === messageId);
    if (!message) throw new Error('Message not found');
    return message;
  }

  async getWirePreview(
    conversationId: string,
    nodeId: string,
    options: { targetConversationId?: string; signal?: AbortSignal } = {},
  ): Promise<WirePreviewResponse> {
    const response = await fetch(
      withWorkspaceUrl(`${BASE}/${encodeURIComponent(conversationId)}/wire-preview`),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        signal: options.signal,
        body: JSON.stringify({
          nodeId,
          ...(options.targetConversationId
            ? { targetConversationId: options.targetConversationId }
            : {}),
        }),
      },
    );
    return parse<WirePreviewResponse>(response);
  }

  /** Ask the next model call of this conversation to use a summary of older messages ("/compact"). */
  async requestCompaction(conversationId: string): Promise<ManualCompactionResponse> {
    const response = await fetch(
      withWorkspaceUrl(`${BASE}/${encodeURIComponent(conversationId)}/compact`),
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store', body: '{}' },
    );
    return parse<ManualCompactionResponse>(response);
  }

  /** The goal of a chat with an agent, or null ("/goal"). */
  async getChatGoal(conversationId: string, options: { signal?: AbortSignal } = {}): Promise<ChatGoal | null> {
    const response = await getWithPressureRetry(
      withWorkspaceUrl(`${BASE}/${encodeURIComponent(conversationId)}/goal`), options.signal,
    );
    return (await parse<ChatGoalResponse>(response)).goal;
  }

  /** Give a chat with an agent a goal it keeps working on ("/goal <text>"). */
  async setChatGoal(conversationId: string, text: string): Promise<ChatGoalUpdate> {
    const response = await fetch(withWorkspaceUrl(`${BASE}/${encodeURIComponent(conversationId)}/goal`), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store', body: JSON.stringify({ text }),
    });
    return parse<ChatGoalUpdate>(response);
  }

  /** Pause or resume a chat's goal ("/goal pause", "/goal resume"). */
  async updateChatGoal(conversationId: string, action: ChatGoalAction): Promise<ChatGoalUpdate> {
    const response = await fetch(withWorkspaceUrl(`${BASE}/${encodeURIComponent(conversationId)}/goal`), {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, cache: 'no-store', body: JSON.stringify({ action }),
    });
    return parse<ChatGoalUpdate>(response);
  }

  /** Remove a chat's goal ("/goal clear"). Returns the removed goal, or null. */
  async clearChatGoal(conversationId: string): Promise<ChatGoal | null> {
    const response = await fetch(withWorkspaceUrl(`${BASE}/${encodeURIComponent(conversationId)}/goal`), {
      method: 'DELETE', cache: 'no-store',
    });
    return (await parse<ChatGoalResponse>(response)).goal;
  }

  /** The agent this chat works with, also when it is not a saved one. Null when it is gone or the chat is not stored yet. */
  async getConversationFlow(conversationId: string): Promise<Flow | null> {
    const response = await getWithPressureRetry(
      withWorkspaceUrl(`${BASE}/${encodeURIComponent(conversationId)}/flow`),
    );
    return response.status === 404 ? null : parse<Flow>(response);
  }

  /** Durable, exact SDK-dispatch markers for the Chat model-turn timeline. */
  async getModelTurns(
    conversationId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<ModelTurnTimelineResponse> {
    const response = await fetch(
      withWorkspaceUrl(`${BASE}/${encodeURIComponent(conversationId)}/model-turns`),
      { cache: 'no-store', signal: options.signal },
    );
    return parse<ModelTurnTimelineResponse>(response);
  }

  /** Lazily load one historical SDK request only after its marker is selected. */
  async getModelTurn(
    conversationId: string,
    dispatchId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<ModelTurnSnapshot> {
    const response = await fetch(
      withWorkspaceUrl(
        `${BASE}/${encodeURIComponent(conversationId)}/model-turns/${encodeURIComponent(dispatchId)}`,
      ),
      { cache: 'no-store', signal: options.signal },
    );
    return parse<ModelTurnSnapshot>(response);
  }

  /** Inspect complete archived bytes without materializing a large SDK graph. */
  async getModelTurnInspection(conversationId: string, dispatchId: string,
    options: { signal?: AbortSignal } = {}): Promise<ModelTurnInspection> {
    const response = await fetch(withWorkspaceUrl(
      `${BASE}/${encodeURIComponent(conversationId)}/model-turns/${encodeURIComponent(dispatchId)}?format=chunks`,
    ), { cache: 'no-store', signal: options.signal });
    if (!response.ok) return parse<ModelTurnInspection>(response);
    const inspection = await readModelTurnInspection(response, options.signal);
    if (inspection.entry.id !== dispatchId || inspection.entry.conversationId !== conversationId) throw new Error('Model-turn inspection identity does not match the selected dispatch.');
    return inspection;
  }

  modelTurnMediaUrl(conversationId: string, dispatchId: string, mediaId: string): string {
    return withWorkspaceUrl(
      `${BASE}/${encodeURIComponent(conversationId)}/model-turns/${encodeURIComponent(dispatchId)}/media/${encodeURIComponent(mediaId)}`,
    );
  }

  /** What was made while the chat worked: files, pictures, and the differences of every step that changed files. */
  async getRunResources(conversationId: string): Promise<RunResourceEntry[]> {
    const response = await fetch(withWorkspaceUrl(`${BASE}/${encodeURIComponent(conversationId)}/resources`));
    return (await parse<{ resources: RunResourceEntry[] }>(response)).resources;
  }

  runResourceUrl(conversationId: string, resourceId: string): string {
    return withWorkspaceUrl(
      `${BASE}/${encodeURIComponent(conversationId)}/resources/${encodeURIComponent(resourceId)}/content`);
  }

  /** A resource never changes, so the browser keeps what it read once. `undefined` when the server keeps it no longer. */
  async getRunResourceText(conversationId: string, resourceId: string): Promise<string | undefined> {
    const response = await fetch(this.runResourceUrl(conversationId, resourceId));
    if (response.status === 404) return undefined;
    return response.ok ? response.text() : parse<string>(response);
  }

  /**
   * GET /v1/chat/conversation-chains — read-only chain projection (#405).
   * Returns recent conversations grouped by chain root with ONE bounded
   * message preview per node; never a full history. Active state is included
   * as metadata. Accepts an AbortSignal so
   * the page can drop a stale request on refresh/unmount.
   */
  async getConversationChains(
    options: { rootId?: string; limit?: number; signal?: AbortSignal } = {}
  ): Promise<ConversationChainsResponse> {
    log.debug('getConversationChains: Entering method', { rootId: options.rootId, limit: options.limit });
    const params = new URLSearchParams();
    // URLSearchParams encodes both the id and the limit for us.
    if (options.rootId) params.set('root', options.rootId);
    if (typeof options.limit === 'number' && Number.isFinite(options.limit)) {
      params.set('limit', String(Math.trunc(options.limit)));
    }
    const query = params.toString();
    const response = await fetch(
      query ? `${CHAINS_BASE}?${query}` : CHAINS_BASE,
      options.signal ? { signal: options.signal } : undefined
    );
    return parse<ConversationChainsResponse>(response);
  }

  /** POST /v1/chat/conversations — create and persist a new conversation. */
  async createConversation(
    payload: CreateConversationPayload
  ): Promise<ConversationListItem> {
    log.debug('createConversation: Entering method', { conversationId: payload.id });
    const response = await fetch(BASE, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return parse<ConversationListItem>(response);
  }

  /** PATCH /v1/chat/conversations/{id} — update the conversation's flow. */
  async updateConversationFlow(
    id: string,
    flowId: string
  ): Promise<ConversationListItem> {
    log.debug('updateConversationFlow: Entering method', { conversationId: id, flowId });
    const response = await fetch(`${BASE}/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ flowId }),
    });
    return parse<ConversationListItem>(response);
  }

  /** PATCH a fresh conversation to a Persona target (never runtime authority). */
  async updateConversationPersonaTarget(
    id: string,
    personaTargetId: string
  ): Promise<ConversationListItem> {
    log.debug('updateConversationPersonaTarget: Entering method', { conversationId: id, personaTargetId });
    const response = await fetch(`${BASE}/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ personaTargetId }),
    });
    return parse<ConversationListItem>(response);
  }

  /** PATCH /v1/chat/conversations/{id} — rename the conversation (issue #134). */
  async updateConversationTitle(
    id: string,
    title: string
  ): Promise<ConversationListItem> {
    log.debug('updateConversationTitle: Entering method', { conversationId: id });
    const response = await fetch(`${BASE}/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title }),
    });
    return parse<ConversationListItem>(response);
  }

  /** PATCH /v1/chat/conversations/{id} — update the conversation's tool-approval setting. */
  async updateConversationApproval(
    id: string,
    requireApproval: boolean
  ): Promise<ConversationListItem> {
    log.debug('updateConversationApproval: Entering method', { conversationId: id, requireApproval });
    const response = await fetch(`${BASE}/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requireApproval }),
    });
    return parse<ConversationListItem>(response);
  }

  /** PATCH /v1/chat/conversations/{id}/disabled-messages — save which messages no AI gets. */
  async setMessagesDisabled(id: string, messageIds: string[], disabled: boolean): Promise<void> {
    await parse(await fetch(`${BASE}/${encodeURIComponent(id)}/disabled-messages`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messageIds, disabled }),
    }));
  }

  /** PATCH /v1/chat/conversations/{id} — update Quick Chat model and/or generation overrides. */
  async updateConversationQuickChatConfig(
    id: string,
    update: {
      quickChatModelId?: string;
      modelOverrides?: ConversationModelOverrides | null;
    },
  ): Promise<ConversationListItem & { quickChatModelId?: string; modelOverrides?: ConversationModelOverrides }> {
    log.debug('updateConversationQuickChatConfig: Entering method', { conversationId: id, update });
    const response = await fetch(`${BASE}/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(update),
    });
    return parse<ConversationListItem & { quickChatModelId?: string; modelOverrides?: ConversationModelOverrides }>(response);
  }

  /** DELETE /v1/chat/conversations/{id}. Resolves on success (204). */
  async deleteConversation(id: string): Promise<void> {
    log.debug('deleteConversation: Entering method', { conversationId: id });
    const response = await fetch(`${BASE}/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    await parse<void>(response);
  }

  /** DELETE /v1/chat/conversations — bulk delete by id list. */
  async deleteConversations(ids: string[]): Promise<{ deleted: number; errors: number }> {
    log.debug('deleteConversations: Entering method', { count: ids.length });
    const response = await fetch(BASE, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids }),
    });
    return parse<{ deleted: number; errors: number }>(response);
  }

  /**
   * POST /v1/chat/conversations/{id}/respond — approve/reject a pending tool
   * call; the backend resumes execution and returns the next stop point.
   */
  async respondToToolCall(
    id: string,
    action: 'approve' | 'reject',
    toolCallId: string,
    human?: HumanAnswer,
  ): Promise<ChatApiResponse> {
    log.debug('respondToToolCall: Entering method', { conversationId: id, action, toolCallId });
    const response = await fetch(`${BASE}/${encodeURIComponent(id)}/respond`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, toolCallId, ...(human ? { human } : {}) }),
    });
    return parse<ChatApiResponse>(response);
  }

  /**
   * POST /api/human-tasks/{requestId} — answer a waiting Human step (#1095). The server
   * saves the answer and replies at once; the run then goes on in the background and
   * reports through the conversation's event stream.
   */
  async answerHumanTask(
    requestId: string,
    action: 'approve' | 'reject',
    human: HumanAnswer & { conversationId?: string },
  ): Promise<{ status: string; repeat?: boolean; conversationId?: string; receipt?: { decisionId: string; outcome: string } }> {
    const response = await fetch(withWorkspaceUrl(`/api/human-tasks/${encodeURIComponent(requestId)}`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ...human }),
    });
    return parse(response);
  }

  /**
   * POST /v1/chat/conversations/{id}/respond with action 'cancelToolCall' —
   * abort ONE in-flight tool call (issue #357) without stopping the run. Safe
   * no-op (cancelled:false) if the call already finished.
   */
  async cancelToolCall(id: string, toolCallId: string): Promise<{ cancelled: boolean }> {
    log.debug('cancelToolCall: Entering method', { conversationId: id, toolCallId });
    const response = await fetch(`${BASE}/${encodeURIComponent(id)}/respond`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'cancelToolCall', toolCallId }),
    });
    return parse<{ cancelled: boolean }>(response);
  }

  /** POST /v1/chat/conversations/{id}/debug/step — advance one debug step. */
  async debugStep(id: string): Promise<ChatApiResponse> {
    log.debug('debugStep: Entering method', { conversationId: id });
    const response = await fetch(`${BASE}/${encodeURIComponent(id)}/debug/step`, {
      method: 'POST',
    });
    return parse<ChatApiResponse>(response);
  }

  /** POST /v1/chat/conversations/{id}/debug/continue — resume from a pause. */
  async debugContinue(id: string): Promise<ChatApiResponse> {
    log.debug('debugContinue: Entering method', { conversationId: id });
    const response = await fetch(`${BASE}/${encodeURIComponent(id)}/debug/continue`, {
      method: 'POST',
    });
    return parse<ChatApiResponse>(response);
  }

  /** POST /v1/chat/conversations/{id}/debug/attach — pause at the next safe boundary. */
  async attachDebugger(id: string): Promise<void> {
    log.debug('attachDebugger: Entering method', { conversationId: id });
    const response = await fetch(`${BASE}/${encodeURIComponent(id)}/debug/attach`, {
      method: 'POST',
    });
    await parse<void>(response);
  }

  /**
   * DELETE /v1/chat/conversations/{id}/debug/attach — the debugger was closed:
   * cancel a pause that has not landed yet and clear every stop point.
   * `paused` is true when the run had already stopped in the debugger.
   */
  async detachDebugger(id: string): Promise<{ paused: boolean }> {
    log.debug('detachDebugger: Entering method', { conversationId: id });
    const response = await fetch(`${BASE}/${encodeURIComponent(id)}/debug/attach`, {
      method: 'DELETE',
    });
    const { paused } = await parse<{ paused?: boolean }>(response);
    return { paused: paused === true };
  }

  /**
   * GET /v1/chat/conversations/{id}/debug/state — read the current debug state.
   * Lets the debugger panel attach to a run this tab did not start (or one that
   * paused after its POST had already resolved) instead of waiting forever.
   */
  async getDebugState(id: string): Promise<{ status: string; breakpoints: string[]; debugState: unknown }> {
    log.debug('getDebugState: Entering method', { conversationId: id });
    const response = await fetch(`${BASE}/${encodeURIComponent(id)}/debug/state`);
    return parse<{ status: string; breakpoints: string[]; debugState: unknown }>(response);
  }

  /** PUT /v1/chat/conversations/{id}/breakpoints — replace breakpoint set. */
  async setBreakpoints(id: string, breakpoints: string[]): Promise<void> {
    log.debug('setBreakpoints: Entering method', { conversationId: id, count: breakpoints.length });
    const response = await fetch(`${BASE}/${encodeURIComponent(id)}/breakpoints`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ breakpoints }),
    });
    await parse<void>(response);
  }

  /**
   * POST /api/flow/quick-chat — synthesize an ephemeral quick-chat flow (issue
   * #61) from one model, with automatic tool/flow discovery and optional extra
   * integrations for specialized callers. Returns the
   * flow (with its namespaced quickchat-<id> id); the caller then creates a
   * conversation seeded with it as `flowSnapshot`.
   */
  async synthesizeQuickChat(payload: {
    conversationId: string;
    modelId: string;
    servers?: Array<{ name: string; enabledTools?: string[] }>;
    systemPrompt?: string;
    runArtifactName?: string;
  }): Promise<{ conversationId: string; flow: Flow }> {
    log.debug('synthesizeQuickChat: Entering method', { conversationId: payload.conversationId });
    const response = await fetch('/api/flow/quick-chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return parse<{ conversationId: string; flow: Flow }>(response);
  }

  /** POST /v1/chat/conversations/{id}/cancel — cancel an in-flight run. */
  async cancel(id: string): Promise<void> {
    log.debug('cancel: Entering method', { conversationId: id });
    const response = await fetch(`${BASE}/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
    });
    await parse<void>(response);
  }

  /** Cursor-paged summaries for the chat sidebar. */
  async listConversationPage(query: ConversationPageQuery = {}): Promise<ConversationPage> {
    const params = new URLSearchParams({
      paged: '1',
      limit: String(query.limit ?? 50),
    });
    if (query.cursor) params.set('cursor', query.cursor);
    if (query.search?.trim()) params.set('search', query.search.trim());
    if (query.dimension) params.set('dimension', query.dimension);
    if (query.origin) params.set('origin', query.origin);
    if (query.sessionKey) params.set('sessionKey', query.sessionKey);
    if (query.descendantsOf) params.set('descendantsOf', query.descendantsOf);
    for (const id of query.pinnedIds ?? []) params.append('pinnedId', id);
    const url = `${BASE}?${params.toString()}`;
    const response = query.signal
      ? await fetch(url, { signal: query.signal })
      : await fetch(url);
    return parse<ConversationPage>(response);
  }

  /** Chats with the words in their name, then chats in which somebody said them, with the sentence. The chats of helpers stand on their own. */
  async searchChats(query: { q: string; limit: number; source?: ChatListQuery['source']; signal?: AbortSignal }): Promise<ChatSearchAnswer> {
    const params = new URLSearchParams({ q: query.q, view: 'all', helpers: 'own', limit: String(query.limit) });
    if (query.source) params.set('source', query.source);
    return parse<ChatSearchAnswer>(await fetch(`${BASE}/search?${params}`, { signal: query.signal }));
  }

  /** Explicit all-pages read used only by destructive bulk actions. */
  async listAllConversationPages(query: Omit<ConversationPageQuery, 'cursor' | 'limit'> = {}): Promise<ConversationListItem[]> {
    const items: ConversationListItem[] = [];
    let cursor: string | undefined;
    do {
      query.signal?.throwIfAborted();
      const page = await this.listConversationPage({ ...query, limit: 200, cursor });
      items.push(...page.items);
      cursor = page.nextCursor;
      query.signal?.throwIfAborted();
    } while (cursor);
    return items;
  }

  async getSubflowRecoveryOptions(id: string, signal?: AbortSignal): Promise<SubflowRecoveryOptions> {
    const response = await fetch(`${BASE}/${encodeURIComponent(id)}/recovery`, { signal });
    return parse<SubflowRecoveryOptions>(response);
  }

  async retrySubflowRecovery(
    id: string,
    scope: SubflowRecoveryScope,
  ): Promise<SubflowRecoveryResult> {
    const response = await fetch(`${BASE}/${encodeURIComponent(id)}/recovery`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope }),
    });
    return parse<SubflowRecoveryResult>(response);
  }

  /**
   * POST /v1/chat/conversations/{id}/inject — hand a user message to a run that
   * is already in flight so the model sees it on its next turn (mid-run
   * steering) instead of after the whole run finishes.
   *
   * Returns `{ delivered: true }` once the message is queued for the live run,
   * or `{ delivered: false }` when the backend reports the conversation is not
   * running — the caller must then send the message as a normal turn. Network
   * failures also report `delivered: false` for the same reason: a steering
   * message that goes nowhere is worse than one that starts a new turn.
   */
  async injectMessage(
    id: string,
    content: string,
    messageId?: string
  ): Promise<{ delivered: boolean }> {
    log.debug('injectMessage: Entering method', { conversationId: id, messageId });
    try {
      const response = await fetch(`${BASE}/${encodeURIComponent(id)}/inject`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content, id: messageId }),
      });
      if (response.ok) return { delivered: true };
      if (response.status === 409) {
        log.debug('injectMessage: run is not live; caller should send normally', { conversationId: id });
        return { delivered: false };
      }
      log.warn('injectMessage: unexpected response; falling back to a normal send', {
        conversationId: id,
        status: response.status,
      });
      return { delivered: false };
    } catch (err) {
      log.warn('injectMessage: request failed; falling back to a normal send', { conversationId: id, err });
      return { delivered: false };
    }
  }

  /**
   * Keeps one file with a chat and returns its address there. Asking twice is
   * the same as asking once, so a lost answer is asked for again.
   */
  private async keepFile(id: string, file: Record<string, unknown>): Promise<string | undefined> {
    for (let attempt = 0; ; attempt++) {
      const response = await fetch(`${BASE}/${encodeURIComponent(id)}/resources`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(file),
      }).catch(() => undefined);
      const body = response?.ok ? await response.json().catch(() => undefined) as { uri: string } | undefined : undefined;
      if (body) return body.uri;
      if (response?.status === 404) return undefined;
      if ((response && response.status < 500 && response.status !== 429) || attempt >= RETRY_AFTER_MS.length) {
        throw new Error(`A file could not be kept with the chat (${response?.status ?? 'no answer'})`);
      }
      await pause(RETRY_AFTER_MS[attempt]);
    }
  }

  /**
   * Keeps the files of a message with the chat, so the AI can read what the
   * message itself does not carry. `kept` is false when one of them is not
   * there; the others keep their address, so sending again only asks for the rest.
   */
  async keepAttachments(id: string, attachments: Attachment[]): Promise<{ attachments: Attachment[]; kept: boolean }> {
    let kept = true;
    const keep = async (attachment: Attachment, stored: StoredAttachmentFile): Promise<StoredAttachmentFile> => {
      if (stored.uri?.startsWith(`flujo://run/${id}/`)) return stored;
      const uri = await this.keepFile(id, stored.uri ? { copyOf: stored.uri } : {
        uploadId: stored.uploadId, text: stored.text, name: attachment.originalName, mimeType: stored.text ? 'text/plain' : attachment.mimeType,
      }).catch(error => { log.warn('keepAttachments: no answer that helps', { conversationId: id, error }); return undefined; });
      kept &&= uri !== undefined;
      return uri ? { ...stored, uri } : stored;
    };
    return {
      attachments: await Promise.all(attachments.map(async attachment => attachment.stored
        ? { ...attachment, stored: await Promise.all(attachment.stored.map(stored => keep(attachment, stored))) }
        : attachment)),
      kept,
    };
  }

  /** Gives a copied chat its own copy of the files people added to the chat it came from. */
  async takeFilesAlong(id: string, messages: ChatMessage[]): Promise<ChatMessage[]> {
    const addresses = new Set(messages.filter(({ role }) => role === 'user')
      .flatMap(message => JSON.stringify(message).match(/flujo:\/\/run\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+/g) ?? [])
      .filter(address => !address.startsWith(`flujo://run/${id}/`)));
    const copies = await Promise.all([...addresses].map(async address => [address, await this.keepFile(id, { copyOf: address })] as const));
    const moved = copies.filter(([, copy]) => copy);
    if (moved.length === 0) return messages;
    return messages.map(message => message.role !== 'user' ? message : JSON.parse(
      moved.reduce((json, [address, copy]) => json.replaceAll(address, copy!), JSON.stringify(message)),
    ) as ChatMessage);
  }

  async previewRevert(id: string, messageId: string): Promise<RevertPreview> {
    const response = await fetch(
      `${BASE}/${encodeURIComponent(id)}/revert?messageId=${encodeURIComponent(messageId)}`
    );
    return parse<RevertPreview>(response);
  }

  async revertToMessage(
    id: string,
    messageId: string,
    previewId: string,
    mode: RestoreMode,
    /** With the same id the same request can be made again: the server does it once. */
    operationId?: string,
  ): Promise<{ operationId: string; restoredChat: boolean; restoredFiles: boolean }> {
    const response = await fetch(`${BASE}/${encodeURIComponent(id)}/revert`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messageId, previewId, mode, operationId }),
    });
    return parse<{ operationId: string; restoredChat: boolean; restoredFiles: boolean }>(response);
  }

  async undoRevert(id: string, operationId: string): Promise<void> {
    const response = await fetch(`${BASE}/${encodeURIComponent(id)}/revert`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ operationId, action: 'undo' }),
    });
    await parse<void>(response);
  }

  /**
   * Subscribe to the live execution event stream (SSE) for a conversation.
   * Returns the EventSource so the caller can close it. Pass `fromSeq` to
   * replay buffered events from a known position (used when re-attaching to a
   * run that is already in progress — e.g. after navigating back to Chat).
   */
  subscribeToEvents(
    id: string,
    handlers: EventStreamHandlers,
    fromSeq?: number,
    replayOptions?: EventReplayOptions,
  ): EventSource {
    const params = new URLSearchParams();
    if (fromSeq !== undefined) params.set('fromSeq', String(fromSeq));
    if (replayOptions?.activityOnly) params.set('replay', 'activity');
    const query = params.size > 0 ? `?${params.toString()}` : '';
    const url = `${BASE}/${encodeURIComponent(id)}/events${query}`;
    const es = new EventSource(withWorkspaceUrl(url));
    attachStreamControl(es, handlers);
    es.onopen = () => {
      log.debug('Execution event stream open', { conversationId: id });
      handlers.onOpen?.();
    };
    es.onmessage = (e) => {
      try {
        handlers.onEvent(JSON.parse(e.data) as ExecutionEvent);
      } catch (err) {
        log.warn('Failed to parse SSE event', { err });
      }
    };
    es.onerror = (err) => {
      log.debug('SSE stream error (browser will retry if still open)');
      handlers.onError?.(err);
      if (es.readyState === es.CLOSED) handlers.onClosed?.();
    };
    return es;
  }

  /**
   * Subscribe to list-level lifecycle changes across all conversations.
   * The server filters the global stream before serialization, so token deltas
   * and other high-volume execution events never reach the sidebar.
   */
  subscribeToSidebarEvents(handlers: EventStreamHandlers): EventSource {
    const es = new EventSource(withWorkspaceUrl('/v1/chat/events?scope=sidebar&cursorVersion=1'));
    attachStreamControl(es, handlers);
    es.onopen = () => {
      log.debug('Sidebar lifecycle event stream open');
      handlers.onOpen?.();
    };
    es.onmessage = (e) => {
      try {
        handlers.onEvent(JSON.parse(e.data) as ExecutionEvent);
      } catch (err) {
        log.warn('Failed to parse sidebar lifecycle event', { err });
      }
    };
    es.onerror = (err) => {
      // EventSource reconnects automatically while the tab remains visible.
      log.debug('Sidebar lifecycle stream error (browser will retry if still open)');
      handlers.onError?.(err);
    };
    return es;
  }
}

export const chatService = new ChatService();
