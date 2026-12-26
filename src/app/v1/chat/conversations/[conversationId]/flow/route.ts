import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { agentOfChat } from '@/backend/execution/flow/chatSetup/agentOfChat';
import { loadConversationMetadataReadOnly } from '@/backend/execution/flow/loadConversationState';
import { isPersonaOwnedConversationState } from '@/backend/execution/flow/personaConversationOwnership';
import type { SharedState } from '@/backend/execution/flow/types';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { hasRunHere } from '@/backend/execution/flow/runsHere';
import { flowService } from '@/backend/services/flow';
import type { Flow } from '@/shared/types/flow';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { refusal } from '@/shared/refusal';

const FINISHED = new Set<SharedState['status']>(['completed', 'error', 'capped']);

/** A run that a restart cut off is still stored as running, but nothing works on it in this process. */
function isFinished(conversationId: string, status: SharedState['status']): boolean {
  return FINISHED.has(status) || (status === 'running' && executionEventBus.currentSeq(conversationId) === 0 && !hasRunHere(conversationId));
}

/** A finished chat shows the agent as its last run used it; an open one goes on with the agent of today. */
async function shownAgent(conversationId: string, state: Omit<SharedState, 'messages'>): Promise<Flow | null> {
  return !state.flowSnapshot && state.flowId && isFinished(conversationId, state.status)
    ? flowService.getFlowAsOf(state.flowId, state.updatedAt)
    : agentOfChat(state);
}

/** The agent this chat works with, also when it is not a saved one (#1973). */
async function GET_handler(
  request: NextRequest,
  { params }: { params: Promise<{ conversationId: string }> },
): Promise<NextResponse> {
  const lock = await assertUnlocked({ openai: true });
  if (lock) return lock;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;

  const { conversationId } = await params;
  const state = await loadConversationMetadataReadOnly(conversationId, { throwOnReadError: true });
  if (!state) return NextResponse.json(refusal('chat-gone', 'Conversation not found'), { status: 404 });
  if (isPersonaOwnedConversationState(state)) {
    const notLoopback = assertLocalRequest(request, { strictLoopback: true });
    if (notLoopback) return notLoopback;
  }

  const flow = await shownAgent(conversationId, state);
  if (!flow) return NextResponse.json(refusal('answerer_missing', 'The agent of this conversation no longer exists.'), { status: 404 });
  return NextResponse.json(flow, { headers: { 'Cache-Control': 'private, no-store' } });
}

export const GET = withWorkspaceRoute(GET_handler);
