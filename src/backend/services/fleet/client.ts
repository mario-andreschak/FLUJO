import { randomUUID } from 'node:crypto';
import type { FleetLinkRecord, FleetProblem, FleetRoute, FleetRpcRequest } from '@/shared/types/fleet';
import { createLogger } from '@/utils/logger';
import { noteOutgoingCall } from './activity';
import { FleetError, fleetProblem } from './errors';
import { recordFleetEvent } from './events';
import { hasOpenInbox, inboxLastHeardAt, linkAddresses, sendThroughInbox, UNDELIVERED_MARK, wasNeverDelivered } from './inbox';
import { linkName } from './links';
import { mutateLinks, readAllLinks } from './linkStore';
import { ensureAwake, noteActivity } from './machines';
import { LONGEST_CALL_MS, patientFetch } from './patientFetch';
import { pullingFetch } from './pull';
import {
  carriesSecrets, newRouteNotes, sendDirect, usableAddresses, type RouteCall, type RouteNotes, type RouteStage,
} from './routes';
import { normalizeFleetPath } from './scopes';
import { signFleetRequest } from './signing';
import { installState } from './store';
import { callerResponse, PROBLEM_MARK, problemInBody, RPC_MARK, RPC_PATH } from './wire';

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
const MAX_RELAYS_TRIED = 3;
const PERSIST_SEEN_MS = 60_000;
const RPC_EVENT_MS = 2_000;
const PROBLEM_EVENT_MS = 30_000;

/**
 * No answer came from the other FLUJO, so another route may carry the call: a read always, a change only when it
 * surely was not sent (a change whose connection broke after sending becomes PEER_UNREACHABLE instead).
 * `relayRefused`: a relay answered that it cannot pass the call on, so its other addresses would not help either.
 */
class NotDelivered extends Error {
  constructor(message: string, readonly relayRefused = false) {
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
}

interface ClientState {
  reach: Map<string, Reach>;
  throttle: Map<string, number>;
}

interface TransportGlobals { fetcher?: typeof fetch }
const globals = globalThis as typeof globalThis & { __flujoFleetClient?: TransportGlobals };
const transport = (): typeof fetch => pullingFetch(globals.__flujoFleetClient?.fetcher ?? patientFetch);
const shared = (): ClientState => installState<ClientState>('client', () => ({ reach: new Map(), throttle: new Map() }));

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

/** How this FLUJO reached `machineId` last, when, and the last problem, for the Fleet page. */
export function fleetReachability(link: FleetLinkRecord): { route: FleetRoute; lastSeenAt?: string; problem?: FleetProblem } {
  const reach = shared().reach.get(link.machineId);
  const inbox = inboxLastHeardAt(link.machineId);
  const seen = Math.max(reach?.lastSeenAt ?? 0, link.lastSeenAt ? Date.parse(link.lastSeenAt) : 0, inbox ?? 0);
  const route: FleetRoute = reach?.route
    ?? (linkAddresses(link).length > 0 ? 'direct' : hasOpenInbox(link.machineId) ? 'reverse' : link.lastRoute ?? 'none');
  return {
    route,
    ...(seen > 0 ? { lastSeenAt: new Date(seen).toISOString() } : {}),
    ...(reach?.problem ? { problem: reach.problem } : {}),
  };
}

/** This machine just heard from `link` outside `fleetFetch` (an inbox opened here, or this machine's inbox there). */
export function noteLinkSeen(link: FleetLinkRecord, route: FleetRoute): void {
  noteReached(link, route, {});
}

function noteReached(link: FleetLinkRecord, route: FleetRoute, details: { address?: string; relayVia?: string }): void {
  const reachMap = shared().reach;
  const now = Date.now();
  const previous = reachMap.get(link.machineId);
  const reach: Reach = { ...previous, route, lastSeenAt: now, address: details.address, relayVia: details.relayVia, problem: undefined };
  reachMap.set(link.machineId, reach);
  if (previous?.persistedRoute === route && now - (previous.persistedAt ?? 0) < PERSIST_SEEN_MS) return;
  reach.persistedAt = now;
  reach.persistedRoute = route;
  void mutateLinks(links => ({
    links: links.map(entry => entry.machineId === link.machineId ? { ...entry, lastSeenAt: new Date(now).toISOString(), lastRoute: route } : entry),
    result: undefined,
  })).catch(error => log.warn(`Could not save when ${link.machineId} was last seen`, error));
}

/** Remembers the last problem reaching `link` for the Fleet page and tells the page (at most every 30 s per problem). */
export function noteLinkProblem(link: FleetLinkRecord, problem: FleetProblem): void {
  const reachMap = shared().reach;
  const previous = reachMap.get(link.machineId);
  reachMap.set(link.machineId, { ...previous, route: previous?.route ?? 'none', problem });
  if (!throttled(`problem:${link.machineId}:${problem.code}`, PROBLEM_EVENT_MS)) {
    recordFleetEvent({ kind: 'problem', machineId: link.machineId, text: `${linkName(link)}: ${problem.message}`, problem });
  }
}

async function activeLink(machineId: string): Promise<FleetLinkRecord> {
  const link = (await readAllLinks()).find(entry => entry.machineId === machineId);
  if (!link) {
    throw FleetError.of('NOT_LINKED', 'This machine is not linked.', { detail: machineId, action: 'Link it from Fleet first.' });
  }
  if (link.revokedAt) {
    throw FleetError.of('LINK_REVOKED', `The link to ${linkName(link)} was removed.`, { action: 'Link the machine again from Fleet.' });
  }
  return link;
}

const CONNECT_CODES = new Set([
  'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'EADDRNOTAVAIL', 'UND_ERR_CONNECT_TIMEOUT',
  'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'ERR_TLS_CERT_ALTNAME_INVALID',
]);

function causeOf(error: unknown): { code?: string; message: string } {
  const cause = (error as { cause?: { code?: string; message?: string } })?.cause;
  return { code: cause?.code ?? (error as { code?: string })?.code, message: cause?.message ?? (error instanceof Error ? error.message : String(error)) };
}

async function firstByte(url: string, init: RequestInit, timeoutMs: number, outer?: AbortSignal): Promise<Response> {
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
    throw Object.assign(new NotDelivered(`${new URL(url).origin}: ${message}`), { connect: code ? CONNECT_CODES.has(code) : false });
  } finally {
    clearTimeout(timer);
  }
}

