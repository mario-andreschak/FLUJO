import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import type { FleetAddressKind, FleetLinkRecord, FleetProblem, FleetReachCardAnswer } from '@/shared/types/fleet';
import { createLogger } from '@/utils/logger';
import { fleetAddressKind, isEncryptedRoute } from './addressKinds';
import { checkChallengeAnswer } from './challenge';
import { fleetProblem } from './errors';
import { recordFleetEvent } from './events';
import { fleetAddress } from './identity';
import { linkAddresses } from './inbox';
import { getLink, updateLink } from './links';
import { readAllLinks } from './linkStore';
import { requiredScope } from './scopes';
import { installState } from './store';
import { CARD_PATH } from './wire';

const log = createLogger('backend/services/fleet/routes');

/**
 * Which address of a linked machine a signed call goes to (docs/features/fleet.md, "Routes between machines").
 * Every address is only a hint: before the first signed call on an address, and again whenever it failed or half an
 * hour passed, this machine asks `GET <address>/api/fleet/protocol/card?challenge=<nonce>&address=<address>` and
 * checks the answer is signed by the key it linked with. Checked addresses are kept with how fast they answered;
 * the fastest one is used first, then the next. An address where another machine answers is skipped
 * (ROUTE_MISMATCH). When every address fails, the machine's other links are asked where it is now.
 */

const CHECK_TIMEOUT_MS = 8_000;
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
  checkedAt: number;
  failures: number;
  problem?: FleetProblem;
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
/** When a signed call last went through on each address. */
const answered = (): Map<string, number> => installState<Map<string, number>>('route-answers', () => new Map());
const keyOf = (machineId: string, address: string) => `${machineId} ${address}`;
/** Set while this machine asks its other links where a machine went, so those calls never ask again in turn. */
const rereading = new AsyncLocalStorage<boolean>();

/** What a call is, as far as choosing its route goes. */
export interface RouteCall {
  method: string;
  path: string;
}

/**
 * Calls that can carry keys or logins (copies, logins, settings, the whole interface): they never use an address
 * that is not encrypted (plain http on the home network).
 */
