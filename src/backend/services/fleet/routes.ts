import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import type { FleetLinkRecord, FleetProblem, FleetReachCardAnswer, FleetRouteView } from '@/shared/types/fleet';
import { createLogger } from '@/utils/logger';
import { encryptedHomeAddress, fleetAddressKind, isEncryptedRoute, isPlainHomeAddress } from './addressKinds';
import { checkChallengeAnswer } from './challenge';
import { fleetProblem } from './errors';
import { recordFleetEvent } from './events';
import { sameOffer } from './advertised';
import { fleetAddress } from './identity';
import { knownAddresses, linkAddresses, peerKeyAt } from './inbox';
import { getLink, linkName, updateLink } from './links';
import { readAllLinks } from './linkStore';
import { answeredWithOtherKey } from './machineCertificate';
import { patientFetch, type FleetFetch } from './patientFetch';
import { requiredScope } from './scopes';
import { installState } from './store';
import { urlOn } from './targetUrl';
import { CARD_PATH } from './wire';

const log = createLogger('backend/services/fleet/routes');

/**
 * Which address of a linked machine a signed call goes to (docs/features/fleet.md, "Routes between machines").
 * Every address is only a hint: before the first signed call on an address, and again whenever it failed or half an
 * hour passed, this machine asks `GET <address>/api/fleet/protocol/card?challenge=<nonce>&address=<address>` and
 * checks the answer is signed by the key it linked with. Checked addresses are kept with how fast they answered;
 * the fastest one is used first, then the next. An address where another machine answers is skipped
 * (ROUTE_MISMATCH). An address that failed is checked again in the background and used again once it answers;
 * a call waits for it in the last stage, once the open line did not take the call (client.ts decides whether the
 * relays go before it). Then the machine's other links are asked where it is now.
 */

export const CHECK_TIMEOUT_MS = 8_000;
const VERIFIED_FOR_MS = 30 * 60_000;
const MISMATCH_SKIP_MS = 10 * 60_000;
const FAILED_SKIP_MS = [15_000, 60_000, 5 * 60_000];
const REREAD_EVERY_MS = 60_000;
const REREAD_SOURCES = 3;
const REREAD_TIMEOUT_MS = 8_000;
const MAX_LEARNED = 8;
const MISMATCH_EVENT_MS = 10 * 60_000;

export interface RouteCheck {
  state: 'verified' | 'mismatch' | 'failed';
  /** How long the check took, in milliseconds. */
  ms?: number;
  /** For the person to see. What passed since then is measured with `at`. */
  checkedAt: string;
  /** The same moment in the time of `performance.now()`, which goes on when the computer's clock is set back. */
  at: number;
  failures: number;
  problem?: FleetProblem;
  /** When a check found nobody there, in the time of `performance.now()`. Missing when a signed call failed there since. */
  foundAwayAt?: number;
}

interface RouteState {
  checks: Map<string, RouteCheck>;
  running: Map<string, Promise<RouteCheck>>;
  rereadAt: Map<string, number>;
  mismatchEventAt: Map<string, number>;
}

const shared = (): RouteState => installState<RouteState>('routes', () => ({
  checks: new Map(), running: new Map(), rereadAt: new Map(), mismatchEventAt: new Map(),
}));
const checkedNow = () => ({ checkedAt: new Date().toISOString(), at: performance.now() });
/** When a signed call last went through on each address. */
const answered = (): Map<string, string> => installState<Map<string, string>>('route-answers', () => new Map());
const keyOf = (machineId: string, address: string) => `${machineId} ${address}`;
/**
 * Set while this machine asks its other links where a machine went, so those calls never ask again in turn: when the
 * call began that asks, in the time of `performance.now()`.
 */
const rereading = new AsyncLocalStorage<number>();
export const lookBegan = () => rereading.getStore() ?? performance.now();

/** What a call is, as far as choosing its route goes. */
export interface RouteCall {
  method: string;
  path: string;
}

