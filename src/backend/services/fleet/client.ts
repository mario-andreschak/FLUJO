import { randomUUID } from 'node:crypto';
import type { FleetLinkRecord, FleetProblem, FleetReachCardAnswer, FleetRoute, FleetRpcRequest } from '@/shared/types/fleet';
import { refusalOf } from '@/shared/refusal';
import { createLogger } from '@/utils/logger';
import { shortTurn } from '@/utils/shortTurn';
import { noteOutgoingCall } from './activity';
import { isEncryptedRoute } from './addressKinds';
import { advertisedPower } from './advertised';
import { AnswerLost, EARLY_HEADER, EarlyRefusal, openEarlyAnswer } from './earlyAnswer';
import { FleetError, fleetProblem, lockedThere, sentenceOf } from './errors';
import { recordFleetEvent } from './events';
import { isValidCard } from './identity';
import {
  hasOpenInbox, idleWindowMs, inboxLastHeardAt, inboxPeers, linkAddresses, neverDelivered, peerKeyAt, powerOf, sendThroughInbox, wasNeverDelivered,
} from './inbox';
import { linkName } from './links';
import { mutateLinks, readAllLinks } from './linkStore';
import { answeredWithOtherKey } from './machineCertificate';
import { ensureAwake, noteActivity } from './machines';
import { FIRST_SIGN_MS, LONGEST_CALL_MS, patientFetch, type FleetFetch, type FleetRequestInit } from './patientFetch';
import { pullingFetch } from './pull';
import { isAway, reportLinkProblem, reportLinkReached } from './reachReports';
import { forgetRelayPauses, pauseRelay, relayPaused, startRelayCall } from './relayPauses';
import {
  carriesSecrets, CHECK_TIMEOUT_MS, lookBegan, machineCardAnswers, newRouteNotes, noteAddressFailed, sendDirect, usableAddresses, type RouteCall, type RouteNotes, type RouteStage,
} from './routes';
import { normalizeFleetPath } from './scopes';
import { signFleetRequest } from './signing';
import { installState } from './store';
import { callerResponse, PROBLEM_MARK, problemInBody, REACH_CARD_PATH, RPC_MARK, RPC_PATH, UNDELIVERED_MARK, type FleetRpcEnvelope } from './wire';

const log = createLogger('backend/services/fleet/client');

/** Owner: #1883 (fleet core). */
export interface FleetFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  signal?: AbortSignal;
  /** Bounded wait for the first byte of the answer. */
  timeoutMs?: number;
  /**
   * A status read (the Fleet page polling a machine): never wakes a sleeping machine and does not count as use, so
   * it cannot keep a sleep-when-idle machine awake.
   */
  background?: boolean;
}

export const DEFAULT_FIRST_BYTE_MS = 60_000;
const GET_RETRY_DELAYS_MS = [300, 1000];
/** A machine that is there answers its check well within this time. */
const NEXT_LOOKED_FOR_AFTER_MS = 1000;
const PERSIST_SEEN_MS = 60_000;
const RPC_EVENT_MS = 2_000;
/** A relayed call from an older FLUJO, which does not say how long it waits, waits this long for its answer to start. */
const RELAY_FIRST_BYTE_MS = 5 * 60_000;

/**
 * No answer came from the other FLUJO, so another route may carry the call: a read always, a change only when it
 * surely was not sent (a change whose connection broke after sending becomes PEER_UNREACHABLE instead).
 * `relayRefused`: a relay answered that it cannot pass the call on, so its other addresses would not help either.
 */
class NotDelivered extends Error {
  constructor(message: string, readonly relayRefused = false, readonly problem?: FleetProblem) {
    super(message);
  }
}

interface Reach {
  route: FleetRoute;
  lastSeenAt?: number;
  address?: string;
  relayVia?: string;
  problem?: FleetProblem;
  persistedAt?: number;
  persistedRoute?: FleetRoute;
  persistedRelayVia?: string;
}

interface ClientState {
  reach: Map<string, Reach>;
  throttle: Map<string, number>;
  inFlight: Map<string, Set<AbortController>>;
}

interface TransportGlobals { fetcher?: FleetFetch }
const globals = globalThis as typeof globalThis & { __flujoFleetClient?: TransportGlobals };
const transport = (): FleetFetch => pullingFetch(globals.__flujoFleetClient?.fetcher ?? patientFetch);
const shared = (): ClientState => installState<ClientState>('client', () => ({ reach: new Map(), throttle: new Map(), inFlight: new Map() }));

export function endOutgoingForPeer(machineId: string): void {
  const active = shared().inFlight.get(machineId);
  if (!active) return;
  shared().inFlight.delete(machineId);
  for (const controller of [...active]) controller.abort();
}

function trackOutgoing(machineId: string): { controller: AbortController; release: () => void } {
  const controller = new AbortController();
  const map = shared().inFlight;
  let set = map.get(machineId);
  if (!set) {
    set = new Set();
    map.set(machineId, set);
  }
  set.add(controller);
  return {
    controller,
    release: () => {
      set.delete(controller);
      if (set.size === 0 && map.get(machineId) === set) map.delete(machineId);
    },
  };
}

