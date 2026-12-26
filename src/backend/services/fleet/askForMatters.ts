import groupBy from 'lodash/groupBy';
import type { FleetLinkRecord } from '@/shared/types/fleet';
import { chatNameOf, machineInId, placeThere, type AnsweredMatter, type ChatMarks, type Matter, type MatterAnswer, type MattersAnswer } from '@/shared/types/chatPage';
import { createLogger } from '@/utils/logger';
import { isValidWorkspaceName } from '@/utils/workspace';
import { fleetFetch, fleetJson } from './client';
import { FleetError, isFleetError } from './errors';
import { recordFleetEvent, subscribeFleetEvents } from './events';
import { readActiveLink } from './linkStore';
import { listLinks } from './links';
import {
  answerRefused, ASK_EVERY_MS, forgetMachine, forgetUnlinkedMachines, isSilent, keepAnswer, keepSeen, keptAnswers, keptSeen, machineIsSilent, machineSaid, machinesThatAsk, matterEnded,
  seenIsKnownThere,
} from './machineMatters';
import { describeManaged } from './machines';
import { ASLEEP } from './overview';
import { installState } from './store';

const log = createLogger('backend/services/fleet/askForMatters');

/**
 * Asks the linked machines what waits for a person there, and gives them the answers from here. While a window shows
 * the open matters every machine is asked on its own, so that a slow one holds up no other. A machine that does not
 * answer is asked less and less often, and one that sleeps is sent nothing. Without such a window only a machine for
 * which an answer is kept is asked.
 */
const LONGEST_PAUSE_MS = 5 * 60_000;
/** Only its own: what waits on the machines it is linked with, they say themselves. */
const LIST_PATH = '/api/needs-you?machines=none&workspaces=all';
const EVENTS_THAT_CHANGE_IT = new Set(['machine.linked', 'machine.unlinked', 'machine.reachable', 'machine.state', 'machine.named']);
/** This machine may not answer there any more. */
const LINK_ENDS_IT = new Set(['SCOPE_DENIED', 'NOT_LINKED', 'LINK_REVOKED']);
/** The other FLUJO waits for its password, or is too busy. */
const NOT_NOW = new Set([408, 423, 425, 429]);

interface AskedMachine {
  pauseMs: number;
  askedAt: number;
  timer?: ReturnType<typeof setTimeout>;
  asking?: Promise<void>;
  /** An answer went there: a list that was asked for before that is too old. */
  isOutdated?: boolean;
  /** An answer is kept for it. */
  hasAnswers?: boolean;
  /** A machine that cannot tell is asked again when this is different: its version, or what this one may do there. */
  cannotTell?: string;
}

interface Asking {
  windows: number;
  machines: Map<string, AskedMachine>;
  isListening?: true;
}

const asking = (): Asking => installState<Asking>('askForMatters', () => ({ windows: 0, machines: new Map() }));

function askedMachine(machineId: string): AskedMachine {
  const { machines } = asking();
  const known = machines.get(machineId) ?? { pauseMs: ASK_EVERY_MS, askedAt: 0 };
  machines.set(machineId, known);
  return known;
}

const abilityOf = ({ card, scopesHeld }: FleetLinkRecord) => JSON.stringify([card.flujoVersion, scopesHeld]);

const isMatter = (value: unknown): value is Matter => {
  const matter = value as Partial<Matter> | null;
  return [matter?.id, matter?.kind, matter?.chat, matter?.title, matter?.text].every((part) => typeof part === 'string')
    && typeof matter?.askedAt === 'number' && Array.isArray(matter.actions)
    && (matter.workspace === undefined || isValidWorkspaceName(matter.workspace));
};

/** The same matter with ids that no other workspace of its machine has (`placeThere`). */
function inItsWorkspace({ workspace, ...matter }: Matter): Matter {
  if (!workspace) return matter;
  const there = (id: string) => `@${workspace}~${id}`;
  return { ...matter, id: there(matter.id), chat: there(matter.chat), ...(matter.helper ? { helper: there(matter.helper) } : {}) };
}

/** An older FLUJO knows no such list, and a link may not allow to read it. */
const saysItCannotTell = (error: unknown): boolean => error instanceof FleetError
  && (error.problem.code === 'SCOPE_DENIED' || (error.problem.code === 'PEER_REFUSED' && /^40[34]:/.test(error.problem.detail ?? '')));

