import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { unmarkConversationDeleted } from '@/backend/execution/flow/cancellation';
import { restoreConversationFromTrash } from '@/backend/execution/flow/conversationTrash';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { readJsonBody } from '@/utils/http/jsonBody';

async function POST_handler(request: NextRequest) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const json = await readJsonBody(request);
  if (!json.ok) return json.response;
  const id = (json.value as { id?: unknown }).id;
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    return NextResponse.json({ error: 'Invalid chat.' }, { status: 400 });
  }
  const result = await restoreConversationFromTrash(id);
  if (!result.restored) {
    return NextResponse.json({ error: 'Chat not found in trash.' }, { status: 404 });
  }
  result.restoredIds.forEach(restoredId => unmarkConversationDeleted(restoredId));
  return NextResponse.json({ id: result.id, restored: true });
}

export const POST = withWorkspaceRoute(POST_handler);
