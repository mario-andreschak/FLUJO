import type { FleetLinkRecord } from '@/shared/types/fleet';
import type { AnsweredMatter, Matter, MatterAnswer, MattersAnswer } from '@/shared/types/chatPage';
import { createLogger } from '@/utils/logger';
import { fleetFetch, fleetJson } from './client';
import { FleetError } from './errors';
import { subscribeFleetEvents } from './events';
import { readActiveLink } from './linkStore';
import { listLinks } from './links';
import {
  forgetMachine, forgetUnlinkedMachines, machineIsSilent, machineSaid, matterEnded,
} from './machineMatters';
import { describeManaged } from './machines';
import { ASLEEP } from './overview';
import { installState } from './store';

const log = createLogger('backend/services/fleet/askForMatters');

/**
 * Asks the linked machines what waits for a person there. While a window shows the open matters every machine is
 * asked on its own, so that a slow one holds up no other. A machine that does not answer is asked less and less often,
 * and one that sleeps is sent nothing. Without such a window nobody is asked.
 */
const PAUSE_MS = 30_000;
const LONGEST_PAUSE_MS = 5 * 60_000;
/** Only its own: what waits on the machines it is linked with, they say themselves. */
const LIST_PATH = '/api/needs-you?machines=none';
const EVENTS_THAT_CHANGE_IT = new Set(['machine.linked', 'machine.unlinked', 'machine.reachable', 'machine.state', 'machine.named']);

interface AskedMachine {
  pauseMs: number;
  askedAt: number;
  timer?: ReturnType<typeof setTimeout>;
  asking?: Promise<void>;
  /** An answer went there: a list that was asked for before that is too old. */
  isOutdated?: boolean;
  /** A machine that cannot tell is asked again when this is different: its version, or what this one may do there. */
  cannotTell?: string;
}

interface Asking {
  windows: number;
  machines: Map<string, AskedMachine>;
  stopListening?: () => void;
}

const asking = (): Asking => installState<Asking>('askForMatters', () => ({ windows: 0, machines: new Map() }));

function askedMachine(machineId: string): AskedMachine {
  const { machines } = asking();
  const known = machines.get(machineId) ?? { pauseMs: PAUSE_MS, askedAt: 0 };
  machines.set(machineId, known);
  return known;
}

const abilityOf = ({ card, scopesHeld }: FleetLinkRecord) => JSON.stringify([card.flujoVersion, scopesHeld]);

const isMatter = (value: unknown): value is Matter => {
  const matter = value as Partial<Matter> | null;
  return [matter?.id, matter?.kind, matter?.chat, matter?.title, matter?.text].every((part) => typeof part === 'string')
    && typeof matter?.askedAt === 'number' && Array.isArray(matter.actions);
};

/** An older FLUJO knows no such list, and a link may not allow to read it. */
const saysItCannotTell = (error: unknown): boolean => error instanceof FleetError
  && (error.problem.code === 'SCOPE_DENIED' || (error.problem.code === 'PEER_REFUSED' && /^40[34]:/.test(error.problem.detail ?? '')));

/** Whether the machine answered. */
async function readMatters(link: FleetLinkRecord, asked: AskedMachine): Promise<boolean> {
  const { machineId } = link;
  asked.isOutdated = false;
  const { state } = await describeManaged(link);
  if (state && ASLEEP.has(state)) {
    await machineIsSilent(machineId);
    return false;
  }
  try {
    const { matters } = await fleetJson<MattersAnswer>(machineId, LIST_PATH, { background: true });
    if (!asked.isOutdated) await machineSaid(machineId, Array.isArray(matters) ? matters.filter(isMatter) : []);
    return true;
  } catch (error) {
    if (saysItCannotTell(error)) {
      asked.cannotTell = abilityOf(link);
      await forgetMachine(machineId);
    } else {
      await machineIsSilent(machineId);
    }
    return false;
  }
}

function askLater(machineId: string, asked: AskedMachine, pauseMs: number): void {
  clearTimeout(asked.timer);
  if (asking().windows === 0) return;
  asked.timer = setTimeout(() => { void ask(machineId); }, pauseMs);
  asked.timer.unref?.();
}

async function askNow(machineId: string, asked: AskedMachine): Promise<void> {
  asked.askedAt = Date.now();
  const link = await readActiveLink(machineId);
  if (!link) {
    asking().machines.delete(machineId);
    return forgetMachine(machineId);
  }
  if (asked.cannotTell !== abilityOf(link)) {
    const hasAnswered = await readMatters(link, asked);
    asked.pauseMs = hasAnswered ? PAUSE_MS : Math.min(LONGEST_PAUSE_MS, asked.pauseMs * 2);
  }
  askLater(machineId, asked, asked.isOutdated ? 0 : asked.pauseMs);
}

function ask(machineId: string): Promise<void> {
  const asked = askedMachine(machineId);
  asked.asking ??= askNow(machineId, asked)
    .catch((error) => log.warn('Could not ask a linked machine what waits there', { machineId, error }))
    .finally(() => { asked.asking = undefined; });
  return asked.asking;
}

/** Asks every linked machine that was not asked a moment ago. Nobody waits for the answers: the list tells when it changed. */
export async function askForMatters(): Promise<void> {
  await forgetUnlinkedMachines();
  for (const { machineId } of await listLinks()) {
    const asked = askedMachine(machineId);
    const pauseMs = asked.askedAt + PAUSE_MS - Date.now();
    if (pauseMs <= 0) void ask(machineId);
    else askLater(machineId, asked, pauseMs);
  }
}

const askAll = () => {
  askForMatters().catch((error) => log.warn('Could not ask the linked machines what waits there', error));
};

/** Counts one window that shows the open matters; the returned function ends that. */
export function watchMachineMatters(): () => void {
  const state = asking();
  state.windows += 1;
  state.stopListening ??= subscribeFleetEvents(({ kind, machineId }) => {
    if (!EVENTS_THAT_CHANGE_IT.has(kind)) return;
    if (machineId) askedMachine(machineId).askedAt = 0;
    askAll();
  });
  askAll();
  let isWatched = true;
  return () => {
    if (!isWatched) return;
    isWatched = false;
    state.windows -= 1;
    if (state.windows > 0) return;
    for (const { timer } of state.machines.values()) clearTimeout(timer);
    state.stopListening?.();
    state.stopListening = undefined;
  };
}

/** Gives an answer to the machine that asked. It wakes up for it. The reply is that machine's own. */
export async function answerThere(machineId: string, matterId: string, answer: MatterAnswer): Promise<Response> {
  const reply = await fleetFetch(machineId, `/api/needs-you/${encodeURIComponent(matterId)}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(answer),
  });
  if (reply.ok || reply.status === 404) {
    askedMachine(machineId).isOutdated = true;
    await matterEnded(machineId, matterId);
    void ask(machineId);
  }
  return reply;
}
