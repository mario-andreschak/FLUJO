import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { NextRequest, NextResponse } from 'next/server';
import { createLogger } from '@/utils/logger';
import { nameOtherVersions } from '@/backend/execution/flow/chatVersions';
import { deleteConversations } from '@/backend/execution/flow/deleteConversations';
import { touchConversationsInIndex } from '@/backend/execution/flow/conversationIndex';
import { withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { pausedUntil, shownStatus } from '@/backend/execution/flow/pendingInputs';
import { isPersonaOwnedConversationState } from '@/backend/execution/flow/personaConversationOwnership';
import { SharedState } from '@/backend/execution/flow/types';
import { StorageKey } from '@/shared/types/storage';
import type { ConversationOverview } from '@/shared/types/conversation';
import { buildContextInfo } from '@/backend/execution/flow/conversationContextInfo';
import { getQuickChatModelId, isQuickChatFlowId } from '@/utils/shared/quickChat';
import {
  validateConversationModelOverrides,
  type ConversationModelOverrides,
} from '@/shared/types/model/overrides';
import {
  isQuickChatEnabled,
  QUICK_CHAT_DISABLED_CODE,
  QUICK_CHAT_DISABLED_MESSAGE,
} from '@/backend/services/workspace/modelAccess';
import { readConversationPage, type ConversationPage } from '@/backend/execution/flow/conversationPage';
import { isStoppedConversation } from '@/utils/shared/conversationStatus';
import { deriveLastErrorFromLastResponse } from '@/backend/execution/flow/normalizeError';
import { conversationSidebarTitle } from '@/backend/execution/flow/summarizeConversation';
import { projectLazyToolPayloads } from '@/backend/execution/flow/lazyToolPayloads';
import { EnduringAgentIdSchema } from '@/shared/types/enduringAgent';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { approvalLevelOf, requestedLevel, saveApprovalSetting, savedLevel } from '@/backend/execution/flow/approvalSetting';
import { changeAtRest, runningConversation, saveDuringRun } from '@/backend/execution/flow/conversationChange';
import { isRequestedApproval, type RequestedApproval } from '@/shared/types/approval';
import { hasRegisteredRun } from '@/backend/execution/flow/cancellationCoordinator';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { approvalsOf, openCardsOf } from '@/backend/services/pendingInputs/openMatters';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import { changeSetupOfChat } from '@/backend/execution/flow/chatSetup/changeSetup';
import { optionsOf } from '@/backend/execution/flow/chatSetup/options';
import { refusedSetup } from '@/backend/execution/flow/chatSetup/refusedSetup';
import { asNextAnswerFinds, setupOfChat } from '@/backend/execution/flow/chatSetup/setupOfChat';
import { tellSetup } from '@/backend/execution/flow/chatSetup/tellSetup';
import { ChatSetupError } from '@/backend/execution/flow/chatSetup/types';
import type { ChatSetup } from '@/shared/types/chatPage';
import { readJsonBody } from '@/utils/http/jsonBody';
import { jsonInPieces } from '@/utils/http/jsonInPieces';
import { refusal, refusalOf } from '@/shared/refusal';

const log = createLogger('app/v1/chat/conversations/[conversationId]/route');

async function GET_handler(
  request: NextRequest,
  { params }: { params: Promise<{ conversationId: string }> } // Reverted to using params destructuring
) {
  const _lock = await assertUnlocked({ openai: true, toRead: true });
  if (_lock) return _lock;
  // Defense-in-depth localhost / DNS-rebinding guard (#143).
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;

  const awaitedParams = await params; // Await the params object
  const conversationId = awaitedParams.conversationId; // Access conversationId from awaited params
  const requestId = `conv-get-${Date.now()}`;
  const parsedMessageLimit = Number.parseInt(request.nextUrl.searchParams.get('messageLimit') ?? '', 10);
  const messageLimit = Number.isFinite(parsedMessageLimit)
    ? Math.min(Math.max(1, parsedMessageLimit), Number.MAX_SAFE_INTEGER)
    : undefined;
  log.info('Handling GET request for conversation state', { requestId, conversationId });

  if (!conversationId) { // Check using the variable
    log.warn('Missing conversationId parameter', { requestId });
    return NextResponse.json({ error: 'Missing conversationId parameter' }, { status: 400 });
  }

  try {
    let chat: ConversationPage | undefined;
    try {
      chat = await readConversationPage(conversationId, messageLimit === undefined ? undefined : { limit: messageLimit });
    } catch (storageError) {
      log.warn(`Error loading conversation state from storage`, { requestId, conversationId, error: storageError });
      // Continue, maybe it's just not created yet or error is transient
    }

    if (chat) {
      const { state: sharedState, messages: displayedMessages, totalCount, source: transcriptSource } = chat;
      const next = asNextAnswerFinds(sharedState as SharedState);
      if (isPersonaOwnedConversationState(sharedState)) {
        const notLoopback = assertLocalRequest(request, { strictLoopback: true });
        if (notLoopback) return notLoopback;
      }
      const transcriptWindow = {
        truncated: totalCount > displayedMessages.length,
        loadedCount: displayedMessages.length,
        totalCount,
        source: transcriptSource,
      };
      const messagesWithIds = request.nextUrl.searchParams.get('compactToolPayloads') === '1'
        ? await projectLazyToolPayloads(displayedMessages, conversationId)
        : displayedMessages;

      // Use variable for logging
      log.info(`Returning conversation state`, { requestId, conversationId, live: chat.live, messageCount: messagesWithIds.length, status: sharedState.status });

      // Construct the response object matching the structure expected by the frontend's Conversation type
      // Note: We are not explicitly typing with the frontend 'Conversation' type here to avoid backend importing frontend types.
      const conversationData = {
        id: sharedState.conversationId || conversationId, // Prefer state ID, fallback to param
        title: conversationSidebarTitle(sharedState as SharedState),
        messages: messagesWithIds, // Use messages with guaranteed IDs
        ...(chat.live && sharedState.openMessage ? { openMessage: sharedState.openMessage } : {}),
        transcriptWindow,
        // Only the durable event projection supplies authoritative origins.
        ...(transcriptSource === 'durable-log' ? { messageProvenanceVersion: 1 } : {}),
        setup: await setupOfChat(conversationId, sharedState as SharedState).catch(error => {
          log.warn('Could not say who answers next; the talk is shown without it', { requestId, conversationId, error });
          return undefined;
        }),
        flowId: next.flowId || null, // Ensure flowId is included
        ...(isQuickChatFlowId(next.flowId) && getQuickChatModelId(next.flowSnapshot)
          ? { quickChatModelId: getQuickChatModelId(next.flowSnapshot) }
          : {}),
        ...(next.modelOverrides ? { modelOverrides: next.modelOverrides } : {}),
        ...((next.personaAttribution?.personaId ?? next.personaTargetId)
          ? { personaId: next.personaAttribution?.personaId ?? next.personaTargetId }
          : {}),
        ...((next.personaAttribution?.personaId ?? next.personaTargetId) && next.personaBehaviorSlotKey
          ? { personaBehaviorSlotKey: next.personaBehaviorSlotKey }
          : {}),
        ...(next.personaAttribution?.activityId
          ? { activityId: next.personaAttribution.activityId }
          : {}),
        ...(next.personaAttribution?.behaviorRevisionId
          ? { behaviorRevisionId: next.personaAttribution.behaviorRevisionId }
          : {}),
        ...(next.personaArchived ? { personaArchived: true as const } : {}),
        requireApproval: next.requireApproval === true,
        approvalLevel: approvalLevelOf(next),
        createdAt: sharedState.createdAt || 0,
        updatedAt: sharedState.updatedAt || Date.now(), // Use current time if missing
        status: shownStatus(sharedState),
        // The chat stands still until its AI takes work again, and goes on by itself then.
        resumesAt: pausedUntil(sharedState),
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
        contextInfo: await buildContextInfo({ ...sharedState, messages: chat.contextUsage ? [chat.contextUsage] : [] }),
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
      const cards = openCardsOf(conversationId, inputClosed ? [] : sharedState.pendingInputs);
      // A run waiting for a person has no live stream left after a reload or a restart,
      // so the chat rebuilds its approval prompt from this: its own calls and its helpers'.
      const pendingToolCalls = sharedState.status === 'awaiting_tool_approval' && sharedState.pendingToolCalls?.length
        ? approvalsOf(conversationId, sharedState) : undefined;
      return jsonInPieces({ ...conversationData, pendingToolCalls, pendingInputs: {
        ...cards,
        ...(inputClosed ? { questions: [], elicitations: [] } : {}),
        // A team goes on asking after the chat's own run is over (#1965).
        ...(sharedState.personaArchived ? { toolCalls: undefined } : {}),
        nextSeq: executionEventBus.currentSeq(conversationId),
      } }, { 'Cache-Control': 'private, no-store' });
    } else {
      // Use variable for logging
      log.warn(`Conversation state not found`, { requestId, conversationId });
      return NextResponse.json(refusal('chat-gone', 'Conversation not found'), { status: 404 });
    }

  } catch (error) {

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
    log.warn('Invalid JSON in PATCH request body', { requestId, conversationId, error });
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  }

  // Build the set of allowed updates from whichever recognized fields are present
  // (flowId and/or requireApproval). Other fields are ignored.
  const allowedUpdates: Partial<SharedState> = {};
  let approval: RequestedApproval | undefined;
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
    if (!isRequestedApproval(updateData.requireApproval)) {
      log.warn('Invalid requireApproval in PATCH request body', { requestId, conversationId });
      return NextResponse.json({ error: 'requireApproval must be true, false, "ask", "matters" or "never"' }, { status: 400 });
    }
    approval = updateData.requireApproval;
  }
  const levelIn = (state: Pick<SharedState, 'requireApproval' | 'chosen'>) => approval === undefined ? {} : savedLevel(requestedLevel(approval, approvalLevelOf(state)), state);
  // Manual rename (issue #134, item 2). An empty title
  // after trimming is rejected so a conversation can't be renamed to blank.
  if ('title' in updateData) {
    if (typeof updateData.title !== 'string') {
      log.warn('Invalid title in PATCH request body', { requestId, conversationId });
      return NextResponse.json({ error: 'title must be a string' }, { status: 400 });
    }
    const trimmed = updateData.title.trim();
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
      return NextResponse.json(refusalOf(validated), { status: 400 });
    }
    hasModelOverridesUpdate = true;
    parsedModelOverrides = validated.value;
  }
  const hasQuickChatConfigUpdate = requestedQuickChatModelId !== undefined || hasModelOverridesUpdate;
  if (Object.keys(allowedUpdates).length === 0 && approval === undefined && !hasQuickChatConfigUpdate) {
    log.warn('No updatable fields in PATCH request body', { requestId, conversationId, updateData: JSON.stringify(updateData) });
    return NextResponse.json({ error: 'No updatable fields provided (flowId, personaTargetId, requireApproval, title, quickChatModelId, modelOverrides)' }, { status: 400 });
  }
  if (hasQuickChatConfigUpdate && !(await isQuickChatEnabled())) {
    return NextResponse.json(
      { error: QUICK_CHAT_DISABLED_MESSAGE, code: QUICK_CHAT_DISABLED_CODE },
      { status: 403 },
    );
  }


  const { flowId, personaTargetId, title } = allowedUpdates;
  const changesAnswerer = personaTargetId !== undefined || requestedQuickChatModelId !== undefined
    || (flowId !== undefined && !isQuickChatFlowId(flowId));
  const answererFor = (now: ChatSetup): ChatSetup['answerer'] => {
    if (personaTargetId) return { kind: 'memory', id: personaTargetId, name: '' };
    if (requestedQuickChatModelId) return { kind: 'ai', id: requestedQuickChatModelId, name: '' };
    if (!changesAnswerer) return now.answerer;
    return flowId ? { kind: 'agent', id: flowId, name: '' } : { kind: 'ai', id: '', name: '' };
  };
  const withRequested = ({ instructions, options, newerVersion: _newer, missing: _missing, ...now }: ChatSetup): ChatSetup => {
    const answerer = answererFor(now);
    const staysAi = requestedQuickChatModelId !== undefined || !changesAnswerer;
    return {
      ...now,
      answerer,
      apps: staysAi ? now.apps : [],
      ...(staysAi && instructions ? { instructions } : {}),
      options: hasModelOverridesUpdate ? optionsOf(parsedModelOverrides) : staysAi ? options : undefined,
      level: approval === undefined ? now.level : requestedLevel(approval, now.level),
    };
  };

  const storageKey = `conversations/${conversationId}` as StorageKey;
  const nowTheirOwnName = 'title' in allowedUpdates ? { firstWordsTitle: '' } : {};

  // The name and when the chat asks are saved into a run that is going,
  // not after it ends, so its next batch uses the setting (#1284, R8).
  if (!hasQuickChatConfigUpdate && Object.keys(allowedUpdates).every(key => key === 'title') && hasRegisteredRun(conversationId)) {
    try {
      const settings = { ...allowedUpdates, ...levelIn(runningConversation(conversationId) ?? {}), ...nowTheirOwnName };
      const save = () => saveDuringRun(conversationId, settings, (state) => persistConversationState(storageKey, state));
      const saved = await (approval === undefined ? save() : saveApprovalSetting(conversationId, save));
      if (saved) {
        await renameMeetingOf(saved, title);
        if (title !== undefined) nameOtherVersions(conversationId, title);
        log.info('Saved the change into the running conversation', { requestId, conversationId });
        if (approval !== undefined) {
          await (saved.nextSetup ? changeSetupOfChat(conversationId, withRequested) : tellSetup(conversationId));
        }
        return NextResponse.json({ ...conversationSummaryOf(conversationId, saved), at: { list: touchConversationsInIndex([]) } }, { status: 200 });
      }
    } catch (error) {
      log.error('Could not save the change during a run', { requestId, conversationId,
        error: error instanceof Error ? { name: error.name, message: error.message } : error });
      return NextResponse.json({ error: 'Internal server error during update' }, { status: 500 });
    }
  }

  try {
    const chat = await loadConversationState(conversationId, { throwOnReadError: true });
    if (!chat) {
      log.warn(`Conversation state not found for PATCH`, { requestId, conversationId });
      return NextResponse.json(refusal('chat-gone', 'Conversation not found'), { status: 404 });
    }
    if (isPersonaOwnedConversationState(chat)) {
      const personaNotLocal = assertLocalRequest(request, { strictLoopback: true });
      if (personaNotLocal) return personaNotLocal;
    }
    if (hasModelOverridesUpdate && requestedQuickChatModelId === undefined
      && (changesAnswerer || !isQuickChatFlowId(asNextAnswerFinds(chat).flowId))) {
      return NextResponse.json(refusal('answerer_missing', 'Choose an AI for this conversation to change how it answers.'), { status: 409 });
    }
    let updated = chat;
    if (changesAnswerer || hasModelOverridesUpdate || approval !== undefined) {
      updated = await changeSetupOfChat(conversationId, withRequested, { followsAgent: Boolean(flowId) });
    }
    if (title !== undefined) {
      updated = await withConversationExecutionLock(conversationId, async () => {
        const latest = await loadConversationState(conversationId, { throwOnReadError: true });
        if (!latest) throw new ChatSetupError('Conversation not found', 404);
        await changeAtRest(conversationId, latest, () => { Object.assign(latest, { title, ...nowTheirOwnName }); });
        return latest;
      });
      await renameMeetingOf(updated, title);
      nameOtherVersions(conversationId, title);
    }
    log.info(`Successfully updated and saved conversation state`, { requestId, conversationId, updatedFields: Object.keys(updateData) });
    const next = asNextAnswerFinds(updated);
    const quickChatModelId = isQuickChatFlowId(next.flowId) ? getQuickChatModelId(next.flowSnapshot) : undefined;
    return NextResponse.json({
      ...conversationSummaryOf(conversationId, next),
      ...(quickChatModelId ? { quickChatModelId } : {}),
      ...(next.modelOverrides ? { modelOverrides: next.modelOverrides } : {}),
      at: { list: touchConversationsInIndex([]) },
    }, { status: 200 });
  } catch (error) {
    if (error instanceof ChatSetupError) {
      const isUnknownAi = requestedQuickChatModelId !== undefined && error.code === 'answerer_missing';
      return refusedSetup(isUnknownAi ? new ChatSetupError(error.message, 400, error.code) : error);
    }
    log.error('Error updating conversation state', {
      requestId,
      conversationId,
      storageKey,
      error: error instanceof Error ? { name: error.name, message: error.message, stack: error.stack } : error
    });
    return NextResponse.json({ error: 'Internal server error during update' }, { status: 500 });
  }
}

/** A meeting has the name of its chat. */
async function renameMeetingOf({ conversationId, meetingRoom }: Readonly<SharedState>, title: string | undefined): Promise<void> {
  if (!meetingRoom || title === undefined) return;
  const { meetingEngine } = await import('@/backend/execution/meeting');
  await meetingEngine.rename(conversationId!, title);
}

/** The sidebar summary a PATCH answers with. */
function conversationSummaryOf(conversationId: string, updatedState: Readonly<SharedState>): ConversationOverview {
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

  const personaNotLocal = assertLocalRequest(request, { strictLoopback: true });
  const { kept } = await deleteConversations([conversationId], personaNotLocal ? 'never' : 'with-owner-rules', 'only-these');
  const problem = kept.get(conversationId);
  if (!problem) return new Response(null, { status: 204 });
  if (problem.error) return NextResponse.json({ error: 'Failed to delete conversation' }, { status: 500 });
  return personaNotLocal ?? NextResponse.json(refusalOf({ ...problem, error: problem.reason }), { status: 409 });
}

export const GET = withWorkspaceRoute(GET_handler);
export const PATCH = withWorkspaceRoute(PATCH_handler);
export const DELETE = withWorkspaceRoute(DELETE_handler);
