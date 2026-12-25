import { useSearchParams } from 'next/navigation';

export const AGENT_TABS = ['build', 'improve', 'versions', 'share'] as const;
export type AgentTab = typeof AGENT_TABS[number];

/** What "New agent" shows: its first page, the templates, ready-made agents, or an agent with memory. */
export const NEW_PAGES = ['agent', 'template', 'package', 'memory'] as const;
export type NewPage = typeof NEW_PAGES[number];

export interface AgentsAddress {
  /** An agent, one with memory, or an unfinished one. */
  agent?: string;
  /** The page of the agent, not its details beside the list. */
  isPage: boolean;
  tab: AgentTab;
  /** The person chose the map, or the list. */
  view?: 'list' | 'map';
  step?: string;
  isTrying: boolean;
  creating?: NewPage;
  /** A template that is open in "New agent", or the one an agent with memory is made from. */
  template?: string;
  /** The unfinished agent that goes on in "New agent". */
  unfinished?: string;
  /** The list shows only agents with memory, whatever the person chose before. */
  isOnlyMemory: boolean;
}

const oneOf = <Value extends string>(values: readonly Value[], text: string | null) => values.find(value => value === text);

export function readAddress(params: { get: (name: string) => string | null }): AgentsAddress {
  const create = params.get('create');
  return {
    agent: params.get('flow') ?? undefined,
    isPage: params.get('mode') === 'edit',
    tab: oneOf(AGENT_TABS, params.get('tab')) ?? 'build',
    view: oneOf(['list', 'map'] as const, params.get('view')),
    step: params.get('step') ?? undefined,
    isTrying: params.get('try') !== null,
    creating: create ? 'agent' : oneOf(NEW_PAGES, params.get('new')),
    template: params.get('template') ?? undefined,
    unfinished: params.get('unfinished') ?? undefined,
    isOnlyMemory: params.get('show') === 'memory',
  };
}

export function writeAddress({ agent, isPage, tab, view, step, isTrying, creating, template, unfinished, isOnlyMemory }: AgentsAddress): string {
  const params = new URLSearchParams();
  if (isOnlyMemory) params.set('show', 'memory');
  if (agent) params.set('flow', agent);
  if (agent && isPage) {
    params.set('mode', 'edit');
    if (tab !== 'build') params.set('tab', tab);
    if (view) params.set('view', view);
    if (step) params.set('step', step);
    if (isTrying) params.set('try', '1');
  }
  if (creating) params.set('new', creating);
  if (creating && template) params.set('template', template);
  if (creating && unfinished) params.set('unfinished', unfinished);
  const query = params.toString();
  return `/flows${query ? `?${query}` : ''}`;
}

export const THE_LIST: AgentsAddress = { isPage: false, tab: 'build', isTrying: false, isOnlyMemory: false };

export const agentPageAddress = (agent: string, more: Partial<AgentsAddress> = {}): string => writeAddress({ ...THE_LIST, agent, isPage: true, ...more });

interface Steps {
  /** How many steps back stay on this page. */
  all: number;
  /** How many of them opened something in "New agent". */
  sheet: number;
}

/** An answer that comes late never changes the address of another page. */
const isHere = () => window.location.pathname === '/flows';
const stepsBack = (): Steps => (window.history.state as { agents?: Steps } | null)?.agents ?? { all: 0, sheet: 0 };

/** What is open stands in the address, so Back closes it and a link opens it again. */
export function useAgentsAddress() {
  const params = useSearchParams();
  const address = readAddress(params);
  const workspace = params.get('workspace');
  const hrefOf = (next: Partial<AgentsAddress>) => {
    const href = writeAddress({ ...THE_LIST, isOnlyMemory: address.isOnlyMemory, ...next });
    return workspace ? `${href}${href.includes('?') ? '&' : '?'}workspace=${encodeURIComponent(workspace)}` : href;
  };
  const replace = (next: Partial<AgentsAddress>, agents = stepsBack()) => {
    if (isHere()) window.history.replaceState({ agents }, '', hrefOf(next));
  };
  const open = (next: Partial<AgentsAddress>) => {
    if (!isHere()) return;
    const { all, sheet } = stepsBack();
    window.history.pushState({ agents: { all: all + 1, sheet: next.creating ? sheet + 1 : 0 } }, '', hrefOf(next));
  };
  return {
    ...address,
    hrefOf,
    /** Opens something. Back leads to where the person was. */
    open,
    /** Shows the details of one agent. From one agent to the next, Back still leads to the list. */
    show: (agent: string) => (address.agent && !address.isPage && !address.creating ? replace({ agent }) : open({ agent })),
    /** Changes what is open without a step back. */
    change: (next: Partial<AgentsAddress>) => replace({ ...address, ...next }),
    close: (next: Partial<AgentsAddress> = {}) => (stepsBack().all > 0 ? window.history.back() : replace(next)),
    /** Closes "New agent", however many pages were opened in it. */
    closeSheet: () => {
      const { sheet } = stepsBack();
      if (sheet > 0) window.history.go(-sheet);
      else replace({ ...address, creating: undefined, template: undefined, unfinished: undefined });
    },
    /** Shows the page of an agent in the place of the sheet it was made in. From there the list is next. */
    become: (agent: string) => replace({ agent, isPage: true }, { all: 0, sheet: 0 }),
  };
}

export type AgentsNavigation = ReturnType<typeof useAgentsAddress>;
