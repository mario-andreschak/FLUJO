import {
  buildFleetInviteLink, FLEET_INTRODUCED_SCOPES, type FleetIntroducer, type FleetIntroductionAnswer, type FleetIntroductionForgetResult,
  type FleetIntroductionsView, type FleetLinkRecord, type FleetMachineState, type FleetProblem, type FleetScope, type FleetThisMachine,
} from '@/shared/types/fleet';
import { createLogger } from '@/utils/logger';
import { tellChangeEverywhere } from '@/utils/workspaceChanges';
import { fleetAddressKind, isEncryptedRoute } from './addressKinds';
import { sendAddressNotices } from './addressNotices';
import { noteDescriptionChanged } from './describeFreshness';
import { sha256Hex } from './encoding';
import { FleetError, fleetProblem, problemFrom } from './errors';
import { recordFleetEvent, subscribeFleetEvents } from './events';
import { fleetAddress, getThisMachine, isMachineId, isValidCard } from './identity';
import { hasOpenInbox, knownAddresses, linkAddresses } from './inbox';
import type { FleetPrincipal } from './internalAuth';
import {
  changeIntroductions, introductionsEnabled, markLinkRemoved, pairKey, pairOf, readIntroductions, type IntroductionsFile, type NameRecord,
  type PairRecord,
} from './introductionStore';
import { parseInviteLink } from './invites';
import { createInvite, getLink, linkName, linkWithInvite, listLinks, unlink, updateLink } from './links';
import { lookRegularly, type Found } from './regularLook';
import { installState } from './store';

const log = createLogger('backend/services/fleet/introductions');

/**
 * Introductions (docs/features/fleet.md, "Introductions", #1945): a FLUJO that may change settings ("manage") on two
 * linked machines links them with each other, so every machine shows the whole fleet. It asks one of them for a
 * one-time invite meant only for the other and has the other use it; the two then hold an ordinary direct, signed
 * link, with at most `FLEET_INTRODUCED_SCOPES` each way and never more than the introducing FLUJO may do there.
 * Nothing passes through the introducing FLUJO afterwards. When the person removes a machine here, the machines this
 * FLUJO may change are told to forget it; each drops it only when this FLUJO introduced it. The same sweep gives
 * machines the name the person gave them here (#1946).
 *
 * The sweep asks only machines this FLUJO heard from in the last minutes (while a Fleet page is open, every machine
 * is asked at least every 5 minutes), so it never wakes a sleeping machine or fills the activity list with failed calls;
 * a machine that is away is introduced, told or named once it is back.
 */

export const INTRODUCTION_INVITE_PATH = '/api/fleet/introductions/invite';
export const INTRODUCTION_ACCEPT_PATH = '/api/fleet/introductions/accept';
export const INTRODUCTION_FORGET_PATH = '/api/fleet/introductions/forget';
export const THIS_MACHINE_PATH = '/api/fleet/this';

const HEARD_WITHIN_MS = 10 * 60_000;
const RETRY_MS = [60_000, 5 * 60_000, 15 * 60_000, 30 * 60_000, 60 * 60_000];
/** A machine that cannot take it now (an older FLUJO, a narrower link, introductions off there) is asked again after this, or at once when it changes. */
const LATER_MS = 6 * 60 * 60_000;
const SWEEP_EVERY_MS = 2 * 60_000;
const SOON_MS = 2_000;
const INVITE_MINUTES = 3;
/** Open introduction invites one machine keeps at a time; they never count against the person's own invites. */
const OPEN_INVITES = 2;
const INVITE_TIMEOUT_MS = 30_000;
const ACCEPT_TIMEOUT_MS = 120_000;
const SHORT_CALL_MS = 20_000;
const MAX_ADDRESSES = 8;
const ASLEEP: ReadonlySet<FleetMachineState | undefined> = new Set(['sleeping', 'stopping', 'deleting', 'creating']);
/** Answers that asking again soon cannot change. */
const LATER_CODES = new Set(['SCOPE_DENIED', 'NOT_LINKED', 'LINK_REVOKED', 'INVALID_REQUEST', 'SIGNATURE_REJECTED']);
const DECLINED_LATER: ReadonlySet<FleetIntroductionAnswer['reason']> = new Set(['off', 'removed']);
/** Failures at one address of the inviting machine after which its next address may still work. */
const NEXT_ADDRESS_CODES = new Set(['PEER_UNREACHABLE', 'PEER_TIMEOUT', 'PEER_REFUSED', 'SIGNATURE_REJECTED', 'INVITE_INVALID']);

