import { randomBytes } from 'node:crypto';
import type {
  FleetCardPower, FleetLinkRecord, FleetMachineCard, FleetProblem, FleetReachCardAnswer, FleetReachCardNoticeResult, FleetScope,
} from '@/shared/types/fleet';
import { createLogger } from '@/utils/logger';
import { encryptedHomeAddress, fleetAddressKind } from './addressKinds';
import { sameOffer, setAdvertisedAddresses, setAdvertisedPower, setEncryptedSetAddresses } from './advertised';
import { checkChallengeAnswer } from './challenge';
import { FleetError, problemFrom } from './errors';
import { recordFleetEvent } from './events';
import { fleetAddress, getThisMachine, isValidCard, thisMachineAddresses } from './identity';
import { knownAddresses, linkAddresses } from './inbox';
import type { FleetPrincipal } from './internalAuth';
import { getLink, linkName, listLinks, updateLink } from './links';
import { patientFetch, type FleetFetch } from './patientFetch';
import { changeReach, readReach } from './reachStore';
import { forgetRoutes } from './routes';
import { SCOPE_NAMES } from './scopes';
import { installState } from './store';
import { CARD_PATH, REACH_CARD_PATH } from './wire';

const log = createLogger('backend/services/fleet/addressNotices');

/**
 * Telling linked machines where this one is (docs/features/fleet.md, "Routes between machines"). When this
 * machine's addresses change (a new tunnel address, another home-network address, a cloud machine woken on a new
 * address), every linked machine gets the new signed card through `POST /api/fleet/reach/card`, as a signed fleet
 * call, so it reaches them by any route that works. A machine that is away gets it when it can be reached again.
 * A cloud machine cannot see its own provider address (a Modal sandbox gets a new one on every start), so the
 * machine that manages it tells it with `POST /api/fleet/reach/address`, and it checks the address reaches itself.
 * The same call tells it when it sleeps when idle; it says so on its card, so every linked machine keeps its open
 * line there only while it uses it.
 */

export const REACH_ADDRESS_PATH = '/api/fleet/reach/address';
const NOTICE_TIMEOUT_MS = 15_000;
const NOTICE_BACKOFF_MS = [30_000, 60_000, 2 * 60_000, 5 * 60_000, 10 * 60_000];
const CHECK_TIMEOUT_MS = 10_000;
/** An address that worked stays on the card until it failed this often in a row: the computer may just have woken up. */
const CHECK_FAILURES = 3;

interface Pending {
  failures: number;
  /** In the time of `performance.now()`. */
  nextAt: number;
  problem?: FleetProblem;
}

interface NoticeState {
  pending: Map<string, Pending>;
  running?: Promise<void>;
  again: boolean;
  /** How often in a row an address of this machine did not answer. */
  addressFailures: Map<string, number>;
  /** The addresses that count as reaching this machine. */
  verifiedAddresses: Set<string>;
  fetcher?: typeof fetch;
}

const shared = (): NoticeState => installState<NoticeState>('address-notices', () => ({ pending: new Map(), again: false, addressFailures: new Map(), verifiedAddresses: new Set() }));
const transport = (): FleetFetch => shared().fetcher ?? patientFetch;

/** Lets tests answer the address checks without a network. */
export function setNoticeTransportForTests(fetcher: typeof fetch | undefined): void {
  shared().fetcher = fetcher;
}

const powerKey = (power: FleetCardPower | undefined): string => (power ? `${power.mode}/${power.idleMinutes}` : '');