const RECEIVE_PATH = '/api/fleet/receive';
const IN_STEP_PATH = `${RECEIVE_PATH}/in-step`;
/** Deleting names an item and carries no key, so the home network may carry it. */
export const REMOVE_PATH = '/api/fleet/remove';
const WITHOUT_KEYS = 'keys=none';
/** A machine's name, which the FLUJO that may change it sets: a name is no secret, so the home network may carry it. */
const NAME_PATH = '/api/fleet/this';

/** Where a copy goes: a copy that carries no keys or logins says so, and may then use the home network. */
export function receivePath(carriesKeys: boolean, inStep = false): string {
  const path = inStep ? IN_STEP_PATH : RECEIVE_PATH;
  return carriesKeys ? path : `${path}?${WITHOUT_KEYS}`;
}

/**
 * Calls that can carry keys or logins (copies with keys, logins, settings, the whole interface): they never use an
 * address or an open line that is not encrypted (plain http on the home network). A copy marked `?keys=none` may,
 * and so may a new name for the machine.
 */
export function carriesSecrets(call: RouteCall): boolean {
  const [pathname, query = ''] = call.path.split('?');
  if (pathname === RECEIVE_PATH || pathname === IN_STEP_PATH) return new URLSearchParams(query).get('keys') !== 'none';
  if (pathname === REMOVE_PATH) return false;
  if (pathname === NAME_PATH && call.method.toUpperCase() === 'PATCH') return false;
  if (pathname.startsWith(RECEIVE_PATH) || pathname.startsWith('/api/fleet/logins/')) return true;
  try {
    const scope = requiredScope(call.method, call.path);
    return scope === null || scope === 'logins' || scope === 'manage';
  } catch {
    return true;
  }
}

function skipFor(failures: number): number {
  return FAILED_SKIP_MS[Math.min(FAILED_SKIP_MS.length - 1, Math.max(0, failures - 1))];
}

function mismatchProblem(link: FleetLinkRecord, detail: string): FleetProblem {
  return fleetProblem('ROUTE_MISMATCH', `Another machine answers at one of ${linkName(link)}'s addresses; FLUJO does not use it.`, {
    detail,
    action: 'Nothing to do if the machine is reachable another way. Otherwise check that FLUJO runs there and connect it again.',
  });
}

async function learnNewerCard(link: FleetLinkRecord, card: FleetLinkRecord['card']): Promise<void> {
  if (Date.parse(card.issuedAt) <= Date.parse(link.card.issuedAt)) return;
  if (sameOffer(card, link.card) && card.name === link.card.name) return;
  await updateLink(link.machineId, current => (current.card.publicKey === card.publicKey && Date.parse(card.issuedAt) > Date.parse(current.card.issuedAt)
    ? { ...current, card }
    : current)).catch(error => log.warn(`Could not keep the newer card of ${link.machineId}`, error));
}

async function forgetLearned(link: FleetLinkRecord, address: string): Promise<void> {
  const others = (learned: readonly string[] = []) => learned.filter(entry => entry !== address && encryptedHomeAddress(entry) !== address);
  if (others(link.learnedAddresses).length === (link.learnedAddresses?.length ?? 0)) return;
  await updateLink(link.machineId, current => ({ ...current, learnedAddresses: others(current.learnedAddresses) }))
    .catch(error => log.warn(`Could not forget the address ${address} of ${link.machineId}`, error));
}

/** Another machine answers at `address`: it is skipped for a while and named once on the activity list. */
async function noteMismatch(link: FleetLinkRecord, address: string, detail: string, ms: number): Promise<RouteCheck> {
  const state = shared();
  const key = keyOf(link.machineId, address);
  const mismatch: RouteCheck = { state: 'mismatch', ms, ...checkedNow(), failures: 0, problem: mismatchProblem(link, detail) };
  state.checks.set(key, mismatch);
  const lastEvent = state.mismatchEventAt.get(key) ?? -Infinity;
  if (mismatch.at - lastEvent > MISMATCH_EVENT_MS) {
    state.mismatchEventAt.set(key, mismatch.at);
    recordFleetEvent({ kind: 'problem', machineId: link.machineId, text: `${linkName(link)}: ${mismatch.problem!.message}`, problem: mismatch.problem });
  }
  await forgetLearned(link, address);
  return mismatch;
}

