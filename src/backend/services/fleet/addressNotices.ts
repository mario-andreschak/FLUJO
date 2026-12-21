import { randomBytes } from 'node:crypto';
import type {
  FleetLinkRecord, FleetProblem, FleetReachCardAnswer, FleetReachCardNoticeResult, FleetScope, SignedFleetMachineCard,
} from '@/shared/types/fleet';
import { createLogger } from '@/utils/logger';
import { fleetAddressKind } from './addressKinds';
import { setAdvertisedAddresses } from './advertised';
import { checkChallengeAnswer } from './challenge';
import { FleetError, problemFrom } from './errors';
import { recordFleetEvent } from './events';
import { fleetAddress, getThisMachine, isValidCard } from './identity';
import { linkAddresses } from './inbox';
import type { FleetPrincipal } from './internalAuth';
import { getLink, listLinks, updateLink } from './links';
import { changeReach, readReach } from './reachStore';
import { forgetRoutes } from './routes';
import { installState } from './store';
import { CARD_PATH } from './wire';

const log = createLogger('backend/services/fleet/addressNotices');

/**
 * Telling linked machines where this one is (docs/features/fleet.md, "Routes between machines"). When this
 * machine's addresses change (a new tunnel address, another home-network address, a cloud machine woken on a new
 * address), every linked machine gets the new signed card through `POST /api/fleet/reach/card`, as a signed fleet
 * call, so it reaches them by any route that works. A machine that is away gets it when it can be reached again.
 * A cloud machine cannot see its own provider address (a Modal sandbox gets a new one on every start), so the
 * machine that manages it tells it with `POST /api/fleet/reach/address`, and it checks the address reaches itself.
 */

export const REACH_CARD_PATH = '/api/fleet/reach/card';
export const REACH_ADDRESS_PATH = '/api/fleet/reach/address';
const NOTICE_TIMEOUT_MS = 15_000;
const NOTICE_BACKOFF_MS = [30_000, 60_000, 2 * 60_000, 5 * 60_000, 10 * 60_000];
const CHECK_TIMEOUT_MS = 10_000;
const TOLD_CHECK_FAILURES = 3;

interface Pending {
  failures: number;
  nextAt: number;
  problem?: FleetProblem;
}

interface NoticeState {
  pending: Map<string, Pending>;
  running?: Promise<void>;
  again: boolean;
  toldFailures: Map<string, number>;
  toldVerified: Set<string>;
  fetcher?: typeof fetch;
}

const shared = (): NoticeState => installState<NoticeState>('address-notices', () => ({ pending: new Map(), again: false, toldFailures: new Map(), toldVerified: new Set() }));
const transport = (): typeof fetch => shared().fetcher ?? fetch;

/** Lets tests answer the address checks without a network. */
export function setNoticeTransportForTests(fetcher: typeof fetch | undefined): void {
  shared().fetcher = fetcher;
}

const addressesKey = (card: SignedFleetMachineCard['card']): string => card.addresses.join(' ');
const nameOf = (link: FleetLinkRecord): string => link.localName || link.card.name || link.machineId;

function backoff(failures: number): number {
  return NOTICE_BACKOFF_MS[Math.min(NOTICE_BACKOFF_MS.length - 1, Math.max(0, failures - 1))];
}

async function noticeOnce(link: FleetLinkRecord, path: string, body: unknown): Promise<unknown> {
  const { fleetJson } = await import('./client');
  return fleetJson(link.machineId, path, {
    method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' }, background: true, timeoutMs: NOTICE_TIMEOUT_MS,
  });
}

function due(key: string, now: number): boolean {
  return (shared().pending.get(key)?.nextAt ?? 0) <= now;
}

/** Answers that will not change by asking again: the other machine cannot take this notice (an older FLUJO, or a narrower link). */
const FINAL_CODES = new Set(['SCOPE_DENIED', 'NOT_LINKED', 'LINK_REVOKED', 'INVALID_REQUEST', 'SIGNATURE_REJECTED']);

/** Notes a failed notice; true when asking again cannot help, so it waits for the next change instead. */
function failed(key: string, error: unknown, now: number): boolean {
  const pending = shared().pending;
  const problem = problemFrom(error);
  if (FINAL_CODES.has(problem.code) || (problem.code === 'PEER_REFUSED' && /^40[45]:/.test(problem.detail ?? ''))) {
    pending.delete(key);
    log.info(`A linked machine did not take a notice (${key}): ${problem.message}`);
    return true;
  }
  const failures = (pending.get(key)?.failures ?? 0) + 1;
  pending.set(key, { failures, nextAt: now + backoff(failures), problem });
  return false;
}

