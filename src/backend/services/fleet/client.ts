import { randomUUID } from 'node:crypto';
import type { FleetLinkRecord, FleetProblem, FleetRoute, FleetRpcRequest } from '@/shared/types/fleet';
import { createLogger } from '@/utils/logger';
import { noteOutgoingCall } from './activity';
import { FleetError, fleetProblem } from './errors';
import { recordFleetEvent } from './events';
import { hasOpenInbox, inboxLastHeardAt, linkAddresses, sendThroughInbox } from './inbox';
import { mutateLinks, readAllLinks } from './linkStore';
import { ensureAwake, noteActivity } from './machines';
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

/** The call never reached the other FLUJO, so it is safe to try another route (or again, for reads). */
class NotDelivered extends Error {}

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
const transport = (): typeof fetch => globals.__flujoFleetClient?.fetcher ?? fetch;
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

function nameOf(link: FleetLinkRecord): string {
  return link.localName || link.card.name || link.machineId;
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
    recordFleetEvent({ kind: 'problem', machineId: link.machineId, text: `${nameOf(link)}: ${problem.message}`, problem });
  }
}

async function activeLink(machineId: string): Promise<FleetLinkRecord> {
  const link = (await readAllLinks()).find(entry => entry.machineId === machineId);
  if (!link) {
    throw FleetError.of('NOT_LINKED', 'This machine is not linked.', { detail: machineId, action: 'Link it from Fleet first.' });
  }
  if (link.revokedAt) {
    throw FleetError.of('LINK_REVOKED', `The link to ${nameOf(link)} was removed.`, { action: 'Link the machine again from Fleet.' });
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
    if (error instanceof NotDelivered && !idempotent && !(error as NotDelivered & { connect?: boolean }).connect) {
      throw FleetError.of('PEER_UNREACHABLE', 'The connection to the other machine broke; the change was not sent again.', {
        detail: error.message,
        action: 'Check on that machine whether the change happened before trying again.',
      });
    }
    throw error;
  }
  if (response.headers.get(PROBLEM_MARK)) {
    const body = await response.json().catch(() => null);
    throw new FleetError(problemInBody(body) ?? fleetProblem('PEER_REFUSED', 'The other machine refused the call.', { detail: `${response.status}` }));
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

function orderedAddresses(link: FleetLinkRecord): string[] {
  const addresses = linkAddresses(link);
  const last = shared().reach.get(link.machineId)?.address;
  return last && addresses.includes(last) ? [last, ...addresses.filter(address => address !== last)] : addresses;
}

interface Delivered {
  response: Response;
  route: FleetRoute;
  address?: string;
  relayVia?: string;
}

async function sendOnce(link: FleetLinkRecord, base: Omit<FleetRpcRequest, 'id'>, timeoutMs: number, signal: AbortSignal | undefined,
  idempotent: boolean, failures: string[]): Promise<Delivered> {
  const rpc: FleetRpcRequest = { id: randomUUID(), ...base };
  const body = JSON.stringify(rpc);
  for (const address of orderedAddresses(link)) {
    try {
      return { response: await postRpc(address, link.machineId, body, timeoutMs, signal, idempotent), route: 'direct', address };
    } catch (error) {
      if (!(error instanceof NotDelivered)) throw error;
      failures.push(error.message);
    }
  }
  if (hasOpenInbox(link.machineId)) {
    const envelope = { headers: await signFleetRequest({ method: 'POST', path: RPC_PATH, to: link.machineId, body }), body };
    try {
      return { response: await sendThroughInbox(link.machineId, envelope, { timeoutMs, signal }), route: 'reverse' };
    } catch (error) {
      if (!(error instanceof FleetError) || error.problem.code !== 'PEER_UNREACHABLE') throw error;
      failures.push(`open line: ${error.problem.message}`);
    }
  }
  for (const relay of await relayCandidates(link.machineId)) {
    const relayed = JSON.stringify({ ...rpc, relayTo: link.machineId });
    for (const address of linkAddresses(relay)) {
      try {
        return { response: await postRpc(address, link.machineId, relayed, timeoutMs, signal, idempotent), route: 'relay', relayVia: relay.machineId };
      } catch (error) {
        if (error instanceof FleetError && (error.problem.code === 'PEER_UNREACHABLE' || error.problem.code === 'NOT_LINKED')) {
          failures.push(`through ${nameOf(relay)}: ${error.problem.message}`);
          break;
        }
        if (!(error instanceof NotDelivered)) throw error;
        failures.push(`through ${nameOf(relay)}: ${error.message}`);
      }
    }
  }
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
  const base: Omit<FleetRpcRequest, 'id'> = {
    method, path: target, headers, ...(bytes ? { body: bytes.toString('base64') } : {}), ...(init.background ? { background: true } : {}),
  };
  const timeoutMs = Math.max(1000, init.timeoutMs ?? DEFAULT_FIRST_BYTE_MS);
  const failures: string[] = [];
  const attempts = idempotent ? GET_RETRY_DELAYS_MS.length + 1 : 1;
  try {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (attempt > 0) await abortableDelay(GET_RETRY_DELAYS_MS[attempt - 1], init.signal);
      if (init.signal?.aborted) throw FleetError.of('PEER_TIMEOUT', 'The call was cancelled.');
      try {
        const delivered = await sendOnce(link, base, timeoutMs, init.signal, idempotent, failures);
        noteReached(link, delivered.route, delivered);
        if (!init.background && !throttled(`rpc:${machineId}`, RPC_EVENT_MS)) {
          recordFleetEvent({ kind: 'rpc', toMachineId: machineId, text: `${method} ${target.split('?')[0]} on ${nameOf(link)}` });
        }
        return callerResponse(delivered.response);
      } catch (error) {
        if (!(error instanceof NotDelivered)) throw error;
      }
    }
    const lastSeen = fleetReachability(link).lastSeenAt;
    throw FleetError.of('PEER_UNREACHABLE', `${nameOf(link)} cannot be reached right now.`, {
      detail: [lastSeen ? `Last seen ${lastSeen}.` : 'Not seen since this FLUJO started.', ...[...new Set(failures)].slice(0, 6)].join(' '),
      action: linkAddresses(link).length > 0
        ? 'Check that the machine is switched on and FLUJO is running there.'
        : 'That machine has no address this one can call. Open FLUJO there so it reconnects, or give it a public address (FLUJO_FLEET_PUBLIC_URL).',
    });
  } catch (error) {
    if (error instanceof FleetError && !init.signal?.aborted) noteLinkProblem(link, error.problem);
    throw error;
  }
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
