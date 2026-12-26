import type { TeamOfChat } from '@/shared/types/chatPage';
import { workspaceCacheKey } from '@/utils/workspace';
import { tellConversationIndex } from './conversationNews';

declare global {
  var __flujoTeamsOfChats: Map<string, Map<string, TeamOfChat>> | undefined;
}

const teamsByChat = globalThis.__flujoTeamsOfChats ??= new Map();
const keyOf = (chat: string) => workspaceCacheKey('teams-of-chat', chat);

/** A team tells how it stands. Without `now` it is over. */
export function noteTeamOfChat(conversationId: string, teamId: string, now: TeamOfChat | undefined): void {
  const key = keyOf(conversationId);
  const teams = teamsByChat.get(key) ?? new Map<string, TeamOfChat>();
  const before = teams.get(teamId);
  if (before?.isPaused === now?.isPaused && before?.done === now?.done && before?.total === now?.total) return;
  if (now) teams.set(teamId, now);
  else teams.delete(teamId);
  if (teams.size) teamsByChat.set(key, teams);
  else teamsByChat.delete(key);
  tellConversationIndex({ type: 'team:moved', conversationId });
}

/** The teams of a chat that are not over, as one. It is paused when nobody in them works on. */
export function teamOfChat(conversationId: string): TeamOfChat | undefined {
  const teams = [...teamsByChat.get(keyOf(conversationId))?.values() ?? []];
  if (!teams.length) return undefined;
  return {
    isPaused: teams.every(({ isPaused }) => isPaused),
    done: teams.reduce((sum, { done }) => sum + done, 0),
    total: teams.reduce((sum, { total }) => sum + total, 0),
  };
}
