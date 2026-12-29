import {
  FLEET_SCOPES, OWN_DEVICE_SCOPES, type FleetIntroducer, type FleetInvite, type FleetLinkPreview, type FleetLinkRecord, type FleetLinkRequest,
  type FleetMachineCard,
  type FleetPairRequest, type FleetPairResponse, type FleetProblem, type FleetScope,
} from '@/shared/types/fleet';
import { createLogger } from '@/utils/logger';
import { tellChangeEverywhere } from '@/utils/workspaceChanges';
import { encryptedHomeAddress, isPlainHomeAddress } from './addressKinds';
import { FleetError, problemFrom } from './errors';
import { canonicalJson, sameText, sha256Hex } from './encoding';
import { recordFleetEvent } from './events';
import { fingerprint, getThisMachine, isMachineId, isValidCard } from './identity';
import { endInboxForPeer } from './inbox';
import { clearLinkRemoved, markLinkRemoved, takeIntroductionInvite } from './introductionStore';
import { acceptInviteProof, createInvite as createInviteCode, pairProof, parseInviteLink, registerJoinInvite } from './invites';
import { linkName, mutateLinks, readAllLinks, REVOKED_KEEP_MS } from './linkStore';
import { patientFetch, type FleetFetch } from './patientFetch';
import { forgetRelayTokens } from './relayTokens';
import { CARD_PATH, PAIR_PATH, problemInBody, RELINK_PATH, UNLINK_PATH } from './wire';

/** Owner: #1883 (fleet core). The link store and pairing; these signatures are the contract other parts build on. */

const log = createLogger('backend/services/fleet/links');
const PAIR_TIMEOUT_MS = 20_000;
const PREVIEW_TIMEOUT_MS = 15_000;
const UNLINK_NOTICE_TIMEOUT_MS = 8_000;

interface LinksGlobals { fetcher?: FleetFetch }
const globals = globalThis as typeof globalThis & { __flujoFleetLinks?: LinksGlobals };
const shared = (): LinksGlobals => (globals.__flujoFleetLinks ??= {});
const transport = (): FleetFetch => shared().fetcher ?? patientFetch;

/** Lets tests pair two in-process machines without a network. */
export function setPairingTransportForTests(fetcher: typeof fetch | undefined): void {
  shared().fetcher = fetcher;
}

function checkScopes(scopes: unknown, what: string): FleetScope[] {
  if (!Array.isArray(scopes) || scopes.some(scope => !(FLEET_SCOPES as readonly unknown[]).includes(scope))) {
    throw FleetError.of('INVALID_REQUEST', `${what} are a list of: ${FLEET_SCOPES.join(', ')}.`);
  }
  return [...new Set(scopes as FleetScope[])];
}

export { linkName };

/**
 * Why an invite without an address cannot be used, and the real next step: the machine that made it turns on a way
 * to be reached and makes a new invite. Between two home computers that is the home-network setting.
 */
function noAddressProblem(): FleetError {
  return FleetError.of('PEER_UNREACHABLE', 'The invite carries no address this machine can call.', {
    detail: 'The machine that made the invite had no way to be reached turned on when it made it.',
    action: 'On the machine that made the invite, open Machines and turn on "In the home network" '
      + '(or Tailscale on both machines, in the same tailnet, or a Cloudflare tunnel there), then make a new invite and paste that one here. '
      + 'Or make an invite here and paste it there.',
  });
}

/** Active links (removed ones are left out unless asked for). */
export async function listLinks(options: { includeRevoked?: boolean } = {}): Promise<FleetLinkRecord[]> {
  const links = await readAllLinks();
  return options.includeRevoked ? links : links.filter(link => !link.revokedAt);
}

/** The active link to `machineId`, or null (also for a removed link unless asked for). */
export async function getLink(machineId: string, options: { includeRevoked?: boolean } = {}): Promise<FleetLinkRecord | null> {
  const link = (await readAllLinks()).find(entry => entry.machineId === machineId) ?? null;
  return link && (!link.revokedAt || options.includeRevoked) ? link : null;
}