async function sweep(now: number): Promise<void> {
  const links = await listLinks();
  const signed = await getThisMachine();
  const key = addressesKey(signed.card);
  const file = await readReach();
  const delivered = file.delivered ?? {};
  const toldMachines = file.toldMachines ?? {};
  const done: Record<string, string> = {};
  const told: Record<string, string> = {};
  const active = new Set(links.map(link => link.machineId));
  for (const id of shared().pending.keys()) if (!active.has(id.slice(id.indexOf(':') + 1))) shared().pending.delete(id);
  await Promise.all(links.map(async link => {
    const cardKey = `card:${link.machineId}`;
    if (delivered[link.machineId] !== key && due(cardKey, now)) {
      try {
        await noticeOnce(link, REACH_CARD_PATH, signed);
        done[link.machineId] = key;
        shared().pending.delete(cardKey);
      } catch (error) {
        if (failed(cardKey, error, now)) done[link.machineId] = key;
      }
    }
    const managedUrl = link.managed?.url ? fleetAddress(link.managed.url) : null;
    const providerAddress = managedUrl && fleetAddressKind(managedUrl) === 'public' ? managedUrl : null;
    const toldKey = `told:${link.machineId}`;
    if (providerAddress && toldMachines[link.machineId] !== providerAddress && due(toldKey, now)) {
      try {
        await noticeOnce(link, REACH_ADDRESS_PATH, { address: providerAddress });
        told[link.machineId] = providerAddress;
        shared().pending.delete(toldKey);
      } catch (error) {
        if (failed(toldKey, error, now)) told[link.machineId] = providerAddress;
      }
    }
  }));
  const stale = (record: Record<string, string> | undefined) => Object.keys(record ?? {}).some(id => !active.has(id));
  if (Object.keys(done).length > 0 || Object.keys(told).length > 0 || stale(file.delivered) || stale(file.toldMachines)) {
    await changeReach(current => {
      const keep = (record: Record<string, string> | undefined, added: Record<string, string>) =>
        Object.fromEntries(Object.entries({ ...record, ...added }).filter(([id]) => active.has(id)));
      return { file: { ...current, delivered: keep(current.delivered, done), toldMachines: keep(current.toldMachines, told) }, result: undefined };
    });
  }
}

/** Tells every linked machine that has not heard about this machine's current addresses (one sweep at a time). */
export function sendAddressNotices(): Promise<void> {
  const state = shared();
  if (state.running) {
    state.again = true;
    return state.running;
  }
  const run = (async () => {
    do {
      state.again = false;
      await sweep(Date.now()).catch(error => log.warn('Could not tell linked machines about this machine\'s addresses', error));
    } while (state.again);
  })().finally(() => { state.running = undefined; });
  state.running = run;
  return run;
}

/** How many linked machines have not heard about this machine's newest addresses yet, and the last problem telling them. */
export async function noticeBacklog(): Promise<{ pending: number; problem?: FleetProblem }> {
  const [links, signed, file] = await Promise.all([listLinks(), getThisMachine(), readReach()]);
  const key = addressesKey(signed.card);
  const pending = links.filter(link => (file.delivered ?? {})[link.machineId] !== key).length;
  const last = [...shared().pending.values()].filter(entry => entry.problem).sort((a, b) => b.nextAt - a.nextAt)[0];
  return { pending, ...(last?.problem ? { problem: last.problem } : {}) };
}

// ---------- The receiving side ----------

function needPeer(principal: FleetPrincipal | null, scope: FleetScope): FleetPrincipal {
  if (!principal) {
    throw FleetError.of('SCOPE_DENIED', 'Only a linked machine can send this.', { action: 'Link the machines from Fleet first.' });
  }
  if (!principal.scopes.includes(scope) && !principal.scopes.includes('impersonate')) {
    throw FleetError.of('SCOPE_DENIED', `This link does not allow "${scope}" on this machine.`, { action: `Allow "${scope}" for that machine in Fleet.` });
  }
  return principal;
}

/** `POST /api/fleet/reach/card`: a linked machine's new signed card. Only its own card is taken. */
export async function acceptPeerCard(principal: FleetPrincipal | null, body: Record<string, unknown>): Promise<FleetReachCardNoticeResult> {
  const peer = needPeer(principal, 'read');
  if (!isValidCard(body.card, body.signature)) {
    throw FleetError.of('SIGNATURE_REJECTED', 'This card is not signed by its own machine.');
  }
  const card = body.card;
  if (card.machineId !== peer.peerId) {
    throw FleetError.of('SIGNATURE_REJECTED', 'A machine can only send its own card.', { detail: `${peer.peerId} sent the card of ${card.machineId}.` });
  }
  const link = await getLink(peer.peerId);
  if (!link) throw FleetError.of('NOT_LINKED', 'This machine is not linked with the machine that called.', { detail: peer.peerId });
  if (card.publicKey !== link.card.publicKey) {
    throw FleetError.of('SIGNATURE_REJECTED', 'This card has another key than the linked machine.', { action: 'Link the two machines again from Fleet.' });
  }
  const sameAddresses = card.addresses.length === link.card.addresses.length && card.addresses.every((address, index) => address === link.card.addresses[index]);
  if (sameAddresses && card.name === link.card.name && card.flujoVersion === link.card.flujoVersion) return { updated: false };
  const updated = await updateLink(peer.peerId, current => ({
    ...current,
    card,
    ...(current.learnedAddresses ? { learnedAddresses: current.learnedAddresses.filter(address => !card.addresses.includes(address)) } : {}),
  }));
  forgetRoutes(peer.peerId, linkAddresses(updated));
  if (!sameAddresses) {
    recordFleetEvent({
      kind: 'machine.state', machineId: peer.peerId,
      text: card.addresses.length > 0 ? `${nameOf(updated)} can now be reached at ${card.addresses.join(', ')}` : `${nameOf(updated)} has no address of its own now`,
    });
  }
  return { updated: true };
}

