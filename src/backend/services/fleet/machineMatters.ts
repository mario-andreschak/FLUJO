import type { Matter } from '@/shared/types/chatPage';
import { createLogger } from '@/utils/logger';
import { tellChangeEverywhere } from '@/utils/workspaceChanges';
import { linkName } from './links';
import { readActiveLink, readAllLinks } from './linkStore';
import { readFleetState, updateFleetState } from './stateFile';
import { installState } from './store';

const log = createLogger('backend/services/fleet/machineMatters');

/**
 * What waits for a person on the linked machines, as each of them said it last (docs/features/fleet.md, "What needs
 * you on your other machines"). `pendingInputs/matterNews.ts` puts it into the one list of open matters, where a
 * linked machine stands like a chat: its id is in front of the ids of its matters. Asking is done in askForMatters.ts.
 */
export interface SaidMatters {
  /** When the machine said it. */
  at: number;
  matters: Matter[];
  /** The machine does not answer right now, or has not answered since this FLUJO started. */
  isOld?: true;
}

const STATE = 'needs-you';
/** The time of an unchanged list is saved this often, for the words "as of" after a restart. */
const SAVE_TIME_EVERY_MS = 5 * 60_000;

type SaidByMachine = Record<string, Omit<SaidMatters, 'isOld'>>;

interface Known {
  said?: Promise<Map<string, SaidMatters>>;
  savedAt: Map<string, number>;
  followers: Set<(machineId: string) => void>;
}

const known = (): Known => installState<Known>('machineMatters', () => ({ savedAt: new Map(), followers: new Set() }));

async function said(): Promise<Map<string, SaidMatters>> {
  const state = known();
  state.said ??= readFleetState<SaidByMachine>(STATE, {}).then((saved) =>
    new Map(Object.entries(saved).map(([machineId, entry]) => [machineId, { ...entry, isOld: true as const }])));
  try {
    return await state.said;
  } catch (error) {
    state.said = undefined;
    log.warn('Could not read what the linked machines asked last; asking them again', error);
    return new Map();
  }
}

/** The linked machines of which something is known. */
export async function machinesThatAsk(): Promise<string[]> {
  return [...(await said()).keys()];
}

/** What waits on a linked machine, as it stands in the list of this one. */
export async function mattersOfMachine(machineId: string): Promise<Matter[]> {
  const link = await readActiveLink(machineId);
  const entry = (await said()).get(machineId);
  if (!link || !entry) return [];
  const here = (id: string) => `${machineId}~${id}`;
  const machine = { id: machineId, name: linkName(link), ...(entry.isOld ? { knownAt: entry.at } : {}) };
  return entry.matters.map((matter) => ({
    ...matter, id: here(matter.id), chat: here(matter.chat), ...(matter.helper ? { helper: here(matter.helper) } : {}), source: 'machine', machine,
  }));
}

/** Calls `follower` with a machine whose matters may be different now. */
export function followMachineMatters(follower: (machineId: string) => void): () => void {
  const { followers } = known();
  followers.add(follower);
  return () => { followers.delete(follower); };
}

async function save(machineId: string, entry: SaidMatters | undefined): Promise<void> {
  if (entry) known().savedAt.set(machineId, entry.at);
  else known().savedAt.delete(machineId);
  await updateFleetState<SaidByMachine, void>(STATE, {}, ({ [machineId]: _before, ...others }) => ({
    state: entry ? { ...others, [machineId]: { at: entry.at, matters: entry.matters } } : others, result: undefined,
  })).catch((error) => log.warn('Could not save what a linked machine asks; the next change saves it again', { machineId, error }));
}

/** Takes over what `change` makes of the last list of a machine. */
async function change(machineId: string, make: (before: SaidMatters | undefined) => SaidMatters | undefined): Promise<void> {
  const all = await said();
  const before = all.get(machineId);
  const next = make(before);
  if (next) all.set(machineId, next);
  else all.delete(machineId);
  const isSame = JSON.stringify([before?.matters, before?.isOld]) === JSON.stringify([next?.matters, next?.isOld]);
  const isTimeOld = next?.matters.length && !next.isOld && next.at - (known().savedAt.get(machineId) ?? 0) > SAVE_TIME_EVERY_MS;
  for (const follower of known().followers) follower(machineId);
  if (!isSame) tellChangeEverywhere('fleet');
  if (isSame && !isTimeOld) return;
  await save(machineId, next);
}

export const machineSaid = (machineId: string, matters: Matter[]): Promise<void> =>
  change(machineId, () => ({ at: Date.now(), matters }));

/** Its last list stays, with the time of it. */
export const machineIsSilent = (machineId: string): Promise<void> =>
  change(machineId, (before) => before && { ...before, isOld: true });

/** The machine took the answer to this matter. */
export const matterEnded = (machineId: string, matterId: string): Promise<void> =>
  change(machineId, (before) => before && { ...before, matters: before.matters.filter(({ id }) => id !== matterId) });

export const forgetMachine = (machineId: string): Promise<void> => change(machineId, () => undefined);

export async function forgetUnlinkedMachines(): Promise<void> {
  const linked = new Set((await readAllLinks()).filter((link) => !link.revokedAt).map((link) => link.machineId));
  for (const machineId of await machinesThatAsk()) if (!linked.has(machineId)) await forgetMachine(machineId);
}
