import type { FleetErrorCode, FleetProblem, FleetRpcRequest } from '@/shared/types/fleet';
import { FleetError, problemFrom } from './errors';
import type { FleetSignatureHeaders } from './signing';

/** Shapes and header rules every fleet transport (direct, reverse inbox, relay) shares. */

export const RPC_PATH = '/api/fleet/protocol/rpc';
export const INBOX_PATH = '/api/fleet/protocol/inbox';
export const REPLY_PATH = '/api/fleet/protocol/reply';
export const PAIR_PATH = '/api/fleet/protocol/pair';
export const CARD_PATH = '/api/fleet/protocol/card';
export const REACH_CARD_PATH = '/api/fleet/reach/card';
export const UNLINK_PATH = '/api/fleet/protocol/unlink';
/** Only inside an rpc, so it takes every route a call can take. */
export const RELINK_PATH = '/api/fleet/protocol/relink';

const PROTOCOL_PATHS = [RPC_PATH, INBOX_PATH, REPLY_PATH, PAIR_PATH, CARD_PATH, UNLINK_PATH] as const;

export type FleetProtocolPath = typeof PROTOCOL_PATHS[number];

/** The protocol path equal to `pathname`, taken from the list itself (never the caller's text), or `null`. */
export function fleetProtocolPath(pathname: string): FleetProtocolPath | null {
  return PROTOCOL_PATHS.find(path => path === pathname) ?? null;
}

/** The peer protocol routes: reachable from anywhere, each authenticated by signature (pairing by invite proof). */
export function isFleetProtocolPath(pathname: string): boolean {
  return fleetProtocolPath(pathname) !== null;
}

/** Set on every answer that went through a fleet rpc and came from the other FLUJO's own route. */
export const RPC_MARK = 'x-flujo-fleet-rpc';
/** Set (with the code) when the fleet layer itself refused or failed, so it is never mistaken for the route's answer. */
export const PROBLEM_MARK = 'x-flujo-fleet-problem';
/** Set when the call surely never reached FLUJO's route there (a relay could not pass it on), so another route may carry even a change. */
export const UNDELIVERED_MARK = 'x-flujo-fleet-undelivered';
/** Set on an early answer (earlyAnswer.ts): its body carries the real answer's status and headers, then its body. */
export const FRAMED_MARK = 'x-flujo-fleet-framed';
export const FLEET_APP_CALL_HEADER = 'mcp-flujo-call';
export const FLEET_APP_CALL_KEPT = 'kept';

export interface KeptAppProgress {
  progress: number;
  total?: number;
  message?: string;
}

/**
 * The headers of a protocol route's own answer that a calling FLUJO reads: how to take the body in, and the fleet
 * marks. A call's real answer travels with its own headers inside the early answer's body, which every FLUJO asks for,
 * so a door in front of FLUJO (listener.ts) passes on these and nothing else: what FLUJO's server adds to the
 * protocol answer itself, such as the browser permission for http://localhost:4200, does not pass the door. The real
 * answer inside keeps the headers its route gave, that permission included (`peerResponseHeaders` drops only transport
 * ones), because opening another FLUJO hands them to the browser; only the linked machine that signed the call gets it.
 */
export const PROTOCOL_ANSWER_HEADERS: readonly string[] = Object.freeze([
  'content-type', 'content-length', 'content-encoding', 'cache-control', 'x-accel-buffering',
  RPC_MARK, FRAMED_MARK, PROBLEM_MARK, UNDELIVERED_MARK,
]);

/** A signed rpc as it travels: the signature headers and the exact JSON text of the `FleetRpcRequest` they cover. */
export interface FleetRpcEnvelope {
  headers: FleetSignatureHeaders;
  body: string;
}

const NO_STORE = { 'cache-control': 'no-store' };

export function fleetProblemResponse(error: unknown, fallback: FleetErrorCode = 'INTERNAL'): Response {
  const problem = problemFrom(error, fallback);
  return new Response(JSON.stringify({ error: problem.message, problem }), {
    status: new FleetError(problem).status,
    headers: { 'content-type': 'application/json', [PROBLEM_MARK]: problem.code, ...NO_STORE },
  });
}

export function isFleetProblem(value: unknown): value is FleetProblem {
  if (!value || typeof value !== 'object') return false;
  const problem = value as Partial<FleetProblem>;
  return typeof problem.code === 'string' && typeof problem.message === 'string' && typeof problem.at === 'string';
}

/** The problem in a fleet route's error body (`{ problem }`) or a bare problem. */
export function problemInBody(body: unknown): FleetProblem | null {
  if (isFleetProblem(body)) return body;
  if (body && typeof body === 'object' && isFleetProblem((body as { problem?: unknown }).problem)) return (body as { problem: FleetProblem }).problem;
  return null;
}

