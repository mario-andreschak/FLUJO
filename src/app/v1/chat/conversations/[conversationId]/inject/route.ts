import { createHash } from 'crypto';

import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { NextRequest, NextResponse } from 'next/server';
import { createLogger } from '@/utils/logger';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { enqueueSteeringMessage } from '@/backend/execution/flow/steeringInbox';
import { submitPersonaFlowDispatch } from '@/backend/services/enduringAgents/personaDispatcher';
import { endWaitsForNewMessage } from '@/backend/services/pendingInputs/openMatters';
import { FlujoChatMessage } from '@/shared/types/chat';
import { isAnsweredByPersona, isPersonaOwnedConversationState } from '@/backend/execution/flow/personaConversationOwnership';
import {
  loadPersistedConversationState as loadPersistedState,
  personaRelatedAction,
} from '@/backend/execution/flow/conversationSteeringTarget';
import { readJsonBody } from '@/utils/http/jsonBody';
import { sendMessage, sentMessageOf } from '@/backend/execution/flow/chatMessages';
import { answerChatRequest } from '@/backend/execution/flow/chatRequestError';
import { currentAccountPrincipal } from '@/backend/services/accounts/context';
import { personOf } from '@/backend/services/accounts/person';
import { isForSomebodyElse, whoseWorkNow } from '@/backend/services/accounts/whoseWork';
import { refusal } from '@/shared/refusal';

const log = createLogger('app/v1/chat/conversations/[conversationId]/inject/route');

function injectionIdempotencyKey(
  conversationId: string,
  messageId: string,
  content: string,
): string {
  const digest = createHash('sha256')
    .update(JSON.stringify({ conversationId, messageId, content }))
    .digest('hex');
  return `chat-inject:${digest}`;
}

/**
 * Mid-run steering: hand a user message to a run that is ALREADY in flight.
 *
 * The run loop folds it into the transcript at its next safe boundary (between
 * tool batches / before the next model call), so a correction reaches the model
 * that is going the wrong way instead of waiting for the whole run to finish
 * and then starting a separate turn.
 *
 * Persona-backed conversations use their trusted durable attribution and
 * mailbox, which also permits related input to coalesce while the Activity is
 * waiting. When nobody works in the conversation, the message is sent like any
 * other one and starts the work.
 */
async function POST_handler(
  request: NextRequest,
  { params }: { params: Promise<{ conversationId: string }> }
) {
  const _lock = await assertUnlocked({ openai: true });
  if (_lock) return _lock;
  // Same localhost / DNS-rebinding guard as the sibling routes: this writes
  // attacker-chosen text straight into a running agent's context.
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;

  const { conversationId } = await params;
  const requestId = `conv-inject-${Date.now()}`;

  if (!conversationId) {
    return NextResponse.json({ error: 'Missing conversationId parameter' }, { status: 400 });
  }

  const jsonBody = await readJsonBody(request);
  if (!jsonBody.ok) return jsonBody.response;
  const body: { content?: string; id?: string } = jsonBody.value;

  const content = typeof body.content === 'string' ? body.content : '';
  if (!content.trim()) {
    return NextResponse.json({ error: 'content is required' }, { status: 400 });
  }

  // Persona Activities own a durable mailbox and may be executing in another
  // process, so their persisted attribution is sufficient for admission. The
  // Persona runtime validates that the related Activity is still live/waiting.
  // Persona-less steering deliberately retains the legacy local-only rule.
  const liveState = FlowExecutor.conversationStates.get(conversationId);
  const sharedState = liveState ?? await loadPersistedState(conversationId);
  if (!sharedState) {
    log.info('Inject rejected — no live state for conversation', { requestId, conversationId });
    return NextResponse.json(
      { error: 'Conversation is not running', reason: 'not_running', conversation_id: conversationId },
      { status: 409 }
    );
  }
  if (isPersonaOwnedConversationState(sharedState)) {
    const notLoopback = assertLocalRequest(request);
    if (notLoopback) return notLoopback;
  }
  if (sharedState.personaArchived) {
    return NextResponse.json(
      { ...refusal('agent-deleted-chat', 'An anonymized Persona archive is read-only.'), reason: 'persona_archived' },
      { status: 409 },
    );
  }
  if (isAnsweredByPersona(sharedState) && !sharedState.personaAttribution) {
    return NextResponse.json(
      { error: 'Persona conversation attribution is incomplete.', reason: 'persona_attribution_incomplete' },
      { status: 409 },
    );
  }
  const relatedAction = sharedState.personaAttribution
    ? personaRelatedAction(sharedState)
    : undefined;
  // Keep the client-supplied id when present: the chat shows the message
  // optimistically and dedupes by id, so reusing it merges the canonical copy
  // into that bubble instead of rendering the message twice.
  const messageId = body.id || crypto.randomUUID();
  if ((!sharedState.personaAttribution && (!liveState || sharedState.status !== 'running' || isForSomebodyElse(whoseWorkNow(), sharedState)))
    || (sharedState.personaAttribution && !relatedAction)) {
    return answerChatRequest(async () => {
      const { entry } = await sendMessage(
        conversationId, sentMessageOf({ clientId: messageId, text: content, when: 'now' }), currentAccountPrincipal()?.userId);
      return NextResponse.json({ status: entry.state, accepted: true, conversation_id: conversationId, message_id: messageId }, { status: 202 });
    });
  }

  if (sharedState.personaAttribution && relatedAction) {
    const submission = await submitPersonaFlowDispatch({
      personaId: sharedState.personaAttribution.personaId,
      idempotencyKey: injectionIdempotencyKey(conversationId, messageId, content),
      kind: 'assignment',
      source: { kind: 'chat', sourceId: conversationId },
      relationKey: conversationId,
      relatedAction,
      summary: relatedAction === 'steer'
        ? 'Mid-run conversation steering'
        : 'Conversation input while Activity is waiting',
      flowInput: {
        messages: [{
          id: messageId,
          role: 'user',
          content,
          // The dispatcher replaces this with its durable creation timestamp
          // before delivery. A constant keeps identical retries hash-identical.
          timestamp: 0,
          injected: true,
        } as FlujoChatMessage],
        mode: 'conversation',
        conversationId,
        userTurn: true,
        source: 'chat',
      },
    }, { waitForCompletion: false });

    log.info('Submitted durable Persona conversation input', {
      requestId,
      conversationId,
      messageId,
      dispatchId: submission.dispatch.id,
      routingDecision: submission.decision,
    });
    if (relatedAction === 'steer') await endWaitsForNewMessage(conversationId);

    return NextResponse.json({
      status: submission.dispatch.state,
      accepted: true,
      conversation_id: conversationId,
      message_id: messageId,
      dispatch_id: submission.dispatch.id,
      routing_decision: submission.decision,
    }, { status: 202 });
  }

  const writtenBy = await personOf();
  const message: FlujoChatMessage = {
    id: messageId,
    role: 'user',
    content,
    timestamp: Date.now(),
    injected: true,
    ...(writtenBy ? { writtenBy } : {}),
  };

  enqueueSteeringMessage(conversationId, message);
  await endWaitsForNewMessage(conversationId);
  log.info('Queued steering message for live run', { requestId, conversationId, messageId: message.id });

  return NextResponse.json({
    status: 'queued',
    conversation_id: conversationId,
    message_id: message.id,
  });
}

export const POST = withWorkspaceRoute(POST_handler);
