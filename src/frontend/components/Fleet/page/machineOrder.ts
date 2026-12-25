import type { A2APeerView } from '@/shared/types/a2a';
import type { FleetMachineView, FleetSwarmSummary } from '@/shared/types/fleet';
import { byName } from '../layout';
import { machineName, machineState, machineWhat, type Words } from './machineWords';
import { teamState } from './teamWords';
import type { Opened } from './useMachinesAddress';

/** One choice for what the list shows. */
export const SHOWN_PARTS = ['all', 'machines', 'teams', 'outside'] as const;
export type ShownPart = typeof SHOWN_PARTS[number];

export type Entry =
  | { kind: 'machine'; machine: FleetMachineView }
  | { kind: 'team'; team: FleetSwarmSummary }
  | { kind: 'outside'; agent: A2APeerView };

export interface EntrySection {
  key: 'machines' | 'teams' | 'endedTeams' | 'outside';
  entries: Entry[];
}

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

function wordsIn(entry: Entry, words: Words): string[] {
  switch (entry.kind) {
    case 'machine': return [machineName(entry.machine, words), entry.machine.name, machineWhat(entry.machine, words), machineState(entry.machine, words).text];
    case 'team': return [entry.team.title, teamState(entry.team, words).text, ...entry.team.members.map(({ name }) => name)];
    case 'outside': return [entry.agent.name, entry.agent.card.description ?? '', entry.agent.endpointUrl];
  }
}

const newestFirst = (a: FleetSwarmSummary, b: FleetSwarmSummary) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '');

/** Teams that are over stand in the list only when somebody looks for them, or while one is open. */
export function sectionsOf({ thisMachine, machines, teams, outside }: Everything, show: ShownPart, search: string, words: Words, openKey?: string): EntrySection[] {
  const wanted = search.trim().toLowerCase();
  const found = (entries: Entry[]) => (wanted ? entries.filter((entry) => wordsIn(entry, words).some((text) => text.toLowerCase().includes(wanted))) : entries);
  const isShown = (part: ShownPart) => show === 'all' || show === part;
  const isOver = (team: FleetSwarmSummary) => teamState(team, words).isOver;
  const teamEntries = (over: boolean) => teams.filter((team) => isOver(team) === over).toSorted(newestFirst).map((team): Entry => ({ kind: 'team', team }));
  const inTrouble = new Set(machines.filter((machine) => machineState(machine, words).state === 'failed'));
  const troubleFirst = (a: FleetMachineView, b: FleetMachineView) => Number(inTrouble.has(b)) - Number(inTrouble.has(a)) || byName(a, b);
  const isOpen = (entry: Entry) => keyOf(openedOf(entry, thisMachine.machineId)) === openKey;
  const sections: EntrySection[] = [
    { key: 'machines', entries: isShown('machines') ? [thisMachine, ...machines.toSorted(troubleFirst)].map((machine): Entry => ({ kind: 'machine', machine })) : [] },
    { key: 'teams', entries: isShown('teams') ? teamEntries(false) : [] },
    { key: 'endedTeams', entries: show === 'teams' || wanted ? teamEntries(true) : isShown('teams') ? teamEntries(true).filter(isOpen) : [] },
    { key: 'outside', entries: isShown('outside') ? outside.map((agent): Entry => ({ kind: 'outside', agent })) : [] },
  ];
  return sections.map((section) => ({ ...section, entries: found(section.entries) })).filter(({ entries }) => entries.length > 0);
}
