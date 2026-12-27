import { NextRequest, NextResponse } from 'next/server';
import { validate as isUuid } from 'uuid';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { refusedSetup } from '@/backend/execution/flow/chatSetup/refusedSetup';
import { saveSetupAsAgent } from '@/backend/execution/flow/chatSetup/saveAsAgent';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { isPersonaOwnedConversationState } from '@/backend/execution/flow/personaConversationOwnership';
import type { SavedAgentAnswer } from '@/shared/types/chatPage';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { refusal } from '@/shared/refusal';

/** Makes a saved agent of the setup of a chat. The chat goes on as it is. The same `creationId`, a UUID, makes no second agent. */
async function POST_handler(request: NextRequest, { params }: { params: Promise<{ conversationId: string }> }) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const { conversationId } = await params;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const { name, creationId } = body.value as { name?: unknown; creationId?: unknown };
  if (typeof name !== 'string' || !name.trim()) {
    return NextResponse.json(refusal('agent-name-needed', 'Give the agent a name.'), { status: 400 });
  }
  if (creationId !== undefined && !(typeof creationId === 'string' && isUuid(creationId))) {
    return NextResponse.json({ error: 'The creationId must be a UUID.' }, { status: 400 });
  }
  const chat = await loadConversationState(conversationId);
  if (!chat) return NextResponse.json(refusal('chat-gone', 'Conversation not found'), { status: 404 });
  if (isPersonaOwnedConversationState(chat)) {
    const notThisComputer = assertLocalRequest(request, { strictLoopback: true });
    if (notThisComputer) return notThisComputer;
  }
  try {
    const answer: SavedAgentAnswer = { agent: await saveSetupAsAgent(chat, name.trim(), creationId) };
    return NextResponse.json(answer, { status: 201 });
  } catch (error) {
    return refusedSetup(error);
  }
}

export const POST = withWorkspaceRoute(POST_handler);