/** What linked machines must hear about when it changes: the addresses, how the machine sleeps, and its name. */
const noticeKey = (card: FleetMachineCard): string => [
  card.addresses.join(' '), ...(card.encryptedAddresses?.length ? [`encrypted=${card.encryptedAddresses.join(' ')}`] : []), ...(card.power ? [`power=${powerKey(card.power)}`] : []), `name=${card.name}`,
].join(' ');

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
  const key = noticeKey(signed.card);
  const file = await readReach();
  const delivered = file.delivered ?? {};
  const toldMachines = file.toldMachines ?? {};
  const toldPowers = file.toldPowers ?? {};
  const done: Record<string, string> = {};
  const told: Record<string, string> = {};
  const toldPower: Record<string, string> = {};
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
    const managedPower = link.managed ? powerKey({ mode: link.managed.power, idleMinutes: link.managed.idleMinutes }) : '';
    const powerNotice = `power:${link.machineId}`;
    if (link.managed && toldPowers[link.machineId] !== managedPower && due(powerNotice, now)) {
      try {
        await noticeOnce(link, REACH_ADDRESS_PATH, { power: { mode: link.managed.power, idleMinutes: link.managed.idleMinutes } });
        toldPower[link.machineId] = managedPower;
        shared().pending.delete(powerNotice);
      } catch (error) {
        if (failed(powerNotice, error, now)) toldPower[link.machineId] = managedPower;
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
  const added = [done, told, toldPower].some(record => Object.keys(record).length > 0);
  if (added || stale(file.delivered) || stale(file.toldMachines) || stale(file.toldPowers)) {
    await changeReach(current => {
      const keep = (record: Record<string, string> | undefined, more: Record<string, string>) =>
        Object.fromEntries(Object.entries({ ...record, ...more }).filter(([id]) => active.has(id)));
      return {
        file: {
          ...current, delivered: keep(current.delivered, done), toldMachines: keep(current.toldMachines, told), toldPowers: keep(current.toldPowers, toldPower),
        },
        result: undefined,
      };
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
      await sweep(performance.now()).catch(error => log.warn('Could not tell linked machines about this machine\'s addresses', error));
    } while (state.again);
  })().finally(() => { state.running = undefined; });
  state.running = run;
  return run;
}

/** How many linked machines have not heard about this machine's newest addresses yet, and the last problem telling them. */
export async function noticeBacklog(): Promise<{ pending: number; problem?: FleetProblem }> {
  const [links, signed, file] = await Promise.all([listLinks(), getThisMachine(), readReach()]);
  const key = noticeKey(signed.card);
  const pending = links.filter(link => (file.delivered ?? {})[link.machineId] !== key).length;
  const last = [...shared().pending.values()].filter(entry => entry.problem).sort((a, b) => b.nextAt - a.nextAt)[0];
  return { pending, ...(last?.problem ? { problem: last.problem } : {}) };
}

// ---------- The receiving side ----------

function needPeer(principal: FleetPrincipal | null, scope: FleetScope): FleetPrincipal {
  if (!principal) {
    throw FleetError.of('SCOPE_DENIED', 'Only a connected machine can send this.', { action: 'Connect the machines on the page Machines first.' });
  }
  if (!principal.scopes.includes(scope) && !principal.scopes.includes('impersonate')) {
    throw FleetError.of('SCOPE_DENIED', `This connection does not allow "${SCOPE_NAMES[scope]}" on this machine.`, { action: `Allow "${SCOPE_NAMES[scope]}" for that machine on the page Machines.` });
  }
  return principal;
}

/** A home-network address is on the card as every FLUJO can use it. It is called encrypted where the card offers that. */
function addressesAsUsed({ addresses, encryptedAddresses = [] }: FleetMachineCard): string[] {
  return addresses.map(address => encryptedAddresses.find(encrypted => encrypted === encryptedHomeAddress(address)) ?? address);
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
  if (!link) throw FleetError.of('NOT_LINKED', 'This machine is not connected with the machine that called.', { detail: peer.peerId });
  if (card.publicKey !== link.card.publicKey) {
    throw FleetError.of('SIGNATURE_REJECTED', 'This card has another key than the connected machine.', { action: 'Connect the two machines again on the page Machines.' });
  }
  const sameAddresses = card.addresses.length === link.card.addresses.length && card.addresses.every((address, index) => address === link.card.addresses[index]);
  if (sameOffer(card, link.card) && card.name === link.card.name && card.flujoVersion === link.card.flujoVersion) return { updated: false };
  const updated = await updateLink(peer.peerId, current => ({
    ...current,
    card,
    ...(current.learnedAddresses ? { learnedAddresses: current.learnedAddresses.filter(address => !card.addresses.includes(address)) } : {}),
  }));
  forgetRoutes(peer.peerId, linkAddresses(updated));
  if (!sameAddresses) {
    recordFleetEvent({
      kind: 'machine.state', machineId: peer.peerId,
      text: card.addresses.length > 0 ? `${linkName(updated)} can now be reached at ${addressesAsUsed(card).join(', ')}` : `${linkName(updated)} has no address of its own now`,
    });
  }
  return { updated: true };
}

/** `GET /api/fleet/reach/card`: this machine's signed card, and the addresses it knows for `?machineId=`. */
export async function reachCardAnswer(machineId: string | null): Promise<FleetReachCardAnswer> {
  const signed = await getThisMachine();
  if (!machineId) return signed;
  const link = await getLink(machineId);
  return { ...signed, ...(link ? { known: { machineId, addresses: knownAddresses(link) } } : {}) };
}

/** `ownKey`: without a public certificate, whoever answers proves that it is this machine with the machine's own key. */
async function reachesThisMachine(address: string, { ownKey = false } = {}): Promise<{ ok: true } | { ok: false; detail: string }> {
  const signed = await getThisMachine();
  const nonce = randomBytes(18).toString('base64url');
  try {
    const response = await transport()(`${address}${CARD_PATH}?challenge=${nonce}&address=${encodeURIComponent(address)}`, {
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS), cache: 'no-store', ...(ownKey ? { peerKey: signed.card.publicKey } : {}),
    });
    const verdict = checkChallengeAnswer(await response.json().catch(() => null), signed.card, nonce, address);
    return verdict.ok ? { ok: true } : { ok: false, detail: verdict.detail };
  } catch (error) {
    return { ok: false, detail: `${address}: ${(error as { cause?: { message?: string } })?.cause?.message ?? (error instanceof Error ? error.message : String(error))}` };
  }
}