export async function createInvite(
  options: { address?: string; ttlMinutes?: number; scopes?: FleetScope[]; introduction?: boolean } = {},
): Promise<FleetInvite> {
  return createInviteCode(options);
}

function upsert(links: FleetLinkRecord[], next: FleetLinkRecord): FleetLinkRecord[] {
  const now = Date.now();
  const kept = links.filter(link => link.machineId !== next.machineId
    && !(link.revokedAt && now - Date.parse(link.revokedAt) > REVOKED_KEEP_MS));
  return [...kept, next];
}

/**
 * Who introduced a link that is made again while it still exists (two FLUJOs introduced the same two machines at the
 * same moment): the one with the lower machine id, so both machines name the same introducer and its "forget" works
 * on both. A link the person made by hand stays the person's own.
 */
function keptIntroducer(previous: FleetLinkRecord | undefined, offered: FleetIntroducer | undefined): FleetIntroducer | undefined {
  if (!offered || !previous || previous.revokedAt) return offered;
  if (!previous.introducedBy) return undefined;
  return previous.introducedBy.machineId <= offered.machineId ? previous.introducedBy : offered;
}

const changeLinks: typeof mutateLinks = async change => {
  const result = await mutateLinks(change);
  tellChangeEverywhere('fleet');
  return result;
};

async function storeLink(next: Omit<FleetLinkRecord, 'pairedAt'>): Promise<FleetLinkRecord> {
  const { link, dropped } = await changeLinks(links => {
    const previous = links.find(link => link.machineId === next.machineId);
    const { introducedBy: offered, ...fields } = next;
    const introducedBy = keptIntroducer(previous, offered);
    const record: FleetLinkRecord = {
      ...fields,
      pairedAt: new Date().toISOString(),
      ...(introducedBy ? { introducedBy } : {}),
      ...(previous?.loginHomes && !next.loginHomes ? { loginHomes: previous.loginHomes } : {}),
      ...(previous?.managed && !next.managed ? { managed: previous.managed } : {}),
      ...(previous?.localName && !next.localName ? { localName: previous.localName } : {}),
    };
    const kept = upsert(links, record);
    return { links: kept, result: { link: record, dropped: links.filter(old => !kept.some(({ machineId }) => machineId === old.machineId)) } };
  });
  for (const { machineId } of dropped) await forgetRelayTokens(machineId);
  if (!link.introducedBy) await clearLinkRemoved(link.machineId).catch(error => log.warn(`Could not note that ${link.machineId} was linked by hand`, error));
  return link;
}

function errorWords(error: unknown): string {
  return error instanceof Error ? (error.cause instanceof Error ? error.cause.message : error.message) : String(error);
}

/** Reads the signed card at `address`, which must be the one of the machine that created the invite. */
async function readInvitingCard(machineId: string, address: string): Promise<FleetMachineCard> {
  let response: Response;
  try {
    response = await transport()(`${address}${CARD_PATH}`, { signal: AbortSignal.timeout(PREVIEW_TIMEOUT_MS), cache: 'no-store' });
  } catch (error) {
    throw FleetError.of('PEER_UNREACHABLE', 'The other machine cannot be reached at the address in the invite.', {
      detail: `${address}: ${errorWords(error)}`,
      action: 'Check that FLUJO is running there and the address is right.',
    });
  }
  const textBody = await response.text();
  if (!response.ok) {
    throw FleetError.of('PEER_REFUSED', 'The address in the invite did not answer as a FLUJO.', {
      detail: `${response.status}: ${textBody.replace(/\s+/g, ' ').slice(0, 300)}`,
      action: response.status === 404 ? 'Update FLUJO on the other machine; older versions cannot connect.' : 'Check the address in the invite.',
    });
  }
  let signed: { card?: unknown; signature?: unknown } | null = null;
  try { signed = JSON.parse(textBody) as { card?: unknown; signature?: unknown }; } catch { signed = null; }
  if (!signed || !isValidCard(signed.card, signed.signature) || signed.card.machineId !== machineId) {
    throw FleetError.of('SIGNATURE_REJECTED', 'The machine at that address is not the one that created the invite.', {
      detail: `Expected ${machineId} at ${address}.`,
      action: 'Make sure the invite was copied from the right machine and its address is right.',
    });
  }
  return signed.card;
}

