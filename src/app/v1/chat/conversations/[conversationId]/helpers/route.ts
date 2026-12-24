import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { buildConversationHelpers } from '@/backend/execution/flow/conversationList';
import { getConversationIndexSnapshot } from '@/backend/execution/flow/conversationIndex';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';

type Params = { params: Promise<{ conversationId: string }> };

async function GET_handler(request: NextRequest, { params }: Params) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const { conversationId } = await params;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(conversationId)) {
    return NextResponse.json({ error: 'Invalid chat.' }, { status: 400 });
  }
  const { summaries } = await getConversationIndexSnapshot();
  return NextResponse.json(buildConversationHelpers(
    conversationId,
    summaries.filter(summary => !summary.executionExtensionOwned && !summary.personaOwned),
  ));
}

export const GET = withWorkspaceRoute(GET_handler);