/** Usable addresses from a request body, at most `MAX_ADDRESSES`. */
function addressesIn(value: unknown): string[] {
  const given = Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
  return [...new Set(given.map(fleetAddress).filter((entry): entry is string => Boolean(entry)))].slice(0, MAX_ADDRESSES);
}

interface IntroductionState {
  started: boolean;
  running?: Promise<Found>;
  again: boolean;
  soon?: ReturnType<typeof setTimeout>;
  timer?: ReturnType<typeof setInterval>;
  unsubscribe?: () => void;
}

const shared = (): IntroductionState => installState<IntroductionState>('introductions', () => ({ started: false, again: false }));
const iso = (at: number) => new Date(at).toISOString();

// ---------- Asking linked machines ----------

const holdsManage = (link: FleetLinkRecord) => link.scopesHeld.includes('manage') || link.scopesHeld.includes('impersonate');

/** This FLUJO heard from the machine a moment ago, and it is not known to be asleep: asking it wakes nothing. */
async function awake(link: FleetLinkRecord, now: number): Promise<boolean> {
  const [{ fleetReachability }, { powerEntry }] = await Promise.all([import('./client'), import('./machines')]);
  if (link.managed && ASLEEP.has(powerEntry(link.machineId).state)) return false;
  if (hasOpenInbox(link.machineId)) return true;
  const seen = fleetReachability(link).lastSeenAt;
  return seen !== undefined && now - Date.parse(seen) < HEARD_WITHIN_MS;
}

/** Invites travel only where keys may: over https, this computer itself, or an open line kept over one of them. */
const encryptedRouteTo = (link: FleetLinkRecord) => linkAddresses(link).some(isEncryptedRoute) || hasOpenInbox(link.machineId, { encrypted: true });

async function ask<T>(machineId: string, path: string, body: unknown, timeoutMs: number, method = 'POST'): Promise<T> {
  const { fleetJson } = await import('./client');
  return fleetJson<T>(machineId, path, {
    method, body: JSON.stringify(body), headers: { 'content-type': 'application/json' }, background: true, timeoutMs,
  });
}

/** An older FLUJO without the route. */
const isTooOld = (problem: FleetProblem) => problem.code === 'PEER_REFUSED' && /^40[45]:/.test(problem.detail ?? '');

/** True when asking again soon cannot help: an older FLUJO, a narrower link, a refused request. */
const cannotNow = (problem: FleetProblem) => LATER_CODES.has(problem.code) || isTooOld(problem);

const retryAfter = (failures: number) => RETRY_MS[Math.min(RETRY_MS.length - 1, Math.max(0, failures - 1))];

// ---------- Introducing two machines ----------

/** What decides whether a failed introduction is worth trying again at once: versions, rights and addresses. */
function seenKey(first: FleetLinkRecord, second: FleetLinkRecord): string {
  return [first, second]
    .map(link => `${link.machineId}@${link.card.flujoVersion}:${[...link.scopesHeld].sort().join(',')}:${linkAddresses(link).join(',')}`)
    .sort().join(' ');
}