export function carriesSecrets(call: RouteCall): boolean {
  const pathname = call.path.split('?')[0];
  if (pathname.startsWith('/api/fleet/receive') || pathname.startsWith('/api/fleet/logins/')) return true;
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

function nameOf(link: FleetLinkRecord): string {
  return link.localName || link.card.name || link.machineId;
}

function mismatchProblem(link: FleetLinkRecord, detail: string): FleetProblem {
  return fleetProblem('ROUTE_MISMATCH', `Another machine answers at one of ${nameOf(link)}'s addresses; FLUJO does not use it.`, {
    detail,
    action: 'Nothing to do if the machine is reachable another way. Otherwise check that FLUJO runs there and link it again.',
  });
}

async function learnNewerCard(link: FleetLinkRecord, card: FleetLinkRecord['card']): Promise<void> {
  if (Date.parse(card.issuedAt) <= Date.parse(link.card.issuedAt)) return;
  const same = card.addresses.length === link.card.addresses.length && card.addresses.every((address, index) => address === link.card.addresses[index]);
  if (same && card.name === link.card.name) return;
  await updateLink(link.machineId, current => (current.card.publicKey === card.publicKey && Date.parse(card.issuedAt) > Date.parse(current.card.issuedAt)
    ? { ...current, card }
    : current)).catch(error => log.warn(`Could not keep the newer card of ${link.machineId}`, error));
}

async function forgetLearned(link: FleetLinkRecord, address: string): Promise<void> {
  if (!link.learnedAddresses?.includes(address)) return;
  await updateLink(link.machineId, current => ({ ...current, learnedAddresses: (current.learnedAddresses ?? []).filter(entry => entry !== address) }))
    .catch(error => log.warn(`Could not forget the address ${address} of ${link.machineId}`, error));
}

async function runCheck(link: FleetLinkRecord, address: string, fetcher: typeof fetch): Promise<RouteCheck> {
  const state = shared();
  const key = keyOf(link.machineId, address);
  const previous = state.checks.get(key);
  const nonce = randomBytes(18).toString('base64url');
  const started = Date.now();
  let answer: unknown;
  let status = 0;
  try {
    const response = await fetcher(`${address}${CARD_PATH}?challenge=${nonce}&address=${encodeURIComponent(address)}`, {
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS), cache: 'no-store', headers: { accept: 'application/json' },
    });
    status = response.status;
    answer = await response.json().catch(() => null);
  } catch (error) {
    const cause = (error as { cause?: { message?: string } })?.cause?.message;
    const failed: RouteCheck = {
      state: 'failed', checkedAt: Date.now(), failures: (previous?.state === 'failed' ? previous.failures : 0) + 1,
      problem: fleetProblem('PEER_UNREACHABLE', `${nameOf(link)} does not answer at ${address}.`, { detail: cause ?? (error instanceof Error ? error.message : String(error)) }),
    };
    state.checks.set(key, failed);
    return failed;
  }
  const ms = Date.now() - started;
  const verdict = checkChallengeAnswer(answer, { machineId: link.machineId, publicKey: link.card.publicKey }, nonce, address);
  if (verdict.ok) {
    const verified: RouteCheck = { state: 'verified', ms, checkedAt: Date.now(), failures: 0 };
    state.checks.set(key, verified);
    await learnNewerCard(link, verdict.card);
    return verified;
  }
  if (verdict.reason === 'not-a-card') {
    const failed: RouteCheck = {
      state: 'failed', checkedAt: Date.now(), failures: (previous?.state === 'failed' ? previous.failures : 0) + 1,
      problem: fleetProblem('PEER_UNREACHABLE', `${nameOf(link)} does not answer at ${address}.`, { detail: `${verdict.detail} (${status})` }),
    };
    state.checks.set(key, failed);
    return failed;
  }
  const mismatch: RouteCheck = { state: 'mismatch', ms, checkedAt: Date.now(), failures: 0, problem: mismatchProblem(link, verdict.detail) };
  state.checks.set(key, mismatch);
  const lastEvent = state.mismatchEventAt.get(key) ?? 0;
  if (Date.now() - lastEvent > MISMATCH_EVENT_MS) {
    state.mismatchEventAt.set(key, Date.now());
    recordFleetEvent({ kind: 'problem', machineId: link.machineId, text: `${nameOf(link)}: ${mismatch.problem!.message}`, problem: mismatch.problem });
  }
  await forgetLearned(link, address);
  return mismatch;
}

/** Checks that `address` answers as `link`'s machine (one check per address at a time). */
export function checkAddress(link: FleetLinkRecord, address: string, fetcher: typeof fetch): Promise<RouteCheck> {
  const state = shared();
  const key = keyOf(link.machineId, address);
  const running = state.running.get(key);
  if (running) return running;
  const check = runCheck(link, address, fetcher).finally(() => state.running.delete(key));
  state.running.set(key, check);
  return check;
}