/** Checks an address of this machine again and answers how often in a row it has failed now. */
async function checkAgain(address: string, options?: { ownKey?: boolean }): Promise<number> {
  const { addressFailures, verifiedAddresses } = shared();
  const { ok } = await reachesThisMachine(address, options);
  const failures = ok ? 0 : (addressFailures.get(address) ?? 0) + 1;
  addressFailures.set(address, failures);
  if (ok) verifiedAddresses.add(address);
  else if (failures >= CHECK_FAILURES) verifiedAddresses.delete(address);
  return failures;
}

/** Offers the told addresses that reach this machine. */
function publishTold(told: Record<string, { address: string }> | undefined): void {
  const verified = shared().verifiedAddresses;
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
  shared().addressFailures.delete(address);
  shared().verifiedAddresses.add(address);
  publishTold(told);
  return { address };
}

function cardPower(value: unknown): FleetCardPower {
  const power = value as Partial<FleetCardPower> | null;
  const minutes = power?.idleMinutes;
  if (!power || (power.mode !== 'always-on' && power.mode !== 'sleep-when-idle') || !Number.isSafeInteger(minutes) || (minutes as number) < 1) {
    throw FleetError.of('INVALID_REQUEST', 'Send the power mode ("always-on" or "sleep-when-idle") and the idle minutes (1 or more).');
  }
  return { mode: power.mode, idleMinutes: minutes as number };
}

/**
 * The machine that manages this one says how it set it to run. A machine that sleeps when idle says so on its card,
 * so the other linked machines keep their open line on it only while they use it.
 */
export async function acceptToldPower(principal: FleetPrincipal | null, body: Record<string, unknown>): Promise<{ power: FleetCardPower }> {
  const peer = needPeer(principal, 'operate');
  const power = cardPower(body.power);
  await changeReach(file => ({ file: { ...file, toldPower: { ...power, by: peer.peerId, at: new Date().toISOString() } }, result: undefined }));
  setAdvertisedPower(power);
  return { power };
}

/** `POST /api/fleet/reach/address {address?, power?}`: what the machine that manages this one tells it. */
export async function acceptManagerNotice(principal: FleetPrincipal | null, body: Record<string, unknown>): Promise<{ address?: string; power?: FleetCardPower }> {
  if (body.address === undefined && body.power === undefined) {
    throw FleetError.of('INVALID_REQUEST', 'Send the provider address ("address"), the power mode ("power"), or both.');
  }
  return {
    ...(body.address !== undefined ? await acceptToldAddress(principal, body) : {}),
    ...(body.power !== undefined ? await acceptToldPower(principal, body) : {}),
  };
}

/** Says on the card how the machine that manages this one set it to run, while that machine is still linked. */
async function publishPower(told: { by: string } & FleetCardPower | undefined): Promise<void> {
  setAdvertisedPower(told && await getLink(told.by) ? told : undefined);
}

/**
 * A home-network address a person set (FLUJO_FLEET_PUBLIC_URL) may be written with `http://` although this machine
 * answers encrypted there, too: then the card offers it that way, so keys, logins and screens can travel.
 */
export async function checkSetAddresses(): Promise<void> {
  const addresses = [...new Set(thisMachineAddresses().filter(address => fleetAddressKind(address) === 'network').map(encryptedHomeAddress))];
  await Promise.all(addresses.map(address => checkAgain(address, { ownKey: true })));
  setEncryptedSetAddresses(addresses.filter(address => shared().verifiedAddresses.has(address)));
}

/** Offers the told addresses that still reach this machine (also after a restart) and drops the ones that stopped. */
export async function checkToldAddresses(): Promise<void> {
  const file = await readReach();
  await publishPower(file.toldPower);
  const gone: string[] = [];
  await Promise.all(Object.entries(file.told ?? {}).map(async ([teller, entry]) => {
    if (await checkAgain(entry.address) >= CHECK_FAILURES) gone.push(teller);
  }));
  publishTold(file.told);
  if (gone.length === 0) return;
  const told = await changeReach(current => {
    const next = Object.fromEntries(Object.entries(current.told ?? {}).filter(([teller]) => !gone.includes(teller)));
    return { file: { ...current, told: next }, result: next };
  });
  publishTold(told);
}
