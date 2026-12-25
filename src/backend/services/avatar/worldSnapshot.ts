import compact from 'lodash/compact';
import flatten from 'lodash/flatten';
import zip from 'lodash/zip';
import { modelService } from '@/backend/services/model';
import { flowService } from '@/backend/services/flow';
import { mcpService } from '@/backend/services/mcp';
import { getSchedulerService } from '@/backend/services/scheduler';
import { listPersonaSummaries, MAX_PERSONA_SUMMARY_PAGE_SIZE } from '@/backend/services/enduringAgents/personaSummary';
import { listMeetingSummaries } from '@/backend/services/meetings/store';
import { listAllRunResources } from '@/backend/services/runResources';
import { listInstalledPackages } from '@/backend/services/packages/installPackage';
import { NEAR_IN_WORLD, type AvatarWorldObject, type AvatarWorldSnapshot } from '@/shared/types/avatar';
import { readAvatarWorkModel } from './workModel';

type Kind = AvatarWorldObject['kind'];
interface Found {
  /** What a person looks for first comes first. */
  objects: AvatarWorldObject[];
  count: number;
}

const all = (objects: AvatarWorldObject[]): Found => ({ objects, count: objects.length });

async function personas(atLeast: number): Promise<Found> {
  const objects: AvatarWorldObject[] = [];
  let count = 0;
  let cursor: string | null = null;
  do {
    const page = await listPersonaSummaries({ cursor, pageSize: Math.min(atLeast, MAX_PERSONA_SUMMARY_PAGE_SIZE) });
    objects.push(...page.items.map((persona): AvatarWorldObject => ({
      id: persona.id, name: persona.name, kind: 'persona', state: persona.status, canTalk: persona.capabilities.talk,
      href: `/personas/${encodeURIComponent(persona.id)}`,
    })));
    count = page.total;
    cursor = page.nextCursor;
  } while (cursor && objects.length < atLeast);
  return { objects, count };
}

/** What there is of each kind. No credentials, prompts, tool arguments, goals or memories are in it. */
const find: Record<Kind, (atLeast: number) => Promise<Found>> = {
  persona: personas,
  async flow() {
    const { success, flows = [] } = await flowService.listFlows();
    if (!success) throw new Error('Unavailable');
    return all(flows.map(({ id, name, personaOwnership }) => ({
      id, name, kind: 'flow', state: 'saved', canTalk: !personaOwnership, href: `/flows?flow=${encodeURIComponent(id)}`,
    })));
  },
  async app() {
    const configs = await mcpService.loadServerConfigs();
    if (!Array.isArray(configs)) throw new Error('Unavailable');
    return all(configs.map(({ name, disabled }) => ({
      id: name, name, kind: 'app', state: disabled ? 'disabled' : 'configured', href: `/mcp?server=${encodeURIComponent(name)}`,
    })));
  },
  async automation() {
    const entries = (await getSchedulerService().list()).toSorted((one, other) => Number(other.status.running) - Number(one.status.running));
    return all(entries.map(({ execution: { id, name }, status }) => ({
      id, name, kind: 'automation', href: '/automation/triggers',
      state: status.lastTriggerError ? 'error' : status.running ? 'running' : status.armed ? 'armed' : status.notArmedReason || 'inactive',
    })));
  },
  async meeting() {
    const meetings = (await listMeetingSummaries()).filter(({ mode }) => mode !== 'consult');
    return all(meetings.map(({ id, title, status }) => ({
      id, name: title, kind: 'meeting', state: status, href: `/chat?conversation=${encodeURIComponent(id)}`,
    })));
  },
  async artifact() {
    const resources = (await listAllRunResources(Infinity))
      .filter(({ producedBy }) => !['tool-args', 'compaction-artifact'].includes(producedBy.source));
    return all(resources.map(({ conversationId, id, name, kind, mimeType, size, createdAt }) => ({
      id: `${conversationId}:${id}`, name: name || kind, kind: 'artifact', state: kind,
      href: `/chat?conversation=${encodeURIComponent(conversationId)}`,
      resource: { conversationId, id, kind, mimeType, size, createdAt },
    })));
  },
  async package() {
    return all((await listInstalledPackages()).map(({ packageName, version }) => ({
      id: packageName, name: packageName, kind: 'package', state: `v${version}`, href: '/flows?new=package',
    })));
  },
};

export const KINDS_IN_WORLD = Object.keys(find) as Kind[];

/** Everything of one kind, for the place in the world where it stands. */
export const thingsInWorld = async (kind: Kind): Promise<AvatarWorldObject[]> => (await find[kind](Infinity)).objects;

/** The world from afar: how many things there are of each kind, and by name those that stand near. */
export async function getAvatarWorldSnapshot(): Promise<AvatarWorldSnapshot> {
  const [work, ...found] = await Promise.allSettled([
    modelService.loadModels().then(readAvatarWorkModel),
    ...KINDS_IN_WORLD.map((kind) => find[kind](NEAR_IN_WORLD)),
  ] as const);
  const things = found.map((one) => one.status === 'fulfilled' ? one.value : all([]));
  return {
    checkedAt: Date.now(),
    workModel: work.status === 'fulfilled' ? work.value : null,
    objects: compact(flatten(zip(...things.map(({ objects }) => objects.slice(0, NEAR_IN_WORLD))))).slice(0, NEAR_IN_WORLD),
    counts: Object.fromEntries(KINDS_IN_WORLD.map((kind, at) => [kind, things[at].count])) as Record<Kind, number>,
    unavailable: [
      ...(work.status === 'rejected' ? ['model'] : []),
      ...KINDS_IN_WORLD.filter((_, at) => found[at].status === 'rejected'),
    ],
  };
}