function brokenChange(detail: string): FleetError {
  return FleetError.of('PEER_UNREACHABLE', 'The connection to the other machine broke; the change was not sent again.', {
    detail,
    action: 'Check on that machine whether the change happened before trying again.',
  });
}

/** POSTs a signed rpc to `address` and returns the other FLUJO's answer, or throws its fleet problem. */
async function postRpc(address: string, to: string, body: string, timeoutMs: number, signal: AbortSignal | undefined, idempotent: boolean): Promise<Response> {
  const headers = await signFleetRequest({ method: 'POST', path: RPC_PATH, to, body });
  let response: Response;
  try {
    response = await firstByte(`${address}${RPC_PATH}`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json', 'accept-encoding': 'identity' },
      body,
    }, timeoutMs, signal);
  } catch (error) {
    if (error instanceof NotDelivered && !idempotent && !(error as NotDelivered & { connect?: boolean }).connect) throw brokenChange(error.message);
    throw error;
  }
  if (response.headers.get(PROBLEM_MARK)) {
    const body = await response.json().catch(() => null);
    const problem = problemInBody(body) ?? fleetProblem('PEER_REFUSED', 'The other machine refused the call.', { detail: `${response.status}` });
    if (response.headers.get(UNDELIVERED_MARK)) throw new NotDelivered(problem.detail ? `${problem.message} ${problem.detail}` : problem.message, true);
    throw new FleetError(problem);
  }
  if (!response.headers.get(RPC_MARK)) {
    const text = (await response.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300);
    const older = response.status === 404 ? ' (an older FLUJO without Fleet answers like this)' : '';
    throw new NotDelivered(`${address} answered ${response.status} without FLUJO's fleet route${older}: ${text}`);
  }
  return response;
}

