import { withWorkspaceRoute } from '@/app/api/_workspace';
import { ConversationLogReadPressureError } from '@/backend/execution/flow/conversationLogReadAdmission';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { NextRequest, NextResponse } from 'next/server';
import { createLogger } from '@/utils/logger';
import { stopChat } from '@/backend/execution/flow/stopChat';

const log = createLogger('app/v1/chat/conversations/[conversationId]/cancel/route');

async function POST_handler(
  request: NextRequest,
  { params }: { params: Promise<{ conversationId: string }> }
) {
  const _lock = await assertUnlocked({ openai: true });
  if (_lock) return _lock;
  // Defense-in-depth localhost / DNS-rebinding guard (#143).
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;

  const { conversationId } = await params;
  const requestId = `conv-cancel-${Date.now()}`;
  log.info('Handling POST request to cancel conversation execution', { requestId, conversationId });

  if (!conversationId) {
    log.warn('Missing conversationId parameter', { requestId });
    return NextResponse.json({ error: 'Missing conversationId parameter' }, { status: 400 });
  }

  try {
    const { status, body } = await stopChat(conversationId, requestId);
    return NextResponse.json(body, { status });
  } catch (error) {
    if (error instanceof ConversationLogReadPressureError) throw error;
    log.error('Error processing cancellation request', {
      requestId,
      conversationId,
      error: error instanceof Error ? { name: error.name, message: error.message, stack: error.stack } : error
    });
    return NextResponse.json({ error: 'Internal server error processing cancellation' }, { status: 500 });
  }
}

export const POST = withWorkspaceRoute(POST_handler);
