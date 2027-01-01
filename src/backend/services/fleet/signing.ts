import { randomBytes } from 'node:crypto';
import { FLEET_HEADERS, type FleetLinkRecord } from '@/shared/types/fleet';
import { FleetError } from './errors';
import { sha256Hex } from './encoding';
import { isMachineId, signAsThisMachine, thisMachineId, verifySignature } from './identity';
import { readAllLinks } from './linkStore';
import { floorAtStart, forgetReplayFloorsInMemory, holdFloor } from './replayFloors';

/**
 * Signed peer requests (docs/features/fleet.md, "Signed requests"). Every request carries who sent it, who it is
 * for, when, a one-time nonce and an Ed25519 signature over
 * `flujo-fleet-req:v1\n<METHOD>\n<path?query>\n<time>\n<nonce>\n<to>\n<sha256-hex(body)>`.
 */

export const FLEET_CLOCK_SKEW_MS = 5 * 60_000;
export const FLEET_NONCE_KEEP_MS = 10 * 60_000;
/** Nonces kept at most; older ones are dropped and anything signed before them is refused as too old to check. */
const NONCE_CAPACITY = 200_000;

export type FleetSignatureHeaders = Record<
  (typeof FLEET_HEADERS)['from' | 'to' | 'time' | 'nonce' | 'signature'], string
>;

export function fleetStringToSign(method: string, path: string, time: string, nonce: string, to: string, bodySha256Hex: string): string {
  return ['flujo-fleet-req:v1', method.toUpperCase(), path, time, nonce, to, bodySha256Hex].join('\n');
}

const asBytes = (body: string | Uint8Array | undefined): Uint8Array =>
  body === undefined ? new Uint8Array(0) : typeof body === 'string' ? Buffer.from(body, 'utf8') : body;

export async function signFleetRequest(request: {
  method: string; path: string; to: string; body?: string | Uint8Array; now?: number;
}): Promise<FleetSignatureHeaders> {
  const from = await thisMachineId();
  const time = new Date(request.now ?? Date.now()).toISOString();
  const nonce = randomBytes(16).toString('base64url');
  const signature = await signAsThisMachine(
    fleetStringToSign(request.method, request.path, time, nonce, request.to, sha256Hex(asBytes(request.body))),
  );
  return {
    [FLEET_HEADERS.from]: from,
    [FLEET_HEADERS.to]: request.to,
    [FLEET_HEADERS.time]: time,
    [FLEET_HEADERS.nonce]: nonce,
    [FLEET_HEADERS.signature]: signature,
  };
}

/**
 * The nonces seen live in memory only; what refuses a request recorded before a restart is its sender's floor on
 * disk (`replayFloors.ts`).
 */
interface NonceEntry { expiresAt: number; signedAt: number }
interface NonceGlobals { seen: Map<string, NonceEntry>; floor: number }
const globals = globalThis as typeof globalThis & { __flujoFleetNonces?: NonceGlobals };
const freshNonces = (): NonceGlobals => ({ seen: new Map(), floor: Number.NEGATIVE_INFINITY });
const nonces = (): NonceGlobals => (globals.__flujoFleetNonces ??= freshNonces());

function rememberNonce(key: string, signedAt: number, now: number): void {
  const state = nonces();
  for (const [oldest, entry] of state.seen) {
    if (entry.expiresAt > now && state.seen.size < NONCE_CAPACITY) break;
    state.seen.delete(oldest);
    if (entry.expiresAt > now) state.floor = Math.max(state.floor, entry.signedAt);
  }
  state.seen.set(key, { expiresAt: now + FLEET_NONCE_KEEP_MS, signedAt });
}

export interface VerifiedFleetRequest {
  from: string;
  to: string;
  link: FleetLinkRecord;
}

type HeaderSource = Headers | Record<string, string | undefined>;
const headerOf = (headers: HeaderSource, name: string): string | null =>
  typeof (headers as Headers).get === 'function'
    ? (headers as Headers).get(name)
    : ((headers as Record<string, string | undefined>)[name] ?? (headers as Record<string, string | undefined>)[name.toLowerCase()] ?? null);

