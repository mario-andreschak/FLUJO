import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { isConversationMarksPatch, patchConversationMarksBatch } from '@/backend/execution/flow/conversationMarks';
import type { ConversationMarksPatch } from '@/shared/types/conversationSummary';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { readJsonBody } from '@/utils/http/jsonBody';

async function PATCH_handler(request: NextRequest) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const json = await readJsonBody(request);
  if (!json.ok) return json.response;
  const body = json.value as {
    updates?: Array<{ id?: unknown; marks?: unknown }>;
    legacyPinnedIds?: unknown;
  };
  if (
    !Array.isArray(body.updates)
    || body.updates.some(update =>
      typeof update.id !== 'string'
      || !/^[A-Za-z0-9_-]{1,64}$/.test(update.id)
      || !isConversationMarksPatch(update.marks))
    || (body.legacyPinnedIds !== undefined && (
      !Array.isArray(body.legacyPinnedIds)
      || body.legacyPinnedIds.some(id => typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id))
    ))
  ) {
    return NextResponse.json({ error: 'Invalid chat marks.' }, { status: 400 });
  }
  const marks = await patchConversationMarksBatch(
    body.updates as Array<{ id: string; marks: ConversationMarksPatch }>,
    body.legacyPinnedIds as string[] | undefined,
  );
  return NextResponse.json({ marks });
}

export const PATCH = withWorkspaceRoute(PATCH_handler);
