import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import type { SharedState } from '@/backend/execution/flow/types';
import { setupForCopy } from '@/backend/execution/flow/chatSetup/setupOfChat';
import { loadConversationFileMetadata } from '@/backend/execution/flow/conversationFiles';
import { isQuickChatFlowId, quickChatFlowId } from '@/utils/shared/quickChat';

const SOURCE_ID = /^quickchat-([A-Za-z0-9_-]{1,64})$/;

type SplitQuickChat = Partial<Pick<SharedState,
  'conversationId' | 'flowId' | 'flowSnapshot' | 'modelOverrides' | 'requireApproval' | 'chosen'
  | 'personaAttribution' | 'personaTargetId' | 'personaArchived' | 'meetingRoom'>>;

export function needsQuickChatCopy(chat: unknown, conversationId?: string): chat is SplitQuickChat & { flowId: string } {
  const state = chat as SplitQuickChat | null | undefined;
  return Boolean(
    state
    && !state.flowSnapshot
    && typeof state.flowId === 'string'
    && isQuickChatFlowId(state.flowId)
    && (!conversationId || state.flowId !== quickChatFlowId(conversationId))
    && !state.personaAttribution
    && !state.personaTargetId
    && !state.personaArchived
    && !state.meetingRoom,
  );
}

/**
 * The setup of another Quick Chat (AI, apps, instructions and chat settings) for
 * a chat split from it. Null when that chat is gone or is no Quick Chat any more.
 */
export async function copyQuickChatSetup(
  sourceFlowId: string,
  conversationId: string,
  seen: ReadonlySet<string> = new Set(),
): Promise<Awaited<ReturnType<typeof setupForCopy>> | null> {
  const sourceId = SOURCE_ID.exec(sourceFlowId)?.[1];
  if (!sourceId || seen.has(sourceId)) return null;
  const nextSeen = new Set([...seen, conversationId, sourceId]);
  const source = getConversationStates().get(sourceId)
    ?? await loadConversationFileMetadata<SharedState>(sourceId, nextSeen);
  const setup = source && await setupForCopy(source as Readonly<SharedState>, conversationId, nextSeen);
  return setup?.flowSnapshot && isQuickChatFlowId(setup.flowId) ? setup : null;
}

/** Gives a split Quick Chat saved by an older FLUJO its own copy of the setup it was split from. */
export async function withQuickChatCopy<Chat>(
  conversationId: string,
  saved: Chat,
  seen?: ReadonlySet<string>,
): Promise<Chat> {
  if (!needsQuickChatCopy(saved, conversationId)) return saved;
  const copied = await copyQuickChatSetup(saved.flowId, conversationId, seen);
  if (!copied) return saved;
  saved.flowId = copied.flowId;
  saved.flowSnapshot = copied.flowSnapshot;
  saved.modelOverrides ??= copied.modelOverrides;
  saved.requireApproval ??= copied.requireApproval;
  saved.chosen ??= copied.chosen;
  return saved;
}