/**
 * Reads the machine's card at a home-network address without encryption, and keeps it when it is newer: the machine
 * may run an older FLUJO again, or offer encrypted addresses since its update. Only the card is asked for that way.
 */
async function readCardInPlain(link: FleetLinkRecord, address: string, fetcher: FleetFetch): Promise<void> {
  await checkAddress(link, address.replace(/^https:/i, 'http:'), fetcher)
    .catch(error => log.warn(`Could not read the card of ${link.machineId} at its home-network address`, error));
}

/** No computer took the connection, so asking there in another way would only take as long again. */
function isNobodyThere(error: unknown): boolean {
  if (error instanceof Error && error.name === 'TimeoutError') return true;
  const code = (error as { cause?: { code?: unknown } })?.cause?.code;
  return ['UND_ERR_CONNECT_TIMEOUT', 'ETIMEDOUT', 'EHOSTUNREACH', 'EHOSTDOWN', 'ENETUNREACH'].includes(String(code));
}

async function runCheck(link: FleetLinkRecord, address: string, fetcher: FleetFetch): Promise<RouteCheck> {
  const state = shared();
  const key = keyOf(link.machineId, address);
  const previous = state.checks.get(key);
  const nonce = randomBytes(18).toString('base64url');
  const started = performance.now();
  const took = () => Math.round(performance.now() - started);
  const peerKey = peerKeyAt(link, address);
  const nobodyThere = (detail: string): RouteCheck => {
    const failed: RouteCheck = {
      state: 'failed', ...checkedNow(), foundAwayAt: performance.now(), failures: (previous?.state === 'failed' ? previous.failures : 0) + 1,
      problem: fleetProblem('PEER_UNREACHABLE', `${linkName(link)} does not answer at ${address}.`, { detail }),
    };
    state.checks.set(key, failed);
    return failed;
  };
  let answer: unknown;
  let status = 0;
  try {
    const response = await fetcher(urlOn(address, `${CARD_PATH}?challenge=${nonce}&address=${encodeURIComponent(address)}`).href, {
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS), cache: 'no-store', headers: { accept: 'application/json' }, peerKey,
    });
    status = response.status;
    answer = await response.json().catch(() => null);
  } catch (error) {
    if (peerKey && answeredWithOtherKey(error)) {
      return noteMismatch(link, address, `${address} is answered by a machine that does not hold the key of ${link.machineId}.`, took());
    }
    if (peerKey && !isNobodyThere(error)) await readCardInPlain(link, address, fetcher);
    const cause = (error as { cause?: { message?: string } })?.cause?.message;
    return nobodyThere(cause ?? (error instanceof Error ? error.message : String(error)));
  }
  const ms = took();
  const verdict = checkChallengeAnswer(answer, { machineId: link.machineId, publicKey: link.card.publicKey }, nonce, address);
  if (verdict.ok) {
    const verified: RouteCheck = { state: 'verified', ms, ...checkedNow(), failures: 0 };
    state.checks.set(key, verified);
    await learnNewerCard(link, verdict.card);
    return verified;
  }
  if (verdict.reason === 'not-a-card') return nobodyThere(`${verdict.detail} (${status})`);
  return noteMismatch(link, address, verdict.detail, ms);
}

/** Checks that `address` answers as `link`'s machine (one check per address at a time). */
export function checkAddress(link: FleetLinkRecord, address: string, fetcher: FleetFetch): Promise<RouteCheck> {
  const state = shared();
  const key = keyOf(link.machineId, address);
  const running = state.running.get(key);
  if (running) return running;
  const check = runCheck(link, address, fetcher).finally(() => state.running.delete(key));
  state.running.set(key, check);
  return check;
}