async function relayCandidates(target: string): Promise<FleetLinkRecord[]> {
  const links = (await readAllLinks()).filter(link => !link.revokedAt && link.machineId !== target && linkAddresses(link).length > 0);
  const preferred = shared().reach.get(target)?.relayVia;
  return links.sort((a, b) => Number(b.machineId === preferred) - Number(a.machineId === preferred)).slice(0, MAX_RELAYS_TRIED);
}

interface Delivered {
  response: Response;
  route: FleetRoute;
  address?: string;
  relayVia?: string;
}

interface Attempt {
  link: FleetLinkRecord;
  rpc: FleetRpcRequest;
  call: RouteCall;
  timeoutMs: number;
  signal?: AbortSignal;
  idempotent: boolean;
  notes: RouteNotes;
}

/**
 * The open line `link`'s machine keeps here. Calls that can carry keys or logins only go down a line it opened over
 * an encrypted route. A change goes on to another route only when the line proves it never took the call.
 */
async function throughOpenLine(attempt: Attempt, body: string): Promise<Response | null> {
  const { link, notes } = attempt;
  if (!hasOpenInbox(link.machineId)) return null;
  const secret = carriesSecrets(attempt.call);
  if (secret && !hasOpenInbox(link.machineId, { encrypted: true })) {
    notes.plainLeftOut = true;
    notes.failures.push('open line: it runs over plain http on the home network, so keys and logins are not sent down it');
    return null;
  }
  const envelope = { headers: await signFleetRequest({ method: 'POST', path: RPC_PATH, to: link.machineId, body }), body };
  try {
    return await sendThroughInbox(link.machineId, envelope, { timeoutMs: attempt.timeoutMs, signal: attempt.signal, need: { encrypted: secret } });
  } catch (error) {
    if (!(error instanceof FleetError) || error.problem.code !== 'PEER_UNREACHABLE') throw error;
    if (!attempt.idempotent && !wasNeverDelivered(error)) throw brokenChange(error.problem.message);
    notes.failures.push(`open line: ${error.problem.message}`);
    return null;
  }
}

/**
 * The call through another linked machine that keeps an open line to the target. A relay that answers it cannot
 * pass the call on is left for the next one; a change whose connection to a relay broke is never sent through
 * another relay, because the target may already have it.
 */
async function throughRelays(attempt: Attempt): Promise<Delivered | null> {
  const { link, notes } = attempt;
  const relayed = JSON.stringify({ ...attempt.rpc, relayTo: link.machineId });
  for (const relay of await relayCandidates(link.machineId)) {
    for (const address of await usableAddresses(relay, attempt.call, transport(), notes)) {
      try {
        return {
          response: await postRpc(address, link.machineId, relayed, attempt.timeoutMs, attempt.signal, attempt.idempotent), route: 'relay', relayVia: relay.machineId,
        };
      } catch (error) {
        if (error instanceof NotDelivered) {
          notes.failures.push(`through ${linkName(relay)}: ${error.message}`);
          if (error.relayRefused) break;
          continue;
        }
        const code = error instanceof FleetError ? error.problem.code : undefined;
        if (code === 'NOT_LINKED' || (attempt.idempotent && code === 'PEER_UNREACHABLE')) {
          notes.failures.push(`through ${linkName(relay)}: ${(error as FleetError).problem.message}`);
          break;
        }
        throw error;
      }
    }
  }
  return null;
}

/**
 * One try of a call: its checked and new addresses, the open line, the relays, and only then the addresses that
 * failed a moment ago (and what the machine's other links know), so a call never waits for an address known to be
 * down while another route may take it.
 */