function linkBoundResponse(response: Response, signal: AbortSignal, release: () => void, makeError: () => FleetError): Response {
  if (!response.body) {
    release();
    return response;
  }
  const reader = response.body.getReader();
  let ended = false;
  let onAbort = () => undefined;
  const finish = () => {
    if (ended) return;
    ended = true;
    signal.removeEventListener('abort', onAbort);
    release();
  };
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      onAbort = () => {
        finish();
        void reader.cancel().catch(() => undefined);
        try { controller.error(makeError()); } catch { /* reader already closed */ }
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    },
    async pull(controller) {
      try {
        const next = await reader.read();
        if (ended) return;
        if (next.done) {
          finish();
          controller.close();
        } else {
          controller.enqueue(next.value);
        }
      } catch (error) {
        if (ended) return;
        finish();
        throw error;
      }
    },
    cancel(reason) {
      finish();
      return reader.cancel(reason);
    },
  }, { highWaterMark: 2 });
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

/** Lets tests carry fleet calls without a network. */
export function setFleetTransportForTests(fetcher: typeof fetch | undefined): void {
  globals.__flujoFleetClient = { fetcher };
}

function throttled(key: string, everyMs: number, now = Date.now()): boolean {
  const last = shared().throttle.get(key) ?? 0;
  if (now - last < everyMs) return true;
  shared().throttle.set(key, now);
  return false;
}

function lastHeardFrom(link: FleetLinkRecord): number {
  return Math.max(shared().reach.get(link.machineId)?.lastSeenAt ?? 0, link.lastSeenAt ? Date.parse(link.lastSeenAt) : 0, inboxLastHeardAt(link.machineId) ?? 0);
}

/** How this FLUJO reached `machineId` last, when, and the last problem, for the Fleet page. */
export function fleetReachability(link: FleetLinkRecord): { route: FleetRoute; lastSeenAt?: string; problem?: FleetProblem } {
  const reach = shared().reach.get(link.machineId);
  const seen = lastHeardFrom(link);
  const route: FleetRoute = reach?.route
    ?? (linkAddresses(link).length > 0 ? 'direct' : hasOpenInbox(link.machineId) ? 'reverse' : link.lastRoute ?? 'none');
  return {
    route,
    ...(seen > 0 ? { lastSeenAt: new Date(seen).toISOString() } : {}),
    ...(reach?.problem ? { problem: reach.problem } : {}),
  };
}

/**
 * This machine just heard from `link` outside `fleetFetch` (an inbox opened here, or this machine's inbox there).
 * A machine that is reached directly stays so when it also opens an inbox here: calls to it still go directly.
 */
export function noteLinkSeen(link: FleetLinkRecord, route: FleetRoute): void {
  const known = shared().reach.get(link.machineId);
  const staysDirect = route === 'reverse' && known?.route === 'direct' && !known.problem;
  if (staysDirect) noteReached(link, 'direct', { address: known.address });
  else noteReached(link, route, {});
}

function noteReached(link: FleetLinkRecord, route: FleetRoute, details: { address?: string; relayVia?: string }, asked?: string): void {
  const reachMap = shared().reach;
  const now = Date.now();
  const previous = reachMap.get(link.machineId);
  const reach: Reach = { ...previous, route, lastSeenAt: now, address: details.address, relayVia: details.relayVia, problem: undefined };
  reachMap.set(link.machineId, reach);
  forgetRelayPauses(link.machineId);
  reportLinkReached(link, asked);
  const relayVia = route === 'relay' ? details.relayVia : undefined;
  if (previous?.persistedRoute === route && previous.persistedRelayVia === relayVia && now - (previous.persistedAt ?? 0) < PERSIST_SEEN_MS) return;
  reach.persistedAt = now;
  reach.persistedRoute = route;
  reach.persistedRelayVia = relayVia;
  void mutateLinks(links => ({
    links: links.map(entry => entry.machineId === link.machineId ? seenEntry(entry, now, route, relayVia) : entry),
    result: undefined,
  })).catch(error => log.warn(`Could not save when ${link.machineId} was last seen`, error));
}

function seenEntry(entry: FleetLinkRecord, now: number, route: FleetRoute, relayVia: string | undefined): FleetLinkRecord {
  const next: FleetLinkRecord = { ...entry, lastSeenAt: new Date(now).toISOString(), lastRoute: route };
  if (relayVia) next.lastRelayVia = relayVia;
  else delete next.lastRelayVia;
  return next;
}

/**
 * The relay that passed calls on to `link`'s machine last time, if the last route to it was a relay. After a restart
 * it comes from links.json, so that relay is still asked first and never paused for a refusal.
 */
function preferredRelay(link: FleetLinkRecord): string | undefined {
  const reach = shared().reach.get(link.machineId);
  if (reach?.relayVia) return reach.relayVia;
  if (reach?.lastSeenAt) return undefined;
  return link.lastRoute === 'relay' ? link.lastRelayVia : undefined;
}

/**
 * Remembers the last problem reaching `link` for the Fleet page and puts it on the activity list once (reachReports.ts).
 * `away`: no route reached the machine at all. `asked`: what it was asked, when that was a request.
 */
export function noteLinkProblem(link: FleetLinkRecord, problem: FleetProblem, away = false, asked?: string): void {
  const reachMap = shared().reach;
  const previous = reachMap.get(link.machineId);
  reachMap.set(link.machineId, { ...previous, route: previous?.route ?? 'none', problem });
  reportLinkProblem(link, problem, away, asked);
}

/**
 * Why a relay could not pass a call on: it has no link with the target (`not-linked`), the target's open line there
 * runs over plain http and the call carries keys (`plain-line`: the relay still works for other calls), or anything
 * else.
 */
type RelayRefusal = 'not-linked' | 'plain-line' | 'other';

