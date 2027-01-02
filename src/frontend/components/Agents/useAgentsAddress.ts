import { useSearchOf, writeAddress } from '@/frontend/hooks/useSearchOf';
import { stepBack } from '@/frontend/utils/onTop';

const PAGE = '/flows';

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
  /** The window with all settings of the agent lies over its page. */
  isSetup?: boolean;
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
  const isOnlyMemory = params.get('show') === 'memory';
  const create = params.get('create') && (isOnlyMemory ? 'memory' : 'agent');
  return {
    agent: params.get('flow') ?? undefined,
    isPage: params.get('mode') === 'edit',
    tab: oneOf(AGENT_TABS, params.get('tab')) ?? 'build',
    view: oneOf(['list', 'map'] as const, params.get('view')),
    step: params.get('step') ?? undefined,
    isTrying: params.get('try') !== null,
    isSetup: params.get('settings') !== null,
    creating: oneOf(NEW_PAGES, create || params.get('new')),
    template: params.get('template') ?? undefined,
    unfinished: params.get('unfinished') ?? undefined,
    isOnlyMemory,
  };
}

export function addressOf({ agent, isPage, tab, view, step, isTrying, isSetup, creating, template, unfinished, isOnlyMemory }: AgentsAddress): string {
  const params = new URLSearchParams();
  if (isOnlyMemory) params.set('show', 'memory');
  if (agent) params.set('flow', agent);
  if (agent && isPage) {
    params.set('mode', 'edit');
    if (tab !== 'build') params.set('tab', tab);
    if (view) params.set('view', view);
    if (step) params.set('step', step);
    if (isTrying) params.set('try', '1');
    if (isSetup) params.set('settings', '1');
  }
  if (creating) params.set('new', creating);
  if (creating && template) params.set('template', template);
  if (creating && unfinished) params.set('unfinished', unfinished);
  const query = params.toString();
  return `${PAGE}${query ? `?${query}` : ''}`;
}

export const THE_LIST: AgentsAddress = { isPage: false, tab: 'build', isTrying: false, isOnlyMemory: false };

export const agentPageAddress = (agent: string, more: Partial<AgentsAddress> = {}): string => addressOf({ ...THE_LIST, agent, isPage: true, ...more });

interface Steps {
  /** How many steps back stay on this page. */
  all: number;
  /** How many of them opened something in "New agent". */
  sheet: number;
  /** How many of them opened something on the page of one agent. */
  inside: number;
  /** The address the last of those came from. */
  before?: string;
  /** The name of the agent the way back leads to. Without it: the list. */
  from?: string;
}

const NO_STEPS: Steps = { all: 0, sheet: 0, inside: 0 };

/** An answer that comes late never changes the address of another page. */
const isHere = () => window.location.pathname === PAGE;
const stepsBack = (): Steps => ({ ...NO_STEPS, ...(window.history.state as { agents?: Partial<Steps> } | null)?.agents });

/** What is open stands in the address, so Back closes it and a link opens it again. */
export function useAgentsAddress() {
  const params = useSearchOf(PAGE);
  const address = readAddress(params);
  const workspace = params.get('workspace');
  const hrefOf = (next: Partial<AgentsAddress>) => {
    const href = addressOf({ ...THE_LIST, isOnlyMemory: address.isOnlyMemory, ...next });
    return workspace ? `${href}${href.includes('?') ? '&' : '?'}workspace=${encodeURIComponent(workspace)}` : href;
  };
  const replace = (next: Partial<AgentsAddress>, agents = stepsBack()) => {
    if (isHere()) writeAddress('replaceState', hrefOf(next), { agents });
  };
  const push = (next: Partial<AgentsAddress>, more: Partial<Steps>) => {
    if (isHere()) writeAddress('pushState', hrefOf(next), { agents: { ...NO_STEPS, all: stepsBack().all + 1, ...more } });
  };
  const open = (next: Partial<AgentsAddress>, from?: string) => push(next, { sheet: next.creating ? stepsBack().sheet + 1 : 0, from });
  return {
    ...address,
    hrefOf,
    /** Opens something. Back leads to where the person was: the list, or the agent with the name `from`. */
    open,
    cameFrom: () => stepsBack().from,
    /** Shows the details of one agent. From one agent to the next, Back still leads to the list. */
    show: (agent: string) => (address.agent && !address.isPage && !address.creating ? replace({ agent }) : open({ agent })),
    /** Changes what is open. What covers the page gets a step back of its own, and closing it is that step. */
    change: (next: Partial<AgentsAddress>, covers = false) => {
      const changed = { ...address, ...next };
      const { before, inside, from } = stepsBack();
      if (before === hrefOf(changed)) stepBack();
      else if (covers) push(changed, { inside: inside + 1, before: hrefOf(address), from });
      else replace(changed);
    },
    close: (next: Partial<AgentsAddress> = {}) => {
      const { all, inside } = stepsBack();
      if (all > inside) stepBack(inside + 1);
      else replace(next);
    },
    /** Closes "New agent", however many pages were opened in it. */
    closeSheet: () => {
      const { sheet } = stepsBack();
      if (sheet > 0) stepBack(sheet);
      else replace({ ...address, creating: undefined, template: undefined, unfinished: undefined });
    },
    /** Shows the page of an agent in the place of the sheet it was made in. From there the list is next. */
    become: (agent: string) => {
      const { sheet } = stepsBack();
      const show = () => replace({ agent, isPage: true }, NO_STEPS);
      if (stepBack(Math.max(0, sheet - 1), true)) window.addEventListener('popstate', show, { once: true });
      else show();
    },
  };
}

export type AgentsNavigation = ReturnType<typeof useAgentsAddress>;