/** `GET /api/fleet/reach/card`: this machine's signed card, and the addresses it knows for `?machineId=`. */
export async function reachCardAnswer(machineId: string | null): Promise<FleetReachCardAnswer> {
  const signed = await getThisMachine();
  if (!machineId) return signed;
  const link = await getLink(machineId);
  return { ...signed, ...(link ? { known: { machineId, addresses: linkAddresses(link) } } : {}) };
}

async function reachesThisMachine(address: string): Promise<{ ok: true } | { ok: false; detail: string }> {
  const signed = await getThisMachine();
  const nonce = randomBytes(18).toString('base64url');
  try {
    const response = await transport()(`${address}${CARD_PATH}?challenge=${nonce}&address=${encodeURIComponent(address)}`, {
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS), cache: 'no-store',
    });
    const verdict = checkChallengeAnswer(await response.json().catch(() => null), signed.card, nonce, address);
    return verdict.ok ? { ok: true } : { ok: false, detail: verdict.detail };
  } catch (error) {
    return { ok: false, detail: `${address}: ${(error as { cause?: { message?: string } })?.cause?.message ?? (error instanceof Error ? error.message : String(error))}` };
  }
}

/** Offers the told addresses that last answered as this machine. */
function publishTold(told: Record<string, { address: string }> | undefined): void {
  const verified = shared().toldVerified;
  setAdvertisedAddresses('provider', Object.values(told ?? {}).map(entry => entry.address).filter(address => verified.has(address)));
}

/**
 * `POST /api/fleet/reach/address {address}`: the machine that manages this one says where its provider reaches it.
 * Taken only when the address answers as this machine; it then goes on this machine's card.
 */
export async function acceptToldAddress(principal: FleetPrincipal | null, body: Record<string, unknown>): Promise<{ address: string }> {
  const peer = needPeer(principal, 'operate');
  const address = typeof body.address === 'string' ? fleetAddress(body.address) : null;
  if (!address || fleetAddressKind(address) !== 'public') {
    throw FleetError.of('INVALID_REQUEST', 'Send the https address the provider gave this machine.');
  }
  const check = await reachesThisMachine(address);
  if (!check.ok) {
    throw FleetError.of('ROUTE_MISMATCH', 'That address does not reach this machine.', { detail: check.detail });
  }
  const told = await changeReach(file => {
    const next = { ...file.told, [peer.peerId]: { address, at: new Date().toISOString() } };
    return { file: { ...file, told: next }, result: next };
  });
  shared().toldFailures.delete(address);
  shared().toldVerified.add(address);
  publishTold(told);
  return { address };
}

/** Offers the told addresses that still reach this machine (also after a restart) and drops the ones that stopped. */
export async function checkToldAddresses(): Promise<void> {
  const file = await readReach();
  const { toldFailures: failures, toldVerified: verified } = shared();
  const gone: string[] = [];
  await Promise.all(Object.entries(file.told ?? {}).map(async ([teller, entry]) => {
    const check = await reachesThisMachine(entry.address);
    if (check.ok) {
      failures.delete(entry.address);
      verified.add(entry.address);
      return;
    }
    verified.delete(entry.address);
    const count = (failures.get(entry.address) ?? 0) + 1;
    failures.set(entry.address, count);
    if (count >= TOLD_CHECK_FAILURES) gone.push(teller);
  }));
  publishTold(file.told);
  if (gone.length === 0) return;
  const told = await changeReach(current => {
    const next = Object.fromEntries(Object.entries(current.told ?? {}).filter(([teller]) => !gone.includes(teller)));
    return { file: { ...current, told: next }, result: next };
  });
  publishTold(told);
}

/** Forgets what was pending (tests). */
export function forgetAddressNotices(): void {
  const state = shared();
  state.pending.clear();
  state.toldFailures.clear();
  state.toldVerified.clear();
  state.again = false;
}