function relayRefusalOf(problem: FleetProblem | undefined, target: string): RelayRefusal {
  if (problem?.notLinkedWith === target) return 'not-linked';
  if (problem?.needsEncryptedRoute) return 'plain-line';
  return 'other';
}

/**
 * A relay refused to pass a call on (relayPauses.ts). A plain-line refusal only says this call needs an encrypted
 * route, so the relay is not paused; the relay that passed calls on last time is paused only when it has no link
 * with the target at all.
 */
function noteRelayRefusal(attempt: Attempt, relay: FleetLinkRecord, refusal: RelayRefusal): void {
  if (refusal === 'plain-line') {
    attempt.notes.targetOnPlainLine = true;
    return;
  }
  if (refusal === 'not-linked') attempt.relays.notLinked.add(relay.machineId);
  else if (preferredRelay(attempt.link) === relay.machineId) return;
  pauseRelay(relay, attempt.link.machineId, refusal === 'not-linked');
}

/**
 * The relays a call may use, in order: the one that passed calls on last time first, paused ones last. A status read
 * leaves paused ones out, and every call leaves out a relay that said during the call that it has no link with the
 * target.
 */
function relayOrder(attempt: Attempt, relays: FleetLinkRecord[]): FleetLinkRecord[] {
  const target = attempt.link.machineId;
  const preferred = preferredRelay(attempt.link);
  const rank = (relay: FleetLinkRecord): number => {
    if (relay.machineId === preferred) return 0;
    return relayPaused(relay, target, attempt.relays.call) ? 2 : 1;
  };
  return relays
    .filter(relay => !attempt.relays.notLinked.has(relay.machineId) && !(attempt.relays.background && rank(relay) === 2))
    .sort((a, b) => rank(a) - rank(b));
}

async function activeLink(machineId: string): Promise<FleetLinkRecord> {
  const link = (await readAllLinks()).find(entry => entry.machineId === machineId);
  if (!link) {
    throw FleetError.of('NOT_LINKED', 'This machine is not connected.', { detail: machineId, action: 'Connect it on the page Machines first.' });
  }
  if (link.revokedAt) {
    throw FleetError.of('LINK_REVOKED', `${linkName(link)} was disconnected.`, { action: 'Connect the machine again on the page Machines.' });
  }
  return link;
}

const CONNECT_CODES = new Set([
  'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'EADDRNOTAVAIL', 'UND_ERR_CONNECT_TIMEOUT',
  'CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID', 'ERR_SSL_WRONG_VERSION_NUMBER',
]);

/** Answers that surely never reached a fleet route: there is none at that address, or it belongs to another host. */
const NOT_PASSED_ON = new Set([404, 421]);
/** Something between the two machines gave up waiting for the answer to start (RunPod's and Cloudflare's 524). */
const GAVE_UP_WAITING = new Set([504, 524]);

function causeOf(error: unknown): { code?: string; message: string } {
  const cause = (error as { cause?: { code?: string; message?: string } })?.cause;
  return { code: cause?.code ?? (error as { code?: string })?.code, message: cause?.message ?? (error instanceof Error ? error.message : String(error)) };
}

async function firstByte(url: string, init: FleetRequestInit, timeoutMs: number, outer?: AbortSignal): Promise<Response> {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), timeoutMs);
  timer.unref?.();
  const signal = outer ? AbortSignal.any([outer, timeout.signal]) : timeout.signal;
  try {
    return await transport()(url, { ...init, signal, cache: 'no-store' });
  } catch (error) {
    if (outer?.aborted) throw FleetError.of('PEER_TIMEOUT', 'The call was cancelled.');
    if (timeout.signal.aborted) {
      throw FleetError.of('PEER_TIMEOUT', 'The other machine did not answer in time.', { detail: `No answer from ${new URL(url).origin} within ${Math.round(timeoutMs / 1000)} seconds.` });
    }
    const { code, message } = causeOf(error);
    throw Object.assign(new NotDelivered(`${new URL(url).origin}: ${message}`), { connect: answeredWithOtherKey(error) || (code ? CONNECT_CODES.has(code) : false) });
  } finally {
    clearTimeout(timer);
  }
}

function brokenChange(detail: string, message = 'The connection to the other machine broke; the change was not sent again.'): FleetError {
  return FleetError.of('PEER_UNREACHABLE', message, {
    detail,
    action: 'Check on that machine whether the change happened before trying again.',
  });
}

/**
 * An answer without FLUJO's fleet mark: a proxy or gateway in front of the machine answered. It proves the call did
 * not arrive only when there is no fleet route at that address (404, 421) or it says so; otherwise a change may
 * have arrived and is never sent again.
 */
async function answerFromOutside(address: string, response: Response, idempotent: boolean): Promise<Error> {
  const text = (await response.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300);
  const older = response.status === 404 ? ' (an older FLUJO that cannot work with other machines answers like this)' : '';
  const what = `${address} answered ${response.status} without FLUJO's fleet route${older}: ${text}`;
  if (GAVE_UP_WAITING.has(response.status)) {
    const problem = fleetProblem('PEER_TIMEOUT', 'Something between the two machines stopped waiting before the answer started; the other machine may still be working on it.', {
      detail: what,
      action: idempotent ? 'Try again in a moment.' : 'Check on that machine whether the change happened before trying again.',
    });
    if (idempotent) return new NotDelivered(what, false, problem);
    return new FleetError(problem);
  }
  if (idempotent || NOT_PASSED_ON.has(response.status) || response.headers.get(UNDELIVERED_MARK)) return new NotDelivered(what);
  return brokenChange(what, 'Something between the two machines failed after the change was sent, so it was not sent again.');
}