/** Whether the machine itself answers right now at one of its addresses, however long its other answers take. */
export async function machineCardAnswers(link: FleetLinkRecord): Promise<boolean> {
  const checks = await Promise.all(linkAddresses(link).map(address => checkAddress(link, address, patientFetch)));
  return checks.some(check => check.state === 'verified');
}

/** A signed call to `address` did not arrive: it is checked again before the next one goes there. */
export function noteAddressFailed(machineId: string, address: string, why: string): void {
  const state = shared();
  const key = keyOf(machineId, address);
  const previous = state.checks.get(key);
  state.checks.set(key, {
    state: 'failed', ...checkedNow(), failures: (previous?.state === 'failed' ? previous.failures : 0) + 1,
    problem: fleetProblem('PEER_UNREACHABLE', 'The call did not arrive.', { detail: why }),
  });
}

/** Drops what is known about the addresses of `machineId` that are no longer offered. */
export function forgetRoutes(machineId: string, keep: readonly string[] = []): void {
  const state = shared();
  for (const key of [...state.checks.keys()]) {
    if (!key.startsWith(`${machineId} `)) continue;
    if (!keep.includes(key.slice(machineId.length + 1))) state.checks.delete(key);
  }
  for (const key of [...answered().keys()]) {
    if (key.startsWith(`${machineId} `) && !keep.includes(key.slice(machineId.length + 1))) answered().delete(key);
  }
}

/** What is known about each address of `link`, fastest first. */
export function routeViews(link: FleetLinkRecord): FleetRouteView[] {
  const state = shared();
  return linkAddresses(link).map((address): FleetRouteView => {
    const check = state.checks.get(keyOf(link.machineId, address));
    const answeredAt = answered().get(keyOf(link.machineId, address));
    return {
      address, kind: fleetAddressKind(address), state: check?.state ?? 'unchecked',
      ...(check?.ms !== undefined ? { ms: check.ms } : {}), ...(check ? { checkedAt: check.checkedAt } : {}),
      ...(answeredAt !== undefined ? { answeredAt } : {}), ...(check?.problem ? { problem: check.problem } : {}),
    };
  }).sort((a, b) => Number(a.state !== 'verified') - Number(b.state !== 'verified') || (a.ms ?? Infinity) - (b.ms ?? Infinity));
}

/**
 * What the routes of one call left behind: why each did not take it, and whether a plain-http route was left out,
 * of the machine itself (its addresses, its open line) or of a relay. `targetOnPlainLine`: a relay holds an open line
 * of the machine that only runs over plain http, so the machine is there, only not for a call with keys.
 */
export interface RouteNotes {
  failures: string[];
  timedOut?: FleetProblem;
  plainLeftOut: boolean;
  relayPlainLeftOut: boolean;
  targetOnPlainLine: boolean;
}

export function newRouteNotes(): RouteNotes {
  return { failures: [], plainLeftOut: false, relayPlainLeftOut: false, targetOnPlainLine: false };
}

/**
 * `first`: checked addresses and new ones; an address that failed is left for a check in the background, so a call
 * never waits for it while another route may take it. `last`: everything not tried yet, failed addresses included,
 * when no other route took the call. `checked`: only addresses checked a moment ago, nothing is checked now (a relay
 * passing a call on, which must not hold its caller up).
 */
export type RouteStage = 'first' | 'last' | 'checked';

/**
 * The addresses to try for `call` in `stage`, best first: checked ones by speed, then the ones checked now (in the
 * order they answer). Addresses where another machine answers are skipped and named in `notes`. `since`: an address
 * where a check found nobody after that moment is not checked again.
 */
