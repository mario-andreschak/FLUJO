import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { FLEET_HEADERS, FLEET_SCOPES, type FleetScope } from '@/shared/types/fleet';
import type { AccountPrincipal, AccountsFile } from '@/shared/types/accounts';
import { retryTransientFileOperation } from '@/utils/transientFileRetry';
import { fromBase64Url, hmacSha256, sameText, toBase64Url } from './encoding';
import { FleetError } from './errors';
import { readActiveLink } from './linkStore';
import { assertFleetScope } from './scopes';
import { fleetFile } from './store';
import { fleetProblemResponse } from './wire';

/**
 * The loopback half of a fleet call. When a linked machine's verified request runs against this FLUJO over
 * loopback, it carries `X-Flujo-Fleet-Internal`: an HMAC token over `peerId|scopes|expiry` keyed with this install's
 * secret in `<data>/fleet/internal.key`. `src/proxy.ts` and the handler boundary (`src/app/api/_workspace.ts`) accept
 * it only from a loopback connection, as a fleet principal with exactly those scopes, narrowed further by what the
 * link grants right now (so narrowing or removing a link takes effect on the next request and on open streams).
 *
 * Owner policy and multi-user mode: the principal passes the owner check (its proof is the peer's signature,
 * checked by the protocol route). In multi-user mode it acts as the installation's first active admin.
 */

/** Owner: #1883 (fleet core). */
export interface FleetPrincipal {
  /** The linked machine the call came from. */
  peerId: string;
  scopes: FleetScope[];
}

const KEY_FILE = 'internal.key';
const TOKEN_PREFIX = 'v1';
/** Long enough for a chat stream; the link is checked again on every request and stream re-check. */
export const INTERNAL_TOKEN_TTL_MS = 12 * 60 * 60_000;

interface KeyGlobals { keys: Map<string, Promise<Buffer>> }
const globals = globalThis as typeof globalThis & { __flujoFleetInternalKey?: KeyGlobals };
const shared = (): KeyGlobals => (globals.__flujoFleetInternalKey ??= { keys: new Map() });

