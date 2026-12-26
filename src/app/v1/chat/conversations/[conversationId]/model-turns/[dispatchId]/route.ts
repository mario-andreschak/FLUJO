import { withWorkspaceRoute } from '@/app/api/_workspace';
import { loadConversationMetadataReadOnly } from '@/backend/execution/flow/loadConversationState';
import { readModelTurnSnapshotResponse } from '@/backend/execution/flow/modelTurnArchive';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { NextRequest, NextResponse } from 'next/server';
import { refusal } from '@/shared/refusal';

async function GET_handler(
  request: NextRequest,
  { params }: { params: Promise<{ conversationId: string; dispatchId: string }> },
): Promise<NextResponse> {
  const lock = await assertUnlocked({ openai: true });
  if (lock) return lock;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;

  const { conversationId, dispatchId } = await params;
  if (!(await loadConversationMetadataReadOnly(conversationId))) {
    return NextResponse.json(refusal('chat-gone', 'Conversation not found'), { status: 404 });
  }
  const framed = request.nextUrl.searchParams.get('format') === 'chunks';
  const body = await readModelTurnSnapshotResponse(conversationId, dispatchId, request.signal, framed);
  if (!body) {
    return NextResponse.json({ error: 'Model turn not found' }, { status: 404 });
  }
  return new NextResponse(body, { headers: { 'Cache-Control': 'no-store',
    'Content-Type': framed ? 'application/x-ndjson; charset=utf-8' : 'application/json; charset=utf-8',
    ...(framed ? { 'X-Flujo-Model-Turn-Format': 'json-chunks-v1' } : {}),
  } });
}

export const GET = withWorkspaceRoute(GET_handler);

