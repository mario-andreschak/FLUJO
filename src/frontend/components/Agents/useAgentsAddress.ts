import { useRef } from 'react';
import { useSearchParams } from 'next/navigation';

export const AGENT_TABS = ['build', 'improve', 'versions', 'share'] as const;
export type AgentTab = typeof AGENT_TABS[number];

/** What "New agent" shows: its first page, the templates, ready-made agents, or an agent with memory. */
export const NEW_PAGES = ['agent', 'template', 'package', 'memory'] as const;
export type NewPage = typeof NEW_PAGES[number];

export interface AgentsAddress {
  agent?: string;
  /** The page of the agent, not its details beside the list. */
  isPage: boolean;
  tab: AgentTab;
  /** The person chose the map, or the list. */
  view?: 'list' | 'map';
  step?: string;
  isTrying: boolean;
  creating?: NewPage;
  /** A template that is open in "New agent". */
  template?: string;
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
  };
}

export function writeAddress({ agent, isPage, tab, view, step, isTrying, creating, template }: AgentsAddress): string {
  const params = new URLSearchParams();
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
  const query = params.toString();
  return `/flows${query ? `?${query}` : ''}`;
}

export const THE_LIST: AgentsAddress = { isPage: false, tab: 'build', isTrying: false };

export const agentPageAddress = (agent: string, more: Partial<AgentsAddress> = {}): string => writeAddress({ ...THE_LIST, agent, isPage: true, ...more });

/** What is open stands in the address, so Back closes it and a link opens it again. */
export function useAgentsAddress() {
  const params = useSearchParams();
  const address = readAddress(params);
  const steps = useRef(0);
  const go = (next: AgentsAddress, replaces: boolean) => {
    if (replaces) window.history.replaceState(null, '', writeAddress(next));
    else {
      steps.current += 1;
      window.history.pushState(null, '', writeAddress(next));
    }
  };
  return {
    ...address,
    /** Opens something. Back leads to where the person was. */
    open: (next: Partial<AgentsAddress>) => go({ ...THE_LIST, ...next }, false),
    /** Changes what is open without a step back. */
    change: (next: Partial<AgentsAddress>) => go({ ...address, ...next }, true),
    close: (next: AgentsAddress = THE_LIST) => {
      if (steps.current > 0) {
        steps.current -= 1;
        window.history.back();
      } else go(next, true);
    },
  };
}

export type AgentsNavigation = ReturnType<typeof useAgentsAddress>;
