import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { mcpService } from '@/frontend/services/mcp';
import {
  getActiveMcpSkillConversation, getConversationMcpSkills, reconcileConversationMcpSkills, recordConversationMcpSkill, subscribeMcpSkillSession,
} from '@/frontend/services/mcp/skillSessionStore';
import { appCalled, mcpSkillCacheKey, type McpSkillEntry, type NamedMcpApp } from '@/shared/types/mcp';

const digestOf = ({ resources, uri }: McpSkillEntry) =>
  resources === 'dynamic' ? undefined : resources.find(resource => resource.uri === uri)?.digest;

interface Listed { name: string; skills: McpSkillEntry[]; failed?: string; isWhole: boolean }

/** What was found after each page, until a page brings nothing new. */
async function* listSkills(name: string, signal: AbortSignal): AsyncGenerator<Listed> {
  mcpService.clearSkillsCache(name);
  const found = new Map<string, McpSkillEntry>();
  let cursor: string | undefined;
  do {
    const page = await mcpService.listServerSkills(name, cursor, signal);
    const before = found.size;
    for (const entry of page.skills) if (!found.has(entry.uri)) found.set(entry.uri, entry);
    cursor = found.size > before && !page.error ? page.nextCursor : undefined;
    yield { name, skills: [...found.values()], failed: page.error, isWhole: !cursor && !page.error };
  } while (cursor && !signal.aborted);
}

/** A new look takes skills away only once it is whole. While the app does not answer, what it said before stays. */
const besideEarlier = (earlier: Listed | undefined, found: Listed): Listed => {
  if (found.isWhole || earlier?.name !== found.name) return found;
  const isFound = new Set(found.skills.map(({ uri }) => uri));
  return { ...found, skills: [...found.skills, ...earlier.skills.filter(({ uri }) => !isFound.has(uri))] };
};

/** The open chat and the skills it uses, as one text that only changes with them. */
const skillsInUse = () => {
  const chat = getActiveMcpSkillConversation();
  return JSON.stringify(chat === null ? [] : [chat, ...getConversationMcpSkills(chat)
    .map(({ identity, manifest }) => mcpSkillCacheKey(identity.serverName, identity.skillUri, manifest.digest))]);
};

/** The skills an app offers. `version` changes when the app has news. A skill is only used in the chat the person loads it for. */
export function useAppSkills(target: NamedMcpApp | string | null, version: string) {
  const app = typeof target === 'string' ? { name: target } : target;
  const name = app?.name ?? null;
  const [chat, ...used] = JSON.parse(useSyncExternalStore(subscribeMcpSkillSession, skillsInUse, () => '[]')) as string[];
  const [listed, setListed] = useState<Listed>();
  const value = listed && app && appCalled([app], listed.name) ? listed : undefined;
  const keyOf = useCallback((entry: McpSkillEntry) => {
    const digest = digestOf(entry);
    return digest && name ? mcpSkillCacheKey(name, entry.uri, digest) : undefined;
  }, [name]);

  useEffect(() => {
    if (!name) return undefined;
    const gone = new AbortController();
    void (async () => {
      for await (const found of listSkills(name, gone.signal)) if (!gone.signal.aborted) setListed(earlier => besideEarlier(earlier, found));
    })();
    return () => gone.abort();
  }, [name, version]);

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
    failed: value?.failed,
    hasChat: chat !== undefined,
    isInChat: (entry: McpSkillEntry) => used.includes(keyOf(entry) ?? ''),
    /** What it says can change at any time, so nobody can check it. */
    cannotCheck: (entry: McpSkillEntry) => entry.resources === 'dynamic',
    load,
  };
}
