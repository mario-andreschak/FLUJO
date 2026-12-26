import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { areConversationIds } from '@/backend/execution/flow/conversationList';
import { changeConversationMarks, isChatMarks } from '@/backend/execution/flow/conversationMarks';
import { noteChatsSeen } from '@/backend/services/pendingInputs/waitingNotes';
import type { ChatMarks } from '@/shared/types/chatPage';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { readJsonBody } from '@/utils/http/jsonBody';
import { createLogger } from '@/utils/logger';

const log = createLogger('app/v1/chat/conversations/marks/route');

async function PATCH_handler(request: NextRequest) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const json = await readJsonBody(request);
  if (!json.ok) return json.response;
  const { updates, legacyPinnedIds = [] } = json.value as {
    updates?: Array<{ id: string; marks: ChatMarks }>; legacyPinnedIds?: string[];
  };
  if (!Array.isArray(updates) || !areConversationIds(updates.map(update => update?.id))
    || !updates.every(update => isChatMarks(update.marks)) || !areConversationIds(legacyPinnedIds)) {
    return NextResponse.json({ error: 'Invalid chat marks.' }, { status: 400 });
  }
  const seen = new Map(updates.flatMap(({ id, marks: { seenAt } }) => (seenAt ? [[id, seenAt]] : [])));
  void noteChatsSeen(seen).catch(error => log.warn('Could not note that the person has seen what agents want to remember', error));
  return NextResponse.json({ at: { list: await changeConversationMarks(updates, legacyPinnedIds) } });
}

export const PATCH = withWorkspaceRoute(PATCH_handler);
