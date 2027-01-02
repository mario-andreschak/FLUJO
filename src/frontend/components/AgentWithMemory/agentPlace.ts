import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';

export const AGENT_TABS = ['overview', 'setup', 'memory', 'tasks', 'history'] as const;
export type AgentTab = (typeof AGENT_TABS)[number];

export interface AgentPlace {
  tab: AgentTab;
  /** A part of the page, reached by its id. */
  section?: string;
  /** The person came from the page with all of them, and the way back leads there. */
  from?: 'all';
}

/** Addresses of the page with ten tabs, and of the one before it. */
const OLD_AREAS: Record<string, AgentPlace> = {
  now: { tab: 'overview' },
  talk: { tab: 'history', section: 'chats' },
  conversations: { tab: 'history', section: 'chats' },
  activity: { tab: 'history' },
  work: { tab: 'tasks' },
  behaviors: { tab: 'setup', section: 'abilities' },
  apps: { tab: 'setup', section: 'apps' },
  improvements: { tab: 'setup', section: 'suggestions' },
  settings: { tab: 'setup' },
};

const OLD_SECTIONS: Record<string, AgentPlace> = {
  history: { tab: 'history' },
  behaviors: { tab: 'setup', section: 'abilities' },
};

const isTab = (value: string): value is AgentTab => (AGENT_TABS as readonly string[]).includes(value);

export function agentPlace(params: Pick<URLSearchParams, 'get'>): AgentPlace {
  return { ...placeOf(params), ...(params.get('from') === 'all' ? { from: 'all' } : {}) };
}

function placeOf(params: Pick<URLSearchParams, 'get'>): AgentPlace {
  const area = params.get('area') ?? 'overview';
  const section = params.get('section') ?? undefined;
  if (section && Object.hasOwn(OLD_SECTIONS, section)) return OLD_SECTIONS[section];
  if (isTab(area)) return { tab: area, ...(section ? { section } : {}) };
  return Object.hasOwn(OLD_AREAS, area) ? OLD_AREAS[area] : { tab: 'overview' };
}

export function agentHref(agentId: string, { tab, section, from }: AgentPlace): string {
  const query = new URLSearchParams({ area: tab, ...(section ? { section } : {}), ...(from ? { from } : {}) });
  return withWorkspaceUrl(`/personas/${encodeURIComponent(agentId)}?${query.toString()}`);
}

/** The list the page belongs to. */
export const listHref = (): string => withWorkspaceUrl('/flows');

export const ALL_AGENTS = '/personas';
