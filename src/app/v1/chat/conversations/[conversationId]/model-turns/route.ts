import { withWorkspaceRoute } from '@/app/api/_workspace';
import { loadConversationMetadataReadOnly } from '@/backend/execution/flow/loadConversationState';
import { flushConversationLog, foldConversationLog } from '@/backend/execution/flow/conversationLog';
import type { ModelTurnIndexEntry, ModelTurnTimelineResponse } from '@/shared/types/modelTurn';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { NextRequest, NextResponse } from 'next/server';
import { refusal } from '@/shared/refusal';

async function GET_handler(
  request: NextRequest,
  { params }: { params: Promise<{ conversationId: string }> },
): Promise<NextResponse> {
  const lock = await assertUnlocked({ openai: true });
  if (lock) return lock;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;

  const { conversationId } = await params;
  if (!(await loadConversationMetadataReadOnly(conversationId))) return NextResponse.json(refusal('chat-gone', 'Conversation not found'), { status: 404 });

  // Include in-flight appends; an earlier failed write must not hide the history.
  try { await flushConversationLog(conversationId); } catch { /* reported to the run that made it */ }
  const turns = new Map<string, ModelTurnIndexEntry>();
  await foldConversationLog(conversationId, undefined, event => {
    if (event.type === 'model:dispatch') {
      turns.set(event.turn.id, { ...event.turn, timestamp: event.timestamp || event.turn.timestamp });
    } else if (event.type === 'model:dispatch-result') {
      const turn = turns.get(event.dispatchId);
      if (turn) turn.outcome = event.outcome;
    }
  });
  return NextResponse.json({ conversationId, turns: [...turns.values()] } satisfies ModelTurnTimelineResponse, {
    headers: { 'Cache-Control': 'no-store' },
  });
}

export const GET = withWorkspaceRoute(GET_handler);