/** Which machine makes the invite: one with a public address first, since the other machine has to reach it. */
function directions(first: FleetLinkRecord, second: FleetLinkRecord): Array<[FleetLinkRecord, FleetLinkRecord]> {
  const reach = (link: FleetLinkRecord) => {
    const addresses = linkAddresses(link);
    return addresses.some(address => fleetAddressKind(address) === 'public') ? 2 : addresses.length > 0 ? 1 : 0;
  };
  return ([[first, second], [second, first]] as Array<[FleetLinkRecord, FleetLinkRecord]>)
    .filter(([inviter]) => reach(inviter) > 0)
    .sort((a, b) => reach(b[0]) - reach(a[0]));
}

function declined(link: FleetLinkRecord, reason: FleetIntroductionAnswer['reason']): FleetProblem {
  if (reason === 'off') {
    return fleetProblem('PEER_REFUSED', `${linkName(link)} takes no introductions: they are switched off there.`, { action: `On ${linkName(link)}, open Machines and switch on "Introduce my machines to each other".` });
  }
  if (reason === 'busy') return fleetProblem('MACHINE_BUSY', `${linkName(link)} still has open introduction invites; FLUJO tries again in a minute.`);
  return fleetProblem('PEER_REFUSED', 'These two machines were disconnected by hand, so they are not connected again.', { action: 'Connect them by hand if you want them connected.' });
}

async function settle(key: string, state: PairRecord['state'], now: number): Promise<void> {
  await changeIntroductions(file => { file.pairs[key] = { state, at: iso(now) }; });
}

/** The person removed one of the two here while they were being introduced: the other must forget it again. */
async function forgetIfRemovedMeanwhile(first: string, second: string, now: number): Promise<void> {
  for (const [removed, other] of [[first, second], [second, first]]) {
    if (await getLink(removed)) continue;
    await changeIntroductions(file => {
      delete file.pairs[pairKey(first, second)];
      const entry = file.forget[removed];
      file.forget[removed] = { gone: entry?.gone ?? false, tell: [...new Set([...(entry?.tell ?? []), other])], at: entry?.at ?? iso(now) };
    }, now);
  }
}

async function wait(key: string, seen: string, problem: FleetProblem | undefined, later: boolean, now: number, tooOld?: FleetLinkRecord): Promise<void> {
  await changeIntroductions(file => {
    const before = file.pairs[key];
    const failures = (before?.state === 'waiting' && before.seen === seen ? before.failures ?? 0 : 0) + 1;
    file.pairs[key] = {
      state: 'waiting', at: iso(now), failures, seen, nextAt: iso(now + (later ? LATER_MS : retryAfter(failures))), ...(problem ? { problem } : {}),
      ...(tooOld ? { tooOld: { machineId: tooOld.machineId, flujoVersion: tooOld.card.flujoVersion } } : {}),
    };
  });
  if (tooOld) tellChangeEverywhere('fleet');
  if (problem) log.info(`Fleet: introducing ${key.split('|').join(' and ')} waits: ${problem.message} ${problem.detail ?? ''}`.trim());
}