/** The real answer inside an early answer (earlyAnswer.ts), waiting at most `waitMs` for it to start. */
async function openAnswer(address: string, response: Response, waitMs: number, signal: AbortSignal | undefined, idempotent: boolean): Promise<Response> {
  try {
    return await openEarlyAnswer(response, waitMs, signal);
  } catch (error) {
    if (error instanceof EarlyRefusal) {
      if (error.undelivered) throw new NotDelivered(error.message, true, error.problem);
      throw new FleetError(error.problem);
    }
    if (error instanceof AnswerLost) {
      if (idempotent) throw new NotDelivered(`${address}: ${error.message}`);
      throw brokenChange(`${address}: ${error.message}`);
    }
    throw error;
  }
}

/** POSTs a signed rpc to `address` of `at` and returns the other FLUJO's answer, or throws its fleet problem. */
async function postRpc(at: FleetLinkRecord, address: string, envelope: FleetRpcEnvelope, timeoutMs: number, signal: AbortSignal | undefined, idempotent: boolean): Promise<Response> {
  const started = Date.now();
  let response: Response;
  try {
    response = await firstByte(`${address}${RPC_PATH}`, {
      method: 'POST',
      headers: { ...envelope.headers, 'content-type': 'application/json', 'accept-encoding': 'identity', [EARLY_HEADER]: '1' },
      body: envelope.body,
      peerKey: peerKeyAt(at, address),
    }, Math.min(FIRST_SIGN_MS, timeoutMs), signal);
  } catch (error) {
    if (error instanceof NotDelivered && !idempotent && !(error as NotDelivered & { connect?: boolean }).connect) throw brokenChange(error.message);
    if (idempotent && error instanceof FleetError && error.problem.code === 'PEER_TIMEOUT' && !signal?.aborted) {
      throw new NotDelivered(error.problem.detail ?? error.problem.message, false, error.problem);
    }
    throw error;
  }
  if (response.headers.get(PROBLEM_MARK)) {
    const body = await response.json().catch(() => null);
    const problem = problemInBody(body) ?? fleetProblem('PEER_REFUSED', 'The other machine refused the call.', { detail: `${response.status}` });
    if (response.headers.get(UNDELIVERED_MARK)) throw new NotDelivered(problem.detail ? `${problem.message} ${problem.detail}` : problem.message, true, problem);
    throw new FleetError(problem);
  }
  if (!response.headers.get(RPC_MARK)) throw await answerFromOutside(address, response, idempotent);
  return openAnswer(address, response, Math.max(1000, timeoutMs - (Date.now() - started)), signal, idempotent);
}

async function signedFor(to: string, body: string): Promise<FleetRpcEnvelope> {
  return { headers: await signFleetRequest({ method: 'POST', path: RPC_PATH, to, body }), body };
}

/**
 * A relay that sleeps when idle and was not heard from within its idle time is left alone: it is most likely
 * asleep, and the call would only wake it.
 */
function mayBeAsleep(relay: FleetLinkRecord, now = Date.now()): boolean {
  const power = powerOf(relay);
  return power?.mode === 'sleep-when-idle' && now - lastHeardFrom(relay) >= idleWindowMs(power);
}

/**
 * Linked machines with an address that may pass a call on: the one that did last time first, sleeping ones never, and
 * paused ones last or, for a status read, not at all (relayOrder).
 */
async function relayCandidates(attempt: Attempt): Promise<FleetLinkRecord[]> {
  const target = attempt.link.machineId;
  const preferred = preferredRelay(attempt.link);
  const links = (await readAllLinks()).filter(link => !link.revokedAt && link.machineId !== target && linkAddresses(link).length > 0
    && (link.machineId === preferred || !mayBeAsleep(link)));
  return relayOrder(attempt, links);
}

interface Delivered {
  response: Response;
  route: FleetRoute;
  address?: string;
  relayVia?: string;
}

/** What every try of one call shares about relays. */
interface RelayCall {
  /** The call's number (`startRelayCall`): pauses set after it started do not count for it. */
  call: number;
  /** A status read: paused relays are left out. */
  background: boolean;
  /** Relays that said during this call that they have no link with the target. */
  notLinked: Set<string>;
  /** When the call began, in the time of `performance.now()`. */
  began: number;
  /** The call was sent before and did not arrive. */
  isAgain: boolean;
}

const newRelayCall = (background: boolean): RelayCall => ({ call: startRelayCall(), background, notLinked: new Set(), began: lookBegan(), isAgain: false });

interface Attempt {
  link: FleetLinkRecord;
  rpc: FleetRpcRequest;
  call: RouteCall;
  timeoutMs: number;
  signal?: AbortSignal;
  idempotent: boolean;
  notes: RouteNotes;
  relays: RelayCall;
}

/**
 * A call down an open line a machine keeps here: `peerId`'s own, or another machine's that passes it on. A change
 * goes on to another route only when the line proves it never took the call. Calls that can carry keys or logins
 * only go down a line kept over an encrypted route.
 */
