import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { participantsDenied } from '@/app/v1/meetings/_access';
import { changeSetupOfChat } from '@/backend/execution/flow/chatSetup/changeSetup';
import { requestedSetupChange } from '@/backend/execution/flow/chatSetup/requestedSetup';
import { setupOfChat } from '@/backend/execution/flow/chatSetup/setupOfChat';
import { refusedSetup } from '@/backend/execution/flow/chatSetup/refusedSetup';
import { currentSequence } from '@/backend/execution/flow/conversationLog';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { isPersonaOwnedConversationState } from '@/backend/execution/flow/personaConversationOwnership';
import type { SetupAnswer } from '@/shared/types/chatPage';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertLocalRequest } from '@/utils/http/localRequest';

/** Who and what answers from the next message on. An answer that goes on keeps what it started with. */
async function PATCH_handler(request: NextRequest, { params }: { params: Promise<{ conversationId: string }> }) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const { conversationId } = await params;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const change = requestedSetupChange(body.value);
  if (!change) return NextResponse.json({ error: 'Name at least one part of the setup to change.' }, { status: 400 });

  try {
    const chat = await loadConversationState(conversationId);
    const wantsMemory = (body.value as { answerer?: { kind?: unknown } }).answerer?.kind === 'memory';
    if (wantsMemory || isPersonaOwnedConversationState(chat)) {
      const notThisComputer = assertLocalRequest(request, { strictLoopback: true });
      if (notThisComputer) return notThisComputer;
    }
    const { meeting } = body.value as { meeting?: { participants?: unknown } };
    const denied = meeting && await participantsDenied(request, meeting.participants);
    if (denied) return denied;
    const changed = await changeSetupOfChat(conversationId, change, { byPerson: true });
    const answer: SetupAnswer = {
      at: { chat: currentSequence(conversationId) },
      setup: await setupOfChat(conversationId, changed),
    };
    return NextResponse.json(answer);
  } catch (error) {
    return refusedSetup(error);
  }
}

export const PATCH = withWorkspaceRoute(PATCH_handler);