async function introducePair(key: string, first: FleetLinkRecord, second: FleetLinkRecord, seen: string, now: number): Promise<void> {
  const ways = directions(first, second);
  if (ways.length === 0) {
    await wait(key, seen, fleetProblem('PEER_UNREACHABLE', `Neither ${linkName(first)} nor ${linkName(second)} has an address the other could call.`, {
      action: 'On one of them, open Machines and turn on Tailscale or a Cloudflare tunnel.',
    }), true, now);
    return;
  }
  let problem: FleetProblem | undefined;
  let later = false;
  let tooOld: FleetLinkRecord | undefined;
  for (const [inviter, joiner] of ways) {
    let asked = inviter;
    try {
      const offer = await ask<FleetIntroductionAnswer>(
        inviter.machineId, INTRODUCTION_INVITE_PATH, { forMachineId: joiner.machineId, addresses: knownAddresses(joiner) }, INVITE_TIMEOUT_MS,
      );
      if (offer.outcome === 'already') return settle(key, 'already', now);
      if (offer.outcome === 'declined' || !offer.invite) {
        problem = declined(inviter, offer.reason);
        later = DECLINED_LATER.has(offer.reason);
        break;
      }
      asked = joiner;
      const answer = await ask<FleetIntroductionAnswer>(joiner.machineId, INTRODUCTION_ACCEPT_PATH, { invite: offer.invite, addresses: knownAddresses(inviter) }, ACCEPT_TIMEOUT_MS);
      if (answer.outcome === 'linked') {
        await settle(key, 'introduced', now);
        await forgetIfRemovedMeanwhile(inviter.machineId, joiner.machineId, now);
        recordFleetEvent({
          kind: 'machine.introduced', machineId: inviter.machineId, toMachineId: joiner.machineId,
          text: `Introduced ${linkName(inviter)} and ${linkName(joiner)} to each other: they are connected directly now`,
        });
        return;
      }
      if (answer.outcome === 'already') return settle(key, 'already', now);
      if (answer.outcome === 'declined') {
        problem = declined(joiner, answer.reason);
        later = DECLINED_LATER.has(answer.reason);
        break;
      }
      problem = answer.problem ?? fleetProblem('PEER_UNREACHABLE', `${linkName(joiner)} could not reach ${linkName(inviter)}.`);
    } catch (error) {
      problem = problemFrom(error);
      later = cannotNow(problem);
      if (isTooOld(problem)) tooOld = asked;
      break;
    }
  }
  await wait(key, seen, problem, later, now, tooOld);
}

async function introducePairs(file: IntroductionsFile, links: FleetLinkRecord[], now: number): Promise<void> {
  if (file.enabled === false) return;
  const able = links.filter(holdsManage).sort((a, b) => a.machineId.localeCompare(b.machineId));
  for (let i = 0; i < able.length; i += 1) {
    for (let j = i + 1; j < able.length; j += 1) {
      const [first, second] = [able[i], able[j]];
      const key = pairKey(first.machineId, second.machineId);
      const record = file.pairs[key];
      if (record?.state === 'introduced' || record?.state === 'already') continue;
      const seen = seenKey(first, second);
      if (record?.state === 'waiting' && record.seen === seen && Date.parse(record.nextAt ?? '') > now) continue;
      if (!encryptedRouteTo(first) || !encryptedRouteTo(second)) continue;
      if (!(await awake(first, now)) || !(await awake(second, now))) continue;
      await introducePair(key, first, second, seen, now);
    }
  }
}

// ---------- Telling introduced machines to forget a removed one ----------

/**
 * The person removed `machineId` here (unlinked or deleted it): every machine this FLUJO may change settings on, and
 * every one it ever tried to introduce it to, is told to forget it, now when it is awake, otherwise once it is back.
 * Each drops its link only when this FLUJO introduced it, so asking all of them also reaches a pair this FLUJO linked
 * without hearing back (an answer that came too late, a restart in between).
 */
export async function noteMachineRemoved(machineId: string, gone: boolean, now = Date.now()): Promise<void> {
  const able = (await listLinks()).filter(link => link.machineId !== machineId && holdsManage(link)).map(link => link.machineId);
  const tell = await changeIntroductions(file => {
    const others = new Set(able);
    for (const key of Object.keys(file.pairs)) {
      const [first, second] = pairOf(key);
      if (first !== machineId && second !== machineId) continue;
      others.add(first === machineId ? second : first);
      delete file.pairs[key];
    }
    delete file.names[machineId];
    if (others.size > 0) file.forget[machineId] = { gone, tell: [...new Set([...(file.forget[machineId]?.tell ?? []), ...others])], at: iso(now) };
    return [...others];
  }, now);
  if (tell.length > 0) introductionsSoon();
}

/** The person connected `machineId` again: nobody has to forget it any more, and it is introduced to the others again. */
export async function noteMachineBack(machineId: string): Promise<void> {
  await changeIntroductions(file => { delete file.forget[machineId]; });
  introductionsSoon();
}

