import { z } from 'zod';
import type { McpSkillEntry } from '@/shared/types/mcp';
import { mcpSkillsEnabled } from '@/shared/utils/mcpClientFeatures';
import { mcpService } from '@/backend/services/mcp';
import { identityDigest } from '@/backend/utils/identityDigest';
import { rewriteMcpSkillEntryForStandalone, servesStandaloneSkillCatalog } from './standaloneSkills';

/** How far the list of one app was read. `seen` names what its last page held. */
interface SkillPlace { server: string; cursor?: string; seen?: string }

const placesSchema = z.array(z.object({ server: z.string(), cursor: z.string().optional(), seen: z.string().optional() }));

export const encodeSkillPlaces = (places: readonly SkillPlace[]): string => Buffer.from(JSON.stringify(places), 'utf8').toString('base64url');

export function decodeSkillPlaces(cursor: string): SkillPlace[] | undefined {
  try { return placesSchema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))); }
  catch { return undefined; }
}

export async function firstSkillPlaces(): Promise<SkillPlace[]> {
  const configs = await mcpService.loadServerConfigs();
  if (!Array.isArray(configs)) throw new Error(configs.error || 'Failed to load MCP server configurations.');
  return configs
    .filter(config => !config.disabled && mcpSkillsEnabled(config) && !servesStandaloneSkillCatalog(config))
    .map(({ name }) => ({ server: name }));
}

/** The next page of every app, so one that lists without end holds up neither the others nor the answer. */
export async function readSkillPages(places: readonly SkillPlace[], signal: AbortSignal): Promise<{ skills: McpSkillEntry[]; next: SkillPlace[] }> {
  const pages = await Promise.all(places.map(async ({ server, cursor, seen }) => {
    const page = await mcpService.listServerSkills(server, cursor, signal);
    if (page.error) throw new Error(page.error);
    const skills = [...new Map(page.skills.map(entry => [entry.uri, entry])).values()];
    const held = identityDigest(JSON.stringify(skills.map(({ uri }) => uri)));
    if (page.availability === 'unsupported' || held === seen) return { skills: [], next: [] };
    return {
      skills: skills.map(entry => rewriteMcpSkillEntryForStandalone(server, entry)),
      next: page.nextCursor && skills.length > 0 ? [{ server, cursor: page.nextCursor, seen: held }] : [],
    };
  }));
  return { skills: pages.flatMap(({ skills }) => skills), next: pages.flatMap(({ next }) => next) };
}
