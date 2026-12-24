import { ConversationLogReadPressureError } from '@/backend/execution/flow/conversationLogReadAdmission';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { NextRequest, NextResponse } from 'next/server';
import { createLogger } from '@/utils/logger';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { isPersonaOwnedConversationState } from '@/backend/execution/flow/personaConversationOwnership';
import {
  deleteConversationLog,
  recoverConversationTranscript,
} from '@/backend/execution/flow/conversationLog';
import { SharedState } from '@/backend/execution/flow/types';
import { loadItem as loadItemBackend, saveItem } from '@/utils/storage/backend'; // Import saveItem
import { StorageKey } from '@/shared/types/storage';
import { ConversationListItem } from '@/frontend/components/Chat'; // Import for response type
import { buildContextInfo } from '@/backend/execution/flow/conversationContextInfo';
import { getQuickChatModelId, isQuickChatFlowId, quickChatFlowId, withQuickChatModel } from '@/utils/shared/quickChat';
import { modelService } from '@/backend/services/model';
import { materializeFallbackPolicy } from '@/shared/types/model/fallbackPolicy';
import {
  sanitizeConversationModelOverrides,
  validateConversationModelOverrides,
  type ConversationModelOverrides,
} from '@/shared/types/model/overrides';
import {
  isQuickChatEnabled,
  QUICK_CHAT_DISABLED_CODE,
  QUICK_CHAT_DISABLED_MESSAGE,
} from '@/backend/services/workspace/modelAccess';
import { deleteRunResources } from '@/backend/services/runResources';
import { deleteChatProject } from '@/backend/services/projects/chatProjectBindings';
import { deleteModelTurnArchive } from '@/backend/execution/flow/modelTurnArchive';
import { markConversationDeleted, unmarkConversationDeleted } from '@/backend/execution/flow/cancellation';
import {
  cancelConversationExecution,
  hasRegisteredRun,
} from '@/backend/execution/flow/cancellationCoordinator';
import { deleteCollectionItem } from '@/utils/storage/backend';
import { reconcileInterruptedRecovery } from '@/backend/execution/flow/recoveryCheckpoint';
import { isStoppedConversation } from '@/utils/shared/conversationStatus';
import { deriveLastErrorFromLastResponse } from '@/backend/execution/flow/normalizeError';
import {
  deleteConversationSummary,
  persistConversationSummary,
  persistConversationSummaryStrict,
} from '@/backend/execution/flow/conversationSummaryStore';
import { projectLazyToolPayloads } from '@/backend/execution/flow/lazyToolPayloads';
import {
  getPersona,
  getPersonaDeletionTombstone,
  listPersonaActivities,
} from '@/backend/services/enduringAgents';
import { EnduringAgentIdSchema } from '@/shared/types/enduringAgent';
import { listPendingQuestions } from '@/backend/services/questionRegistry';
import { listPendingElicitations } from '@/backend/services/mcp/elicitationRegistry';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { requireApprovalOf } from '@/backend/execution/flow/toolApprovalGate';
import { listPendingToolCalls } from '@/backend/execution/flow/toolApprovalRegistry';
import { saveApprovalSettingDuringRun } from '@/backend/execution/flow/approvalSetting';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import { readJsonBody } from '@/utils/http/jsonBody';

const log = createLogger('app/v1/chat/conversations/[conversationId]/route');

const TERMINAL_PERSONA_ACTIVITY_STATUSES = new Set(['completed', 'cancelled', 'error']);

/**
 * Persona conversations remain lifecycle-owned while work can still mutate
 * them. A strict-loopback user may remove a never-started draft or a
 * conversation whose every matching Activity is terminal; active work and
 * anonymized retention archives remain protected.
 */
async function personaConversationDeleteConflict(
  state: SharedState,
  conversationId: string,
): Promise<string | null> {
  if (state.personaArchived) {
    return 'An anonymized Persona archive is retained by lifecycle policy and cannot be deleted from Chat.';
  }

  const personaId = state.personaAttribution?.personaId
    ?? state.personaInstructionContext?.personaId
    ?? state.personaTargetId;
  if (typeof personaId !== 'string' || !personaId) {
    return 'Persona conversation ownership is incomplete, so deletion could not be authorized.';
  }

  const activityId = state.personaAttribution?.activityId
    ?? state.personaInstructionContext?.activityId;
  const activities = (await listPersonaActivities(personaId))
    .filter((activity) => activity.conversationId === conversationId);
  if (
    typeof activityId === 'string'
    && !activities.some((activity) => activity.id === activityId)
  ) {
    return 'The owning Persona Activity could not be verified, so nothing was deleted.';
  }
  if (activities.some((activity) => !TERMINAL_PERSONA_ACTIVITY_STATUSES.has(activity.status))) {
    return 'This Persona conversation is still queued, running, or waiting. Stop it before deleting it.';
  }
  return null;
}