/**
 * What a pasted invite leads to, before linking (`POST /api/fleet/links/preview`): the inviting machine's signed card
 * is read from the invite's address and must be that machine's, so the person can compare the four words first.
 * Only the card is read: the invite is not used up and nothing is linked.
 */
export async function previewInvite(text: string): Promise<FleetLinkPreview> {
  const invite = parseInviteLink(text);
  const me = await getThisMachine();
  if (invite.machineId === me.card.machineId) {
    throw FleetError.of('SELF_LINK', 'This invite was created on this FLUJO.', { action: 'On the other machine, open Machines, choose "Add a machine", then "Paste an invitation".' });
  }
  if (!invite.address) throw noAddressProblem();
  const card = await readInvitingCard(invite.machineId, invite.address);
  return {
    machineId: card.machineId, address: invite.address, fingerprint: fingerprint(card.publicKey),
    name: card.name, kind: card.kind, flujoVersion: card.flujoVersion,
  };
}

/**
 * A proxy in front of a machine (RunPod's, for one) answers an empty 404 while nothing serves the address, for
 * example while the machine restarts. A FLUJO always says something, so an empty 404 is no FLUJO's refusal.
 */
export function servedByNobody(status: number, body: string): boolean {
  return status === 404 && body.trim() === '';
}

/**
 * Where to send the pairing request. An invite names the plain home-network address, which every FLUJO can use; the
 * card there, signed by the machine the invite names, says whether it also answers encrypted.
 */
async function pairingRoute(machineId: string, address: string): Promise<{ address: string; peerKey?: string }> {
  if (!isPlainHomeAddress(address)) return { address };
  const card = await readInvitingCard(machineId, address);
  const encrypted = encryptedHomeAddress(address);
  return card.encryptedAddresses?.includes(encrypted) ? { address: encrypted, peerKey: card.publicKey } : { address };
}

/** How a linked machine is named in an event: with the FLUJO that introduced it, when one did. */
function linkedText(link: FleetLinkRecord): string {
  return link.introducedBy ? `Connected with ${linkName(link)}, introduced by ${link.introducedBy.name}` : `Connected with ${linkName(link)}`;
}

/**
 * Links this machine with the one that created `request.invite`: calls its `POST /api/fleet/protocol/pair` with this
 * machine's card and a proof of the invite code, checks the other side's proof and card, and stores the link.
 * `introducedBy` is set only by an introduction (introductions.ts), never from the page.
 */