async function downOpenLine(attempt: Attempt, peerId: string, body: string, what: string): Promise<Response | FleetProblem> {
  const envelope = await signedFor(attempt.link.machineId, body);
  try {
    return await sendThroughInbox(peerId, envelope, { timeoutMs: attempt.timeoutMs, signal: attempt.signal, need: { encrypted: carriesSecrets(attempt.call) } });
  } catch (error) {
    if (!(error instanceof FleetError) || error.problem.code !== 'PEER_UNREACHABLE') throw error;
    if (!attempt.idempotent && !wasNeverDelivered(error)) throw brokenChange(error.problem.message);
    attempt.notes.failures.push(`${what}: ${error.problem.message}`);
    return error.problem;
  }
}

/** The open line `link`'s machine keeps here. */
async function throughOpenLine(attempt: Attempt, body: string): Promise<Response | null> {
  const { link, notes } = attempt;
  if (!hasOpenInbox(link.machineId)) return null;
  if (carriesSecrets(attempt.call) && !hasOpenInbox(link.machineId, { encrypted: true })) {
    notes.plainLeftOut = true;
    notes.failures.push('open line: it runs over plain http on the home network, so keys and logins are not sent down it');
    return null;
  }
  const answer = await downOpenLine(attempt, link.machineId, body, 'open line');
  return answer instanceof Response ? answer : null;
}

/** Where the relays stand during one try of a call: which addresses of each were tried, and which said no. */
interface RelayState {
  tried: Map<string, Set<string>>;
  refused: Set<string>;
}

/** The clock of this relay differs from the one here. The machine behind it may say the same of its own. */
const isClockOf = (relay: FleetLinkRecord, error: unknown): error is FleetError =>
  error instanceof FleetError && error.problem.code === 'CLOCK_SKEW' && error.problem.saidBy === relay.machineId;

/**
 * Other linked machines that keep an open line here and pass the call on to the target (down the target's line
 * there, or to an address of it they checked): they are awake and need no address check. The one that passed the
 * call on last time goes first; paused ones go last or, for a status read, are left out (relayOrder).
 */
async function throughLineRelays(attempt: Attempt, relayed: string, state: RelayState): Promise<Delivered | null> {
  const secret = carriesSecrets(attempt.call);
  const target = attempt.link.machineId;
  const holding = new Set(inboxPeers());
  const links = (await readAllLinks()).filter(link => !link.revokedAt && link.machineId !== target && holding.has(link.machineId)
    && hasOpenInbox(link.machineId, { encrypted: secret }));
  for (const relay of relayOrder(attempt, links)) {
    try {
      const answer = await downOpenLine(attempt, relay.machineId, relayed, `through ${linkName(relay)}'s open line`);
      if (answer instanceof Response) return { response: answer, route: 'relay', relayVia: relay.machineId };
      state.refused.add(relay.machineId);
      noteRelayRefusal(attempt, relay, relayRefusalOf(answer, target));
    } catch (error) {
      if (!isClockOf(relay, error)) throw error;
      state.refused.add(relay.machineId);
      noteLinkProblem(relay, error.problem);
    }
  }
  return null;
}

/**
 * The call through linked machines with an address, in `stage` (routes.ts): `checked` only goes to the ones known to
 * answer, `last` looks for all others side by side. A relay that answers it cannot pass the call on is left for the
 * next one; a change whose connection to a relay broke is never sent through another relay, because the target
 * may already have it.
 */
async function throughAddressRelays(attempt: Attempt, relayed: string, stage: RouteStage, state: RelayState): Promise<Delivered | null> {
  const { link, notes } = attempt;
  const relays = (await relayCandidates(attempt)).filter(relay => !state.refused.has(relay.machineId));
  await shortTurn();
  for await (const { relay, address } of usableAddresses(relays, attempt.call, transport(), notes, { stage, tried: state.tried, since: attempt.relays.began })) {
    if (state.refused.has(relay.machineId)) continue;
    try {
      const response = await postRpc(relay, address, await signedFor(link.machineId, relayed), attempt.timeoutMs, attempt.signal, attempt.idempotent);
      return { response, route: 'relay', relayVia: relay.machineId };
    } catch (error) {
      if (error instanceof NotDelivered) {
        notes.failures.push(`through ${linkName(relay)}: ${error.message}`);
        if (error.relayRefused) {
          state.refused.add(relay.machineId);
          noteRelayRefusal(attempt, relay, relayRefusalOf(error.problem, link.machineId));
        } else noteAddressFailed(relay.machineId, address, error.message);
        continue;
      }
      if (isClockOf(relay, error)) {
        state.refused.add(relay.machineId);
        noteLinkProblem(relay, error.problem);
        continue;
      }
      const code = error instanceof FleetError ? error.problem.code : undefined;
      if (code !== 'NOT_LINKED' && !(attempt.idempotent && code === 'PEER_UNREACHABLE')) throw error;
      notes.failures.push(`through ${linkName(relay)}: ${(error as FleetError).problem.message}`);
      state.refused.add(relay.machineId);
      noteRelayRefusal(attempt, relay, relayRefusalOf((error as FleetError).problem, link.machineId));
    }
  }
  return null;
}

/** Checks the addresses of these machines, so their turn in the call does not begin with waiting. */
async function lookAhead(attempt: Attempt, links: readonly FleetLinkRecord[]): Promise<void> {
  const look = { stage: 'last', tried: new Map(), since: attempt.relays.began } as const;
  for await (const _found of usableAddresses(links, attempt.call, transport(), newRouteNotes(), look));
}

