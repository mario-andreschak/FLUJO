import upperFirst from 'lodash/upperFirst';
import type { PersonaSummary } from '@/frontend/services/personas/summary';
import type { AgentRow } from '@/shared/types/agents';
import type { PersonaCreationDraft } from '@/shared/types/enduringAgent';
import type { GoneThing } from '@/shared/types/gone';
import { groupItems } from '@/utils/shared/cardGrouping';
import type { Lens } from '@/frontend/components/shared/list/lens';
import type { Translator } from '@/frontend/i18n/core';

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
  /** How many steps an agent has. */
  steps?: number;
  state?: 'working' | 'needs-you' | 'paused';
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
      steps: row.steps,
      state: row.state,
    })),
    ...enduring.map(agent => withMemory(agent, owned.get(agent.id) ?? [], nameOfAi)),
    ...unfinished.map(({ id, createdAt, payload }): AgentItem => ({
      id, kind: 'unfinished', name: payload.name, about: payload.mission, folder: '', isStarred: false, ais: [], needsAi: false, missingApps: [], createdAt,
    })),
  ];
}

export const folderOf = ({ folder }: AgentItem): string => folder;

const AGENT_STATES = ['needs-you', 'working', 'paused', 'rests'] as const;
const AGENT_KINDS = ['agent', 'memory', 'unfinished'] as const;

/** How the list of agents can be searched, filtered, sorted and put together. */
export function agentLens(t: Translator): Lens<AgentItem> {
  const aisOf = ({ ais }: AgentItem) => ais.length ? ais.map(name => ({ key: name, label: name })) : [{ key: '', label: t('agents.noAi') }];
  const hasProblem = ({ kind, needsAi, missingApps }: AgentItem) => kind !== 'unfinished' && (needsAi || missingApps.length > 0);
  return {
    idOf: ({ id }) => id,
    nameOf: ({ name }) => name || t('agents.noName'),
    textsOf: ({ about, ais }) => [about, ...ais],
    folderOf,
    isStarred: ({ isStarred }) => isStarred,
    facets: [
      {
        key: 'state',
        label: t('ui.list.filter.state'),
        valuesOf: item => [
          ...(hasProblem(item) ? [{ key: 'problem', label: t('agents.filter.problem') }] : []),
          { key: item.state ?? 'rests', label: upperFirst(t(item.state ? `agents.state.${item.state}` : 'agents.filter.rests')) },
        ],
        order: ['problem', ...AGENT_STATES],
        quick: ['problem', 'needs-you', 'working'],
      },
      { key: 'kind', label: t('ui.list.filter.kind'), valuesOf: ({ kind }) => [{ key: kind, label: t(`agents.filter.${kind}`) }], order: AGENT_KINDS },
      { key: 'ai', label: t('agents.filter.ai'), valuesOf: aisOf },
    ],
    sorts: [
      { key: 'used', label: t('ui.list.sort.used'), compare: (a, b) => (b.usedAt ?? 0) - (a.usedAt ?? 0) },
      { key: 'newest', label: t('ui.list.sort.newest'), compare: (a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0) },
      { key: 'steps', label: t('agents.sort.steps'), compare: (a, b) => (b.steps ?? 0) - (a.steps ?? 0) },
    ],
    groups: [
      { key: 'ai', label: t('agents.filter.ai'), of: item => aisOf(item)[0] },
      { key: 'kind', label: t('ui.list.filter.kind'), of: ({ kind }) => ({ key: kind, label: t(`agents.filter.${kind}`) }), order: AGENT_KINDS },
    ],
  };
}