/** Its marks are changed by the call a page there uses, so an older FLUJO knows it too. */
async function sendKeptSeen(machineId: string): Promise<void> {
  const seen = Object.entries(await keptSeen(machineId)).map(([chat, seenAt]) => ({ ...placeThere(`${machineId}~${chat}`), chat, seenAt }));
  for (const chats of Object.values(groupBy(seen, ({ workspace }) => workspace))) {
    const [{ workspace }] = chats;
    const reply = await fleetFetch(machineId, `/v1/chat/conversations/marks${workspace ? `?workspace=${workspace}` : ''}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, background: true,
      body: JSON.stringify({ updates: chats.map(({ id, seenAt }) => ({ id, marks: { seenAt } })), olderFailures: true }),
    });
    if (reply.status >= 500 || NOT_NOW.has(reply.status)) continue;
    await seenIsKnownThere(machineId, Object.fromEntries(chats.map(({ chat, seenAt }) => [chat, seenAt])));
  }
}

/** Whether the machine answered. */
async function readMatters(link: FleetLinkRecord, asked: AskedMachine, at: number): Promise<boolean> {
  const { machineId } = link;
  const { state } = await describeManaged(link);
  if (state && ASLEEP.has(state)) {
    await machineIsSilent(machineId, state === 'sleeping' || state === 'stopping');
    return false;
  }
  try {
    await sendKeptSeen(machineId);
    const { matters } = await fleetJson<MattersAnswer>(machineId, LIST_PATH, { background: true });
    if (!asked.isOutdated) await machineSaid(machineId, Array.isArray(matters) ? matters.filter(isMatter).map(inItsWorkspace) : [], at);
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

/** The reply of the machine that asked. It wakes up for an answer. Nothing when it cannot take one now: the answer stays kept. */
async function sendAnswer(machineId: string, matterId: string, answer: MatterAnswer): Promise<Response | undefined> {
  const { id, workspace } = placeThere(`${machineId}~${matterId}`);
  try {
    const reply = await fleetFetch(machineId, `/api/needs-you/${encodeURIComponent(id)}${workspace ? `?workspace=${workspace}` : ''}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(answer),
    });
    if (reply.ok || reply.status === 404) await matterEnded(machineId, matterId);
    else if (reply.status >= 500 || NOT_NOW.has(reply.status)) return undefined;
    else await answerRefused(machineId, matterId);
    return reply;
  } catch (error) {
    if (!isFleetError(error)) throw error;
    if (!LINK_ENDS_IT.has(error.problem.code)) return undefined;
    await answerRefused(machineId, matterId);
    throw error;
  }
}

/** Nobody waits for the reply to a kept answer, so what the person has to know of it stands with what happened. */
async function noteLateAnswer(machineId: string, chat: string, reply: Response): Promise<void> {
  const { by } = (reply.ok ? await reply.json() : {}) as Partial<AnsweredMatter>;
  if (reply.ok ? !by : reply.status !== 404) return;
  recordFleetEvent({
    kind: 'answer', machineId, answer: { chat, ...(by ? { by } : {}) },
    text: by ? `Your answer in "${chat}" came too late: it was already answered on ${by}` : `Your answer in "${chat}" came too late: nobody waits for it any more`,
  });
}

async function sendKeptAnswers(machineId: string): Promise<void> {
  await Promise.all((await keptAnswers(machineId)).map(async ({ matter, answer }) => {
    try {
      const reply = await sendAnswer(machineId, matter.id, answer);
      if (reply) await noteLateAnswer(machineId, chatNameOf(matter), reply);
    } catch (error) {
      log.warn('A linked machine did not take a kept answer', { machineId, error });
    }
  }));
}

function askLater(machineId: string, asked: AskedMachine, pauseMs: number): void {
  clearTimeout(asked.timer);
  if (asking().windows === 0 && !asked.hasAnswers) return;
  asked.timer = setTimeout(() => { void ask(machineId); }, pauseMs);
  asked.timer.unref?.();
}

async function askNow(machineId: string, asked: AskedMachine): Promise<void> {
  const at = Date.now();
  asked.askedAt = at;
  asked.isOutdated = false;
  const link = await readActiveLink(machineId);
  if (!link) {
    asked.hasAnswers = false;
    return forgetMachine(machineId);
  }
  await sendKeptAnswers(machineId);
  if (asked.cannotTell !== abilityOf(link)) {
    const hasAnswered = await readMatters(link, asked, at);
    asked.pauseMs = hasAnswered ? ASK_EVERY_MS : Math.min(LONGEST_PAUSE_MS, asked.pauseMs * 2);
  }
  asked.hasAnswers = (await keptAnswers(machineId)).length > 0;
}

