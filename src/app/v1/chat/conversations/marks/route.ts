import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { matterViewer } from '@/app/api/needs-you/_viewer';
import { isConversationId } from '@/backend/execution/flow/conversationList';
import { changeConversationMarks, isChatMarks } from '@/backend/execution/flow/conversationMarks';
import { mayEditHere } from '@/backend/services/accounts/workspaceAdminStep';
import { countSeenThere } from '@/backend/services/fleet/askForMatters';
import { withOlderFailures } from '@/backend/services/pendingInputs/failedAutomations';
import { tellSeen } from '@/backend/services/pendingInputs/matterNews';
import { noteChatsSeen } from '@/backend/services/pendingInputs/waitingNotes';
import { machineInId, type ChatMarks } from '@/shared/types/chatPage';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { readJsonBody } from '@/utils/http/jsonBody';
import { createLogger } from '@/utils/logger';

const log = createLogger('app/v1/chat/conversations/marks/route');

const isOnMachine = (id: unknown): boolean => typeof id === 'string' && machineInId(id) !== undefined;

/**
 * PATCH /v1/chat/conversations/marks
 *
 * What one person set for chats: pinned, archived, seen. With `olderFailures`, what is said of a failed run of an
 * automation also counts for its older ones: a linked machine shows only the newest. What was seen here of chats on
 * linked machines goes on to those machines. Whoever may read a chat may do this too.
 */
async function PATCH_handler(request: NextRequest) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const json = await readJsonBody(request);
  if (!json.ok) return json.response;
  const { updates: asked, legacyPinnedIds: pinned = [], olderFailures } = json.value as {
    updates?: Array<{ id: string; marks: ChatMarks }>; legacyPinnedIds?: string[]; olderFailures?: boolean;
  };
  if (!Array.isArray(asked) || !asked.every(update => isChatMarks(update?.marks)) || !Array.isArray(pinned)) {
    return NextResponse.json({ error: 'Invalid chat marks.' }, { status: 400 });
  }
  const updates = asked.filter(({ id }) => isConversationId(id) || isOnMachine(id));
  if (asked.length && !updates.length) return NextResponse.json({ error: 'These are not chats.' }, { status: 400 });
  const legacyPinnedIds = pinned.filter(isConversationId);
  const seen = new Map(updates.flatMap(({ id, marks: { seenAt } }) => (seenAt ? [[id, seenAt]] : [])));
  if (await mayEditHere()) {
    void noteChatsSeen(seen).catch(error => log.warn('Could not note that the person has seen what agents want to remember', error));
  }
  const list = await changeConversationMarks(olderFailures === true ? await withOlderFailures(updates, (await matterViewer(request)).personas) : updates, legacyPinnedIds);
  const onMachines = updates.filter(({ id }) => isOnMachine(id));
  if (onMachines.length && (await matterViewer(request)).machines) await countSeenThere(onMachines);
  const elsewhere = new Set(onMachines.map(({ id }) => id));
  return NextResponse.json({ at: { list, ...(elsewhere.size ? { matters: await tellSeen(elsewhere) } : {}) } });
}

export const PATCH = withWorkspaceRoute(PATCH_handler);
