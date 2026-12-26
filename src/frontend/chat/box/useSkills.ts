import { useEffect, useMemo, useSyncExternalStore } from 'react';
import {
  getConversationMcpSkills,
  setActiveMcpSkillConversation,
  subscribeMcpSkillSession,
} from '@/frontend/services/mcp/skillSessionStore';
import { mcpSkillCacheKey } from '@/shared/types/mcp/skills';

/** What an app knows how to do, opened by the person for this chat. */
export interface Skill {
  key: string;
  name: string;
  note: string;
}

const skillsOf = (chatId: string | undefined): Skill[] => (chatId === undefined ? [] : getConversationMcpSkills(chatId))
  .map(({ identity, entry, manifest }) => ({
    key: mcpSkillCacheKey(identity.serverName, identity.skillUri, manifest.digest),
    name: entry.frontmatter.name,
    note: entry.frontmatter.description,
  }));

export function useSkills(chatId: string | undefined): readonly Skill[] {
  useEffect(() => setActiveMcpSkillConversation(chatId ?? null), [chatId]);
  const skills = useSyncExternalStore(subscribeMcpSkillSession, () => JSON.stringify(skillsOf(chatId)), () => '[]');
  return useMemo(() => JSON.parse(skills) as Skill[], [skills]);
}
