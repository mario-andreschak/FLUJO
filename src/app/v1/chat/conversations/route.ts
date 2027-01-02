import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { NextRequest, NextResponse } from 'next/server'; // Import NextRequest
import { promises as fs } from 'fs';
import path from 'path';
import { createLogger } from '@/utils/logger';
import { SharedState } from '@/backend/execution/flow/types';
import { Flow } from '@/shared/types/flow';
import { assertSafeCollectionId } from '@/utils/storage/backend';
import {
  conversationStateFile,
  conversationStateFiles,
  loadConversationFile,
  saveConversationFile,
} from '@/backend/execution/flow/conversationFiles';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { makeRoomFor } from '@/backend/execution/flow/conversationTrash';
import { openWholeConversationIndex } from '@/backend/execution/flow/conversationIndex';
import { conversationNow, openChats } from '@/backend/execution/flow/conversationList';
import { chatsWithText, personaNamesOf } from '@/backend/execution/flow/conversationSearch';
import { deleteConversations } from '@/backend/execution/flow/deleteConversations';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { isPersonaOwnedConversationState } from '@/backend/execution/flow/personaConversationOwnership';
import { getQuickChatModelId, isQuickChatFlowId } from '@/utils/shared/quickChat';
import { copyQuickChatSetup } from '@/backend/services/flow/quickChatCopy';
import { isQuickChatEnabled, QUICK_CHAT_DISABLED_CODE, QUICK_CHAT_DISABLED_MESSAGE } from '@/backend/services/workspace/modelAccess';
import { DEFAULT_CONVERSATION_TITLE } from '@/utils/shared/conversationTitle';
import { collectPinnedConversationIds } from '@/utils/shared/conversationPins';
import { persistConversationSummary, persistConversationSummaryStrict } from '@/backend/execution/flow/conversationSummaryStore';
import { flowService } from '@/backend/services/flow';
import {
  getPersona,
  getPersonaDeletionTombstone,
} from '@/backend/services/enduringAgents';
import { BehaviorSlotKeySchema, EnduringAgentIdSchema } from '@/shared/types/enduringAgent';
import {
  ConversationCursorError,
  paginateConversationSummaries,
} from '@/backend/execution/flow/conversationListPage';
import { SESSION_KEY_MAX_LENGTH } from '@/backend/execution/flow/sessionManagement';
import type { ConversationOverview } from '@/shared/types/conversation';
import { readJsonBody } from '@/utils/http/jsonBody';
import { refusal, refusalOf } from '@/shared/refusal';

const log = createLogger('app/v1/chat/conversations/route');

const ORIGIN_SEARCH_TERMS: Record<string, string> = {
  chat: 'chat user interactive',
  api: 'api',
  schedule: 'automation schedule planned execution',
  trigger: 'trigger unattended',
  subflow: 'subagent subflow child',
  mcp: 'mcp run',
  internal: 'internal',
  meeting: 'meeting multi-flow',
  unknown: 'unknown origin',
};

/** Searchable sidebar metadata is resolved on the server so the browser only
 *  receives the requested result page. Match the current Persona or Flow name
 *  presented by the sidebar without persisting another copy of that name. */
function sidebarMetadataMatches(
  item: ConversationOverview,
  query: string,
  flowNames: ReadonlyMap<string, string>,
  personaNames: ReadonlyMap<string, string>,
): boolean {
  if (!query) return true;
  const origin = item.source
    ?? (item.parentConversationId ? 'subflow' : item.plannedExecutionId ? 'schedule' : 'unknown');
  const targetName = item.personaArchived ? 'Archived Persona'
    : item.personaId ? (personaNames.get(item.personaId) ?? 'Persona')
    : item.flowId?.startsWith('quickchat-')
    ? 'Quick Chat'
    : item.flowId ? (flowNames.get(item.flowId) ?? '') : 'No agent';
  return [
    item.id,
    item.title,
    item.flowId ?? '',
    targetName,
    origin,
    ORIGIN_SEARCH_TERMS[origin] ?? '',
  ].join(' ').toLocaleLowerCase().includes(query);
}

const newestFirst = (left: ConversationOverview, right: ConversationOverview) =>
  (right.lastUserMessageAt ?? right.updatedAt) - (left.lastUserMessageAt ?? left.updatedAt);