async function readKey(file: string): Promise<Buffer | null> {
  try {
    const text = (await retryTransientFileOperation(() => fs.readFile(file, 'utf8'), { label: 'fleet-internal-key-read' })).trim();
    const key = Buffer.from(text, 'base64url');
    return key.length >= 32 ? key : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function createKey(file: string): Promise<Buffer> {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const key = randomBytes(32);
  try {
    await fs.writeFile(file, `${key.toString('base64url')}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    return key;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const existing = await readKey(file);
    if (existing) return existing;
    throw error;
  }
}

function installSecret(): Promise<Buffer> {
  const file = fleetFile(KEY_FILE);
  const keys = shared().keys;
  const cached = keys.get(file);
  if (cached) return cached;
  const loading = (async () => (await readKey(file)) ?? createKey(file))();
  keys.set(file, loading);
  loading.catch(() => { if (keys.get(file) === loading) keys.delete(file); });
  return loading;
}

const isScope = (value: string): value is FleetScope => (FLEET_SCOPES as readonly string[]).includes(value);

export async function mintFleetInternalToken(peerId: string, scopes: readonly FleetScope[], now = Date.now()): Promise<string> {
  const payload = `${peerId}|${[...scopes].sort().join(',')}|${now + INTERNAL_TOKEN_TTL_MS}`;
  const mac = hmacSha256(await installSecret(), `flujo-fleet-internal:v1\n${payload}`);
  return `${TOKEN_PREFIX}.${toBase64Url(Buffer.from(payload, 'utf8'))}.${toBase64Url(mac)}`;
}

async function readToken(token: string, now: number): Promise<FleetPrincipal | null> {
  const [prefix, encoded, mac, extra] = token.split('.');
  if (prefix !== TOKEN_PREFIX || !encoded || !mac || extra !== undefined) return null;
  const payload = fromBase64Url(encoded).toString('utf8');
  const expected = toBase64Url(hmacSha256(await installSecret(), `flujo-fleet-internal:v1\n${payload}`));
  if (!sameText(expected, mac)) return null;
  const [peerId, scopeList, expiry] = payload.split('|');
  if (!peerId || !Number.isSafeInteger(Number(expiry)) || Number(expiry) <= now) return null;
  const scopes = scopeList ? scopeList.split(',') : [];
  if (!scopes.every(isScope)) return null;
  return { peerId, scopes: scopes as FleetScope[] };
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

function hostnameOf(value: string | null): string | null {
  if (!value) return null;
  try {
    return new URL(`http://${value}`).hostname.replace(/^\[|\]$/g, '').toLowerCase();
  } catch {
    return null;
  }
}

function isLoopbackAddress(value: string): boolean {
  const address = value.trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  return address === '::1' || address === '::ffff:127.0.0.1' || address.startsWith('127.');
}

/** Host and Origin are loopback and no proxy hop is in between: the call was made on this computer. */
export function isFleetLoopbackRequest(request: Request): boolean {
  const host = hostnameOf(request.headers.get('host'));
  if (!host || !LOOPBACK_HOSTS.has(host)) return false;
  const origin = request.headers.get('origin');
  if (origin) {
    try {
      if (!LOOPBACK_HOSTS.has(new URL(origin).hostname.replace(/^\[|\]$/g, '').toLowerCase())) return false;
    } catch {
      return false;
    }
  }
  if (request.headers.get('forwarded') !== null || request.headers.get('x-real-ip') !== null) return false;
  const forwardedFor = request.headers.get('x-forwarded-for');
  if (forwardedFor !== null) {
    const hops = forwardedFor.split(',').map(hop => hop.trim()).filter(Boolean);
    if (hops.length > 1 || hops.some(hop => !isLoopbackAddress(hop))) return false;
  }
  const forwardedHost = request.headers.get('x-forwarded-host');
  if (forwardedHost !== null && forwardedHost.trim().toLowerCase() !== (request.headers.get('host') ?? '').trim().toLowerCase()) return false;
  return true;
}

/**
 * The verified fleet principal of a request that a linked machine made through `/api/fleet/protocol/rpc`
 * (the loopback call carries `X-Flujo-Fleet-Internal`), or null for an ordinary local request.
 */
export async function readFleetPrincipal(request: Request, now = Date.now()): Promise<FleetPrincipal | null> {
  const token = request.headers.get(FLEET_HEADERS.internal);
  if (!token || !isFleetLoopbackRequest(request)) return null;
  const principal = await readToken(token, now);
  if (!principal) return null;
  const link = await readActiveLink(principal.peerId);
  if (!link) return null;
  return { peerId: principal.peerId, scopes: principal.scopes.filter(scope => link.scopesGranted.includes(scope)) };
}

export type FleetPrincipalCheck =
  | { kind: 'none' }
  | { kind: 'fleet'; principal: FleetPrincipal }
  | { kind: 'refused'; response: Response };

/**
 * `none` for an ordinary request; `fleet` for a valid loopback fleet call whose scopes allow this path; `refused`
 * (with the answer to send) when the request carries `X-Flujo-Fleet-Internal` that is not valid here.
 */
export async function checkFleetPrincipal(request: Request, now = Date.now()): Promise<FleetPrincipalCheck> {
  if (!request.headers?.get?.(FLEET_HEADERS.internal)) return { kind: 'none' };
  const principal = await readFleetPrincipal(request, now);
  if (!principal) {
    return {
      kind: 'refused',
      response: fleetProblemResponse(FleetError.of('SIGNATURE_REJECTED', 'This fleet pass is not valid here.', {
        detail: 'X-Flujo-Fleet-Internal is accepted only on calls this FLUJO made to itself for a machine that is still linked.',
      })),
    };
  }
  try {
    const url = new URL(request.url);
    assertFleetScope(request.method, `${url.pathname}${url.search}`, principal.scopes);
    await installationAccounts();
  } catch (error) {
    return { kind: 'refused', response: fleetProblemResponse(error) };
  }
  return { kind: 'fleet', principal };
}

/** The people of this FLUJO, or null where nobody signs in. A linked machine cannot act here while their list is not there. */
async function installationAccounts(): Promise<AccountsFile | null> {
  const { AccountsDamagedError, loadAccountsState } = await import('@/backend/services/accounts/store');
  const state = await loadAccountsState();
  if (state.mode === 'damaged') {
    throw FleetError.of('PEER_REFUSED', `${new AccountsDamagedError(state.problem).message} Connected machines cannot act here either.`, {
      action: 'Open FLUJO on that machine. It says how the list comes back.',
    });
  }
  return state.mode === 'on' ? state.accounts : null;
}

/**
 * Multi-user mode: a fleet principal acts as the installation's first active admin, and the session id names the
 * peer so the audit trail shows the call came over a fleet link. `multiUser: false` while the mode is off.
 */
export async function fleetAccountPrincipal(principal: FleetPrincipal): Promise<{ multiUser: false } | { multiUser: true; principal: AccountPrincipal }> {
  const accounts = await installationAccounts();
  if (!accounts) return { multiUser: false };
  const admin = accounts.users
    .filter(user => user.role === 'admin' && !user.disabled)
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0))[0];
  if (!admin) {
    throw FleetError.of('PEER_REFUSED', 'This FLUJO has accounts switched on but no active admin, so connected machines cannot act here.', {
      action: 'Make one person an admin again in Settings, People.',
    });
  }
  return { multiUser: true, principal: { kind: 'session', userId: admin.id, sessionId: `fleet:${principal.peerId}`, generation: admin.generation } };
}

/** Drops the key kept in memory (tests switch data folders). */
export function forgetInternalKey(): void {
  shared().keys.clear();
}
