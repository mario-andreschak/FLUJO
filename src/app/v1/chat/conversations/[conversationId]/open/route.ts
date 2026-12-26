import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { answerChatRequest } from '@/backend/execution/flow/chatRequestError';
import { readChatSnapshot } from '@/backend/execution/flow/chatSnapshot';
import { areConversationIds } from '@/backend/execution/flow/conversationList';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';

const MESSAGES = 60;

/** Everything a window needs to show a chat: its newest messages, or the ones around `around`, and what goes on in it. */
async function GET_handler(request: NextRequest, { params }: { params: Promise<{ conversationId: string }> }) {
  const locked = await assertUnlocked({ openai: true, toRead: true });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const personas = assertLocalRequest(request, { strictLoopback: true }) === null;
  const { conversationId } = await params;
  const limit = Number(request.nextUrl.searchParams.get('limit') ?? MESSAGES);
  if (!areConversationIds([conversationId]) || !Number.isSafeInteger(limit) || limit <= 0) {
    return NextResponse.json({ error: 'This chat or page of it is not known.' }, { status: 400 });
  }
  const around = request.nextUrl.searchParams.get('around') || undefined;
  return answerChatRequest(async () => NextResponse.json(
    await readChatSnapshot(conversationId, { limit, ...(around ? { around } : {}) }, personas),
    { headers: { 'Cache-Control': 'private, no-store' } }));
}

export const GET = withWorkspaceRoute(GET_handler);