function conversationOrigin(item: ConversationOverview): string {
  return item.source
    ?? (item.parentConversationId ? 'subflow' : item.plannedExecutionId ? 'schedule' : 'unknown');
}

/** Resolve a complete transitive descendant set from durable parent links.
 *  Cycle guarded so corrupt lineage cannot loop forever. */
function descendantIds(items: ConversationOverview[], ancestorId: string): Set<string> {
  const childrenByParent = new Map<string, string[]>();
  for (const item of items) {
    const parentId = item.parentConversationId;
    if (!parentId || parentId === item.id) continue;
    const children = childrenByParent.get(parentId) ?? [];
    children.push(item.id);
    childrenByParent.set(parentId, children);
  }
  const descendants = new Set<string>();
  const pending = [...(childrenByParent.get(ancestorId) ?? [])];
  while (pending.length > 0) {
    const id = pending.pop()!;
    if (id === ancestorId || descendants.has(id)) continue;
    descendants.add(id);
    pending.push(...(childrenByParent.get(id) ?? []));
  }
  return descendants;
}

// Define the expected structure for the POST request body
interface CreateConversationPayload {
  id: string;
  title: string;
  flowId: string | null;
  createdAt: number;
  updatedAt: number;
  lastUserMessageAt?: number | null;
  /** Quick-Chats (issue #61): a self-contained flow definition to seed onto the
   *  conversation state instead of referencing a stored flow. When present, the
   *  engine resolves the flow from this snapshot; `flowId` must be the
   *  snapshot's id (quickchat-<id>). Without it, `flowId` names the Quick Chat
   *  this conversation was split from, whose setup is copied. */
  flowSnapshot?: Flow;
  /** Non-authoritative target intent for a fresh Persona chat. */
  personaTargetId?: string;
  /** Main role (`primary`) or a named Persona Behavior selected in Chat. */
  personaBehaviorSlotKey?: string;
}

