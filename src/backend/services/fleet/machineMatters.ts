import pick from 'lodash/pick';
import pickBy from 'lodash/pickBy';
import { chatOfEnd, type Matter, type MatterAnswer, type MatterMachine } from '@/shared/types/chatPage';
import { createLogger } from '@/utils/logger';
import { tellChangeEverywhere } from '@/utils/workspaceChanges';
import { linkName } from './links';
import { readActiveLink, readAllLinks } from './linkStore';
import { readFleetState, updateFleetState } from './store';
import { installState } from './store';

const log = createLogger('backend/services/fleet/machineMatters');

/**
 * What waits for a person on the linked machines, as each of them said it last, and the answers given here that a
 * machine does not have yet (docs/features/fleet.md, "What needs you on your other machines").
 * `pendingInputs/matterNews.ts` puts it into the one list of open matters, where a linked machine stands like a chat:
 * its id is in front of the ids of its matters. Asking and answering is done in askForMatters.ts.
 */
interface SaidMatters {
  /** When the machine was asked for it. */
  at: number;
  matters: Matter[];
  /** By the id of their matter. */
  answers?: Record<string, KeptAnswer>;
  /** Up to when a person has seen here that a chat there could not finish, by the chat. The machine does not know it yet. */
  seen?: Seen;
  /** The machine does not answer right now, or has not answered since this FLUJO started. */
  isOld?: true;
  isAsleep?: true;
}

export type Seen = Record<string, number | null>;

interface KeptAnswer {
  at: number;
  answer: MatterAnswer;
}

const STATE = 'needs-you.json';
/** How often a machine is asked while a window shows what it asks. A list that is much older is shown with its time. */
export const ASK_EVERY_MS = 30_000;
/** The time of an unchanged list is saved this often, for the words "as of" after a restart. */
const SAVE_TIME_EVERY_MS = 5 * 60_000;

type SavedByMachine = Record<string, Pick<SaidMatters, 'at' | 'matters' | 'answers' | 'seen'>>;

interface Known {
  said?: Promise<Map<string, SaidMatters>>;
  savedAt: Map<string, number>;
  followers: Set<(machineId: string) => void>;
}

const known = (): Known => installState<Known>('machineMatters', () => ({ savedAt: new Map(), followers: new Set() }));

async function said(): Promise<Map<string, SaidMatters>> {
  const state = known();
  state.said ??= readFleetState<SavedByMachine>(STATE, {}).then((saved) =>
    new Map(Object.entries(saved).map(([machineId, entry]) => [machineId, { ...entry, isOld: true as const }])));
  try {
    return await state.said;
  } catch (error) {
    state.said = undefined;
    log.warn('Could not read what the linked machines asked last; asking them again', error);
    return new Map();
  }
}

const isFromBefore = ({ isOld, at }: SaidMatters) => Boolean(isOld) || Date.now() - at > 2 * ASK_EVERY_MS;

/** The linked machines of which something is known. */
export async function machinesThatAsk(): Promise<string[]> {
  return [...(await said()).keys()];
}

/** What waits on a linked machine, as it stands in the list of this one, and when that was so. */
export async function mattersOfMachine(machineId: string): Promise<{ matters: Matter[]; at: number }> {
  const link = await readActiveLink(machineId);
  const entry = (await said()).get(machineId);
  if (!link || !entry) return { matters: [], at: 0 };
  const here = (id: string) => `${machineId}~${id}`;
  const machine: MatterMachine = {
    id: machineId, name: linkName(link), ...(isFromBefore(entry) ? { knownAt: entry.at } : {}), ...(entry.isAsleep ? { isAsleep: true } : {}),
  };
  const matters = entry.matters.map((matter): Matter => {
    const answeredAt = entry.answers?.[matter.id]?.at;
    return {
      ...matter, id: here(matter.id), chat: here(matter.chat), ...(matter.helper ? { helper: here(matter.helper) } : {}), machine,
      ...(answeredAt === undefined ? {} : { answeredAt }),
    };
  });
  return { matters, at: entry.at };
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
  await updateFleetState<SavedByMachine, void>(STATE, {}, ({ [machineId]: _before, ...others }) => ({
    value: entry ? { ...others, [machineId]: pick(entry, 'at', 'matters', 'answers', 'seen') } : others, result: undefined,
  }));
}

/** Takes over what `make` makes of the last list of a machine. */
async function change(machineId: string, make: (before: SaidMatters | undefined) => SaidMatters | undefined): Promise<void> {
  const all = await said();
  const before = all.get(machineId);
  const wasFromBefore = before && isFromBefore(before);
  const next = make(before);
  if (next) all.set(machineId, next);
  else all.delete(machineId);
  const isSame = JSON.stringify([before?.matters, before?.answers, before?.seen, before?.isAsleep, wasFromBefore])
    === JSON.stringify([next?.matters, next?.answers, next?.seen, next?.isAsleep, next && isFromBefore(next)]);
  const isTimeOld = next?.matters.length && !next.isOld && next.at - (known().savedAt.get(machineId) ?? 0) > SAVE_TIME_EVERY_MS;
  for (const follower of known().followers) follower(machineId);
  if (!isSame) tellChangeEverywhere('fleet');
  if (!isSame || isTimeOld) await save(machineId, next);
}

