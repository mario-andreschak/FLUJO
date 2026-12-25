import { parseMcpSkillSelections } from '@/backend/services/mcp/skillModelContext';
import type { McpSkillSelection } from '@/shared/types/mcp';
import { ChatRequestError } from './chatRequestError';

/** The page names a skill by its key, which holds the app, the address and the digest the person agreed to. */
export function skillSelectionsOf(keys: readonly string[] | undefined): McpSkillSelection[] | undefined {
  if (!keys?.length) return undefined;
  const named = keys.map(key => {
    let parts: unknown;
    try { parts = JSON.parse(key); } catch { parts = undefined; }
    const [serverName, skillUri, manifestDigest] = Array.isArray(parts) ? parts : [];
    return { serverName, skillUri, manifestDigest };
  });
  const { selections, error } = parseMcpSkillSelections(JSON.stringify(named));
  if (error) throw new ChatRequestError(400, error);
  return selections;
}
