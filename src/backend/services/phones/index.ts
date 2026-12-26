import { isDeepStrictEqual } from 'node:util';
import { watchEveryConversationIndex } from '@/backend/execution/flow/conversationIndex';
import { runWithoutAccountPrincipal } from '@/backend/services/accounts/context';
import { watchMachineMatters } from '@/backend/services/fleet/askForMatters';
import { followMachineMatters } from '@/backend/services/fleet/machineMatters';
import { installState } from '@/backend/services/fleet/store';
import { followMissing } from '@/backend/services/pendingInputs/matterNews';
import type { PhoneMessage, PhoneRegistration, PhonesView } from '@/shared/types/phones';
import { createLogger } from '@/utils/logger';
import { oneAfterTheOther } from '@/utils/oneAfterTheOther';
import { tellChangeEverywhere } from '@/utils/workspaceChanges';
import { handToMaker, mustAlwaysShow, type Handed } from './maker';
import { PersonNews, type NewsNow } from './personNews';
import { changePhone, changePhones, openAddress, readPhones, removePhones, sealAddress, senderKeys, viewOf, type Phone } from './phones';
import { digestOf } from './seal';
import { nextFor, type PhoneWords, type ToTell } from './whatToTell';
import { hearingOf, personOf, type Hearing, type PhoneOwner } from './whoHears';

/**
 * Tells the phones of the people what the chats have for them, also while no page is open. Without a phone it follows
 * nothing. After each change it compares what is true now with what each phone was told, so a message that could not be
 * sent is never kept: it is made anew, or not at all when it is no longer true.
 */

const log = createLogger('backend/services/phones');

/** Changes this close together become one message, and a chat somebody looks at is marked as seen meanwhile. */
const GATHER_MS = 1_500;
const FIRST_PAUSE_MS = 5_000;
const LONGEST_PAUSE_MS = 15 * 60_000;
const LONGEST_WISH_MS = 24 * 60 * 60_000;
/** The longest a window counts as used after its last word. */
const USE_LASTS_MS = 2 * 60_000;
type WordsFor = (language: string) => Promise<PhoneWords>;

interface Running {
  people: Map<string, PersonNews>;
  now: Map<string, NewsNow>;
  /** By person and window: until when somebody counts as using it. */
  uses: Map<string, Map<string, number>>;
  pauses: Map<string, { ms: number; until: number }>;
  turns: Map<string, Promise<unknown>>;
  /** When the next look is due, and its timer. */
  next?: { at: number; timer: ReturnType<typeof setTimeout> };
  stop?: () => void;
  stopMachines?: () => void;
  /** Given at the start of FLUJO, because the texts belong to the pages. */
  wordsFor?: WordsFor;
}

const running = (): Running => installState<Running>('phones', () => ({
  people: new Map(), now: new Map(), uses: new Map(), pauses: new Map(), turns: new Map(),
}));

function wordsOf({ choices }: Phone): Promise<PhoneWords> {
  const { wordsFor } = running();
  if (!wordsFor) throw new Error('FLUJO is still starting.');
  return wordsFor(choices.language);
}

function lookAt(at: number): void {
  const state = running();
  if (!state.stop || (state.next && state.next.at <= at)) return;
  clearTimeout(state.next?.timer);
  const timer = setTimeout(() => {
    state.next = undefined;
    void look();
  }, Math.max(0, at - Date.now()));
  timer.unref?.();
  state.next = { at, timer };
}

const lookSoon = (): void => lookAt(Date.now() + GATHER_MS);

const usedUntil = (person: string): number => Math.max(0, ...running().uses.get(person)?.values() ?? []);

function pauseAfter(phone: string, afterMs: number | undefined): number {
  const { pauses } = running();
  const ms = Math.min(LONGEST_PAUSE_MS, (pauses.get(phone)?.ms ?? FIRST_PAUSE_MS / 2) * 2);
  const until = Date.now() + Math.min(LONGEST_WISH_MS, Math.max(ms, afterMs ?? 0));
  pauses.set(phone, { ms, until });
  return until;
}

async function hand(phone: Phone, message: PhoneMessage, topic: string, isUrgent: boolean): Promise<Handed> {
  const { endpoint, keys } = await openAddress(phone);
  return handToMaker(endpoint, keys, await senderKeys(), {
    text: JSON.stringify(message), topic: digestOf(`${phone.id} ${topic}`).slice(0, 32), isUrgent,
  });
}

const tellPages = (): void => tellChangeEverywhere('phones');