async function tellForget(file: IntroductionsFile, links: FleetLinkRecord[], now: number): Promise<void> {
  const active = new Map(links.map(link => [link.machineId, link]));
  for (const [removed, record] of Object.entries(file.forget)) {
    if (record.nextAt && Date.parse(record.nextAt) > now) continue;
    const done: string[] = [];
    let problem: FleetProblem | undefined;
    for (const other of record.tell) {
      const link = active.get(other);
      if (!link) {
        done.push(other);
        continue;
      }
      if (!(await awake(link, now))) continue;
      try {
        await ask<FleetIntroductionForgetResult>(other, INTRODUCTION_FORGET_PATH, { machineId: removed, gone: record.gone }, SHORT_CALL_MS);
        done.push(other);
      } catch (error) {
        const failed = problemFrom(error);
        if (cannotNow(failed)) done.push(other);
        else problem = failed;
      }
    }
    await changeIntroductions(current => {
      const entry = current.forget[removed];
      if (!entry) return;
      const tell = entry.tell.filter(other => !done.includes(other));
      if (tell.length === 0) {
        delete current.forget[removed];
        return;
      }
      const failures = problem ? (entry.failures ?? 0) + 1 : entry.failures;
      current.forget[removed] = { ...entry, tell, ...(failures ? { failures } : {}), ...(problem ? { nextAt: iso(now + retryAfter(failures ?? 1)) } : {}) };
    }, now);
  }
}

// ---------- Names (#1946) ----------

/** The person renamed a linked machine here: it gets the name as its own too, when this FLUJO may change it. */
export async function noteRenamed(machineId: string, name: string | undefined): Promise<void> {
  await changeIntroductions(file => {
    if (name) file.names[machineId] = { name, asked: true };
    else delete file.names[machineId];
  });
  introductionsSoon();
}

/** Keeps the machine's newer signed card, as it answered a rename. */
async function keepCard(link: FleetLinkRecord, signed: FleetThisMachine): Promise<void> {
  const card = signed?.card;
  if (!isValidCard(card, signed?.signature) || card.machineId !== link.machineId || card.publicKey !== link.card.publicKey) return;
  if (Date.parse(card.issuedAt) <= Date.parse(link.card.issuedAt)) return;
  await updateLink(link.machineId, current => ({ ...current, card })).catch(error => log.warn(`Could not keep the new card of ${link.machineId}`, error));
}

async function noteName(machineId: string, change: (record: NameRecord | undefined) => NameRecord): Promise<void> {
  await changeIntroductions(file => { file.names[machineId] = change(file.names[machineId]); });
}

/** What decides whether a machine that could not take a name may take it now: its version and what this FLUJO may do there. */
const nameSeen = (link: FleetLinkRecord) => `${link.card.flujoVersion}:${[...link.scopesHeld].sort().join(',')}`;

/**
 * Gives each machine the name the person gave it here: machines this FLUJO made, and machines the person renamed here,
 * once per name, so a name the person later gives it on the machine itself stays. A machine that cannot take it (an
 * older FLUJO, a narrower link) is asked again once its version or this FLUJO's rights there change.
 */