const changeAndGoOn = (...change_: Parameters<typeof change>): Promise<void> =>
  change(...change_).catch((error) => log.warn('Could not save what a linked machine asks; the next change saves it again', { machineId: change_[0], error }));

function withoutAnswers(entry: SaidMatters, isLeftOut: (matterId: string) => boolean): SaidMatters {
  const { answers = {}, ...others } = entry;
  const left = Object.entries(answers).filter(([id]) => !isLeftOut(id));
  return left.length ? { ...others, answers: Object.fromEntries(left) } : others;
}

const asSeenHere = (matters: Matter[], seen: Seen = {}): Matter[] => matters.map((matter) => {
  const chat = chatOfEnd(matter.id);
  return chat !== undefined && Object.hasOwn(seen, chat) ? { ...matter, seenAt: seen[chat] ?? 0 } : matter;
});

/** Keeps what a person has seen here until the machine knows it, also over a restart. */
export const keepSeen = (machineId: string, seen: Seen): Promise<void> =>
  changeAndGoOn(machineId, (before) => before && { ...before, matters: asSeenHere(before.matters, seen), seen: { ...before.seen, ...seen } });

export const keptSeen = async (machineId: string): Promise<Seen> => (await said()).get(machineId)?.seen ?? {};

/** The machine knows it now. What was seen since stays kept. */
export const seenIsKnownThere = (machineId: string, told: Seen): Promise<void> =>
  changeAndGoOn(machineId, (before) => {
    if (!before) return undefined;
    const { seen, ...others } = before;
    const left = pickBy(seen, (at, chat) => told[chat] !== at);
    return Object.keys(left).length ? { ...others, seen: left } : others;
  });

/** `at`: when it was asked. */
export const machineSaid = (machineId: string, matters: Matter[], at: number): Promise<void> => {
  const open = new Set(matters.map(({ id }) => id));
  return changeAndGoOn(machineId, (before) => withoutAnswers({
    at, matters: asSeenHere(matters, before?.seen), answers: before?.answers, ...(before?.seen ? { seen: before.seen } : {}),
  }, (id) => !open.has(id)));
};

/** Its last list stays, with the time of it. */
export const machineIsSilent = (machineId: string, isAsleep = false): Promise<void> =>
  changeAndGoOn(machineId, (before) => {
    if (!before) return undefined;
    const { isAsleep: _wasAsleep, ...others } = before;
    return { ...others, isOld: true, ...(isAsleep ? { isAsleep } : {}) };
  });

/** The matter does not wait any more. */
export const matterEnded = (machineId: string, matterId: string): Promise<void> =>
  changeAndGoOn(machineId, (before) => before && withoutAnswers({ ...before, matters: before.matters.filter(({ id }) => id !== matterId) }, (id) => id === matterId));

/** The machine did not take the answer, so the matter waits again. */
export const answerRefused = (machineId: string, matterId: string): Promise<void> =>
  changeAndGoOn(machineId, (before) => before && withoutAnswers(before, (id) => id === matterId));

export const forgetMachine = (machineId: string): Promise<void> => changeAndGoOn(machineId, () => undefined);

export async function forgetUnlinkedMachines(): Promise<void> {
  const linked = new Set((await readAllLinks()).filter((link) => !link.revokedAt).map((link) => link.machineId));
  for (const machineId of await machinesThatAsk()) if (!linked.has(machineId)) await forgetMachine(machineId);
}

/**
 * Keeps the first answer to a matter until its machine has it, also over a restart. Returns the one that is kept, or
 * nothing when this matter is not known here. When it cannot be saved this throws, so that the page keeps the answer.
 */
export async function keepAnswer(machineId: string, matterId: string, answer: MatterAnswer): Promise<MatterAnswer | undefined> {
  const entry = (await said()).get(machineId);
  if (!entry?.matters.some(({ id }) => id === matterId)) return undefined;
  try {
    await change(machineId, (before) => before && { ...before, answers: { [matterId]: { at: Date.now(), answer }, ...before.answers } });
  } catch (error) {
    await answerRefused(machineId, matterId);
    throw error;
  }
  return (await said()).get(machineId)?.answers?.[matterId]?.answer ?? answer;
}

export async function keptAnswers(machineId: string): Promise<Array<{ matter: Matter; answer: MatterAnswer }>> {
  const { matters = [], answers = {} } = (await said()).get(machineId) ?? {};
  return matters.flatMap((matter) => answers[matter.id] ? [{ matter, answer: answers[matter.id].answer }] : []);
}

/** Whether the machine was silent when it was asked last. */
export async function isSilent(machineId: string): Promise<boolean> {
  return Boolean((await said()).get(machineId)?.isOld);
}