async function* candidates(link: FleetLinkRecord, call: RouteCall, fetcher: FleetFetch, notes: RouteNotes, tried: Set<string>, stage: RouteStage, since = Infinity): AsyncGenerator<string> {
  const state = shared();
  const now = performance.now();
  const secret = carriesSecrets(call);
  const ready: Array<{ address: string; ms: number }> = [];
  const checkNow: string[] = [];
  for (const address of linkAddresses(link)) {
    if (tried.has(address)) continue;
    if (secret && !isEncryptedRoute(address)) {
      tried.add(address);
      notes.plainLeftOut = true;
      notes.failures.push(`${address}: keys and logins never travel over the home network without encryption`);
      continue;
    }
    const check = state.checks.get(keyOf(link.machineId, address));
    if (check?.state === 'verified' && now - check.at < VERIFIED_FOR_MS) ready.push({ address, ms: check.ms ?? Infinity });
    else if (check?.state === 'mismatch' && now - check.at < MISMATCH_SKIP_MS) {
      tried.add(address);
      notes.failures.push(`${address}: ${check.problem?.detail ?? 'another machine answers there'}`);
    } else if (check?.state === 'failed' && (stage !== 'last' || (check.foundAwayAt ?? 0) > since)) {
      if (now - check.at >= skipFor(check.failures)) checkAddress(link, address, fetcher).catch(error => log.warn(`Could not check ${address} of ${link.machineId} again`, error));
    } else if (stage !== 'checked') checkNow.push(address);
  }
  for (const { address } of ready.sort((a, b) => a.ms - b.ms)) {
    tried.add(address);
    yield address;
  }
  const pending = new Map(checkNow.map(address => [address, checkAddress(link, address, fetcher).then(check => ({ address, check }))]));
  while (pending.size > 0) {
    const { address, check } = await Promise.race(pending.values());
    pending.delete(address);
    tried.add(address);
    if (check.state === 'verified') yield address;
    else notes.failures.push(`${address}: ${check.problem?.detail ?? check.problem?.message ?? check.state}`);
  }
}

/**
 * The addresses of relays for `stage`. All relays are checked side by side: the one that answers first comes first,
 * and of those that are known to answer the first in `relays`. Addresses in `tried` are left out. An address where
 * any call found nobody after `since` is not checked again, so the calls that go through the same relays at once
 * share their checks.
 */
export async function* usableAddresses(relays: readonly FleetLinkRecord[], call: RouteCall, fetcher: FleetFetch, notes: RouteNotes,
  options: { stage: RouteStage; tried: Map<string, Set<string>>; since: number }): AsyncGenerator<{ relay: FleetLinkRecord; address: string }> {
  const own = newRouteNotes();
  const pending = new Map(relays.map(relay => {
    const tried = options.tried.get(relay.machineId) ?? new Set<string>();
    options.tried.set(relay.machineId, tried);
    const addresses = candidates(relay, call, fetcher, own, tried, options.stage, options.since);
    const next = async () => ({ relay, next, found: await addresses.next() });
    return [relay, next()] as const;
  }));
  while (pending.size > 0) {
    const { relay, next, found } = await Promise.race(pending.values());
    if (own.plainLeftOut) notes.relayPlainLeftOut = true;
    if (found.done) {
      pending.delete(relay);
      continue;
    }
    yield { relay, address: found.value };
    pending.set(relay, next());
  }
}

