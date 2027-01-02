import type { Lens } from '@/frontend/components/shared/list/lens';
import type { A2APeerView } from '@/shared/types/a2a';
import type { FleetMachineView, FleetSwarmSummary } from '@/shared/types/fleet';
import { byName } from '../layout';
import { machineName, machineState, machineWhat, type Shown, type Words } from './machineWords';
import { teamState } from './teamWords';
import type { Opened } from './useMachinesAddress';

export type Entry =
  | { kind: 'machine'; machine: FleetMachineView }
  | { kind: 'team'; team: FleetSwarmSummary }
  | { kind: 'outside'; agent: A2APeerView };

export interface Everything {
  thisMachine: FleetMachineView;
  machines: readonly FleetMachineView[];
  teams: readonly FleetSwarmSummary[];
  outside: readonly A2APeerView[];
}

/** The id an address uses for an entry. */
export function openedOf(entry: Entry, thisId: string): Opened {
  switch (entry.kind) {
    case 'machine': return { kind: 'machine', id: entry.machine.machineId };
    case 'team': return { kind: 'team', id: entry.team.swarmId, ...(entry.team.machineId === thisId ? {} : { on: entry.team.machineId }) };
    case 'outside': return { kind: 'outside', id: entry.agent.id };
  }
}

export const keyOf = (opened: Opened): string => [opened.kind, opened.id, opened.kind === 'team' ? opened.on : undefined].filter(Boolean).join(':');

export const ENDED_TEAMS = 'endedTeams';
const SECTIONS = ['machines', 'teams', ENDED_TEAMS, 'outside'] as const;
const KINDS = ['machine', 'team', 'outside'] as const;
const STATES = ['trouble', 'needsYou', 'working', 'ready', 'asleep'] as const;

const sectionOf = (entry: Entry, words: Words): typeof SECTIONS[number] => {
  if (entry.kind !== 'team') return entry.kind === 'machine' ? 'machines' : 'outside';
  return teamState(entry.team, words).isOver ? ENDED_TEAMS : 'teams';
};

export function nameOfEntry(entry: Entry, words: Words): string {
  switch (entry.kind) {
    case 'machine': return machineName(entry.machine, words);
    case 'team': return entry.team.title;
    case 'outside': return entry.agent.name;
  }
}

function wordsIn(entry: Entry, words: Words): string[] {
  switch (entry.kind) {
    case 'machine': return [entry.machine.name, machineWhat(entry.machine, words), machineState(entry.machine, words).text];
    case 'team': return [teamState(entry.team, words).text, ...entry.team.members.map(({ name }) => name)];
    case 'outside': return [entry.agent.card.description, entry.agent.endpointUrl];
  }
}

/** This computer first, then machines in trouble, the other machines, teams from the newest to the oldest, and agents of other programs. */
function usual(a: Entry, b: Entry, words: Words): number {
  if (a.kind === 'machine' && b.kind === 'machine') {
    const inTrouble = [a, b].map(({ machine }) => machineState(machine, words).state === 'failed');
    return Number(b.machine.isThis) - Number(a.machine.isThis) || Number(inTrouble[1]) - Number(inTrouble[0]) || byName(a.machine, b.machine);
  }
  if (a.kind === 'team' && b.kind === 'team') return (b.team.updatedAt ?? '').localeCompare(a.team.updatedAt ?? '');
  return KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind);
}

/** How the list of machines can be searched, filtered, sorted and put together. */
export function machineLens(words: Words, { thisId, folderOf, stateOf, waitingOn }: {
  thisId: string;
  folderOf: (id: string) => string;
  stateOf: (machine: FleetMachineView) => Shown;
  waitingOn: (machineId: string) => readonly unknown[];
}): Lens<Entry> {
  const { t } = words;
  const idOf = (entry: Entry) => keyOf(openedOf(entry, thisId));
  const sectionIn = (entry: Entry) => ({ key: sectionOf(entry, words), label: t(`machines.section.${sectionOf(entry, words)}`) });
  const statesOf = (entry: Entry): typeof STATES[number][] => {
    if (entry.kind === 'outside') return [];
    const { state } = entry.kind === 'machine' ? stateOf(entry.machine) : teamState(entry.team, words);
    const isAway = entry.kind === 'machine' && ['sleeping', 'offline'].includes(entry.machine.state);
    return [
      ...(entry.kind === 'machine' && waitingOn(entry.machine.machineId).length > 0 ? ['needsYou' as const] : []),
      state === 'failed' ? 'trouble' : state === 'working' ? 'working' : isAway ? 'asleep' : 'ready',
    ];
  };
  return {
    idOf,
    nameOf: entry => nameOfEntry(entry, words),
    textsOf: entry => wordsIn(entry, words),
    folderOf: entry => folderOf(idOf(entry)),
    usual: (a, b) => usual(a, b, words),
    facets: [
      { key: 'kind', label: t('ui.list.filter.kind'), valuesOf: ({ kind }) => [{ key: kind, label: t(`machines.filter.${kind}`) }], order: KINDS },
      { key: 'state', label: t('ui.list.filter.state'), valuesOf: entry => statesOf(entry).map(key => ({ key, label: t(`machines.filter.${key}`) })), order: STATES, quick: ['trouble', 'needsYou', 'working'] },
    ],
    sorts: [],
    groups: [{ key: 'kind', label: t('ui.list.filter.kind'), of: sectionIn, order: SECTIONS }],
  };
}
