import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { readChatHelpers } from '@/backend/execution/flow/conversationList';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';

type Params = { params: Promise<{ conversationId: string }> };

async function GET_handler(request: NextRequest, { params }: Params) {
  const locked = await assertUnlocked({ openai: true, toRead: true });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const personas = assertLocalRequest(request, { strictLoopback: true }) === null;
  return NextResponse.json({ children: await readChatHelpers((await params).conversationId, personas) });
}

export const GET = withWorkspaceRoute(GET_handler);
