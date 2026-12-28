import type { PersonaSummary } from '@/frontend/services/personas/summary';
import type { AgentRow } from '@/shared/types/agents';
import type { PersonaCreationDraft } from '@/shared/types/enduringAgent';
import type { GoneThing } from '@/shared/types/gone';
import { groupItems } from '@/utils/shared/cardGrouping';
import { compareNames } from '@/utils/shared/compareNames';

/** One line of the list: an agent, one with memory, or one somebody began to make. */
export interface AgentItem {
  id: string;
  kind: 'agent' | 'memory' | 'unfinished';
  name: string;
  about: string;
  folder: string;
  isStarred: boolean;
  pictureUrl?: string;
  /** The names of its AI models. */
  ais: string[];
  needsAi: boolean;
  missingApps: GoneThing[];
  usedAt?: number;
  createdAt?: number;
  state?: 'working' | 'needs-you' | 'paused';
}

/** One choice for what the list shows and how it is grouped. */
export const AGENT_VIEWS = ['all', 'used', 'newest', 'ai', 'memory'] as const;
export type AgentView = typeof AGENT_VIEWS[number];

export interface AgentSection {
  /** Missing for the ones above all headings. */
  title?: string;
  items: AgentItem[];
}

const STATES = { working: 'working', 'waiting-for-you': 'needs-you', 'needs-attention': 'needs-you', paused: 'paused', 'up-next': undefined } as const;

const unique = (values: string[]) => [...new Set(values)];
const latest = (times: (number | undefined)[]) => Math.max(0, ...times.map(time => time ?? 0)) || undefined;

function withMemory(agent: PersonaSummary, own: readonly AgentRow[], nameOfAi: (id: string) => string): AgentItem {
  const made = own.flatMap(({ createdAt }) => createdAt ?? []);
  return {
    id: agent.id,
    kind: 'memory',
    name: agent.name,
    about: agent.mission ?? '',
    folder: agent.folder ?? '',
    isStarred: agent.favorite === true,
    pictureUrl: agent.presentation?.avatarUrl,
    ais: unique(own.flatMap(({ models }) => models)).map(nameOfAi),
    needsAi: own.some(({ needsAi }) => needsAi),
    missingApps: [...new Map(own.flatMap(({ missingApps }) => missingApps.map(app => [app.id, app]))).values()],
    usedAt: latest(own.map(({ usedAt }) => usedAt)),
    createdAt: made.length ? Math.min(...made) : agent.updatedAt,
    state: STATES[agent.status],
  };
}

/** Everything the list shows. An agent that belongs to one with memory is shown as a part of that one. */
export function agentItems({ agents, withMemory: enduring, unfinished, nameOfAi }: {
  agents: readonly AgentRow[];
  withMemory: readonly PersonaSummary[];
  unfinished: readonly PersonaCreationDraft[];
  nameOfAi: (id: string) => string;
}): AgentItem[] {
  const parts = agents.filter(({ personaId }) => personaId);
  const owned = new Map(groupItems(parts, ({ personaId = '' }) => ({ key: personaId, label: personaId })).map(({ key, items }) => [key, items]));
  return [
    ...agents.filter(({ personaId }) => !personaId).map((row): AgentItem => ({
      id: row.id,
      kind: 'agent',
      name: row.name,
      about: row.description ?? '',
      folder: row.folder?.trim() ?? '',
      isStarred: row.favorite === true,
      ais: row.models.map(nameOfAi),
      needsAi: row.needsAi,
      missingApps: row.missingApps,
      usedAt: row.usedAt,
      createdAt: row.createdAt,
      state: row.state,
    })),
    ...enduring.map(agent => withMemory(agent, owned.get(agent.id) ?? [], nameOfAi)),
    ...unfinished.map(({ id, createdAt, payload }): AgentItem => ({
      id, kind: 'unfinished', name: payload.name, about: payload.mission, folder: '', isStarred: false, ais: [], needsAi: false, missingApps: [], createdAt,
    })),
  ];
}

export const folderOf = ({ folder }: AgentItem): string => folder;


/** Starred ones first, then the others, then the folders. */
function inFolders(items: AgentItem[]): AgentSection[] {
  const starredFirst = [...items.filter(({ isStarred }) => isStarred), ...items.filter(({ isStarred }) => !isStarred)];
  const loose = starredFirst.filter(({ folder }) => !folder);
  const folders = groupItems(starredFirst.filter(folderOf), ({ folder }) => ({ key: folder, label: folder }))
    .map(({ label, items: inside }) => ({ title: label, items: inside }))
    .sort((a, b) => compareNames(a.title, b.title));
  return [...(loose.length ? [{ items: loose }] : []), ...folders];
}

export function sectionsOf(items: readonly AgentItem[], view: AgentView, noAi: string): AgentSection[] {
  const sorted = [...items].sort((a, b) => compareNames(a.name, b.name));
  const alone = (some: AgentItem[]) => (some.length ? [{ items: some }] : []);
  switch (view) {
    case 'all': return inFolders(sorted);
    case 'used': return alone(sorted.sort((a, b) => (b.usedAt ?? 0) - (a.usedAt ?? 0)));
    case 'newest': return alone(sorted.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0)));
    case 'memory': return alone(sorted.filter(({ kind }) => kind !== 'agent'));
    case 'ai': return groupItems(sorted, ({ ais }) => ({ key: ais[0] ?? '', label: ais[0] ?? noAi }))
      .sort((a, b) => Number(!a.key) - Number(!b.key) || compareNames(a.label, b.label))
      .map(({ label, items: inside }) => ({ title: label, items: inside }));
  }
}

export function findItems(items: readonly AgentItem[], search: string): readonly AgentItem[] {
  const wanted = search.trim().toLowerCase();
  if (!wanted) return items;
  return items.filter(({ name, about, folder, ais }) => [name, about, folder, ...ais].some(text => text.toLowerCase().includes(wanted)));
}
