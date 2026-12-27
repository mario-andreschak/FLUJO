import type { FleetSwarmSummary } from '@/shared/types/fleet';
import { createLogger } from '@/utils/logger';
import { lastingWords } from './lastingWords';
import { installState, readFleetState, updateFleetState } from './store';

const log = createLogger('backend/services/fleet/teamsElsewhere');

/** The teams a linked machine named last, and when. */
export interface TeamsThere {
  at: number;
  teams: FleetSwarmSummary[];
}

type ByMachine = Record<string, TeamsThere>;

/** `<data>/fleet/teams-elsewhere.json`: so a machine that is away keeps its teams in the lists also after a restart here. */
const STATE = 'teams-elsewhere.json';
/** The time of unchanged teams is saved this often. */
const SAVE_TIME_EVERY_MS = 5 * 60_000;

interface Known {
  said?: Promise<Map<string, TeamsThere>>;
  savedAt: Map<string, number>;
}

const known = (): Known => installState<Known>('teamsElsewhere', () => ({ savedAt: new Map() }));

async function said(): Promise<Map<string, TeamsThere>> {
  const state = known();
  state.said ??= readFleetState<ByMachine>(STATE, {}).then(saved => new Map(Object.entries(saved)));
  try {
    return await state.said;
  } catch (error) {
    state.said = undefined;
    log.warn('Could not read which teams the linked machines had last; asking them again', error);
    return new Map();
  }
}

export const teamsSaidLast = (): Promise<ReadonlyMap<string, TeamsThere>> => said();

const save = (change: (saved: ByMachine) => ByMachine): void =>
  void updateFleetState<ByMachine, void>(STATE, {}, saved => ({ value: change(saved), result: undefined }))
    .catch(error => log.warn('Could not save which teams a linked machine has; the next change saves it again', error));

export async function keepTeams(machineId: string, now: TeamsThere): Promise<void> {
  const all = await said();
  const before = all.get(machineId);
  if (!now.teams.length && !before) return;
  if (now.teams.length) all.set(machineId, now);
  else all.delete(machineId);
  const { savedAt } = known();
  const isSame = lastingWords(before?.teams ?? []) === lastingWords(now.teams);
  if (isSame && now.at - (savedAt.get(machineId) ?? 0) < SAVE_TIME_EVERY_MS) return;
  savedAt.set(machineId, now.at);
  save(({ [machineId]: _before, ...others }) => now.teams.length ? { ...others, [machineId]: now } : others);
}

export async function keepTeamsOnlyOf(linked: ReadonlySet<string>): Promise<void> {
  const all = await said();
  const gone = [...all.keys()].filter(machineId => !linked.has(machineId));
  if (!gone.length) return;
  for (const machineId of gone) all.delete(machineId);
  save(saved => Object.fromEntries(Object.entries(saved).filter(([machineId]) => linked.has(machineId))));
}