// --- GET Handler (Existing) ---
async function GET_handler(request: NextRequest) {
  const _lock = await assertUnlocked({ openai: true });
  if (_lock) return _lock;
  // Defense-in-depth localhost / DNS-rebinding guard (#143). Middleware guards
  // this route centrally too; kept inline for the internal control-plane sinks.
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const personaControlAllowed = assertLocalRequest(request, { strictLoopback: true }) === null;

  const startTime = Date.now();
  const requestId = `conv-list-${Date.now()}`;
  log.info('Handling GET request for conversation list', { requestId });

  // `dimension=content` finds the chats in which somebody said this text (issue #182),
  // `dimension=title` (default) looks in what the sidebar shows of a chat. The text that
  // was found is never part of this answer; `/search` shows it.
  const url = new URL(request.url);
  const rawSearch = (url.searchParams.get('search') ?? '').trim();
  const dimension = url.searchParams.get('dimension') ?? 'title';
  const presenceOnly = url.searchParams.get('presence') === '1';
  const paged = url.searchParams.get('paged') === '1';
  const rawLimit = url.searchParams.get('limit');
  const cursor = url.searchParams.get('cursor') ?? undefined;
  const requestedOrigin = (url.searchParams.get('origin') ?? '').trim();
  const descendantsOf = (url.searchParams.get('descendantsOf') ?? '').trim();
  const pinnedIds = [...new Set(url.searchParams.getAll('pinnedId'))];
  try {
    pinnedIds.forEach((id) => assertSafeCollectionId(id));
  } catch {
    return NextResponse.json({ error: 'invalid pinned conversation id' }, { status: 400 });
  }
  const rawSessionKey = url.searchParams.get('sessionKey');
  if (rawSessionKey !== null && rawSessionKey.length > SESSION_KEY_MAX_LENGTH) {
    return NextResponse.json(
      { error: `sessionKey too long (max ${SESSION_KEY_MAX_LENGTH} chars)` },
      { status: 400 },
    );
  }
  const requestedSessionKey = rawSessionKey?.trim() || undefined;
  const allowedOrigins = new Set(['chat', 'schedule', 'subflow', 'meeting']);
  if (requestedOrigin && !allowedOrigins.has(requestedOrigin)) {
    return NextResponse.json({ error: 'invalid origin filter' }, { status: 400 });
  }
  if (descendantsOf) {
    try {
      assertSafeCollectionId(descendantsOf);
    } catch {
      return NextResponse.json({ error: 'invalid ancestor conversation id' }, { status: 400 });
    }
  }
  const contentSearch = dimension === 'content' && rawSearch.length > 0;
  let pageLimit = 50;
  if (rawLimit !== null) {
    const parsed = Number(rawLimit);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 200) {
      return NextResponse.json({ error: 'limit must be an integer between 1 and 200' }, { status: 400 });
    }
    pageLimit = parsed;
  }

  try {
    if (presenceOnly) {
      return NextResponse.json({ count: [...(await openChats(personaControlAllowed)).ids()].length });
    }

    if (!paged) await openWholeConversationIndex();
    const chats = await openChats(personaControlAllowed);
    const query = contentSearch ? '' : rawSearch.toLocaleLowerCase();
    const flowNames = query
      ? new Map((await flowService.loadFlows()).map((flow) => [flow.id, flow.name]))
      : new Map<string, string>();
    let visible = [...chats.ids()].map((id): ConversationOverview => {
      const { personaOwned: _personaOwned, ...item } = conversationNow(chats.get(id)!);
      return item;
    });
    const personaNames = await personaNamesOf(query && personaControlAllowed ? visible : []);
    visible = visible.filter((summary) => sidebarMetadataMatches(summary, query, flowNames, personaNames));
    if (requestedSessionKey) {
      visible = visible.filter((summary) => summary.sessionKey === requestedSessionKey);
    }
    if (requestedOrigin) {
      visible = visible.filter((summary) => conversationOrigin(summary) === requestedOrigin);
    }
    if (descendantsOf) {
      const ids = descendantIds(visible, descendantsOf);
      visible = visible.filter((summary) => ids.has(summary.id));
    }
    if (contentSearch) {
      const found = await chatsWithText(visible.map((summary) => summary.id), rawSearch, request.signal);
      visible = visible.filter((summary) => found.has(summary.id));
    }
    if (!paged) return NextResponse.json(visible.sort(newestFirst));
    try {
      const pinned = pinnedIds.length > 0 ? collectPinnedConversationIds(visible, pinnedIds) : undefined;
      return NextResponse.json({
        ...paginateConversationSummaries(visible, pageLimit, cursor),
        ...(pinned ? { pinnedItems: visible.filter((item) => pinned.has(item.id)) } : {}),
      });
    } catch (error) {
      if (error instanceof ConversationCursorError) {
        return NextResponse.json(refusalOf(error), { status: 400 });
      }
      throw error;
    }
  } catch (error: unknown) {
    log.error('Error listing conversations', {
      requestId,
      error: error instanceof Error ? { name: error.name, message: error.message, stack: error.stack, code: (error as NodeJS.ErrnoException).code } : error,
      duration: `${Date.now() - startTime}ms`
    });
    return NextResponse.json({ error: 'Failed to list conversations' }, { status: 500 });
  }
}