/** Returns whether the phone may be told more. */
async function tell(phone: Phone, { message, topic, isUrgent, after }: ToTell): Promise<boolean> {
  const { pauses } = running();
  const handed = await hand(phone, message, topic, isUrgent);
  if (handed.state === 'gone') {
    await removePhones(({ id }) => id === phone.id);
    log.info('A phone does not want messages any more. It is taken off the list.');
    tellPages();
    return false;
  }
  if (handed.state === 'later') {
    lookAt(pauseAfter(phone.id, handed.afterMs));
    log.debug('A message to a phone has to wait', { why: handed.why });
    if (phone.isWaiting) return false;
    await changePhone(phone.id, (saved) => ({ ...saved, isWaiting: true }));
    tellPages();
    return false;
  }
  pauses.delete(phone.id);
  await changePhone(phone.id, ({ isWaiting: _over, ...saved }) => ({ ...saved, ...after }));
  if (phone.isWaiting) tellPages();
  return true;
}

/** Tells one phone everything it does not know yet. */
async function bringUpToDate(id: string): Promise<void> {
  const { now, pauses } = running();
  for (;;) {
    const phone = (await readPhones()).find((candidate) => candidate.id === id);
    const known = phone && now.get(newsKeyOf(phone.owner));
    if (!phone || !known) return;
    const pause = pauses.get(id);
    if (pause && pause.until > Date.now()) return lookAt(pause.until);
    const next = nextFor(phone, known, usedUntil(personOf(phone.owner)), await wordsOf(phone), Date.now());
    if (next.tell) {
      if (!await tell(phone, next.tell)) return;
    } else if (next.changes) await changePhone(id, (saved) => ({ ...saved, ...next.changes }));
    else if (next.again !== undefined) return lookAt(next.again);
    else return;
  }
}

/** Two phones of a person hear the same, unless one was set up where they may see more. */
const newsKeyOf = ({ account, sees }: PhoneOwner): string => JSON.stringify([account?.userId, sees.personas, sees.machines]);

async function takeInNews(key: string, hearing: Hearing): Promise<void> {
  const { people, now } = running();
  if (!people.has(key)) people.set(key, new PersonNews());
  const news = await people.get(key)!.look(hearing);
  const before = now.get(key);
  now.set(key, news);
  if (news.waiting !== before?.waiting) tellPages();
}

async function lookNow(): Promise<void> {
  const state = running();
  const phones = await readPhones();
  if (!phones.length) return stopFollowing();
  const heard = new Set<string>();
  const lost: string[] = [];
  for (const { id, owner } of phones) {
    const hearing = await hearingOf(owner);
    if (!hearing) {
      lost.push(id);
      continue;
    }
    const key = newsKeyOf(owner);
    if (heard.has(key)) continue;
    heard.add(key);
    await takeInNews(key, hearing);
  }
  for (const key of state.people.keys()) {
    if (heard.has(key)) continue;
    state.people.delete(key);
    state.now.delete(key);
  }
  followMachines(phones.some(({ id, owner }) => owner.sees.machines && !lost.includes(id)));
  if (lost.length) {
    await removePhones(({ id }) => lost.includes(id));
    tellPages();
  }
  for (const { id } of phones) {
    void oneAfterTheOther(state.turns, id, () => bringUpToDate(id)).catch((error) => tryAgain(id, error));
  }
}

function tryAgain(phone: string, error: unknown): void {
  log.warn('Could not tell a phone what is new. FLUJO tries again.', error);
  lookAt(pauseAfter(phone, undefined));
}

const inTurn = <T>(task: () => Promise<T>): Promise<T> => runWithoutAccountPrincipal(() => oneAfterTheOther(running().turns, 'look', task));

const look = (): Promise<void> => inTurn(lookNow).catch((error) => tryAgain('look', error));

function followMachines(isWanted: boolean): void {
  const state = running();
  if (isWanted === Boolean(state.stopMachines)) return;
  state.stopMachines?.();
  state.stopMachines = isWanted ? watchMachineMatters() : undefined;
}

function stopFollowing(): void {
  const state = running();
  followMachines(false);
  state.stop?.();
  state.stop = undefined;
  clearTimeout(state.next?.timer);
  state.next = undefined;
  state.people.clear();
  state.now.clear();
}

function follow(): void {
  const state = running();
  if (!state.stop) {
    const stops = [
      watchEveryConversationIndex((workspace, chat) => {
        for (const person of state.people.values()) person.noteChanged(workspace, chat);
        lookSoon();
      }),
      followMachineMatters(lookSoon),
      followMissing(lookSoon),
    ];
    state.stop = () => stops.forEach((stop) => stop());
  }
  lookSoon();
}

/** Goes on after a start of FLUJO. */
export async function startPhones(wordsFor: WordsFor): Promise<void> {
  running().wordsFor = wordsFor;
  if ((await readPhones()).length) follow();
}

const isOf = (person: string) => ({ owner }: Phone): boolean => personOf(owner) === person;