/** While `work` still waits after a moment, the machines that have their turn after it are looked for already. */
async function lookingAhead<T>(attempt: Attempt, findNext: () => Promise<readonly FleetLinkRecord[]>, work: (found: () => void) => Promise<T>): Promise<T> {
  const ahead = setTimeout(() => {
    findNext().then(links => lookAhead(attempt, links)).catch(error => log.warn('Could not look for machines ahead of their turn', error));
  }, NEXT_LOOKED_FOR_AFTER_MS);
  const found = () => clearTimeout(ahead);
  return work(found).finally(found);
}

/**
 * One try of a call: the target's checked and new addresses, the open line it keeps here, then the relays and the
 * addresses that failed a moment ago (and what the machine's other links know). A machine last reached through a
 * relay gets the relays first; any other gets its own addresses checked again first, so one lost call never sends
 * the next one through (and wakes) another machine. Relays: machines with an open line here, then machines with
 * an address, then those of their addresses that failed a moment ago.
 */
async function sendOnce(link: FleetLinkRecord, base: Omit<FleetRpcRequest, 'id'>, timeoutMs: number, signal: AbortSignal | undefined,
  idempotent: boolean, notes: RouteNotes, relayCall: RelayCall): Promise<Delivered> {
  const rpc: FleetRpcRequest = { id: randomUUID(), ...base };
  const body = JSON.stringify(rpc);
  const relayed = JSON.stringify({ ...rpc, relayTo: link.machineId });
  const attempt: Attempt = { link, rpc, call: { method: base.method, path: base.path }, timeoutMs, signal, idempotent, notes, relays: relayCall };
  const tried = new Set<string>();
  const relaysFirst = (shared().reach.get(link.machineId)?.route ?? link.lastRoute) === 'relay';
  const direct = async (stage: RouteStage, since = relayCall.isAgain ? relayCall.began : undefined): Promise<Delivered | null> => {
    const delivered = await lookingAhead(attempt, () => relayCandidates(attempt), found => sendDirect(link, attempt.call, {
      post: async (address, target) => {
        found();
        try {
          return await postRpc(target, address, await signedFor(link.machineId, body), timeoutMs, signal, idempotent);
        } catch (error) {
          if (error instanceof NotDelivered && error.problem?.code === 'PEER_TIMEOUT') notes.timedOut ??= error.problem;
          throw error;
        }
      },
      notDelivered: (error): error is NotDelivered => error instanceof NotDelivered,
      fetcher: transport(),
      notes,
      tried,
      stage,
      began: relayCall.began,
      since,
    }));
    return delivered ? { response: delivered.response, route: 'direct', address: delivered.address } : null;
  };
  const first = await direct('first');
  if (first) return first;
  const reverse = await throughOpenLine(attempt, body);
  if (reverse) return { response: reverse, route: 'reverse' };
  const throughRelays = async (): Promise<Delivered | null> => {
    const relays: RelayState = { tried: new Map(), refused: new Set() };
    return await throughLineRelays(attempt, relayed, relays)
      ?? await throughAddressRelays(attempt, relayed, 'checked', relays)
      ?? await throughAddressRelays(attempt, relayed, 'last', relays);
  };
  let lookedAt: number | undefined;
  const itself = async () => {
    lookedAt = performance.now();
    return [link];
  };
  const steps = notes.timedOut
    ? [throughRelays]
    : relaysFirst
      ? [() => lookingAhead(attempt, itself, throughRelays), () => direct('last', lookedAt)]
      : [() => direct('last'), throughRelays];
  for (const step of steps) {
    const delivered = await step();
    if (delivered) return delivered;
  }
  if (notes.timedOut) throw new FleetError(notes.timedOut);
  throw new NotDelivered('no route');
}

/** A relayed call waits as long as its caller does. */
function relayWaitMs(rpc: FleetRpcRequest): number {
  return Math.min(LONGEST_CALL_MS, rpc.timeoutMs ?? RELAY_FIRST_BYTE_MS);
}

/**
 * Passes on a call another machine signed for `targetId` (this machine is a relay): down the open line the target
 * keeps here, else straight to an address of it checked a moment ago (never sent twice, nothing checked now, so the
 * caller is not held up). When neither takes it, the problem is marked as never delivered, so the caller may try
 * another route even with a change.
 */
export async function passOn(targetId: string, envelope: FleetRpcEnvelope, rpc: FleetRpcRequest, signal: AbortSignal): Promise<Response> {
  const call: RouteCall = { method: rpc.method, path: rpc.path };
  const timeoutMs = relayWaitMs(rpc);
  const need = { encrypted: carriesSecrets(call) };
  const failures: string[] = [];
  const plainLineOnly = need.encrypted && hasOpenInbox(targetId) && !hasOpenInbox(targetId, need);
  if (hasOpenInbox(targetId, need)) {
    try {
      return await sendThroughInbox(targetId, envelope, { timeoutMs, signal, need });
    } catch (error) {
      if (!wasNeverDelivered(error)) throw error;
      failures.push((error as FleetError).problem.message);
    }
  } else if (plainLineOnly) {
    failures.push('Its open line here runs over plain http, so keys and logins are not sent down it.');
  }
  const target = (await readAllLinks()).find(link => link.machineId === targetId && !link.revokedAt);
  if (!target && failures.length === 0) {
    throw neverDelivered(FleetError.of('PEER_UNREACHABLE', 'This machine cannot pass the call on: it is not connected with the machine the call is for.', {
      detail: targetId,
      notLinkedWith: targetId,
    }));
  }
  if (target && linkAddresses(target).length > 0) {
    const notes = newRouteNotes();
    const delivered = await sendDirect(target, call, {
      post: address => postRpc(target, address, envelope, timeoutMs, signal, false),
      notDelivered: (error): error is NotDelivered => error instanceof NotDelivered,
      fetcher: transport(),
      notes,
      tried: new Set(),
      stage: 'checked',
      began: performance.now(),
    });
    if (delivered) return delivered.response;
    failures.push(...notes.failures);
  }
  throw neverDelivered(FleetError.of('PEER_UNREACHABLE', 'This machine cannot pass the call on: the machine it is for keeps no open line here that can take it, and no address of it answered here a moment ago.', {
    detail: [targetId, ...new Set(failures)].slice(0, 5).join(' '),
    ...(plainLineOnly ? { needsEncryptedRoute: true } : {}),
  }));
}

