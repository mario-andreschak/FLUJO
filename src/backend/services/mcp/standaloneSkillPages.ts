import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import type { McpSkillEntry, MCPServerConfig } from '@/shared/types/mcp';
import { mcpSkillsEnabled } from '@/shared/utils/mcpClientFeatures';
import { mcpService } from '@/backend/services/mcp';
import { identityDigest } from '@/backend/utils/identityDigest';
import { createLogger } from '@/utils/logger';
import { peekRuntime } from './lifecycleCoordinator';
import { isResting } from './restingApps';
import { rewriteMcpSkillEntryForStandalone, servesStandaloneSkillCatalog } from './standaloneSkills';

const log = createLogger('backend/services/mcp/standaloneSkillPages');

/** An app that starts more slowly than this goes on starting, and the next list has its skills. */
const START_WAIT_MS = 3_000;

/** How far the list of one app was read. `seen` names what its last page held. */
interface SkillPlace { server: string; cursor?: string; seen?: string }

const placesSchema = z.array(z.object({ server: z.string(), cursor: z.string().optional(), seen: z.string().optional() }));

export const encodeSkillPlaces = (places: readonly SkillPlace[]): string => Buffer.from(JSON.stringify(places), 'utf8').toString('base64url');

export function decodeSkillPlaces(cursor: string): SkillPlace[] | undefined {
  try { return placesSchema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))); }
  catch { return undefined; }
}

/** Every step of a chat asks for this list, so an app that is updated, does not start or hangs must not hold it up. */
async function answersNow(app: MCPServerConfig): Promise<boolean> {
  if (mcpService.getClient(app.name)) return true;
  if (await isResting(app)) return false;
  const failedBefore = Boolean(peekRuntime(app.name)?.retryAttempts);
  const started = mcpService.connectServer(app.name).then(({ success }) => success, () => false);
  return failedBefore ? false : Promise.race([started, sleep(START_WAIT_MS, false, { ref: false })]);
}

export async function firstSkillPlaces(): Promise<SkillPlace[]> {
  const configs = await mcpService.loadServerConfigs();
  if (!Array.isArray(configs)) throw new Error(configs.error || 'Failed to load MCP server configurations.');
  const asked = configs.filter(config => !config.disabled && mcpSkillsEnabled(config) && !servesStandaloneSkillCatalog(config));
  const answers = await Promise.all(asked.map(answersNow));
  return asked.filter((_app, index) => answers[index]).map(({ name }) => ({ server: name }));
}

/** The next page of every app, so one that lists without end holds up neither the others nor the answer. */
export async function readSkillPages(places: readonly SkillPlace[], signal: AbortSignal): Promise<{ skills: McpSkillEntry[]; next: SkillPlace[] }> {
  const pages = await Promise.all(places.map(async ({ server, cursor, seen }) => {
    const page = await mcpService.listServerSkills(server, cursor, signal);
    if (page.error) {
      log.warn('The skills of an app are not in the list', { server, error: page.error });
      return { skills: [], next: [] };
    }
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