export const publicKey = async (): Promise<string> => (await senderKeys()).publicKey;

export async function phonesView(person: string): Promise<PhonesView> {
  const phones = (await readPhones()).filter(isOf(person));
  const waiting = phones.length ? running().now.get(newsKeyOf(phones[0].owner))?.waiting : undefined;
  return { phones: phones.map(viewOf), ...(waiting === undefined ? {} : { waiting }) };
}

/** The secure addresses at which the phones of this person open FLUJO already. */
export const secureOriginsOf = async (person: string): Promise<string[]> =>
  [...new Set((await readPhones()).filter(isOf(person)).map(({ origin }) => origin))].filter((origin) => origin.startsWith('https:'));

/** Whether a phone says again what is known of it already. */
const saysTheSame = (known: Phone, next: Omit<Phone, 'address'>): boolean =>
  (Object.keys(next) as (keyof typeof next)[]).every((name) => isDeepStrictEqual(known[name], next[name]));

/** Takes a phone in, or takes over what changed about it. Returns its id. */
export async function registerPhone({ address, name, choices, before }: PhoneRegistration, origin: string, owner: PhoneOwner): Promise<string> {
  const id = digestOf(address.endpoint);
  const sealed = await sealAddress(address);
  let isNew = false;
  await changePhones((phones) => {
    const mine = isOf(personOf(owner));
    const known = phones.find((phone) => phone.id === id && mine(phone)) ?? phones.find((phone) => phone.id === before && mine(phone));
    const { from, told = {}, shown = {}, since = Date.now() } = known ?? {};
    const phone: Omit<Phone, 'address'> = {
      id, origin, name, since, choices, owner, from, told, shown,
      ...(mustAlwaysShow(address.endpoint) ? { mustAlwaysShow: true } : {}),
      ...(known?.isWaiting ? { isWaiting: true } : {}),
    };
    if (known && saysTheSame(known, phone)) return phones;
    isNew = true;
    return [...phones.filter((other) => other.id !== id && other !== known), { ...phone, address: sealed }];
  });
  running().pauses.delete(id);
  if (isNew) tellPages();
  follow();
  return id;
}

export async function removePhone(id: string, person: string): Promise<void> {
  const mine = isOf(person);
  await removePhones((phone) => phone.id === id && mine(phone));
  tellPages();
}

/** Signing out in a browser ends the messages to it. A disk that takes nothing right now does not hold up the signing out. */
export async function forgetPhonesOf(isSignedOut: (owner: PhoneOwner) => boolean): Promise<void> {
  try {
    await removePhones(({ owner }) => isSignedOut(owner));
    tellPages();
  } catch (error) {
    log.warn('The phone of somebody who signed out is still on the list. FLUJO tries again.', error);
    setTimeout(() => void forgetPhonesOf(isSignedOut), FIRST_PAUSE_MS).unref?.();
  }
}

/** Shows on the phone how a message looks. Returns undefined when there is no such phone. */
export async function tryPhone(id: string, person: string): Promise<Handed | undefined> {
  const phone = (await readPhones()).find((candidate) => candidate.id === id && isOf(person)(candidate));
  if (!phone) return undefined;
  const { trial } = await wordsOf(phone);
  const waiting = running().now.get(newsKeyOf(phone.owner))?.waiting ?? 0;
  const handed = await hand(phone, {
    web_push: 8030, waiting,
    notification: {
      title: 'FLUJO', body: trial, tag: 'trial', silent: !phone.choices.sound, app_badge: String(waiting), navigate: `${phone.origin}/`,
    },
  }, 'trial', true);
  if (handed.state === 'gone') await removePhone(id, person);
  if (handed.state === 'taken') running().pauses.delete(id);
  lookSoon();
  return handed;
}

/** A window says that somebody used it `agoMs` ago, or that they left it. `cleared`: the phone it is on shows no messages any more. */
export function noteUse(person: string, window: string, { agoMs, left, cleared }: { agoMs: number; left: boolean; cleared?: string }): void {
  const { uses, turns } = running();
  const now = Date.now();
  const windows = uses.get(person) ?? new Map<string, number>();
  uses.set(person, windows);
  for (const [name, until] of windows) if (until < now) windows.delete(name);
  windows.set(window, left ? now : now - agoMs + USE_LASTS_MS);
  if (cleared) {
    const isIt = (phone: Phone) => phone.id === cleared && isOf(person)(phone) && Object.keys(phone.shown).length > 0;
    void oneAfterTheOther(turns, cleared, () => changePhones((phones) => phones.some(isIt)
      ? phones.map((phone) => isIt(phone) ? { ...phone, shown: {} } : phone) : phones))
      .catch((error) => log.debug('What a phone shows could not be noted; its old messages are taken back once more', error));
  }
  lookSoon();
}
