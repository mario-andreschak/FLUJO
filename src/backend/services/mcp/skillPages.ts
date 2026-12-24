import type { McpServerSkillsResult } from '@/shared/types/mcp';
import { mcpService } from '@/backend/services/mcp';

/** The skills a server offers, page by page, until a page brings none that is new. */
export async function* newSkillPages(serverName: string, signal?: AbortSignal): AsyncGenerator<McpServerSkillsResult> {
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    signal?.throwIfAborted();
    const page = await mcpService.listServerSkills(serverName, cursor, signal);
    const before = seen.size;
    const skills = page.skills.filter(({ uri }) => !seen.has(uri) && seen.add(uri));
    yield { ...page, skills };
    cursor = seen.size > before && !page.error ? page.nextCursor : undefined;
  } while (cursor);
}