async function giveNames(file: IntroductionsFile, links: FleetLinkRecord[], now: number): Promise<void> {
  for (const link of links) {
    const name = link.localName;
    if (!name || !holdsManage(link)) continue;
    const record = file.names[link.machineId]?.name === name ? file.names[link.machineId] : undefined;
    if (!record?.asked && !link.managed) continue;
    if (record?.told === name || (record?.refusedOn && record.refusedOn === nameSeen(link))) continue;
    if (link.card.name === name) {
      await noteName(link.machineId, () => ({ ...record, name, told: name }));
      continue;
    }
    if (record?.nextAt && Date.parse(record.nextAt) > now) continue;
    if (!(await awake(link, now))) continue;
    try {
      await keepCard(link, await ask<FleetThisMachine>(link.machineId, THIS_MACHINE_PATH, { name }, SHORT_CALL_MS, 'PATCH'));
      await noteName(link.machineId, () => ({ ...(record?.asked ? { asked: true } : {}), name, told: name }));
      recordFleetEvent({
        kind: 'machine.named', machineId: link.machineId, named: { name, of: 'machine' }, text: `${link.card.name} now calls itself "${name}", the name it has here`,
      });
    } catch (error) {
      const problem = problemFrom(error);
      if (cannotNow(problem)) {
        log.info(`Fleet: ${link.machineId} cannot take the name "${name}" now: ${problem.message}`);
        await noteName(link.machineId, () => ({ ...(record?.asked ? { asked: true } : {}), name, refusedOn: nameSeen(link) }));
      } else {
        const failures = (record?.failures ?? 0) + 1;
        await noteName(link.machineId, () => ({ ...record, name, failures, nextAt: iso(now + retryAfter(failures)) }));
      }
    }
  }
}

/**
 * This machine took a new name (`PATCH /api/fleet/this`, from its own page or from a FLUJO that may change it): its
 * Fleet page shows it at once, the activity says who named it, and every linked machine gets the new card.
 */
export async function announceOwnName(name: string, by: FleetPrincipal | null): Promise<void> {
  noteDescriptionChanged();
  tellChangeEverywhere('fleet');
  const link = by ? await getLink(by.peerId) : null;
  recordFleetEvent({
    kind: 'machine.named',
    ...(link ? { machineId: link.machineId } : {}),
    named: { name, of: 'this' },
    text: link ? `${linkName(link)} named this FLUJO "${name}"` : `This FLUJO is now called "${name}"`,
  });
  void sendAddressNotices();
}

// ---------- The sweep ----------

/** Drops what this FLUJO kept about machines that are no longer linked (removed by the other side, for one). */
async function forgetUnlinked(file: IntroductionsFile, links: FleetLinkRecord[]): Promise<void> {
  const active = new Set(links.map(link => link.machineId));
  const stalePairs = Object.keys(file.pairs).filter(key => pairOf(key).some(id => !active.has(id)));
  const staleNames = Object.keys(file.names).filter(id => !active.has(id));
  if (stalePairs.length === 0 && staleNames.length === 0) return;
  await changeIntroductions(current => {
    for (const key of stalePairs) delete current.pairs[key];
    for (const id of staleNames) delete current.names[id];
  });
}

async function sweep(now: number): Promise<Found> {
  const links = await listLinks();
  const file = await readIntroductions();
  await forgetUnlinked(file, links);
  await tellForget(file, links, now);
  await giveNames(file, links, now);
  await introducePairs(file, links, now);
  return links.length > 0 || Object.keys(file.forget).length > 0 ? 'something' : 'nothing';
}

/** One sweep at a time; a sweep asked for while one runs runs once more after it. */
export function sweepIntroductions(now?: number): Promise<Found> {
  const state = shared();
  if (state.running) {
    state.again = true;
    return state.running;
  }
  const run = (async () => {
    let found: Found;
    do {
      state.again = false;
      found = await sweep(now ?? Date.now()).catch((error): Found => {
        log.warn('Fleet: introducing and naming machines failed for now; the next sweep tries again', error);
        return 'something';
      });
    } while (state.again);
    return found;
  })().finally(() => { state.running = undefined; });
  state.running = run;
  return run;
}

/** A sweep in a moment (after a link, a rename, a removal, or a read of the Fleet page), once the runtime runs. */
export function introductionsSoon(): void {
  const state = shared();
  if (!state.started || state.soon) return;
  state.soon = setTimeout(() => {
    state.soon = undefined;
    void sweepIntroductions();
  }, SOON_MS);
  state.soon.unref?.();
}