/** A signed call to `address` did not arrive: it is checked again before the next one goes there. */
export function noteAddressFailed(machineId: string, address: string, why: string): void {
  const state = shared();
  const key = keyOf(machineId, address);
  const previous = state.checks.get(key);
  state.checks.set(key, {
    state: 'failed', checkedAt: Date.now(), failures: (previous?.state === 'failed' ? previous.failures : 0) + 1,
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

export interface RouteView {
  address: string;
  kind: FleetAddressKind;
  state: RouteCheck['state'] | 'unchecked';
  ms?: number;
  checkedAt?: number;
  answeredAt?: number;
  problem?: FleetProblem;
}

/** What is known about each address of `link`, fastest first. */
export function routeViews(link: FleetLinkRecord): RouteView[] {
  const state = shared();
  return linkAddresses(link).map((address): RouteView => {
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
 * The addresses to try for `call`, best first: checked ones by speed, then the ones checked now (in the order they
 * answer), then the ones that failed a moment ago. Addresses where another machine answers are skipped and named
 * in `failures`.
 */
async function* candidates(link: FleetLinkRecord, call: RouteCall, fetcher: typeof fetch, failures: string[], tried: Set<string>): AsyncGenerator<string> {
  const state = shared();
  const now = Date.now();
  const secret = carriesSecrets(call);
  const ready: Array<{ address: string; ms: number }> = [];
  const unchecked: string[] = [];
  const later: string[] = [];
  for (const address of linkAddresses(link)) {
    if (tried.has(address)) continue;
    if (secret && !isEncryptedRoute(address)) {
      tried.add(address);
      failures.push(`${address}: keys and logins never travel over the home network without encryption`);
      continue;
    }
    const check = state.checks.get(keyOf(link.machineId, address));
    if (check?.state === 'verified' && now - check.checkedAt < VERIFIED_FOR_MS) ready.push({ address, ms: check.ms ?? Infinity });
    else if (check?.state === 'mismatch' && now - check.checkedAt < MISMATCH_SKIP_MS) {
      tried.add(address);
      failures.push(`${address}: ${check.problem?.detail ?? 'another machine answers there'}`);
    } else if (check?.state === 'failed' && now - check.checkedAt < skipFor(check.failures)) later.push(address);
    else unchecked.push(address);
  }
  for (const { address } of ready.sort((a, b) => a.ms - b.ms)) {
    tried.add(address);
    yield address;
  }
  for (const group of [unchecked, later]) {
    const pending = new Map(group.map(address => [address, checkAddress(link, address, fetcher).then(check => ({ address, check }))]));
    while (pending.size > 0) {
      const { address, check } = await Promise.race(pending.values());
      pending.delete(address);
      tried.add(address);
      if (check.state === 'verified') yield address;
      else failures.push(`${address}: ${check.problem?.detail ?? check.problem?.message ?? check.state}`);
    }
  }
}

/** Checked addresses of a relay, fastest first (the relay's own route; waits for the checks it needs). */
export async function usableAddresses(link: FleetLinkRecord, call: RouteCall, fetcher: typeof fetch): Promise<string[]> {
  const found: string[] = [];
  for await (const address of candidates(link, call, fetcher, [], new Set())) found.push(address);
  return found;
}

async function rereadAddresses(link: FleetLinkRecord, fetcher: typeof fetch): Promise<FleetLinkRecord | null> {
  const state = shared();
  const now = Date.now();
  if (now - (state.rereadAt.get(link.machineId) ?? 0) < REREAD_EVERY_MS) return null;
  state.rereadAt.set(link.machineId, now);
  const others = (await readAllLinks())
    .filter(other => !other.revokedAt && other.machineId !== link.machineId)
    .sort((a, b) => Date.parse(b.lastSeenAt ?? '0') - Date.parse(a.lastSeenAt ?? '0'))
    .slice(0, REREAD_SOURCES);
  if (others.length === 0) return null;
  const { fleetJson } = await import('./client');
  const answers = await Promise.allSettled(others.map(other => rereading.run(true, () => fleetJson<FleetReachCardAnswer>(
    other.machineId, `/api/fleet/reach/card?machineId=${encodeURIComponent(link.machineId)}`, { background: true, timeoutMs: REREAD_TIMEOUT_MS },
  ))));
  const known = new Set(linkAddresses(link));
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
  log.info(`Found ${nameOf(link)} again at ${verified.join(', ')} through its other links`);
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
 * Sends a signed call straight to one of `link`'s addresses: the fastest checked one first, then the next. When
 * none works, asks the machine's other links where it is now and tries what they know. Null when no address took
 * the call; each failure is added to `failures`.
 */
export async function sendDirect(link: FleetLinkRecord, call: RouteCall, options: {
  post: (address: string) => Promise<Response>;
  notDelivered: (error: unknown) => error is Error;
  fetcher: typeof fetch;
  failures: string[];
}): Promise<DirectDelivery | null> {
  const tried = new Set<string>();
  const attempt = async (target: FleetLinkRecord): Promise<DirectDelivery | null> => {
    for await (const address of candidates(target, call, options.fetcher, options.failures, tried)) {
      try {
        const response = await options.post(address);
        answered().set(keyOf(target.machineId, address), Date.now());
        return { response, address };
      } catch (error) {
        if (!options.notDelivered(error)) throw error;
        options.failures.push(error.message);
        noteAddressFailed(target.machineId, address, error.message);
      }
    }
    return null;
  };
  const delivered = await attempt(link);
  if (delivered || rereading.getStore()) return delivered;
  const fresh = await rereadAddresses(link, options.fetcher).catch(error => {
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
