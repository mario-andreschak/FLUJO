import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { searchInChat } from '@/backend/execution/flow/conversationSearch';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { refusal } from '@/shared/refusal';

type Params = { params: Promise<{ conversationId: string }> };

async function GET_handler(request: NextRequest, { params }: Params) {
  const locked = await assertUnlocked({ openai: true, toRead: true });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const personas = assertLocalRequest(request, { strictLoopback: true }) === null;
  const { conversationId } = await params;
  const found = await searchInChat(conversationId, request.nextUrl.searchParams.get('q') ?? '', personas, request.signal);
  if (!found) return NextResponse.json(refusal('chat-gone', 'Conversation not found'), { status: 404 });
  return new NextResponse(found, { headers: { 'Content-Type': 'application/json' } });
}

export const GET = withWorkspaceRoute(GET_handler);
