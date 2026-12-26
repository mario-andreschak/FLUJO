import { createContext, useMemo } from 'react';
import type { NamedApps } from '@/frontend/components/Agents/steps/stepWords';
import { readApps } from '@/frontend/components/automations/start/apps';
import { useReading } from '@/frontend/hooks/useReading';
import type { ChangeTopic } from '@/shared/types/changes';

export interface Names {
  agents: ReadonlyMap<string, string>;
  apps?: NamedApps;
}

const NO_AGENTS: Names['agents'] = new Map();
const APPS: readonly ChangeTopic[] = ['servers'];

/** What agents and apps are called today, for a picture of steps. */
export const NamesContext = createContext<Names>({ agents: NO_AGENTS });

/** The apps are read again when one of them is renamed. */
export function useNames(agents = NO_AGENTS): Names {
  const { value: apps } = useReading('apps', readApps, APPS);
  return useMemo(() => ({ agents, apps }), [agents, apps]);
}
