import { NextRequest, NextResponse } from 'next/server';
import { openConversationIndex } from '@/backend/execution/flow/conversationIndex';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { isAnsweredByPersona, isPersonaOwnedConversationState } from '@/backend/execution/flow/personaConversationOwnership';
import { refusal } from '@/shared/refusal';
import { assertLocalRequest } from '@/utils/http/localRequest';

export type FilesOfChatParams = { params: Promise<{ conversationId: string }> };

/** The chat with all its versions, or why its files are not for this request: those of an agent with memory are looked at on this computer. */
export async function chatOfFiles(request: NextRequest, { params }: FilesOfChatParams): Promise<{ chat: string; versions: readonly string[] } | { refused: NextResponse }> {
  const { conversationId } = await params;
  const state = await loadConversationState(conversationId);
  if (!state) return { refused: NextResponse.json(refusal('chat-gone', 'Conversation not found'), { status: 404 }) };
  const isOfMemoryAgent = isPersonaOwnedConversationState(state) || isAnsweredByPersona(state);
  const notHere = isOfMemoryAgent ? assertLocalRequest(request, { strictLoopback: true }) : null;
  return notHere ? { refused: notHere } : { chat: conversationId, versions: (await openConversationIndex()).versionsOf(conversationId) };
}