export async function linkWithInvite(request: FleetLinkRequest & { managed?: FleetLinkRecord['managed']; introducedBy?: FleetIntroducer }): Promise<FleetLinkRecord> {
  const invite = parseInviteLink(request.invite);
  const me = await getThisMachine();
  if (invite.machineId === me.card.machineId) {
    throw FleetError.of('SELF_LINK', 'This invite was created on this FLUJO.', { action: 'On the other machine, open Machines, choose "Add a machine", then "Paste an invitation".' });
  }
  const address = invite.address ?? request.managed?.url;
  if (!address) throw noAddressProblem();
  const granted = request.scopes === undefined ? [...OWN_DEVICE_SCOPES] : checkScopes(request.scopes, 'Scopes');
  const cardJson = canonicalJson(me.card);
  const pair: FleetPairRequest = {
    card: me.card,
    cardSignature: me.signature,
    scopesGranted: granted,
    proof: pairProof(invite.code, cardJson, invite.machineId),
    targetMachineId: invite.machineId,
  };
  const route = await pairingRoute(invite.machineId, address);
  let response: Response;
  try {
    response = await transport()(`${route.address}${PAIR_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(pair),
      signal: AbortSignal.timeout(PAIR_TIMEOUT_MS),
      cache: 'no-store',
      peerKey: route.peerKey,
    });
  } catch (error) {
    throw FleetError.of('PEER_UNREACHABLE', 'The other machine cannot be reached at the address in the invite.', {
      detail: `${address}: ${errorWords(error)}`,
      action: 'Check that FLUJO is running there and the address is right, then paste the invite again.',
    });
  }
  const text = await response.text();
  let body: unknown = null;
  try { body = JSON.parse(text); } catch { body = null; }
  if (!response.ok) {
    const problem = problemInBody(body);
    if (problem) throw new FleetError(problem);
    if (servedByNobody(response.status, text)) {
      throw FleetError.of('PEER_UNREACHABLE', 'The other machine is not answering at its address right now.', {
        detail: `${address}: ${response.status} with an empty answer, so nothing serves that address at the moment.`,
        action: 'Check that FLUJO is running there, then try again.',
      });
    }
    throw FleetError.of('PEER_REFUSED', 'The other machine refused the connection.', {
      detail: `${response.status}: ${text.replace(/\s+/g, ' ').slice(0, 300)}`,
      action: response.status === 404 ? 'Update FLUJO on the other machine; older versions cannot connect.' : undefined,
    });
  }
  const answer = body as Partial<FleetPairResponse> | null;
  if (!answer || !isValidCard(answer.card, answer.cardSignature) || answer.card.machineId !== invite.machineId) {
    throw FleetError.of('SIGNATURE_REJECTED', 'The machine that answered is not the one that created the invite.', {
      detail: `Expected ${invite.machineId}.`,
      action: 'Make sure the invite was copied from the right machine and its address is right.',
    });
  }
  const expected = pairProof(invite.code, canonicalJson(answer.card), me.card.machineId);
  if (typeof answer.proof !== 'string' || !sameText(expected, answer.proof)) {
    throw FleetError.of('SIGNATURE_REJECTED', 'The other machine could not prove it holds this invite.', {
      action: 'Create a new invite on the other machine and paste it again.',
    });
  }
  const held = checkScopes(answer.scopesGranted ?? [], 'The other machine\'s scopes');
  const link = await storeLink({
    machineId: answer.card.machineId,
    card: answer.card,
    scopesGranted: granted,
    scopesHeld: held,
    lastSeenAt: new Date().toISOString(),
    lastRoute: 'direct',
    ...(invite.address ? { address: invite.address } : {}),
    ...(request.managed ? { managed: request.managed } : {}),
    ...(request.name?.trim() ? { localName: request.name.trim().slice(0, 64) } : {}),
    ...(request.introducedBy ? { introducedBy: request.introducedBy } : {}),
  });
  recordFleetEvent({ kind: 'machine.linked', machineId: link.machineId, text: linkedText(link) });
  return link;
}

/** The other half of pairing, behind `POST /api/fleet/protocol/pair`. */
export async function acceptPairRequest(value: unknown): Promise<FleetPairResponse> {
  const request = value as Partial<FleetPairRequest> | null;
  if (!request || typeof request.proof !== 'string' || !isMachineId(request.targetMachineId)) {
    throw FleetError.of('INVALID_REQUEST', 'This link request is not complete.');
  }
  const me = await getThisMachine();
  if (request.targetMachineId !== me.card.machineId) {
    throw FleetError.of('INVITE_INVALID', 'This invite belongs to another machine.', {
      detail: `The invite is for ${request.targetMachineId}; this is ${me.card.machineId}.`,
      action: 'Check the address in the invite.',
    });
  }
  if (!isValidCard(request.card, request.cardSignature)) {
    throw FleetError.of('SIGNATURE_REJECTED', 'The machine asking to link sent a card that is not signed by its own key.');
  }
  const card = request.card;
  if (card.machineId === me.card.machineId) {
    throw FleetError.of('SELF_LINK', 'This invite was created on this FLUJO.', { action: 'On the other machine, open Machines, choose "Add a machine", then "Paste an invitation".' });
  }
  const held = checkScopes(request.scopesGranted ?? [], 'Scopes');
  const cardJson = canonicalJson(card);
  await registerJoinInvite().catch(() => 'none');
  const accepted = await acceptInviteProof(request.proof, code => pairProof(code, cardJson, me.card.machineId));
  const introduction = await takeIntroductionInvite(sha256Hex(accepted.code));
  if (introduction && introduction.meantFor !== card.machineId) {
    throw FleetError.of('INVITE_INVALID', 'This invite was made for another machine.', {
      detail: `It was made for ${introduction.meantFor} when ${introduction.introducedBy.name} introduced the two; ${card.machineId} used it.`,
      action: 'Nothing to do: the FLUJO that introduces your machines makes a new one.',
    });
  }
  const granted = accepted.scopes ?? [...OWN_DEVICE_SCOPES];
  const hints = introduction?.addresses?.filter(address => !card.addresses.includes(address)) ?? [];
  const link = await storeLink({
    machineId: card.machineId, card, scopesGranted: granted, scopesHeld: held, lastSeenAt: new Date().toISOString(),
    ...(introduction ? { introducedBy: introduction.introducedBy } : {}),
    ...(hints.length > 0 ? { learnedAddresses: hints } : {}),
  });
  recordFleetEvent({
    kind: 'machine.linked', machineId: link.machineId,
    text: accepted.kind === 'join' ? `Connected with ${linkName(link)}, which created this machine` : linkedText(link),
  });
  return { card: me.card, cardSignature: me.signature, scopesGranted: granted, proof: pairProof(accepted.code, canonicalJson(me.card), card.machineId) };
}

export async function updateLink(machineId: string, change: (link: FleetLinkRecord) => FleetLinkRecord): Promise<FleetLinkRecord> {
  return changeLinks(links => {
    const index = links.findIndex(link => link.machineId === machineId && !link.revokedAt);
    if (index === -1) throw FleetError.of('NOT_LINKED', 'This machine is not connected.', { detail: machineId });
    const next = change(structuredClone(links[index]));
    if (next.machineId !== machineId || next.card.machineId !== machineId || next.card.publicKey !== links[index].card.publicKey) {
      throw FleetError.of('INTERNAL', 'A link cannot change which machine it is for.');
    }
    const updated = [...links];
    updated[index] = next;
    return { links: updated, result: next };
  });
}

interface Ending {
  by: 'here' | 'there';
  byPerson?: boolean;
  gone?: boolean;
  peerTold?: boolean;
}

/**
 * Marks the link removed (kept 30 days so the other machine hears "removed", not "unknown"). The models and tool
 * servers "use here" made for it stop working at once, and work again when the machine that ended the link takes it up
 * again. A link without an introduction mark (made by hand, or one the person removed) is noted for good, so no
 * introduction makes it again.
 */
async function revoke(machineId: string, options: Ending): Promise<FleetLinkRecord | null> {
  const removed = await changeLinks<FleetLinkRecord | null>(links => {
    const now = new Date().toISOString();
    let revoked: FleetLinkRecord | null = null;
    const next = links.map(link => {
      if (link.machineId !== machineId || link.revokedAt) return link;
      const { introducedBy, scopesGranted, scopesHeld, ...rest } = link;
      const { by, peerTold = true } = options;
      revoked = {
        ...rest, ...(introducedBy && !options.byPerson ? { introducedBy } : {}), revokedAt: now, scopesGranted: [], scopesHeld: [],
        ...(options.gone ? {} : { ended: { by, peerTold, scopesGranted, scopesHeld, ...(introducedBy ? { introducedBy } : {}) } }),
      };
      return revoked;
    });
    return { links: next, result: revoked };
  });
  if (options.gone) await forgetRelayTokens(machineId);
  if (removed && !removed.introducedBy && !options.gone) {
    await markLinkRemoved(machineId, removed.revokedAt).catch(error => log.warn(`Could not note that the link with ${machineId} was removed`, error));
  }
  if (removed) {
    endInboxForPeer(machineId);
    const [{ endOutgoingForPeer }, { endIncomingRpcFrom }, { stopWorkOfPeer }] = await Promise.all([
      import('./client'),
      import('./protocol'),
      import('@/app/v1/responses/cancelResponse'),
    ]);
    endOutgoingForPeer(machineId);
    endIncomingRpcFrom(machineId);
    await stopWorkOfPeer(machineId).catch(error => log.warn(`Could not stop work running for ${machineId}`, error));
  }
  return removed;
}

/**
 * Removes the link. The other machine is told first (best effort, a few seconds at most), unless it is `gone` (it
 * was deleted); the link is removed here either way, and `peerTold` with `problem` says whether the other machine
 * heard it. The machines this FLUJO introduced it to are told to forget it too (introductions.ts). A link removed
 * here by the person (not `forgottenForIntroducer`) loses its introduction mark, so no introduction makes it again.
 */
export async function unlink(
  machineId: string,
  options: { gone?: boolean; forgottenForIntroducer?: boolean } = {},
): Promise<{ peerTold: boolean; problem?: FleetProblem }> {
  const link = await getLink(machineId);
  if (!link) throw FleetError.of('NOT_LINKED', 'This machine is not connected.', { detail: machineId });
  let peerTold = false;
  let problem: FleetProblem | undefined;
  if (!options.gone) {
    try {
      const { fleetFetch } = await import('./client');
      const response = await fleetFetch(machineId, UNLINK_PATH, { method: 'POST', timeoutMs: UNLINK_NOTICE_TIMEOUT_MS, background: true });
      await response.body?.cancel();
      peerTold = response.ok;
      if (!response.ok) problem = problemFrom(FleetError.of('PEER_REFUSED', 'The other machine did not confirm the removal.', { detail: `${response.status}` }));
    } catch (error) {
      problem = problemFrom(error);
    }
  }
  try {
    const { noteMachineRemoved } = await import('./introductions');
    await noteMachineRemoved(machineId, Boolean(options.gone));
  } catch (error) {
    log.warn(`Could not note which machines must forget ${machineId}`, error);
  }
  await revoke(machineId, { by: 'here', byPerson: !options.forgottenForIntroducer && !options.gone, gone: options.gone, peerTold });
  recordFleetEvent({
    kind: 'machine.unlinked', machineId,
    text: peerTold || options.gone ? `Disconnected from ${linkName(link)}` : `Disconnected from ${linkName(link)}, which has not heard of it`,
    ...(problem ? { problem } : {}),
  });
  return { peerTold, ...(problem ? { problem } : {}) };
}

/** The other machine removed the link: remove it here too (an introduction may only make it again when that machine agrees). */
export async function acceptUnlinkNotice(link: FleetLinkRecord): Promise<void> {
  const removed = await revoke(link.machineId, { by: 'there' });
  if (removed) recordFleetEvent({ kind: 'machine.unlinked', machineId: link.machineId, text: `${linkName(link)} disconnected this FLUJO` });
}

/** The link as it was before one of the two machines ended it. */
function takeUp(machineId: string, agreed: boolean): Promise<FleetLinkRecord | null> {
  return changeLinks<FleetLinkRecord | null>(links => {
    let back: FleetLinkRecord | null = null;
    const next = links.map(link => {
      if (link.machineId !== machineId || !link.revokedAt || !link.ended) return link;
      const { revokedAt: _over, ended, ...rest } = link;
      const { scopesGranted, scopesHeld, introducedBy } = ended;
      back = { ...rest, scopesGranted, scopesHeld, ...(introducedBy ? { introducedBy } : {}), ...(agreed ? {} : { ended }) };
      return back;
    });
    return { links: next, result: back };
  });
}

/** Nobody has to forget the machine any more, and introductions treat it like any other again. */
async function takeBackRemoval(machineId: string): Promise<void> {
  await clearLinkRemoved(machineId);
  const { noteMachineBack } = await import('./introductions');
  await noteMachineBack(machineId);
}

/** Asks a machine that was disconnected here whether it wants to be connected again. False: it is away. */
async function askToAgree(link: FleetLinkRecord, background: boolean): Promise<boolean> {
  const { machineId, ended } = link;
  const { fleetFetch } = await import('./client');
  let refusal: FleetError | undefined;
  let held: FleetScope[] | undefined;
  try {
    const response = await fleetFetch(machineId, RELINK_PATH, { method: 'POST', timeoutMs: PAIR_TIMEOUT_MS, background });
    const answer = await response.json().catch(() => undefined) as { scopesGranted?: unknown } | undefined;
    if (response.ok) held = checkScopes(answer?.scopesGranted, 'The other machine\'s scopes');
    else refusal = FleetError.of('PEER_REFUSED', `${linkName(link)} does not know the way back.`, { detail: `${response.status}` });
  } catch (error) {
    if (!(error instanceof FleetError)) throw error;
    if (['PEER_UNREACHABLE', 'PEER_TIMEOUT', 'RELAY_FAILED'].includes(error.problem.code)) return false;
    refusal = error;
  }
  if (refusal && (ended?.peerTold || ['LINK_REVOKED', 'NOT_LINKED'].includes(refusal.problem.code))) {
    await changeLinks(links => ({
      links: links.map(({ ended: over, introducedBy, ...other }) => other.machineId === machineId
        ? { ...other, revokedAt: new Date().toISOString(), scopesGranted: [], scopesHeld: [] }
        : { ...other, ...(over ? { ended: over } : {}), ...(introducedBy ? { introducedBy } : {}) }),
      result: undefined,
    }));
    throw FleetError.of('PEER_REFUSED', `${linkName(link)} can only be connected again with an invitation.`, {
      detail: refusal.problem.message, action: 'Connect it with an invitation on the page Machines.',
    });
  }
  await takeBackRemoval(machineId);
  await updateLink(machineId, ({ ended: _agreed, ...current }) => ({ ...current, ...(held ? { scopesHeld: held } : {}) }));
  return true;
}

/**
 * Connects a machine again that was disconnected here, without an invitation. It has to agree, which it does as long as
 * nobody there ended the link. One that is away is connected as soon as it can be asked (`askMachinesThatAreComingBack`).
 */
export async function connectAgain(machineId: string): Promise<FleetLinkRecord> {
  const removed = await getLink(machineId, { includeRevoked: true });
  if (removed && !removed.revokedAt) return removed;
  const link = removed?.ended?.by === 'here' ? await takeUp(machineId, false) : null;
  if (!link) throw FleetError.of('NOT_LINKED', 'This machine can only be connected again with an invitation.', { detail: machineId });
  if (!await askToAgree(link, false)) await takeBackRemoval(machineId);
  recordFleetEvent({ kind: 'machine.linked', machineId, text: `Connected with ${linkName(link)} again` });
  return link;
}

/** Asks those that were away when they were connected again. Returns how many are still away. */
export async function askMachinesThatAreComingBack(): Promise<number> {
  const waiting = async () => (await listLinks()).filter(link => link.ended);
  for (const link of await waiting()) {
    await askToAgree(link, true).catch(error => log.warn(`${linkName(link)} was not connected again`, error));
  }
  return (await waiting()).length;
}

/** The machine that ended the link takes it up again. Returns what it may do here, as before. */
export async function acceptRelink(link: FleetLinkRecord): Promise<FleetScope[]> {
  const back = link.revokedAt ? await takeUp(link.machineId, true) : link;
  if (!back) throw FleetError.of('LINK_REVOKED', 'The link between these machines was removed.');
  if (back === link) return link.scopesGranted;
  await clearLinkRemoved(link.machineId);
  recordFleetEvent({ kind: 'machine.linked', machineId: link.machineId, text: `${linkName(link)} connected this FLUJO again` });
  return back.scopesGranted;
}

/** From now on a machine that was disconnected here can only come back with an invitation. */
export async function forgetDisconnected(machineId: string): Promise<void> {
  await changeLinks(links => ({
    links: links.map(({ ended, ...link }) => ({ ...link, ...(ended && link.machineId !== machineId ? { ended } : {}) })), result: undefined,
  }));
  await forgetRelayTokens(machineId);
}
