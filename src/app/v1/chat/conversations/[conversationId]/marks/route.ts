import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { isConversationMarksPatch, patchConversationMarks } from '@/backend/execution/flow/conversationMarks';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { readJsonBody } from '@/utils/http/jsonBody';

type Params = { params: Promise<{ conversationId: string }> };

async function PATCH_handler(request: NextRequest, { params }: Params) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const { conversationId } = await params;
  const json = await readJsonBody(request);
  if (
    !/^[A-Za-z0-9_-]{1,64}$/.test(conversationId)
    || !json.ok
    || !isConversationMarksPatch(json.value)
  ) {
    return json.ok
      ? NextResponse.json({ error: 'Invalid chat marks.' }, { status: 400 })
      : json.response;
  }
  return NextResponse.json({
    id: conversationId,
    marks: await patchConversationMarks(conversationId, json.value),
  });
}

export const PATCH = withWorkspaceRoute(PATCH_handler);