function lowerCased(headers: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers ?? {})) out[name.toLowerCase()] = value;
  return out;
}

function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const timer = setTimeout(done, ms);
    timer.unref?.();
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });
}

/** What a call asks for, without what is only in this one call: the query and the ids. */
const kindOfPath = (path: string): string => path.split('?')[0].replace(/\/(?=[^/]*\d)[^/]{8,}/g, '/*');

/** Problems that say no route reached the machine at all (not only that keys could not travel the ones that work). */
const noRouteAtAll = new WeakSet<FleetError>();

/**
 * Calls `path` on a linked machine as a signed fleet request (direct, reverse inbox or relay) and returns its answer
 * as a normal Response whose body streams. Throws FleetError (PEER_UNREACHABLE, PEER_TIMEOUT, SCOPE_DENIED, …).
 *
 * Reads (GET, HEAD) are tried again on a broken connection; a change is sent once and never replayed. Non-GET calls
 * carry `X-Flujo-Owner-Action: 1` unless the caller set it, as FLUJO's own page does for owner changes.
 */
export async function fleetFetch(machineId: string, path: string, init: FleetFetchInit = {}): Promise<Response> {
  const method = (init.method ?? 'GET').toUpperCase();
  const target = normalizeFleetPath(path);
  const link = await activeLink(machineId);
  if (!init.background) {
    await ensureAwake(machineId);
    noteActivity(machineId);
    noteOutgoingCall(machineId);
  }
  const headers = lowerCased(init.headers);
  const idempotent = method === 'GET' || method === 'HEAD';
  if (!idempotent && headers['x-flujo-owner-action'] === undefined) headers['x-flujo-owner-action'] = '1';
  const bytes = init.body === undefined ? undefined : typeof init.body === 'string' ? Buffer.from(init.body, 'utf8') : Buffer.from(init.body);
  const timeoutMs = Math.round(Math.max(1000, init.timeoutMs ?? DEFAULT_FIRST_BYTE_MS));
  const base: Omit<FleetRpcRequest, 'id'> = {
    method, path: target, headers, ...(bytes ? { body: bytes.toString('base64') } : {}), ...(init.background ? { background: true } : {}), timeoutMs: Math.min(LONGEST_CALL_MS, timeoutMs),
  };
  const asked = `${method} ${kindOfPath(target)}`;
  const notes = newRouteNotes();
  const relayCall: RelayCall = newRelayCall(Boolean(init.background));
  // The pauses are for a connection that breaks for a moment. A machine known to be away is read again soon anyway.
  const attempts = idempotent && !(init.background && isAway(link)) ? GET_RETRY_DELAYS_MS.length + 1 : 1;
  const { controller: linkStop, release } = trackOutgoing(machineId);
  const signal = init.signal ? AbortSignal.any([init.signal, linkStop.signal]) : linkStop.signal;
  const revokedError = () => FleetError.of('LINK_REVOKED', `${linkName(link)} was disconnected.`, {
    action: 'Connect the machine again on the page Machines.',
  });
  let handedToStream = false;
  try {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      relayCall.isAgain = attempt > 0;
      if (attempt > 0) await abortableDelay(GET_RETRY_DELAYS_MS[attempt - 1], signal);
      if (linkStop.signal.aborted && !init.signal?.aborted) throw revokedError();
      if (signal.aborted) throw FleetError.of('PEER_TIMEOUT', 'The call was cancelled.');
      try {
        const delivered = await sendOnce(link, base, timeoutMs, signal, idempotent, notes, relayCall);
        noteReached(link, delivered.route, delivered, asked);
        if (!init.background && !throttled(`rpc:${machineId}`, RPC_EVENT_MS)) {
          recordFleetEvent({ kind: 'rpc', toMachineId: machineId, text: `${method} ${target.split('?')[0]} on ${linkName(link)}` });
        }
        const cleaned = callerResponse(delivered.response);
        handedToStream = true;
        return linkBoundResponse(cleaned, linkStop.signal, release, revokedError);
      } catch (error) {
        if (linkStop.signal.aborted && !init.signal?.aborted) throw revokedError();
        if (!(error instanceof NotDelivered)) throw error;
      }
    }
    throw unreachable(link, notes);
  } catch (error) {
    const mapped = linkStop.signal.aborted && !init.signal?.aborted ? revokedError() : error;
    if (mapped instanceof FleetError && !init.signal?.aborted && !linkStop.signal.aborted) {
      noteLinkProblem(link, mapped.problem, noRouteAtAll.has(mapped), asked);
    }
    throw mapped;
  } finally {
    if (!handedToStream) release();
  }
}