// --- POST Handler (New) ---
async function POST_handler(req: NextRequest) {
  const _lock = await assertUnlocked({ openai: true });
  if (_lock) return _lock;
  // Defense-in-depth localhost / DNS-rebinding guard (#143).
  const notLocal = assertLocalRequest(req);
  if (notLocal) return notLocal;

  const startTime = Date.now();
  const requestId = `conv-create-${Date.now()}`;
  log.info('Handling POST request to create conversation', { requestId });

  let payload: CreateConversationPayload;
  try {
    const jsonBody = await readJsonBody(req);
    if (!jsonBody.ok) return jsonBody.response;
    payload = jsonBody.value;
    log.debug('Received payload', { requestId, payload: JSON.stringify(payload) }); // Use JSON.stringify for verbose logging
  } catch (error) {
    log.warn('Invalid JSON in request body', { requestId, error });
    return NextResponse.json({ error: 'Invalid request body: Must be valid JSON' }, { status: 400 });
  }

  // Basic validation
  if (!payload || typeof payload !== 'object') {
    return NextResponse.json({ error: 'Invalid request body: Must be an object' }, { status: 400 });
  }
  if (!payload.id || typeof payload.id !== 'string') {
    return NextResponse.json({ error: 'Invalid request body: Missing or invalid "id" (string)' }, { status: 400 });
  }
  // Path-traversal guard (issue #126): the id becomes a filesystem path, so an
  // id like "../encryption_key" would escape db/conversations/ and overwrite an
  // arbitrary .json file. Reject anything outside the safe id charset with 400.
  try {
    assertSafeCollectionId(payload.id);
  } catch {
    return NextResponse.json(
      { error: 'Invalid request body: "id" must match ^[A-Za-z0-9_-]{1,64}$' },
      { status: 400 });
  }
  if (!payload.title || typeof payload.title !== 'string') {
    payload.title = DEFAULT_CONVERSATION_TITLE; // Default title if missing
    log.warn('Missing title in payload, using default', { requestId, conversationId: payload.id });
  }
  const hasPersonaTarget = payload.personaTargetId !== undefined;
  if (hasPersonaTarget) {
    const personaNotLocal = assertLocalRequest(req);
    if (personaNotLocal) return personaNotLocal;
    if (
      typeof payload.personaTargetId !== 'string'
      || !EnduringAgentIdSchema.safeParse(payload.personaTargetId).success
    ) {
      return NextResponse.json({ error: 'Invalid personaTargetId.' }, { status: 400 });
    }
    if (payload.flowId !== null || payload.flowSnapshot) {
      return NextResponse.json(
        { error: 'Persona-targeted conversations must not select or embed a Flow.' },
        { status: 400 },
      );
    }
    const personaBehaviorSlotKey = payload.personaBehaviorSlotKey ?? 'primary';
    if (!BehaviorSlotKeySchema.safeParse(personaBehaviorSlotKey).success) {
      return NextResponse.json(
        { error: 'Persona-targeted conversations require a valid personaBehaviorSlotKey.' },
        { status: 400 },
      );
    }
    // Legacy callers that predate the choice UI keep the documented Main role.
    payload.personaBehaviorSlotKey = personaBehaviorSlotKey;
  } else if (payload.personaBehaviorSlotKey !== undefined) {
    return NextResponse.json(
      { error: 'personaBehaviorSlotKey can only be used with a Persona target.' },
      { status: 400 },
    );
  } else if (typeof payload.flowId !== 'string' || !payload.flowId) {
    return NextResponse.json({ error: 'Invalid request body: Missing or invalid "flowId" (must be a non-empty string)' }, { status: 400 });
  }
  // A caller-supplied graph is how a Quick Chat conversation is created, so this is
  // the point where a client could otherwise avoid the Quick Chat route entirely.
  if ((payload.flowSnapshot || isQuickChatFlowId(payload.flowId)) && !(await isQuickChatEnabled())) {
    return NextResponse.json({ error: QUICK_CHAT_DISABLED_MESSAGE, code: QUICK_CHAT_DISABLED_CODE }, { status: 403 });
  }
  if (typeof payload.createdAt !== 'number' || typeof payload.updatedAt !== 'number') {
     log.warn('Missing or invalid timestamps in payload, using current time', { requestId, conversationId: payload.id });
     const now = Date.now();
     payload.createdAt = payload.createdAt || now;
     payload.updatedAt = payload.updatedAt || now;
   }

  const conversationId = payload.id;
  const quickChatCopy = !payload.flowSnapshot && isQuickChatFlowId(payload.flowId)
    ? await copyQuickChatSetup(payload.flowId!, conversationId)
    : undefined;
  if (quickChatCopy === null) {
    return NextResponse.json(
      refusal('chat-gone', 'The chat this one was split from is gone. Start a new chat instead.'),
      { status: 404 },
    );
  }
  return withConversationExecutionLock(conversationId, async () => {
    // This is the authoritative ownership check. It shares the same lease as
    // runFlow and Persona anonymization, so a stale legacy create can neither
    // overwrite an archive nor race a Persona draft into existence after its
    // target was deleted.
    const existingState = FlowExecutor.conversationStates.get(conversationId)
      ?? await loadConversationFile<SharedState | undefined>(conversationId, undefined);
    if (isPersonaOwnedConversationState(existingState)) {
      const personaNotLocal = assertLocalRequest(req);
      if (personaNotLocal) return personaNotLocal;
      return NextResponse.json(
        { error: 'Persona-owned conversations cannot be overwritten by the legacy create route.' },
        { status: 409 },
      );
    }

    if (hasPersonaTarget) {
      const personaId = payload.personaTargetId!;
      if (await getPersonaDeletionTombstone(personaId)) {
        return NextResponse.json(
          refusal('answerer_missing', 'Persona is being deleted or has been deleted.'),
          { status: 409 },
        );
      }
      const persona = await getPersona(personaId);
      if (!persona) {
        return NextResponse.json({ error: 'Persona not found.' }, { status: 404 });
      }
    }

    // Explicitly creating a conversation under an id clears any deleted-id
    // tombstone (which would otherwise silently block its persistence).
    await makeRoomFor(conversationId);
    const conversationsDir = conversationStateFiles();
    const filePath = conversationStateFile(conversationId);

    try {
    // Ensure the directory exists (storageService might handle this, but explicit check is safer)
    await fs.mkdir(conversationsDir, { recursive: true });

    // Check if file already exists to prevent accidental overwrite (optional but good practice)
    try {
      await fs.access(filePath);
      // Creating a legacy conversation under an existing id starts it over; the
      // Persona-owned case was refused above, and a deleted target rolls back below.
      log.warn(`Conversation file already exists, potentially overwriting`, { requestId, conversationId, filePath });
    } catch (accessError: unknown) {
      if (!accessError || typeof accessError !== 'object' || !('code' in accessError) || accessError.code !== 'ENOENT') {
        throw accessError; // Re-throw unexpected errors
      }
      // File doesn't exist, proceed normally
    }

    // Create the initial SharedState
    const initialState: SharedState = {
      conversationId: conversationId,
      title: payload.title,
      // SharedState's legacy schema requires a string. An empty value means
      // "no Flow authority" until the trusted Persona dispatch installs the
      // immutable Behavior Flow immediately before execution.
      flowId: hasPersonaTarget ? '' : payload.flowId!,
      ...(hasPersonaTarget ? { personaTargetId: payload.personaTargetId } : {}),
      ...(hasPersonaTarget ? { personaBehaviorSlotKey: payload.personaBehaviorSlotKey } : {}),
      // Quick-Chats (issue #61): seed the in-memory flow snapshot so the engine
      // resolves the flow from the conversation state rather than the store.
      ...(payload.flowSnapshot ? { flowSnapshot: payload.flowSnapshot } : {}),
      ...quickChatCopy,
      trackingInfo: { // Initialize required tracking info
        executionId: `exec-${conversationId}-${startTime}`, // Generate an initial execution ID
        startTime: startTime,
        nodeExecutionTracker: [],
      },
      messages: [], // Start with empty messages
      status: undefined, // Initial status should be undefined or a valid state
      createdAt: payload.createdAt,
      // This control-plane create route is used by the interactive chat UI
      // (including Quick Chat / flow-generation chats). The seeded value is the
      // conversation's durable origin; runFlow preserves it across resumes.
      source: 'chat',
      updatedAt: payload.updatedAt,
      // Add other necessary initial fields from SharedState if any
      // e.g., currentStep: null, history: [], etc.
      // Removed 'variables: {}' as it's not in SharedState type
    };

    // Save the initial state via the collection API, which validates the id
    // intrinsically (assertSafeCollectionId) and resolves to the identical
    // on-disk path (db/conversations/<id>.json) — no data migration required.
    await saveConversationFile(conversationId, initialState);
    await persistConversationSummary(conversationId, initialState);
    let targetDeletedAfterSave = false;
    if (hasPersonaTarget) {
      try {
        targetDeletedAfterSave = Boolean(
          await getPersonaDeletionTombstone(initialState.personaTargetId!),
        );
      } catch {
        // Once the target-bearing snapshot exists, an unreadable tombstone
        // store is not permission to retain it.
        targetDeletedAfterSave = true;
      }
    }
    if (targetDeletedAfterSave) {
      // Deletion can publish its tombstone after the pre-save revalidation. If
      // that happens, roll back an overwritten legacy row or retain only a
      // nonidentifying archive. The deletion scan either waits on this lease or
      // runs later, so a deleted target can never survive this boundary.
      const safeState = existingState ?? {
        ...initialState,
        personaTargetId: undefined,
        personaBehaviorSlotKey: undefined,
        personaArchived: true as const,
      };
      if (!existingState) {
        delete safeState.personaTargetId;
        delete safeState.personaBehaviorSlotKey;
      }
      await saveConversationFile(conversationId, safeState);
      await persistConversationSummaryStrict(conversationId, safeState);
      return NextResponse.json(
        refusal('answerer_missing', 'Persona is being deleted or has been deleted.'),
        { status: 409 },
      );
    }
    log.info(`Successfully saved initial state for conversation`, { requestId, conversationId, filePath });

    const quickChatModelId = getQuickChatModelId(initialState.flowSnapshot);
    // Prepare the response body (matching ConversationOverview)
    const responseItem: ConversationOverview = {
      id: initialState.conversationId!, // Assert non-null as it's validated from payload.id
      title: initialState.title,
      flowId: initialState.flowId || null,
      createdAt: initialState.createdAt,
      updatedAt: initialState.updatedAt,
      status: initialState.status, // This is 'running' | ... | undefined in both types
      source: initialState.source,
      ...(quickChatModelId ? { quickChatModelId } : {}),
      ...(initialState.modelOverrides ? { modelOverrides: initialState.modelOverrides } : {}),
      ...(initialState.personaTargetId ? { personaId: initialState.personaTargetId } : {}),
      ...(initialState.personaTargetId && initialState.personaBehaviorSlotKey
        ? { personaBehaviorSlotKey: initialState.personaBehaviorSlotKey }
        : {}),
    };

    const duration = Date.now() - startTime;
    log.info(`Successfully created conversation`, { requestId, conversationId, duration: `${duration}ms` });

    return NextResponse.json(responseItem, { status: 201 }); // 201 Created

    } catch (error: unknown) {
      const duration = Date.now() - startTime;
      log.error('Error creating conversation', {
        requestId,
        conversationId,
        error: error instanceof Error ? { name: error.name, message: error.message, stack: error.stack } : error,
        duration: `${duration}ms`
      });
      return NextResponse.json({ error: 'Failed to create conversation state' }, { status: 500 });
    }
  });
}