async function GET_handler(
  request: NextRequest,
  { params }: { params: Promise<{ conversationId: string }> } // Reverted to using params destructuring
) {
  const _lock = await assertUnlocked({ openai: true });
  if (_lock) return _lock;
  // Defense-in-depth localhost / DNS-rebinding guard (#143).
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;

  const awaitedParams = await params; // Await the params object
  const conversationId = awaitedParams.conversationId; // Access conversationId from awaited params
  const requestId = `conv-get-${Date.now()}`;
  const rawMessageLimit = request.nextUrl.searchParams.get('messageLimit');
  const parsedMessageLimit = rawMessageLimit === null ? undefined : Number.parseInt(rawMessageLimit, 10);
  const messageLimit = parsedMessageLimit !== undefined && Number.isFinite(parsedMessageLimit)
    ? Math.max(1, Math.min(500, parsedMessageLimit))
    : undefined;
  log.info('Handling GET request for conversation state', { requestId, conversationId });

  if (!conversationId) { // Check using the variable
    log.warn('Missing conversationId parameter', { requestId });
    return NextResponse.json({ error: 'Missing conversationId parameter' }, { status: 400 });
  }

  try {
    let sharedState: SharedState | undefined = undefined;
    let stateSource: 'memory' | 'storage' | 'not_found' = 'not_found';

    // 1. Check in-memory state first (most up-to-date during execution)
    // Use variable
    if (FlowExecutor.conversationStates.has(conversationId)) {
      sharedState = FlowExecutor.conversationStates.get(conversationId);
      stateSource = 'memory';
      log.debug(`Found conversation state in memory`, { requestId, conversationId });
    } else {
      // 2. If not in memory, try loading from storage
      log.debug(`Conversation state not in memory, trying storage`, { requestId, conversationId });
      // Use variable
      const storageKey = `conversations/${conversationId}` as StorageKey;
      try {
        sharedState = await loadItemBackend<SharedState | undefined>(storageKey, undefined);
        if (sharedState) {
          stateSource = 'storage';
          if (!isPersonaOwnedConversationState(sharedState)) {
            await reconcileInterruptedRecovery(storageKey, sharedState);
          }
          log.debug(`Found conversation state in storage`, { requestId, conversationId });
          // Optional: Add to in-memory map if loaded from storage?
          // FlowExecutor.conversationStates.set(conversationId, sharedState);
        } else {
          log.info(`Conversation state not found in storage`, { requestId, conversationId });
        }
      } catch (storageError) {
        if (storageError instanceof ConversationLogReadPressureError) throw storageError;
        log.warn(`Error loading conversation state from storage`, { requestId, conversationId, error: storageError });
        // Continue, maybe it's just not created yet or error is transient
      }
    }

    // 3. Handle based on whether state was found
    if (sharedState) {
      if (isPersonaOwnedConversationState(sharedState)) {
        const notLoopback = assertLocalRequest(request, { strictLoopback: true });
        if (notLoopback) return notLoopback;
      }
      // --- Resolve the displayed messages ---
      // Preferred source: the append-only conversation log's projection
      // (execution-core v2 Phase 3) — it carries attribution/depth (nested
      // subflow steps) and never contains node system prompts. Conversations
      // from before the log existed (or whose log is missing) fall back to the
      // legacy SharedState messages. System-role messages are model plumbing
      // and are excluded from the displayed transcript on BOTH paths.
      // Always resolve the durable Chat projection, including for the bounded
      // initial hydration request. SharedState is intentionally only the active
      // model-context view; using it here caused context tombstones to hide
      // recoverable JSONL history after a crash or pruned on-wire dispatch.
      const recoveredTranscript = await recoverConversationTranscript(sharedState);
      const canonicalMessages = recoveredTranscript.messages;
      const displayedMessages: SharedState['messages'] = messageLimit === undefined
        ? canonicalMessages
        : canonicalMessages.slice(-messageLimit);
      const transcriptWindow: {
        truncated: boolean;
        loadedCount: number;
        totalCount: number;
        source: 'snapshot' | 'durable-log';
      } = {
        truncated: canonicalMessages.length > displayedMessages.length,
        loadedCount: displayedMessages.length,
        totalCount: canonicalMessages.length,
        source: recoveredTranscript.source,
      };
      const messagesWithIds = request.nextUrl.searchParams.get('compactToolPayloads') === '1'
        ? await projectLazyToolPayloads(displayedMessages, conversationId)
        : displayedMessages;

      // Use variable for logging
      log.info(`Returning conversation state`, { requestId, conversationId, stateSource, messageCount: messagesWithIds.length, status: sharedState.status });

      // Construct the response object matching the structure expected by the frontend's Conversation type
      // Note: We are not explicitly typing with the frontend 'Conversation' type here to avoid backend importing frontend types.
      const conversationData = {
        id: sharedState.conversationId || conversationId, // Prefer state ID, fallback to param
        title: sharedState.title || 'Untitled Conversation',
        messages: messagesWithIds, // Use messages with guaranteed IDs
        transcriptWindow,
        // Only the durable event projection supplies authoritative origins.
        ...(recoveredTranscript.source === 'durable-log' ? { messageProvenanceVersion: 1 } : {}),
        flowId: sharedState.flowId || null, // Ensure flowId is included
        ...(isQuickChatFlowId(sharedState.flowId) && getQuickChatModelId(sharedState.flowSnapshot)
          ? { quickChatModelId: getQuickChatModelId(sharedState.flowSnapshot) }
          : {}),
        ...(sharedState.modelOverrides ? { modelOverrides: sharedState.modelOverrides } : {}),
        ...((sharedState.personaAttribution?.personaId ?? sharedState.personaTargetId)
          ? { personaId: sharedState.personaAttribution?.personaId ?? sharedState.personaTargetId }
          : {}),
        ...((sharedState.personaAttribution?.personaId ?? sharedState.personaTargetId) && sharedState.personaBehaviorSlotKey
          ? { personaBehaviorSlotKey: sharedState.personaBehaviorSlotKey }
          : {}),
        ...(sharedState.personaAttribution?.activityId
          ? { activityId: sharedState.personaAttribution.activityId }
          : {}),
        ...(sharedState.personaAttribution?.behaviorRevisionId
          ? { behaviorRevisionId: sharedState.personaAttribution.behaviorRevisionId }
          : {}),
        ...(sharedState.personaArchived ? { personaArchived: true as const } : {}),
        requireApproval: requireApprovalOf(sharedState.requireApproval), // Per-conversation tool-approval setting
        createdAt: sharedState.createdAt || 0,
        updatedAt: sharedState.updatedAt || Date.now(), // Use current time if missing
        status: sharedState.status,
        // A run waiting for a person has no live stream left after a reload or a
        // restart, so the chat rebuilds its approval prompt from this.
        ...(sharedState.status === 'awaiting_tool_approval' && sharedState.pendingToolCalls?.length
          ? { pendingToolCalls: sharedState.pendingToolCalls }
          : {}),
        // Additive recovery metadata: precise cancellation/interruption/failure
        // classification, latest safe checkpoint, lane identity, and warnings.
        recovery: sharedState.recovery,
        ...(['completed', 'capped'].includes(sharedState.status ?? '')
          && typeof sharedState.lastResponse === 'string' && sharedState.recovery?.runId
          && sharedState.recovery.classification === sharedState.status
          && (!sharedState.logicalRunId || sharedState.logicalRunId === sharedState.recovery.runId)
          ? { terminalResponse: { version: 1, runId: sharedState.recovery.runId, content: sharedState.lastResponse } }
          : {}),
        parentConversationId: sharedState.parentConversationId ?? null,
        rootConversationId: sharedState.rootConversationId ?? null,
        // Where execution currently sits — powers the chat input's node pill
        // (the manual node picker). May reference a node of a previously
        // selected flow after a flow switch; the frontend validates it.
        currentNodeId: sharedState.currentNodeId,
        // Aggregated token totals (accumulated by runFlow, persisted with the
        // state) + the context snapshot of the latest model call — powers the
        // chat header's token counter and context meter.
        usage: sharedState.usage,
        contextInfo: await buildContextInfo(sharedState),
        // MCP App context is host-managed conversation state. Returning the
        // latest per-View map lets the chat hydrate it when a conversation is
        // revisited instead of accidentally replacing persisted context with
        // an empty map on navigation.
        mcpAppContexts: sharedState.mcpAppContexts,
        // Issue #383 (gap 2): the full normalized error, so the message + code
        // survive a reload or picking an older errored conversation from the
        // sidebar. `lastError` is populated for every run started after this
        // change; `deriveLastErrorFromLastResponse` is a read-time fallback for
        // conversations persisted before it existed — no migration needed.
        ...(sharedState.status === 'error' && !isStoppedConversation(sharedState)
          ? { lastError: sharedState.lastError ?? deriveLastErrorFromLastResponse(sharedState.lastResponse) }
          : {}),
      };

      // Return the full conversation data
      // Capture after async transcript/context work. No await separates the
      // mailboxes and their sequence boundary, so an older response cannot
      // erase a newer prompt that reached the browser over the live stream.
      // A tool deadline can finish the run before its input mailbox expires.
      // Do not restore that orphaned prompt after the terminal stream closes.
      const inputClosed = sharedState.personaArchived || ['completed', 'error', 'capped'].includes(sharedState.status ?? '');
      const durableInputs = inputClosed ? [] : sharedState.pendingInputs ?? [];
      const durableQuestions = durableInputs.flatMap(input => input.kind === 'question' ? [{
        questionId: input.id,
        questions: input.questions,
        createdAt: input.askedAt,
        ...(input.node ? { node: input.node } : {}),
      }] : []);
      const durableElicitations = durableInputs.flatMap(input => input.kind === 'form' ? [{
        elicitationId: input.id,
        message: input.text,
        createdAt: input.askedAt,
        mode: input.mode,
        ...(input.serverName ? { serverName: input.serverName } : {}),
        ...(input.node ? { node: input.node } : {}),
        ...(input.mode === 'url' ? { url: input.url } : { requestedSchema: input.requestedSchema ?? {} }),
      }] : []);
      const questionIds = new Set(durableQuestions.map(input => input.questionId));
      const elicitationIds = new Set(durableElicitations.map(input => input.elicitationId));
      const liveQuestions = inputClosed ? [] : listPendingQuestions(conversationId)
        .filter(input => !questionIds.has(input.questionId));
      const liveElicitations = inputClosed ? [] : listPendingElicitations(conversationId)
        .filter(input => !elicitationIds.has(input.elicitationId));
      const durableToolCalls = durableInputs.flatMap(input => input.kind === 'approval' ? [input.toolCall] : []);
      const toolCallIds = new Set(durableToolCalls.map(input => input.id));
      const liveToolCalls = inputClosed ? [] : listPendingToolCalls(conversationId)
        .filter(input => !toolCallIds.has(input.id));
      const toolCalls = [...durableToolCalls, ...liveToolCalls];
      return NextResponse.json({ ...conversationData, pendingInputs: {
        questions: [...durableQuestions, ...liveQuestions],
        elicitations: [...durableElicitations, ...liveElicitations],
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
        nextSeq: executionEventBus.currentSeq(conversationId),
      } }, { headers: { 'Cache-Control': 'private, no-store' } });
    } else {
      // Use variable for logging
      log.warn(`Conversation state not found`, { requestId, conversationId });
      return NextResponse.json({ error: 'Conversation not found' }, { status: 404 });
    }

  } catch (error) {

    if (error instanceof ConversationLogReadPressureError) throw error;
    // Use variable for logging
    log.error('Error retrieving conversation state', {
      requestId,
      conversationId, // Use variable
      error: error instanceof Error ? { name: error.name, message: error.message, stack: error.stack } : error
    });
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// PATCH handler to update conversation properties (e.g., flowId)
async function PATCH_handler(
  request: NextRequest,
  { params }: { params: Promise<{ conversationId: string }> }
) {
  const _lock = await assertUnlocked({ openai: true });
  if (_lock) return _lock;
  // Defense-in-depth localhost / DNS-rebinding guard (#143).
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;

  const conversationId = (await params).conversationId;
  const requestId = `conv-patch-${Date.now()}`;
  log.info('Handling PATCH request for conversation', { requestId, conversationId });

  if (!conversationId) {
    log.warn('Missing conversationId parameter', { requestId });
    return NextResponse.json({ error: 'Missing conversationId parameter' }, { status: 400 });
  }

  let updateData: Partial<SharedState>;
  try {
    const jsonBody = await readJsonBody(request);
    if (!jsonBody.ok) return jsonBody.response;
    updateData = jsonBody.value;
    log.debug('Received update data', { requestId, conversationId, updateData: JSON.stringify(updateData) });
  } catch (error) {
    if (error instanceof ConversationLogReadPressureError) throw error;
    log.warn('Invalid JSON in PATCH request body', { requestId, conversationId, error });
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  }

  // Build the set of allowed updates from whichever recognized fields are present
  // (flowId and/or requireApproval). Other fields are ignored.
  const allowedUpdates: Partial<SharedState> = {};
  let requestedQuickChatModelId: string | undefined;
  let hasModelOverridesUpdate = false;
  let parsedModelOverrides: ConversationModelOverrides | undefined;
  if ('flowId' in updateData) {
    if (typeof updateData.flowId !== 'string' && updateData.flowId !== null) {
      log.warn('Invalid flowId in PATCH request body', { requestId, conversationId });
      return NextResponse.json({ error: 'Invalid flowId in request body' }, { status: 400 });
    }
    allowedUpdates.flowId = updateData.flowId;
  }
  if ('personaTargetId' in updateData) {
    const personaNotLocal = assertLocalRequest(request, { strictLoopback: true });
    if (personaNotLocal) return personaNotLocal;
    if (
      typeof updateData.personaTargetId !== 'string'
      || !EnduringAgentIdSchema.safeParse(updateData.personaTargetId).success
    ) {
      return NextResponse.json({ error: 'Invalid personaTargetId in request body' }, { status: 400 });
    }
    allowedUpdates.personaTargetId = updateData.personaTargetId;
  }
  if ('requireApproval' in updateData) {
    if (typeof updateData.requireApproval !== 'boolean') {
      log.warn('Invalid requireApproval in PATCH request body', { requestId, conversationId });
      return NextResponse.json({ error: 'requireApproval must be a boolean' }, { status: 400 });
    }
    allowedUpdates.requireApproval = updateData.requireApproval;
  }
  // Manual rename (issue #134, item 2). Trim and cap the length; an empty title
  // after trimming is rejected so a conversation can't be renamed to blank.
  if ('title' in updateData) {
    if (typeof updateData.title !== 'string') {
      log.warn('Invalid title in PATCH request body', { requestId, conversationId });
      return NextResponse.json({ error: 'title must be a string' }, { status: 400 });
    }
    const trimmed = updateData.title.trim().slice(0, 200);
    if (!trimmed) {
      log.warn('Empty title in PATCH request body', { requestId, conversationId });
      return NextResponse.json({ error: 'title must not be empty' }, { status: 400 });
    }
    allowedUpdates.title = trimmed;
  }
  if ('quickChatModelId' in updateData) {
    if (typeof updateData.quickChatModelId !== 'string' || !updateData.quickChatModelId.trim()) {
      log.warn('Invalid quickChatModelId in PATCH request body', { requestId, conversationId });
      return NextResponse.json({ error: 'quickChatModelId must be a non-empty string' }, { status: 400 });
    }
    requestedQuickChatModelId = updateData.quickChatModelId.trim();
  }
  if ('modelOverrides' in updateData) {
    const validated = validateConversationModelOverrides(updateData.modelOverrides);
    if (!validated.ok) {
      log.warn('Invalid modelOverrides in PATCH request body', { requestId, conversationId, error: validated.error });
      return NextResponse.json({ error: validated.error }, { status: 400 });
    }
    hasModelOverridesUpdate = true;
    parsedModelOverrides = validated.value;
  }
  const hasQuickChatConfigUpdate = requestedQuickChatModelId !== undefined || hasModelOverridesUpdate;
  if (Object.keys(allowedUpdates).length === 0 && !hasQuickChatConfigUpdate) {
    log.warn('No updatable fields in PATCH request body', { requestId, conversationId, updateData: JSON.stringify(updateData) });
    return NextResponse.json({ error: 'No updatable fields provided (flowId, personaTargetId, requireApproval, title, quickChatModelId, modelOverrides)' }, { status: 400 });
  }
  if (hasQuickChatConfigUpdate && !(await isQuickChatEnabled())) {
    return NextResponse.json(
      { error: QUICK_CHAT_DISABLED_MESSAGE, code: QUICK_CHAT_DISABLED_CODE },
      { status: 403 },
    );
  }


  const storageKey = `conversations/${conversationId}` as StorageKey;

  // Only "Require tool approvals" changed while a run is going: save it into
  // that run now instead of after it ends, so its next batch uses it (#1284, R8).
  if (Object.keys(allowedUpdates).length === 1 && !hasQuickChatConfigUpdate && typeof allowedUpdates.requireApproval === 'boolean'
    && hasRegisteredRun(conversationId)) {
    try {
      const saved = await saveApprovalSettingDuringRun(conversationId, allowedUpdates.requireApproval,
        (state) => persistConversationState(storageKey, state));
      if (saved) {
        log.info('Saved the approval setting into the running conversation', { requestId, conversationId });
        return NextResponse.json(conversationSummaryOf(conversationId, saved), { status: 200 });
      }
    } catch (error) {
      if (error instanceof ConversationLogReadPressureError) throw error;
      log.error('Could not save the approval setting during a run', { requestId, conversationId,
        error: error instanceof Error ? { name: error.name, message: error.message } : error });
      return NextResponse.json({ error: 'Internal server error during update' }, { status: 500 });
    }
  }

  return withConversationExecutionLock(conversationId, async () => {
    try {
    // 1. Load existing state from storage
    const existingState = await loadItemBackend<SharedState | undefined>(storageKey, undefined);

    if (!existingState) {
      log.warn(`Conversation state not found for PATCH`, { requestId, conversationId });
      return NextResponse.json({ error: 'Conversation not found' }, { status: 404 });
    }
    if (isPersonaOwnedConversationState(existingState)) {
      const personaNotLocal = assertLocalRequest(request, { strictLoopback: true });
      if (personaNotLocal) return personaNotLocal;
    }
    if (existingState.personaArchived) {
      if (hasQuickChatConfigUpdate || Object.keys(allowedUpdates).some((key) => key !== 'title')) {
        return NextResponse.json(
          { error: 'An anonymized Persona archive is read-only except for its title.' },
          { status: 409 },
        );
      }
    }
    if (existingState.personaAttribution || existingState.personaInstructionContext) {
      return NextResponse.json(
        { error: 'Persona-owned conversation controls require the Persona dispatcher.' },
        { status: 409 },
      );
    }
    if (existingState.personaTargetId) {
      if (
        'flowId' in allowedUpdates
        || hasQuickChatConfigUpdate
        || ('personaTargetId' in allowedUpdates
          && allowedUpdates.personaTargetId !== existingState.personaTargetId)
      ) {
        return NextResponse.json(
          { error: 'A Persona-targeted conversation cannot switch execution target.' },
          { status: 409 },
        );
      }
    } else if (allowedUpdates.personaTargetId) {
      if ((existingState.messages?.length ?? 0) > 0 || isQuickChatFlowId(existingState.flowId)) {
        return NextResponse.json(
          { error: 'Only a fresh Flow conversation can be targeted to a Persona.' },
          { status: 409 },
        );
      }
      if (await getPersonaDeletionTombstone(allowedUpdates.personaTargetId)) {
        return NextResponse.json(
          { error: 'Persona is being deleted or has been deleted.' },
          { status: 409 },
        );
      }
      const persona = await getPersona(allowedUpdates.personaTargetId);
      if (!persona) {
        return NextResponse.json({ error: 'Persona not found.' }, { status: 404 });
      }
      if (
        persona.provisioningState === 'pending'
        || persona.lifecycleState === 'disabled'
        || persona.lifecycleState === 'error'
      ) {
        return NextResponse.json({ error: 'Persona is not available for chat.' }, { status: 409 });
      }
      // Empty string is the SharedState representation of no Flow authority.
      // The dispatcher replaces it with the resolved immutable Behavior Flow.
      allowedUpdates.flowId = '';
    }

    let clearQuickChatCache = false;
    if (hasQuickChatConfigUpdate) {
      if (!isQuickChatFlowId(existingState.flowId) || !existingState.flowSnapshot) {
        return NextResponse.json(
          { error: 'Model and generation settings can only be changed on a Quick Chat conversation.' },
          { status: 409 },
        );
      }
      const models = await modelService.loadModels();
      const targetModelId = requestedQuickChatModelId ?? getQuickChatModelId(existingState.flowSnapshot);
      const rawTargetModel = targetModelId ? models.find((m) => m.id === targetModelId) : undefined;
      const materializedTarget = rawTargetModel ? materializeFallbackPolicy(rawTargetModel, models) : undefined;
      if (requestedQuickChatModelId !== undefined) {
        if (!materializedTarget) {
          return NextResponse.json({ error: `Unknown model "${requestedQuickChatModelId}".` }, { status: 400 });
        }
        if (materializedTarget.supportsTools === false) {
          return NextResponse.json(
            { error: 'Choose an AI that can use connected apps, or connect one on the AI page.' },
            { status: 400 },
          );
        }
        allowedUpdates.flowSnapshot = withQuickChatModel(existingState.flowSnapshot, materializedTarget.id);
        clearQuickChatCache = true;
      }
      const candidateOverrides = hasModelOverridesUpdate ? parsedModelOverrides : existingState.modelOverrides;
      allowedUpdates.modelOverrides = sanitizeConversationModelOverrides(candidateOverrides, materializedTarget);
    }

    if (
      'flowId' in allowedUpdates
      && isQuickChatFlowId(existingState.flowId)
      && !isQuickChatFlowId(allowedUpdates.flowId)
    ) {
      allowedUpdates.flowSnapshot = undefined;
      allowedUpdates.modelOverrides = undefined;
      clearQuickChatCache = true;
    }

    // 2. Update the state. Settings-only changes (e.g. toggling requireApproval,
    // renaming — issue #134, or adjusting Quick Chat model/overrides) must NOT
    // bump updatedAt — otherwise flipping a checkbox or editing the title or
    // effort would re-sort the conversation to the top.
    const SETTINGS_ONLY_FIELDS = new Set(['requireApproval', 'title', 'modelOverrides', 'flowSnapshot']);
    const isSettingsOnly = Object.keys(allowedUpdates).every(k => SETTINGS_ONLY_FIELDS.has(k));
    const nextUpdatedAt = isSettingsOnly ? existingState.updatedAt : Date.now();

    const updatedState: SharedState = {
      ...existingState,
      ...allowedUpdates, // Apply validated updates
      updatedAt: nextUpdatedAt,
    };

    // 3. Save updated state back to storage
    await saveItem(storageKey, updatedState);
    await persistConversationSummary(conversationId, updatedState);
    let targetDeletedAfterSave = false;
    if (allowedUpdates.personaTargetId && !existingState.personaTargetId) {
      try {
        targetDeletedAfterSave = Boolean(
          await getPersonaDeletionTombstone(allowedUpdates.personaTargetId),
        );
      } catch {
        targetDeletedAfterSave = true;
      }
    }
    if (targetDeletedAfterSave) {
      await saveItem(storageKey, existingState);
      await persistConversationSummaryStrict(conversationId, existingState);
      return NextResponse.json(
        { error: 'Persona is being deleted or has been deleted.' },
        { status: 409 },
      );
    }
    log.info(`Successfully updated and saved conversation state`, { requestId, conversationId, updatedFields: Object.keys(allowedUpdates) });

    // 4. Update in-memory state if it exists
    if (FlowExecutor.conversationStates.has(conversationId)) {
      const inMemoryState = FlowExecutor.conversationStates.get(conversationId);
      if (inMemoryState) {
         const updatedInMemoryState = { ...inMemoryState, ...allowedUpdates, updatedAt: updatedState.updatedAt };
         FlowExecutor.conversationStates.set(conversationId, updatedInMemoryState);
         log.debug(`Updated conversation state in memory`, { requestId, conversationId });
      }
    }
    if (clearQuickChatCache) {
      FlowExecutor.clearFlowCache(quickChatFlowId(conversationId));
    }

    // 5. Return updated summary (including quick-chat model/overrides when applicable)
    const quickChatModelId = isQuickChatFlowId(updatedState.flowId)
      ? getQuickChatModelId(updatedState.flowSnapshot)
      : undefined;
    return NextResponse.json(
      {
        ...conversationSummaryOf(conversationId, updatedState),
        ...(quickChatModelId ? { quickChatModelId } : {}),
        ...(updatedState.modelOverrides ? { modelOverrides: updatedState.modelOverrides } : {}),
      },
      { status: 200 },
    );

    } catch (error) {

      if (error instanceof ConversationLogReadPressureError) throw error;
      log.error('Error updating conversation state', {
        requestId,
        conversationId,
        storageKey,
        error: error instanceof Error ? { name: error.name, message: error.message, stack: error.stack } : error
      });
      return NextResponse.json({ error: 'Internal server error during update' }, { status: 500 });
    }
  });
}


/** The sidebar summary a PATCH answers with. */
function conversationSummaryOf(conversationId: string, updatedState: SharedState): ConversationListItem {
  return {
    id: conversationId, // Use the conversationId from params
    title: updatedState.title,
    flowId: updatedState.flowId || null,
    createdAt: updatedState.createdAt,
    updatedAt: updatedState.updatedAt,
    // Pass the status through as-is. A never-run conversation has status
    // undefined; defaulting it to 'completed' here made the frontend show a
    // "Conversation completed" badge as soon as a flow was selected.
    status: updatedState.status,
    ...((updatedState.personaAttribution?.personaId ?? updatedState.personaTargetId)
      ? { personaId: updatedState.personaAttribution?.personaId ?? updatedState.personaTargetId }
      : {}),
    ...(updatedState.personaAttribution?.activityId
      ? { activityId: updatedState.personaAttribution.activityId }
      : {}),
    ...(updatedState.personaAttribution?.behaviorRevisionId
      ? { behaviorRevisionId: updatedState.personaAttribution.behaviorRevisionId }
      : {}),
    ...(updatedState.personaArchived ? { personaArchived: true as const } : {}),
  };
}

// DELETE handler to remove conversation state
async function DELETE_handler(
  request: NextRequest,
  { params }: { params: Promise<{ conversationId: string }> }
) {
  const _lock = await assertUnlocked({ openai: true });
  if (_lock) return _lock;
  // Defense-in-depth localhost / DNS-rebinding guard (#143).
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;

  const conversationId = (await params).conversationId; // Direct access instead of destructuring
  const requestId = `conv-delete-${Date.now()}`;
  log.info('Handling DELETE request for conversation', { requestId, conversationId });

  if (!conversationId) {
    log.warn('Missing conversationId parameter', { requestId });
    return NextResponse.json({ error: 'Missing conversationId parameter' }, { status: 400 });
  }

  // Ids become file names; refuse anything that couldn't be a conversation id
  // (also blocks path traversal through the URL parameter).
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(conversationId)) {
    log.warn('Refusing DELETE for unsafe conversationId', { requestId });
    return NextResponse.json({ error: 'Invalid conversationId' }, { status: 400 });
  }

  const preLockLiveState = FlowExecutor.conversationStates.get(conversationId);
  const hasLiveExecution = hasRegisteredRun(conversationId)
    || ['running', 'waiting', 'awaiting_tool_approval', 'paused_debug'].includes(preLockLiveState?.status ?? '');
  let tombstonedBeforeLock = false;
  if (hasLiveExecution && (!preLockLiveState || !isPersonaOwnedConversationState(preLockLiveState))) {
    markConversationDeleted(conversationId);
    tombstonedBeforeLock = true;
    cancelConversationExecution(conversationId, 'Conversation deleted.');
  }

  return withConversationExecutionLock(conversationId, async () => {
    try {
    const existingState = FlowExecutor.conversationStates.get(conversationId)
      ?? await loadItemBackend<SharedState | undefined>(
        `conversations/${conversationId}` as StorageKey,
        undefined,
      );
    if (existingState && isPersonaOwnedConversationState(existingState)) {
      if (tombstonedBeforeLock) unmarkConversationDeleted(conversationId);
      const personaNotLocal = assertLocalRequest(request, { strictLoopback: true });
      if (personaNotLocal) return personaNotLocal;
      const conflict = await personaConversationDeleteConflict(existingState, conversationId);
      if (conflict) return NextResponse.json({ error: conflict }, { status: 409 });
    }
    // Tombstone FIRST: from here on, the persistence chokepoint and the
    // conversation-log tap refuse this id, so an in-flight run can no longer
    // re-write ("resurrect") the files we are about to remove. Rolled back in
    // the catch below if the delete fails.
    if (!tombstonedBeforeLock) markConversationDeleted(conversationId);

    // Stop any in-flight run and clean up the in-memory state. The running
    // loop holds a closure reference to this same state object, so setting the
    // flag reaches it. While the run is 'running' the entry must STAY in the
    // map: descendant subflows walk it for ancestor cancellation, and runFlow's
    // final cleanup drops it (tombstoned ids are never re-registered).
    const inMemoryState = FlowExecutor.conversationStates.get(conversationId);
    if (inMemoryState) {
      inMemoryState.isCancelled = true;
      if (inMemoryState.status !== 'running') {
        FlowExecutor.conversationStates.delete(conversationId);
      }
      log.debug(`Cancelled and cleaned up in-memory conversation state`, { requestId, conversationId, status: inMemoryState.status });
    }

    // Delete the state file through the storage layer: same path derivation as
    // every writer (the old hand-built process.cwd() path missed the real file
    // whenever FLUJO_DATA_DIR was set, so conversations "reappeared"), and the
    // per-key write chain serializes the unlink behind any in-flight persist of
    // the same conversation. A missing file is treated as already deleted.
    await deleteCollectionItem('conversations', conversationId);
    await deleteConversationSummary(conversationId);
    await deleteChatProject(conversationId);
    log.info(`Deleted conversation state from storage`, { requestId, conversationId });

    // A Quick-Chat (issue #61) carried its flow as an in-memory snapshot compiled
    // under the namespaced id quickchat-<conversationId>; evict that cache entry
    // so snapshots don't accumulate. Targeted by id, so it can never evict a
    // real (shared) flow's compiled cache.
    FlowExecutor.clearFlowCache(quickChatFlowId(conversationId));

    // Remove the append-only conversation log alongside the state (idempotent).
    await deleteConversationLog(conversationId);

    // Remove exact historical SDK-request sidecars and their archived media.
    await deleteModelTurnArchive(conversationId);

    // Remove the conversation's run-scoped resources (Tier 3; idempotent).
    await deleteRunResources(conversationId);

    return new Response(null, { status: 204 }); // Success, No Content

    } catch (error) {

      if (error instanceof ConversationLogReadPressureError) throw error;
      // The conversation still exists (delete failed) — clear the tombstone so
      // it isn't left permanently unpersistable/unloggable.
      unmarkConversationDeleted(conversationId);
      log.error('Error deleting conversation', {
        requestId,
        conversationId,
        error: error instanceof Error ? { name: error.name, message: error.message, stack: error.stack, code: (error as NodeJS.ErrnoException).code } : error
      });
      return NextResponse.json({ error: 'Failed to delete conversation' }, { status: 500 });
    }
  });
}

export const GET = withWorkspaceRoute(GET_handler);
export const PATCH = withWorkspaceRoute(PATCH_handler);
export const DELETE = withWorkspaceRoute(DELETE_handler);