/** Starts the sweep: after every new link, and every two minutes (once per process). */
export function startIntroductions(): void {
  const state = shared();
  if (state.started) return;
  state.started = true;
  state.unsubscribe = subscribeFleetEvents(event => {
    if (event.kind === 'machine.linked') introductionsSoon();
  });
  state.timer = lookRegularly(SWEEP_EVERY_MS, () => sweepIntroductions());
  introductionsSoon();
}

export function stopIntroductions(): void {
  const state = shared();
  state.unsubscribe?.();
  state.unsubscribe = undefined;
  clearInterval(state.timer);
  clearTimeout(state.soon);
  state.timer = undefined;
  state.soon = undefined;
  state.started = false;
}

// ---------- The setting ----------

/** The machines this FLUJO could not introduce to the others because theirs is too old. */
export async function leftOutOfIntroductions(links: readonly FleetLinkRecord[]): Promise<ReadonlySet<string>> {
  const { enabled, pairs } = await readIntroductions();
  if (enabled === false) return new Set();
  const versionOf = new Map(links.map(link => [link.machineId, link.card.flujoVersion]));
  return new Set(Object.values(pairs).flatMap(({ tooOld }) => (tooOld && versionOf.get(tooOld.machineId) === tooOld.flujoVersion ? [tooOld.machineId] : [])));
}

export async function introductionsView(): Promise<FleetIntroductionsView> {
  return { enabled: await introductionsEnabled() };
}

export async function changeIntroductionSettings(value: Record<string, unknown>): Promise<FleetIntroductionsView> {
  if (typeof value.enabled !== 'boolean') throw FleetError.of('INVALID_REQUEST', 'Send "enabled": true or false.');
  const enabled = value.enabled;
  await changeIntroductions(file => { file.enabled = enabled; });
  tellChangeEverywhere('fleet');
  if (enabled) introductionsSoon();
  return { enabled };
}

// ---------- The machine being introduced ----------

function needManage(principal: FleetPrincipal | null): FleetPrincipal {
  if (!principal) {
    throw FleetError.of('SCOPE_DENIED', 'Only a connected machine can introduce this one.', { action: 'Connect the machines on the page Machines first.' });
  }
  if (!principal.scopes.includes('manage') && !principal.scopes.includes('impersonate')) {
    throw FleetError.of('SCOPE_DENIED', 'That machine may not change settings here.', { action: 'Allow "Change settings" for that machine on the page Machines.' });
  }
  return principal;
}

/** What the new link allows the other machine here: the introduced rights, and never more than the introducing FLUJO may do. */
function grantFor(principal: FleetPrincipal): FleetScope[] {
  return FLEET_INTRODUCED_SCOPES.filter(scope => principal.scopes.includes(scope) || principal.scopes.includes('impersonate'));
}

async function introducerOf(principal: FleetPrincipal): Promise<FleetIntroducer> {
  const link = await getLink(principal.peerId);
  return { machineId: principal.peerId, name: link ? linkName(link) : principal.peerId, at: new Date().toISOString() };
}

/**
 * A link to `other` exists already, or one was removed by hand (made by hand, or introduced and then removed by the
 * person, which drops its mark), however long ago: then there is nothing to introduce. A removal from before this
 * list existed is still read from the removed link, kept 30 days, and noted for good here.
 */
async function standing(other: string): Promise<FleetIntroductionAnswer | null> {
  const link = await getLink(other, { includeRevoked: true });
  if (link && !link.revokedAt) return { outcome: 'already', machineId: other };
  if ((await readIntroductions()).removed[other]) return { outcome: 'declined', reason: 'removed' };
  if (link?.revokedAt && !link.introducedBy) {
    await markLinkRemoved(other, link.revokedAt);
    return { outcome: 'declined', reason: 'removed' };
  }
  return null;
}