export function parseRpcRequest(text: string): FleetRpcRequest {
  let value: Partial<FleetRpcRequest>;
  try {
    value = JSON.parse(text);
  } catch {
    throw FleetError.of('INVALID_REQUEST', 'The fleet call is not readable.');
  }
  if (!value || typeof value.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(value.id) || typeof value.method !== 'string'
    || !/^[A-Z]{3,7}$/.test(value.method) || typeof value.path !== 'string'
    || (value.headers !== undefined && (typeof value.headers !== 'object' || value.headers === null
      || Object.values(value.headers).some(item => typeof item !== 'string')))
    || (value.body !== undefined && typeof value.body !== 'string')
    || (value.relayTo !== undefined && typeof value.relayTo !== 'string')
    || (value.background !== undefined && typeof value.background !== 'boolean')
    || (value.timeoutMs !== undefined && !(Number.isSafeInteger(value.timeoutMs) && value.timeoutMs > 0))) {
    throw FleetError.of('INVALID_REQUEST', 'The fleet call is not complete.');
  }
  return value as FleetRpcRequest;
}

/** Whether a call, not checked yet, asks to be connected again (`RELINK_PATH`). */
export function asksToConnectAgain(text: string): boolean {
  try {
    return (JSON.parse(text) as { path?: unknown } | null)?.path === RELINK_PATH;
  } catch {
    return false;
  }
}

const HOP_BY_HOP = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'proxy-connection', 'te', 'trailer',
  'transfer-encoding', 'upgrade', 'content-length', 'host', 'expect',
]);

/** Headers a peer sends that never reach this FLUJO's own routes: hop-by-hop, forwarding claims and authorities. */
function droppedRequestHeader(name: string): boolean {
  return HOP_BY_HOP.has(name) || name === 'forwarded' || name === 'x-real-ip' || name === 'via' || name === 'authorization'
    || name === 'accept-encoding' || name === 'cookie2' || name.startsWith('x-forwarded-') || name.startsWith('x-flujo-fleet-')
    || name === 'x-flujo-owner-gate' || name.startsWith('x-middleware-') || name.startsWith('x-invoke-');
}

/** The headers a peer's call runs with on this FLUJO; Origin and Referer are pointed at this FLUJO itself. */
export function loopbackRequestHeaders(source: Record<string, string> | undefined, origin: string): Headers {
  const headers = new Headers();
  for (const [rawName, value] of Object.entries(source ?? {})) {
    const name = rawName.toLowerCase();
    if (droppedRequestHeader(name)) continue;
    if (name === 'origin') { headers.set('origin', origin); continue; }
    if (name === 'referer') {
      try {
        const url = new URL(value);
        headers.set('referer', `${origin}${url.pathname}${url.search}`);
      } catch { /* an unreadable referer is left out */ }
      continue;
    }
    headers.set(name, value);
  }
  headers.set('accept-encoding', 'identity');
  return headers;
}

const RELATIVE_BASE = 'http://location.invalid';

/** The answer's headers as a peer gets them: no hop-by-hop or encoding headers, redirects to this FLUJO made relative. */
export function peerResponseHeaders(source: Headers, origin: string, rpcId: string): Headers {
  const headers = new Headers();
  source.forEach((value, rawName) => {
    const name = rawName.toLowerCase();
    if (HOP_BY_HOP.has(name) || name === 'content-encoding' || name === 'set-cookie' || name === RPC_MARK || name === PROBLEM_MARK) return;
    if (name === 'location') {
      try {
        const url = new URL(value, RELATIVE_BASE);
        const here = url.origin === RELATIVE_BASE || url.origin === origin;
        headers.set('location', here ? `/${url.pathname.replace(/^\/+/, '')}${url.search}${url.hash}` : value);
      } catch {
        headers.set('location', value);
      }
      return;
    }
    headers.set(name, value);
  });
  for (const cookie of source.getSetCookie()) headers.append('set-cookie', cookie);
  headers.set(RPC_MARK, rpcId);
  return headers;
}

/** Headers as a record for a reply chunk; several Set-Cookie headers are kept, one per line. */
export function headersToRecord(headers: Headers): Record<string, string> {
  const record: Record<string, string> = {};
  headers.forEach((value, name) => { if (name !== 'set-cookie') record[name] = value; });
  const cookies = headers.getSetCookie();
  if (cookies.length > 0) record['set-cookie'] = cookies.join('\n');
  return record;
}

export function recordToHeaders(record: Record<string, string> | undefined): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(record ?? {})) {
    if (name.toLowerCase() === 'set-cookie') for (const cookie of value.split('\n')) headers.append('set-cookie', cookie);
    else headers.set(name, value);
  }
  return headers;
}

/** Statuses whose answers never have a body (a Response with one would throw). */
export function hasNoBody(status: number): boolean {
  return status === 101 || status === 103 || status === 204 || status === 205 || status === 304;
}

/** The answer a caller of `fleetFetch` gets: same status and body, transport headers removed. */
export function callerResponse(response: Response): Response {
  const headers = new Headers();
  response.headers.forEach((value, rawName) => {
    const name = rawName.toLowerCase();
    if (HOP_BY_HOP.has(name) || name === 'content-encoding' || name === 'set-cookie' || name === RPC_MARK) return;
    headers.set(name, value);
  });
  for (const cookie of response.headers.getSetCookie()) headers.append('set-cookie', cookie);
  return new Response(hasNoBody(response.status) ? null : response.body, { status: response.status, statusText: response.statusText, headers });
}
