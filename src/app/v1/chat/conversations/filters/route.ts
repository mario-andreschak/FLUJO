import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { readChatFilterChoices } from '@/backend/execution/flow/conversationList';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';

/** What the list of the chats can be filtered by. */
async function GET_handler(request: NextRequest) {
  const locked = await assertUnlocked({ openai: true, toRead: true });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const personas = assertLocalRequest(request, { strictLoopback: true }) === null;
  return NextResponse.json(await readChatFilterChoices(personas));
}

export const GET = withWorkspaceRoute(GET_handler);
