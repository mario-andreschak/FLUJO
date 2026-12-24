import { randomUUID } from 'node:crypto';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { appendRawForState } from '@/backend/execution/flow/conversationLog';
import { withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import { isPersonaOwnedConversationState } from '@/backend/execution/flow/personaConversationOwnership';
import { eventsOfShownMessages, isInModelContext, shownMessages } from '@/backend/execution/flow/shownMessages';
import type { SharedState } from '@/backend/execution/flow/types';
import { copyQuickChatSetup } from '@/backend/services/flow/quickChatCopy';
import type { StorageKey } from '@/shared/types/storage';
import { DEFAULT_CONVERSATION_TITLE } from '@/utils/shared/conversationTitle';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { readJsonBodyOr } from '@/utils/http/jsonBody';
import { NextRequest, NextResponse } from 'next/server';

/** Copies a chat up to a message (`head`) or from it on (`tail`) into a new chat. */
async function POST_handler(
  request: NextRequest,
  { params }: { params: Promise<{ conversationId: string }> },
) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;

  const { conversationId } = await params;
  const { messageId, half = 'head', title } = await readJsonBodyOr(request, {}) as {
    messageId?: unknown; half?: unknown; title?: unknown;
  };
  if (typeof messageId !== 'string' || !messageId || (half !== 'head' && half !== 'tail')) {
    return NextResponse.json({ error: 'messageId and half ("head" or "tail") are required' }, { status: 400 });
  }

  return withConversationExecutionLock(conversationId, async () => {
    const source = await loadConversationState(conversationId);
    if (!source) return NextResponse.json({ error: 'Conversation not found' }, { status: 404 });
    if (isPersonaOwnedConversationState(source)) {
      return NextResponse.json(
        { error: 'Persona-owned conversation controls require the Persona dispatcher.' },
        { status: 409 },
      );
    }
    const messages = shownMessages(source);
    const index = messages.findIndex(message => message.id === messageId);
    if (index < 0) return NextResponse.json({ error: 'Message not found in conversation' }, { status: 404 });
    const part = half === 'head' ? messages.slice(0, index + 1) : messages.slice(index);

    const copyId = randomUUID();
    const now = Date.now();
    const copy: SharedState = {
      conversationId: copyId,
      title: typeof title === 'string' && title.trim() ? title.trim().slice(0, 200) : source.title ?? DEFAULT_CONVERSATION_TITLE,
      flowId: source.flowId,
      ...await copyQuickChatSetup(source.flowId, copyId),
      requireApproval: source.requireApproval,
      trackingInfo: { executionId: `exec-${copyId}-${now}`, startTime: now, nodeExecutionTracker: [] },
      messages: [
        ...source.messages.filter(message => message.role === 'system'),
        ...part.filter(isInModelContext),
      ],
      status: 'completed',
      source: 'chat',
      currentNodeId: part.findLast(message => message.processNodeId)?.processNodeId,
      lastUserMessageAt: part.findLast(message => message.role === 'user')?.timestamp,
      createdAt: now,
      updatedAt: now,
    };
    await appendRawForState(copy, eventsOfShownMessages(part));
    await persistConversationState(`conversations/${copyId}` as StorageKey, copy);
    return NextResponse.json({ conversationId: copyId }, { status: 201 });
  });
}

export const POST = withWorkspaceRoute(POST_handler);
