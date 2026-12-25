import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { useLoaded } from '@/frontend/chat/setup/useLoaded';
import { useSteadyWhilePressed } from '@/frontend/hooks/useSteadyWhilePressed';
import { mcpService } from '@/frontend/services/mcp';
import {
  getActiveMcpSkillConversation, getConversationMcpSkills, reconcileConversationMcpSkills, recordConversationMcpSkill, subscribeMcpSkillSession,
} from '@/frontend/services/mcp/skillSessionStore';
import { mcpSkillCacheKey, type McpServerSkillsResult, type McpSkillEntry } from '@/shared/types/mcp';

const digestOf = ({ resources, uri }: McpSkillEntry) =>
  resources === 'dynamic' ? undefined : resources.find(resource => resource.uri === uri)?.digest;

/** Every page of the list. `isWhole` is false when a later page did not come. */
async function listSkills(name: string): Promise<McpServerSkillsResult & { isWhole: boolean }> {
  mcpService.clearSkillsCache(name);
  const first = await mcpService.listServerSkills(name);
  const skills = [...first.skills];
  const seen = new Set<string>();
  let cursor = first.nextCursor;
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const page = await mcpService.listServerSkills(name, cursor);
    if (page.error) return { ...first, skills, error: page.error, isWhole: false };
    skills.push(...page.skills);
    cursor = page.nextCursor;
  }
  return { ...first, skills, isWhole: true };
}

/** The open chat and the skills it uses, as one text that only changes with them. */
const skillsInUse = () => {
  const chat = getActiveMcpSkillConversation();
  return JSON.stringify(chat === null ? [] : [chat, ...getConversationMcpSkills(chat)
    .map(({ identity, manifest }) => mcpSkillCacheKey(identity.serverName, identity.skillUri, manifest.digest))]);
};

/** The skills an app offers. One is only used in the chat the person loads it for. */
export function useAppSkills(name: string | null) {
  const [chat, ...used] = JSON.parse(useSyncExternalStore(subscribeMcpSkillSession, skillsInUse, () => '[]')) as string[];
  const value = useSteadyWhilePressed(useLoaded(listSkills, name).value);
  const keyOf = useCallback((entry: McpSkillEntry) => {
    const digest = digestOf(entry);
    return digest && name ? mcpSkillCacheKey(name, entry.uri, digest) : undefined;
  }, [name]);

  useEffect(() => {
    if (!chat || !name || !value?.isWhole) return;
    reconcileConversationMcpSkills(chat, name, new Set(value.skills.map(keyOf).filter(key => key !== undefined)));
  }, [chat, name, value, keyOf]);

  const load = async (entry: McpSkillEntry) => {
    if (!chat || !name) return;
    const allowed = await mcpService.approveServerSkill(name, chat, entry.uri);
    if (!allowed.success) throw new Error(allowed.error);
    const answer = await mcpService.loadServerSkill(name, chat, entry.uri);
    if (!answer.success || !answer.data) throw new Error(answer.error);
    recordConversationMcpSkill(chat, answer.data);
  };

  return {
    skills: value?.skills ?? [],
    failed: value?.error,
    hasChat: chat !== undefined,
    isInChat: (entry: McpSkillEntry) => used.includes(keyOf(entry) ?? ''),
    /** What it says can change at any time, so nobody can check it. */
    cannotCheck: (entry: McpSkillEntry) => entry.resources === 'dynamic',
    load,
  };
}