async function sendOnce(link: FleetLinkRecord, base: Omit<FleetRpcRequest, 'id'>, timeoutMs: number, signal: AbortSignal | undefined,
  idempotent: boolean, notes: RouteNotes): Promise<Delivered> {
  const rpc: FleetRpcRequest = { id: randomUUID(), ...base };
  const body = JSON.stringify(rpc);
  const attempt: Attempt = { link, rpc, call: { method: base.method, path: base.path }, timeoutMs, signal, idempotent, notes };
  const tried = new Set<string>();
  const direct = async (stage: RouteStage): Promise<Delivered | null> => {
    const delivered = await sendDirect(link, attempt.call, {
      post: address => postRpc(address, link.machineId, body, timeoutMs, signal, idempotent),
      notDelivered: (error): error is NotDelivered => error instanceof NotDelivered,
      fetcher: transport(),
      notes,
      tried,
      stage,
    });
    return delivered ? { response: delivered.response, route: 'direct', address: delivered.address } : null;
  };
  const first = await direct('first');
  if (first) return first;
  const reverse = await throughOpenLine(attempt, body);
  if (reverse) return { response: reverse, route: 'reverse' };
  const relayed = await throughRelays(attempt);
  if (relayed) return relayed;
  const last = await direct('last');
  if (last) return last;
  throw new NotDelivered('no route');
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
  const notes = newRouteNotes();
  const attempts = idempotent ? GET_RETRY_DELAYS_MS.length + 1 : 1;
  try {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (attempt > 0) await abortableDelay(GET_RETRY_DELAYS_MS[attempt - 1], init.signal);
      if (init.signal?.aborted) throw FleetError.of('PEER_TIMEOUT', 'The call was cancelled.');
      try {
        const delivered = await sendOnce(link, base, timeoutMs, init.signal, idempotent, notes);
        noteReached(link, delivered.route, delivered);
        if (!init.background && !throttled(`rpc:${machineId}`, RPC_EVENT_MS)) {
          recordFleetEvent({ kind: 'rpc', toMachineId: machineId, text: `${method} ${target.split('?')[0]} on ${linkName(link)}` });
        }
        return callerResponse(delivered.response);
      } catch (error) {
        if (!(error instanceof NotDelivered)) throw error;
      }
    }
    throw unreachable(link, notes);
  } catch (error) {
    if (error instanceof FleetError && !init.signal?.aborted) noteLinkProblem(link, error.problem);
    throw error;
  }
}

function unreachable(link: FleetLinkRecord, notes: RouteNotes): FleetError {
  const lastSeen = fleetReachability(link).lastSeenAt;
  const detail = [lastSeen ? `Last seen ${lastSeen}.` : 'Not seen since this FLUJO started.', ...[...new Set(notes.failures)].slice(0, 6)].join(' ');
  if (notes.plainLeftOut) {
    return FleetError.of('PEER_UNREACHABLE', `Keys, logins and screens only travel over an encrypted route, and none to ${linkName(link)} works right now.`, {
      detail,
      action: 'When both machines are on the same home network, turn on Tailscale or a Cloudflare tunnel in Fleet on either one, then try again. '
        + 'Otherwise check that the machine is switched on and FLUJO is running there.',
    });
  }
  return FleetError.of('PEER_UNREACHABLE', `${linkName(link)} cannot be reached right now.`, {
    detail,
    action: linkAddresses(link).length > 0
      ? 'Check that the machine is switched on and FLUJO is running there.'
      : 'That machine has no address this one can call. Open FLUJO there so it reconnects, or on that machine turn on "Let FLUJOs on my network reach this one", Tailscale or a Cloudflare tunnel in Fleet.',
  });
}

const REFUSAL_ACTIONS: Record<number, string> = {
  401: 'Sign in on that machine, or link it again from Fleet.',
  403: 'On that machine, allow this in Fleet or in its settings.',
  423: 'Unlock FLUJO on that machine.',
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
    const words = readable && parsed && typeof parsed === 'object' && typeof (parsed as { error?: unknown }).error === 'string'
      ? (parsed as { error: string }).error
      : text.replace(/\s+/g, ' ').slice(0, 500);
    throw FleetError.of('PEER_REFUSED', 'The other machine refused the request.', {
      detail: `${response.status}: ${words}`,
      ...(REFUSAL_ACTIONS[response.status] ? { action: REFUSAL_ACTIONS[response.status] } : {}),
    });
  }
  if (!readable) {
    throw FleetError.of('PEER_REFUSED', 'The other machine sent an answer that is not JSON.', { detail: text.slice(0, 300) });
  }
  return parsed as T;
}
