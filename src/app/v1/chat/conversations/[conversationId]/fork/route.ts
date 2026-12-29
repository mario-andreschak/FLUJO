import { withWorkspaceRoute } from '@/app/api/_workspace';
import { withLoggedMessages } from '@/backend/execution/flow/conversationLog';
import { conversationNow, openChat } from '@/backend/execution/flow/conversationList';
import { copyConversation } from '@/backend/execution/flow/copyConversation';
import { loadConversationStateReadOnly } from '@/backend/execution/flow/loadConversationState';
import { isStorableChatId } from '@/backend/services/projects/chatProjectBindings';
import { isAnsweredByPersona, isPersonaOwnedConversationState } from '@/backend/execution/flow/personaConversationOwnership';
import { shownMessages } from '@/backend/execution/flow/shownMessages';
import { stopChat } from '@/backend/execution/flow/stopChat';
import { holdGoalOnStop, isUnderWay } from '@/backend/execution/flow/stopConversationRun';
import { stopWorkflowsOfChat } from '@/backend/execution/flow/ultracode/workflowEngine';
import { hasPlaceOfItsOwn } from '@/backend/execution/flow/summarizeConversation';
import { answerEndedChat } from '@/backend/services/pendingInputs/endedChat';
import { holdTeamsOfChat } from '@/backend/services/ultrateam';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { readJsonBodyOr } from '@/utils/http/jsonBody';
import { NextRequest, NextResponse } from 'next/server';
import { refusal } from '@/shared/refusal';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ChangedFileInTalk } from '@/shared/types/earlierFiles';
import { startsTurn } from '@/shared/utils/talkTurns';

/** What the corrected message replaces is over: its work ends, and the person need not look at how it had ended. */
async function endReplaced(conversationId: string, { timestamp }: FlujoChatMessage): Promise<void> {
  const chat = await openChat(conversationId, true);
  if (!chat) return;
  const { status, waitingFor } = conversationNow(chat);
  if (status === 'error' && waitingFor) {
    await answerEndedChat(conversationId, { action: 'put-away' });
    await stopWorkflowsOfChat(conversationId);
  } else if (isUnderWay({ status })) await stopChat(conversationId, `corrected-${conversationId}`);
  else await Promise.all([holdGoalOnStop(conversationId), stopWorkflowsOfChat(conversationId)]);
  await holdTeamsOfChat(conversationId, timestamp);
}

/** What this answer changed, and what the answers before it had changed, as far as it is still so. */
function filesOfAnswer(messages: ReturnType<typeof shownMessages>, at: number): ChangedFileInTalk[] {
  const after = messages.slice(at + 1);
  const next = after.findIndex(startsTurn);
  return (next < 0 ? after : after.slice(0, next))
    .flatMap(message => message.changedFiles ?? [])
    .concat(messages[at].answerAgainFiles ?? [])
    .filter(({ back, call }) => back === undefined && call !== undefined);
}

/**
 * Copies a chat up to a message (`head`) or from it on (`tail`) into a new chat. A run that is
 * going on is not waited for: the copy holds what the chat shows at this moment. With an `id` the copy
 * gets that one, and the same request again answers with the same copy. `corrects: true`: the copy is another version
 * of the same chat, with everything before the message, and the next message in it stands in place of that one. With
 * `again: true` that next one is the same message, which gets another answer. A run of an automation and a helper have no versions: there the copy is a chat of its own.
 */
async function POST_handler(
  request: NextRequest,
  { params }: { params: Promise<{ conversationId: string }> },
) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;

  const { conversationId } = await params;
  const { messageId, half = 'head', title, id, corrects, again } = await readJsonBodyOr(request, {}) as {
    messageId?: unknown; half?: unknown; title?: unknown; id?: unknown; corrects?: unknown; again?: unknown;
  };
  if (typeof messageId !== 'string' || !messageId || (half !== 'head' && half !== 'tail')) {
    return NextResponse.json({ error: 'messageId and half ("head" or "tail") are required' }, { status: 400 });
  }
  if (id !== undefined && !isStorableChatId(id)) return NextResponse.json({ error: 'id is not the id of a chat' }, { status: 400 });

  const saved = await loadConversationStateReadOnly(conversationId);
  if (!saved) return NextResponse.json(refusal('chat-gone', 'Conversation not found'), { status: 404 });
  if (isAnsweredByPersona(saved)) {
    return NextResponse.json(
      refusal('agent-keeps-chat', 'Persona-owned conversation controls require the Persona dispatcher.'),
      { status: 409 },
    );
  }
  const notThisComputer = isPersonaOwnedConversationState(saved) ? assertLocalRequest(request, { strictLoopback: true }) : null;
  if (notThisComputer) return notThisComputer;
  const source = await withLoggedMessages(saved);
  const messages = shownMessages(source);
  const index = messages.findIndex(message => message.id === messageId);
  if (index < 0) return NextResponse.json(refusal('message-gone', 'Message not found in conversation'), { status: 404 });
  const isVersion = corrects === true && !hasPlaceOfItsOwn(saved);
  if (isVersion) await holdGoalOnStop(conversationId);
  const copyId = await copyConversation(
    source,
    corrects === true ? messages.slice(0, index) : half === 'head' ? messages.slice(0, index + 1) : messages.slice(index),
    {
      id,
      title: typeof title === 'string' && title.trim() ? title.trim().slice(0, 200) : undefined,
      corrects: isVersion ? messageId : undefined,
      again: again === true,
      leftOut: corrects === true || half === 'head' ? messages.slice(index + 1) : messages.slice(0, index),
      answerAgainFiles: again === true ? filesOfAnswer(messages, index) : undefined,
    },
  );
  if (isVersion) await endReplaced(conversationId, messages[index]);
  return NextResponse.json({ conversationId: copyId }, { status: 201 });
}

export const POST = withWorkspaceRoute(POST_handler);
