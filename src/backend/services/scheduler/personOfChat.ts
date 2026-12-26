import type { SharedState } from '@/backend/execution/flow/types';
import { liveRunState } from '@/backend/execution/flow/handlers/reportProblemTool';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { runOfOwnerScope } from '@/backend/services/mcp/ownerScope';

/** The chat a person writes in, for a run whose AI called a tool: its own chat, or the one whose agent asked this helper. */
export async function chatOfPerson(ownerScope: string | undefined): Promise<SharedState | undefined> {
  const run = runOfOwnerScope(ownerScope);
  let chat = run && (liveRunState(run) ?? (run.conversationId ? await loadConversationState(run.conversationId) : undefined));
  const seen = new Set<string>();
  while (chat?.parentConversationId && !seen.has(chat.parentConversationId)) {
    seen.add(chat.parentConversationId);
    const asker = await loadConversationState(chat.parentConversationId);
    if (!asker) break;
    chat = asker;
  }
  return chat;
}

/** Where the clock of the person is who wrote in this chat last. */
export const zoneOfPerson = (chat: SharedState | undefined): string | undefined =>
  chat?.messages.findLast(({ timeZone }) => timeZone)?.timeZone;