async function rereadAddresses(link: FleetLinkRecord, fetcher: FleetFetch, began: number): Promise<FleetLinkRecord | null> {
  const state = shared();
  const now = performance.now();
  if (now - (state.rereadAt.get(link.machineId) ?? -Infinity) < REREAD_EVERY_MS) return null;
  state.rereadAt.set(link.machineId, now);
  const others = (await readAllLinks())
    .filter(other => !other.revokedAt && other.machineId !== link.machineId)
    .sort((a, b) => Date.parse(b.lastSeenAt ?? '0') - Date.parse(a.lastSeenAt ?? '0'))
    .slice(0, REREAD_SOURCES);
  if (others.length === 0) return null;
  const { fleetJson } = await import('./client');
  const answers = await Promise.allSettled(others.map(other => rereading.run(began, () => fleetJson<FleetReachCardAnswer>(
    other.machineId, `/api/fleet/reach/card?machineId=${encodeURIComponent(link.machineId)}`, { background: true, timeoutMs: REREAD_TIMEOUT_MS },
  ))));
  const known = new Set([...knownAddresses(link), ...linkAddresses(link)]);
  const hints = new Set<string>();
  for (const answer of answers) {
    if (answer.status !== 'fulfilled' || answer.value?.known?.machineId !== link.machineId) continue;
    for (const raw of answer.value.known.addresses ?? []) {
      const address = typeof raw === 'string' ? fleetAddress(raw) : null;
      if (address && !known.has(address)) hints.add(address);
    }
  }
  if (hints.size === 0) return null;
  const checked = await Promise.all([...hints].map(async address => ({ address, check: await checkAddress(link, address, fetcher) })));
  const verified = checked.filter(entry => entry.check.state === 'verified').map(entry => entry.address);
  if (verified.length === 0) return getLink(link.machineId);
  log.info(`Found ${linkName(link)} again at ${verified.join(', ')} through its other links`);
  return updateLink(link.machineId, current => ({
    ...current,
    learnedAddresses: [...new Set([...verified, ...(current.learnedAddresses ?? [])])].slice(0, MAX_LEARNED),
  })).catch(() => getLink(link.machineId));
}

export interface DirectDelivery {
  response: Response;
  address: string;
}

/**
 * Sends a signed call straight to one of `link`'s addresses: the fastest checked one first, then the next. In the
 * last stage, also the addresses that failed a moment ago, then the ones on a newer card found on the way, and when
 * none works it asks the machine's other links where it is now and tries what they know. Null when no address took
 * the call; each failure goes into `notes`.
 */
export async function sendDirect(link: FleetLinkRecord, call: RouteCall, options: {
  post: (address: string, target: FleetLinkRecord) => Promise<Response>;
  notDelivered: (error: unknown) => error is Error;
  fetcher: FleetFetch;
  notes: RouteNotes;
  tried: Set<string>;
  stage: RouteStage;
  /** When the call began. */
  began: number;
  /** An address where nobody was found after this moment is not checked again. */
  since?: number;
}): Promise<DirectDelivery | null> {
  const since = options.since ?? rereading.getStore() ?? Infinity;
  const attempt = async (target: FleetLinkRecord): Promise<DirectDelivery | null> => {
    for await (const address of candidates(target, call, options.fetcher, options.notes, options.tried, options.stage, since)) {
      try {
        const response = await options.post(address, target);
        answered().set(keyOf(target.machineId, address), new Date().toISOString());
        return { response, address };
      } catch (error) {
        if (!options.notDelivered(error)) throw error;
        options.notes.failures.push(error.message);
        noteAddressFailed(target.machineId, address, error.message);
      }
    }
    return null;
  };
  const plainOnes = options.stage === 'last' && carriesSecrets(call) ? linkAddresses(link).filter(isPlainHomeAddress) : [];
  const cardsRead = Promise.all(plainOnes.map(address => readCardInPlain(link, address, options.fetcher)));
  const delivered = await attempt(link);
  if (delivered || options.stage !== 'last') return delivered;
  await cardsRead;
  const current = await getLink(link.machineId) ?? link;
  const deliveredNow = current.card.issuedAt === link.card.issuedAt ? null : await attempt(current);
  if (deliveredNow || rereading.getStore() !== undefined) return deliveredNow;
  const fresh = await rereadAddresses(current, options.fetcher, options.began).catch(error => {
    log.warn(`Could not ask the other machines where ${link.machineId} is`, error);
    return null;
  });
  return fresh ? attempt(fresh) : null;
}

/** Forgets every check (tests). */
export function forgetRouteChecks(): void {
  const state = shared();
  state.checks.clear();
  answered().clear();
  state.running.clear();
  state.rereadAt.clear();
  state.mismatchEventAt.clear();
}