// --- DELETE Handler (bulk) ---
// DELETE /v1/chat/conversations — bulk-delete a list of conversations by id.
// Mirrors the per-item sibling route ([conversationId]/route.ts) for each id:
// tombstone first, cancel/evict in-memory state, then remove the state file,
// conversation log, run-resources, and quick-chat compiled-flow cache. Bad
// ids are counted as errors (not fatal) so one malformed id can't abort the
// whole batch.
async function DELETE_handler(req: NextRequest) {
  const _lock = await assertUnlocked({ openai: true });
  if (_lock) return _lock;
  const notLocal = assertLocalRequest(req);
  if (notLocal) return notLocal;

  const requestId = `conv-bulk-delete-${Date.now()}`;
  log.info('Handling bulk DELETE request', { requestId });

  const jsonBody = await readJsonBody(req);
  if (!jsonBody.ok) return jsonBody.response;
  const body: { ids?: unknown } = jsonBody.value;

  if (!Array.isArray(body?.ids) || body.ids.length === 0) {
    return NextResponse.json({ error: 'Body must be { ids: string[] } with at least one id' }, { status: 400 });
  }

  const valid = body.ids.filter((id): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id));
  const personas = assertLocalRequest(req, { strictLoopback: true }) === null;
  const result = await deleteConversations(valid, personas ? 'with-owner-rules' : 'never', 'only-these');
  const deleted = valid.filter(id => result.deleted.has(id)).length;
  const errors = body.ids.length - valid.length + result.kept.size;

  log.info('Bulk DELETE complete', { requestId, deleted, errors });
  return NextResponse.json({ deleted, errors });
}

// Workspaces (#406): conversations are workspace-owned, so each handler runs
// inside the requested workspace. Omitting `?workspace=` selects
// `default-workspace`, which is byte-for-byte the pre-workspace behaviour for
// every existing client.
export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
export const DELETE = withWorkspaceRoute(DELETE_handler);