/**
 * Checks a signed request: the caller is linked and not revoked, the signature is the caller's, the time is within
 * five minutes and the nonce is new. `relay` lets a request meant for another machine through (this machine passes
 * it on, and the final target checks it again). `takesUp` lets a machine through that ended the link itself and wants it back.
 */
export async function verifyFleetRequest(request: {
  method: string; path: string; headers: HeaderSource; body?: string | Uint8Array;
}, options: { relay?: boolean; takesUp?: boolean; now?: number } = {}): Promise<VerifiedFleetRequest> {
  const from = headerOf(request.headers, FLEET_HEADERS.from);
  const to = headerOf(request.headers, FLEET_HEADERS.to);
  const time = headerOf(request.headers, FLEET_HEADERS.time);
  const nonce = headerOf(request.headers, FLEET_HEADERS.nonce);
  const signature = headerOf(request.headers, FLEET_HEADERS.signature);
  if (!from || !to || !time || !nonce || !signature) {
    throw FleetError.of('SIGNATURE_REJECTED', 'This request is not signed by a connected machine.');
  }
  const me = await thisMachineId();
  if (to !== me && !(options.relay && isMachineId(to))) {
    throw FleetError.of('SIGNATURE_REJECTED', 'This request was meant for another machine.', { detail: `Sent to ${to}; this is ${me}.` });
  }
  const link = (await readAllLinks()).find(entry => entry.machineId === from);
  if (!link) {
    throw FleetError.of('NOT_LINKED', 'This machine is not connected with the machine that called.', {
      detail: `Caller ${from} is unknown here.`,
      action: 'Connect the two machines again on the page Machines.',
    });
  }
  if (link.revokedAt && !(options.takesUp && link.ended?.by === 'there')) {
    throw FleetError.of('LINK_REVOKED', 'The link between these machines was removed.', {
      detail: `Removed on ${link.revokedAt}.`,
      action: 'Connect the two machines again on the page Machines if they should work together.',
    });
  }
  const text = fleetStringToSign(request.method, request.path, time, nonce, to, sha256Hex(asBytes(request.body)));
  if (!verifySignature(link.card.publicKey, text, signature)) {
    throw FleetError.of('SIGNATURE_REJECTED', 'The signature on this request does not match the connected machine.', {
      action: 'Connect the two machines again on the page Machines if the other machine was set up again.',
    });
  }
  const now = options.now ?? Date.now();
  const signedAt = Date.parse(time);
  if (!Number.isFinite(signedAt)) throw FleetError.of('SIGNATURE_REJECTED', 'This request carries no readable time.');
  if (Math.abs(now - signedAt) > FLEET_CLOCK_SKEW_MS) {
    throw FleetError.of('CLOCK_SKEW', 'The clocks of the two machines differ by more than five minutes.', {
      detail: `The caller's time was ${time}; this machine's time is ${new Date(now).toISOString()}.`,
      clockAheadMs: now - signedAt,
      saidBy: me,
      action: 'Turn on automatic time on both computers, then try again.',
    });
  }
  if (!/^[A-Za-z0-9_-]{22}$/.test(nonce)) throw FleetError.of('SIGNATURE_REJECTED', 'This request carries no valid nonce.');
  const key = `${me}:${from}:${nonce}`;
  const before = await floorAtStart(from);
  const state = nonces();
  if (signedAt <= before) {
    throw FleetError.of('REPLAYED', 'This request was signed before this FLUJO last started and may have run then, so it is not run again.', {
      detail: `Signed at ${time}; requests from that machine signed up to ${new Date(before).toISOString()} may have run before.`,
      action: 'Send it again as a new request.',
    });
  }
  if (state.seen.has(key) || signedAt <= state.floor) {
    throw FleetError.of('REPLAYED', 'This request was already received once and is not run again.', {
      action: 'Send it again as a new request.',
    });
  }
  rememberNonce(key, signedAt, now);
  await holdFloor(from, signedAt, now - FLEET_CLOCK_SKEW_MS);
  return { from, to, link };
}

/** Forgets every remembered nonce (tests). */
export function forgetFleetNonces(): void {
  globals.__flujoFleetNonces = freshNonces();
}

/** Forgets everything remembered about signed requests, as a restart of the install whose data folder is in use does (tests). */
export function restartFleetSigning(): void {
  forgetFleetNonces();
  forgetReplayFloorsInMemory();
}