function ask(machineId: string): Promise<void> {
  const asked = askedMachine(machineId);
  asked.asking ??= askNow(machineId, asked)
    .catch((error) => log.warn('Could not ask a linked machine what waits there', { machineId, error }))
    .finally(() => {
      asked.asking = undefined;
      askLater(machineId, asked, asked.isOutdated ? 0 : asked.pauseMs);
    });
  return asked.asking;
}

/** Asks every linked machine whose pause is over. Nobody waits for the answers: the list tells when it changed. */
export async function askForMatters(): Promise<void> {
  await forgetUnlinkedMachines();
  for (const { machineId } of await listLinks()) {
    const asked = askedMachine(machineId);
    const pauseMs = asked.askedAt + asked.pauseMs - Date.now();
    if (pauseMs <= 0) void ask(machineId);
    else askLater(machineId, asked, pauseMs);
  }
}

const askAll = () => {
  askForMatters().catch((error) => log.warn('Could not ask the linked machines what waits there', error));
};

/** What happens in Fleet may be the moment a machine is back. */
function listen(): void {
  const state = asking();
  if (state.isListening) return;
  state.isListening = true;
  subscribeFleetEvents(({ kind, machineId }) => {
    if (!EVENTS_THAT_CHANGE_IT.has(kind)) return;
    if (machineId) askedMachine(machineId).askedAt = 0;
    if (state.windows > 0) askAll();
    else if (machineId && askedMachine(machineId).hasAnswers) void ask(machineId);
  });
}

/** Counts one window that shows the open matters; the returned function ends that. */
export function watchMachineMatters(): () => void {
  const state = asking();
  state.windows += 1;
  listen();
  askAll();
  let isWatched = true;
  return () => {
    if (!isWatched) return;
    isWatched = false;
    state.windows -= 1;
    if (state.windows > 0) return;
    for (const { timer, hasAnswers } of state.machines.values()) if (!hasAnswers) clearTimeout(timer);
  };
}

/** What a person has seen here of chats that could not finish on linked machines counts there too, as soon as the machine is asked. */
export async function countSeenThere(updates: ReadonlyArray<{ id: string; marks: ChatMarks }>): Promise<void> {
  const seen = updates.flatMap(({ id, marks: { seenAt } }) => seenAt === undefined ? [] : [{ machineId: machineInId(id)!, chat: id.slice(id.indexOf('~') + 1), seenAt }]);
  await Promise.all(Object.entries(groupBy(seen, 'machineId')).map(async ([machineId, chats]) => {
    await keepSeen(machineId, Object.fromEntries(chats.map(({ chat, seenAt }) => [chat, seenAt])));
    if (await isSilent(machineId)) return;
    askedMachine(machineId).isOutdated = true;
    void ask(machineId);
  }));
}

/** Goes on with the answers that were kept when FLUJO ended. */
export async function sendAnswersLeft(): Promise<void> {
  for (const machineId of await machinesThatAsk()) {
    if (!(await keptAnswers(machineId)).length) continue;
    listen();
    askedMachine(machineId).hasAnswers = true;
    void ask(machineId);
  }
}

/**
 * Gives an answer to the machine that asked and returns that machine's reply. When it cannot take the answer now, the
 * answer is kept here, goes there as soon as the machine is back, and is returned.
 */
export async function answerThere(machineId: string, matterId: string, answer: MatterAnswer): Promise<Response | MatterAnswer> {
  const asked = askedMachine(machineId);
  const kept = await keepAnswer(machineId, matterId, answer);
  if (kept) {
    listen();
    asked.hasAnswers = true;
  }
  const wasSilent = kept !== undefined && await isSilent(machineId);
  const reply = wasSilent ? undefined : await sendAnswer(machineId, matterId, kept ?? answer);
  if (reply || wasSilent) {
    asked.isOutdated = true;
    void ask(machineId);
  } else {
    await machineIsSilent(machineId);
    askLater(machineId, asked, asked.pauseMs);
  }
  if (reply || kept) return reply ?? kept!;
  throw FleetError.of('PEER_UNREACHABLE', 'The machine cannot take the answer right now.');
}