async function probeMachine(link: FleetLinkRecord): Promise<{ route: FleetRoute; address?: string; relayVia?: string } | null> {
  if (await machineCardAnswers(link)) return { route: 'direct' };
  const signal = AbortSignal.timeout(CHECK_TIMEOUT_MS);
  const ask = { method: 'GET', path: REACH_CARD_PATH, headers: {}, background: true, timeoutMs: CHECK_TIMEOUT_MS };
  try {
    const delivered = await sendOnce(link, ask, CHECK_TIMEOUT_MS, signal, true, newRouteNotes(),
      newRelayCall(true));
    const { card, signature } = await callerResponse(delivered.response).json() as FleetReachCardAnswer;
    return isValidCard(card, signature) && card.machineId === link.machineId && card.publicKey === link.card.publicKey
      ? delivered
      : null;
  } catch {
    return null;
  }
}

/**
 * Whether the machine itself answers right now, at one of its addresses or on any other way calls reach it (its open
 * line here, another machine that passes calls on), however long its other answers take.
 */
export async function machineAnswers(link: FleetLinkRecord): Promise<boolean> {
  return (await probeMachine(link)) !== null;
}

export async function noteBackIfAnswering(link: FleetLinkRecord): Promise<boolean> {
  const reached = await probeMachine(link);
  if (!reached) return false;
  if (reached.route === 'direct' && !reached.address) noteLinkSeen(link, 'direct');
  else noteReached(link, reached.route, reached);
  return true;
}

export async function nudgePeer(machineId: string): Promise<void> {
  try {
    const link = await activeLink(machineId);
    const signal = AbortSignal.timeout(CHECK_TIMEOUT_MS);
    const ask = { method: 'GET', path: REACH_CARD_PATH, headers: {}, background: true, timeoutMs: CHECK_TIMEOUT_MS };
    const delivered = await sendOnce(link, ask, CHECK_TIMEOUT_MS, signal, true, newRouteNotes(), newRelayCall(true));
    await delivered.response.body?.cancel();
  } catch {
    /* best-effort wake-up */
  }
}

const ENCRYPTED_ROUTE_ACTION = 'When both machines are on the same home network, update the one that runs an older FLUJO: from then on their calls there are encrypted. '
  + 'Or turn on Tailscale on both of them (in the same tailnet), '
  + 'or a Cloudflare tunnel on the page Machines on either one, then try again. Otherwise check that the machine is switched on and FLUJO is running there.';

function unreachable(link: FleetLinkRecord, notes: RouteNotes): FleetError {
  const name = linkName(link);
  const lastSeen = fleetReachability(link).lastSeenAt;
  const detail = [lastSeen ? `Last seen ${lastSeen}.` : 'Not seen since this FLUJO started.', ...[...new Set(notes.failures)].slice(0, 6)].join(' ');
  const ownRoutesEncrypted = linkAddresses(link).some(isEncryptedRoute);
  if (notes.plainLeftOut || notes.targetOnPlainLine || (notes.relayPlainLeftOut && !ownRoutesEncrypted)) {
    return FleetError.of('PEER_UNREACHABLE', `Keys, logins and screens only travel over an encrypted route, and none to ${name} works right now.`, {
      detail,
      action: ENCRYPTED_ROUTE_ACTION,
      undelivered: true,
    });
  }
  const sleepsWhenIdle = advertisedPower()?.mode === 'sleep-when-idle';
  const lineNote = sleepsWhenIdle && !hasOpenInbox(link.machineId)
    ? `${name} keeps an open line to this machine only while it uses this one, because this machine sleeps when idle. `
      + `Use this machine from ${name} once (for example open it on the page Machines there), or set this machine to always on. `
    : '';
  const away = FleetError.of('PEER_UNREACHABLE', `${name} cannot be reached right now.`, {
    detail,
    undelivered: true,
    action: lineNote + (linkAddresses(link).length > 0
      ? 'Check that the machine is switched on and FLUJO is running there.'
      : 'That machine has no address this one can call. Open FLUJO there so it reconnects, or on that machine turn on "In the home network", Tailscale or a Cloudflare tunnel on the page Machines.'),
  });
  noRouteAtAll.add(away);
  return away;
}

const REFUSAL_ACTIONS: Record<number, string> = {
  401: 'Sign in on that machine, or connect it again on the page Machines.',
  403: 'On that machine, allow this on the page Machines or in its settings.',
  503: 'That machine is busy starting up. Try again in a moment.',
};

/** `fleetFetch` for JSON answers: throws FleetError with the peer's own problem when the answer is not 2xx. */
export async function fleetJson<T>(machineId: string, path: string, init: FleetFetchInit = {}): Promise<T> {
  const response = await fleetFetch(machineId, path, init);
  const text = await response.text();
  let parsed: unknown;
  let readable = true;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    readable = false;
  }
  if (!response.ok) {
    const problem = readable ? problemInBody(parsed) : null;
    if (problem) throw new FleetError(problem);
    if (response.status === 423) throw lockedThere();
    const words = refusalOf(readable ? parsed : null, '').error || text.replace(/\s+/g, ' ').slice(0, 500);
    throw FleetError.of('PEER_REFUSED', 'The other machine refused the request.', {
      detail: `${response.status}: ${words}`,
      ...sentenceOf(parsed),
      ...(REFUSAL_ACTIONS[response.status] ? { action: REFUSAL_ACTIONS[response.status] } : {}),
    });
  }
  if (!readable) {
    throw FleetError.of('PEER_REFUSED', 'The other machine sent an answer that is not JSON.', { detail: text.slice(0, 300) });
  }
  return parsed as T;
}