async function checkOther(principal: FleetPrincipal, other: unknown): Promise<string> {
  if (!isMachineId(other)) throw FleetError.of('INVALID_REQUEST', 'Name the other machine by its id.');
  const me = (await getThisMachine()).card.machineId;
  if (other === me || other === principal.peerId) {
    throw FleetError.of('INVALID_REQUEST', 'A machine is introduced to another machine, not to itself or to the FLUJO that introduces it.');
  }
  return other;
}

/** `POST /api/fleet/introductions/invite {forMachineId}`: a one-time invite only `forMachineId` can use. */
export async function offerIntroductionInvite(principal: FleetPrincipal | null, body: Record<string, unknown>): Promise<FleetIntroductionAnswer> {
  const peer = needManage(principal);
  const other = await checkOther(peer, body.forMachineId);
  if (!(await introductionsEnabled())) return { outcome: 'declined', reason: 'off' };
  const known = await standing(other);
  if (known) return known;
  const open = Object.values((await readIntroductions()).invites).filter(invite => Date.parse(invite.expiresAt) > Date.now());
  if (open.length >= OPEN_INVITES) return { outcome: 'declined', reason: 'busy' };
  const [invite, introducedBy] = await Promise.all([
    createInvite({ scopes: grantFor(peer), ttlMinutes: INVITE_MINUTES, introduction: true }), introducerOf(peer),
  ]);
  const addresses = addressesIn(body.addresses);
  await changeIntroductions(file => {
    file.invites[sha256Hex(invite.code)] = { meantFor: other, introducedBy, expiresAt: invite.expiresAt, ...(addresses.length > 0 ? { addresses } : {}) };
  });
  return { outcome: 'invite', invite: invite.inviteLink };
}

/**
 * `POST /api/fleet/introductions/accept {invite, addresses?}`: links with the machine that made the invite, trying the
 * invite's address and then the others the introducing FLUJO knows for it.
 */
export async function acceptIntroduction(principal: FleetPrincipal | null, body: Record<string, unknown>): Promise<FleetIntroductionAnswer> {
  const peer = needManage(principal);
  if (typeof body.invite !== 'string') throw FleetError.of('INVALID_REQUEST', 'Send the invite as text.');
  const invite = parseInviteLink(body.invite);
  const other = await checkOther(peer, invite.machineId);
  if (!(await introductionsEnabled())) return { outcome: 'declined', reason: 'off' };
  const known = await standing(other);
  if (known) return known;
  const addresses = [...new Set([...(invite.address ? [invite.address] : []), ...addressesIn(body.addresses)])].slice(0, MAX_ADDRESSES);
  if (addresses.length === 0) {
    return { outcome: 'unreachable', problem: fleetProblem('PEER_UNREACHABLE', 'No address of the other machine is known here.') };
  }
  const introducedBy = await introducerOf(peer);
  let problem: FleetProblem | undefined;
  for (const address of addresses) {
    try {
      const link = await linkWithInvite({
        invite: buildFleetInviteLink({ address, machineId: other, code: invite.code }), scopes: grantFor(peer), introducedBy,
      });
      return { outcome: 'linked', machineId: link.machineId };
    } catch (error) {
      problem = problemFrom(error);
      if (!NEXT_ADDRESS_CODES.has(problem.code)) break;
    }
  }
  return { outcome: 'unreachable', ...(problem ? { problem } : {}) };
}

/** `POST /api/fleet/introductions/forget {machineId, gone?}`: drops the link to `machineId` the calling FLUJO introduced. */
export async function forgetIntroduced(principal: FleetPrincipal | null, body: Record<string, unknown>): Promise<FleetIntroductionForgetResult> {
  const peer = needManage(principal);
  if (!isMachineId(body.machineId)) throw FleetError.of('INVALID_REQUEST', 'Name the machine to forget by its id.');
  const link = await getLink(body.machineId);
  if (!link || link.introducedBy?.machineId !== peer.peerId) return { forgotten: false };
  await unlink(link.machineId, { gone: body.gone === true, forgottenForIntroducer: true });
  return { forgotten: true };
}
