import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { isConversationId } from '@/backend/execution/flow/conversationList';
import { restoreConversations } from '@/backend/execution/flow/conversationTrash';
import { deletionsOver } from '@/backend/execution/flow/deleteConversations';
import { positionsAfter } from '@/backend/execution/flow/positionsAfter';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { readJsonBody } from '@/utils/http/jsonBody';

async function POST_handler(request: NextRequest) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const personas = assertLocalRequest(request, { strictLoopback: true }) === null;
  const json = await readJsonBody(request);
  if (!json.ok) return json.response;
  const { ids: asked } = json.value as { ids?: unknown };
  const ids = Array.isArray(asked) ? asked.filter(isConversationId) : [];
  if (ids.length === 0) {
    return NextResponse.json({ error: 'Say which chats to bring back.' }, { status: 400 });
  }
  await deletionsOver(ids);
  const restored = await restoreConversations(ids, summary => !summary.executionExtensionOwned && (personas || !summary.personaOwned));
  if (restored.length === 0) {
    return NextResponse.json({ error: 'These chats are not in the trash.' }, { status: 404 });
  }
  return NextResponse.json({ restored, at: await positionsAfter(restored) });
}

export const POST = withWorkspaceRoute(POST_handler);
