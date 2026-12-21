import {
  FLEET_SCOPES, OWN_DEVICE_SCOPES, type FleetInvite, type FleetLinkPreview, type FleetLinkRecord, type FleetLinkRequest, type FleetPairRequest,
  type FleetPairResponse, type FleetProblem, type FleetScope,
} from '@/shared/types/fleet';
import { FleetError, problemFrom } from './errors';
import { canonicalJson, sameText } from './encoding';
import { recordFleetEvent } from './events';
import { fingerprint, getThisMachine, isMachineId, isValidCard } from './identity';
import { acceptInviteProof, createInvite as createInviteCode, pairProof, parseInviteLink } from './invites';
import { mutateLinks, readAllLinks } from './linkStore';
import { forgetRelayTokens } from './relayTokens';
import { CARD_PATH, PAIR_PATH, problemInBody, UNLINK_PATH } from './wire';

/** Owner: #1883 (fleet core). The link store and pairing; these signatures are the contract other parts build on. */

const PAIR_TIMEOUT_MS = 20_000;
const PREVIEW_TIMEOUT_MS = 15_000;
const UNLINK_NOTICE_TIMEOUT_MS = 8_000;
const REVOKED_KEEP_MS = 30 * 24 * 60 * 60_000;

interface LinksGlobals { fetcher?: typeof fetch }
const globals = globalThis as typeof globalThis & { __flujoFleetLinks?: LinksGlobals };
const shared = (): LinksGlobals => (globals.__flujoFleetLinks ??= {});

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

export async function createInvite(options: { address?: string; ttlMinutes?: number; scopes?: FleetScope[] } = {}): Promise<FleetInvite> {
  return createInviteCode(options);
}

function upsert(links: FleetLinkRecord[], next: FleetLinkRecord): FleetLinkRecord[] {
  const now = Date.now();
  const kept = links.filter(link => link.machineId !== next.machineId
    && !(link.revokedAt && now - Date.parse(link.revokedAt) > REVOKED_KEEP_MS));
  return [...kept, next];
}

async function storeLink(next: Omit<FleetLinkRecord, 'pairedAt'>): Promise<FleetLinkRecord> {
  return mutateLinks(links => {
    const previous = links.find(link => link.machineId === next.machineId);
    const record: FleetLinkRecord = {
      ...next,
      pairedAt: new Date().toISOString(),
      ...(previous?.loginHomes && !next.loginHomes ? { loginHomes: previous.loginHomes } : {}),
      ...(previous?.managed && !next.managed ? { managed: previous.managed } : {}),
      ...(previous?.localName && !next.localName ? { localName: previous.localName } : {}),
    };
    delete record.revokedAt;
    return { links: upsert(links, record), result: record };
  });
}

function errorWords(error: unknown): string {
  return error instanceof Error ? (error.cause instanceof Error ? error.cause.message : error.message) : String(error);
}

/**
 * What a pasted invite leads to, before linking (`POST /api/fleet/links/preview`): the inviting machine's signed card
 * is read from the invite's address and must be that machine's, so the person can compare the four words first.
 * Only the card is read: the invite is not used up and nothing is linked.
 */
const NO_ADDRESS_ACTION = 'On the other FLUJO, open the invite again and press "Let FLUJOs on my network reach this one" '
  + '(or set up Tailscale or a tunnel under This FLUJO), then copy the new link. Or make an invite here and paste it there.';

export async function previewInvite(text: string): Promise<FleetLinkPreview> {
  const invite = parseInviteLink(text);
  const me = await getThisMachine();
  if (invite.machineId === me.card.machineId) {
    throw FleetError.of('SELF_LINK', 'This invite was created on this FLUJO.', { action: 'Paste it into Fleet on the other machine instead.' });
  }
  if (!invite.address) {
    throw FleetError.of('PEER_UNREACHABLE', 'The invite has no address, so this FLUJO cannot reach the one that made it.', {
      action: NO_ADDRESS_ACTION,
    });
  }
  let response: Response;
  try {
    response = await (shared().fetcher ?? fetch)(`${invite.address}${CARD_PATH}`, { signal: AbortSignal.timeout(PREVIEW_TIMEOUT_MS), cache: 'no-store' });
  } catch (error) {
    throw FleetError.of('PEER_UNREACHABLE', 'The other machine cannot be reached at the address in the invite.', {
      detail: `${invite.address}: ${errorWords(error)}`,
      action: 'Check that FLUJO is running there and the address is right.',
    });
  }
  const textBody = await response.text();
  if (!response.ok) {
    throw FleetError.of('PEER_REFUSED', 'The address in the invite did not answer as a FLUJO.', {
      detail: `${response.status}: ${textBody.replace(/\s+/g, ' ').slice(0, 300)}`,
      action: response.status === 404 ? 'Update FLUJO on the other machine; older versions cannot link.' : 'Check the address in the invite.',
    });
  }
  let signed: { card?: unknown; signature?: unknown } | null = null;
  try { signed = JSON.parse(textBody) as { card?: unknown; signature?: unknown }; } catch { signed = null; }
  if (!signed || !isValidCard(signed.card, signed.signature) || signed.card.machineId !== invite.machineId) {
    throw FleetError.of('SIGNATURE_REJECTED', 'The machine at that address is not the one that created the invite.', {
      detail: `Expected ${invite.machineId} at ${invite.address}.`,
      action: 'Make sure the invite was copied from the right machine and its address is right.',
    });
  }
  const card = signed.card;
  return {
    machineId: card.machineId, address: invite.address, fingerprint: fingerprint(card.publicKey),
    name: card.name, kind: card.kind, flujoVersion: card.flujoVersion,
  };
}

/**
 * Links this machine with the one that created `request.invite`: calls its `POST /api/fleet/protocol/pair` with this
 * machine's card and a proof of the invite code, checks the other side's proof and card, and stores the link.
 */
export async function linkWithInvite(request: FleetLinkRequest & { managed?: FleetLinkRecord['managed'] }): Promise<FleetLinkRecord> {
  const invite = parseInviteLink(request.invite);
  const me = await getThisMachine();
  if (invite.machineId === me.card.machineId) {
    throw FleetError.of('SELF_LINK', 'This invite was created on this FLUJO.', { action: 'Paste it into Fleet on the other machine instead.' });
  }
  const address = invite.address ?? request.managed?.url;
  if (!address) {
    throw FleetError.of('PEER_UNREACHABLE', 'The invite has no address, so this FLUJO cannot reach the one that made it.', {
      action: NO_ADDRESS_ACTION,
    });
  }
  const granted = request.scopes === undefined ? [...OWN_DEVICE_SCOPES] : checkScopes(request.scopes, 'Scopes');
  const cardJson = canonicalJson(me.card);
  const pair: FleetPairRequest = {
    card: me.card,
    cardSignature: me.signature,
    scopesGranted: granted,
    proof: pairProof(invite.code, cardJson, invite.machineId),
    targetMachineId: invite.machineId,
  };
  let response: Response;
  try {
    response = await (shared().fetcher ?? fetch)(`${address}${PAIR_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(pair),
      signal: AbortSignal.timeout(PAIR_TIMEOUT_MS),
      cache: 'no-store',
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
    throw FleetError.of('PEER_REFUSED', 'The other machine refused the link.', {
      detail: `${response.status}: ${text.replace(/\s+/g, ' ').slice(0, 300)}`,
      action: response.status === 404 ? 'Update FLUJO on the other machine; older versions cannot link.' : undefined,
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
  });
  recordFleetEvent({ kind: 'machine.linked', machineId: link.machineId, text: `Linked with ${link.localName ?? link.card.name}` });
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
    throw FleetError.of('SELF_LINK', 'This invite was created on this FLUJO.', { action: 'Paste it into Fleet on the other machine instead.' });
  }
  const held = checkScopes(request.scopesGranted ?? [], 'Scopes');
  const cardJson = canonicalJson(card);
  const accepted = await acceptInviteProof(request.proof, code => pairProof(code, cardJson, me.card.machineId));
  const granted = accepted.scopes ?? [...OWN_DEVICE_SCOPES];
  const link = await storeLink({ machineId: card.machineId, card, scopesGranted: granted, scopesHeld: held, lastSeenAt: new Date().toISOString() });
  recordFleetEvent({
    kind: 'machine.linked', machineId: link.machineId,
    text: accepted.kind === 'join' ? `Linked with ${card.name}, which created this machine` : `Linked with ${card.name}`,
  });
  return { card: me.card, cardSignature: me.signature, scopesGranted: granted, proof: pairProof(accepted.code, canonicalJson(me.card), card.machineId) };
}

export async function updateLink(machineId: string, change: (link: FleetLinkRecord) => FleetLinkRecord): Promise<FleetLinkRecord> {
  return mutateLinks(links => {
    const index = links.findIndex(link => link.machineId === machineId && !link.revokedAt);
    if (index === -1) throw FleetError.of('NOT_LINKED', 'This machine is not linked.', { detail: machineId });
    const next = change(structuredClone(links[index]));
    if (next.machineId !== machineId || next.card.machineId !== machineId || next.card.publicKey !== links[index].card.publicKey) {
      throw FleetError.of('INTERNAL', 'A link cannot change which machine it is for.');
    }
    const updated = [...links];
    updated[index] = next;
    return { links: updated, result: next };
  });
}

/**
 * Marks the link removed (kept 30 days so the other machine hears "removed", not "unknown") and forgets the relay
 * tokens of the models and tool servers "use here" made for it, so they stop working at once.
 */
async function revoke(machineId: string): Promise<FleetLinkRecord | null> {
  const removed = await mutateLinks(links => {
    const now = new Date().toISOString();
    let revoked: FleetLinkRecord | null = null;
    const next = links.map(link => {
      if (link.machineId !== machineId || link.revokedAt) return link;
      revoked = { ...link, revokedAt: now, scopesGranted: [], scopesHeld: [] };
      return revoked;
    });
    return { links: next, result: revoked };
  });
  await forgetRelayTokens(machineId);
  return removed;
}

/**
 * Removes the link. The other machine is told first (best effort, a few seconds at most); the link is removed here
 * either way, and `peerTold` with `problem` says whether the other machine heard it.
 */
export async function unlink(machineId: string): Promise<{ peerTold: boolean; problem?: FleetProblem }> {
  const link = await getLink(machineId);
  if (!link) throw FleetError.of('NOT_LINKED', 'This machine is not linked.', { detail: machineId });
  let peerTold = false;
  let problem: FleetProblem | undefined;
  try {
    const { fleetFetch } = await import('./client');
    const response = await fleetFetch(machineId, UNLINK_PATH, { method: 'POST', timeoutMs: UNLINK_NOTICE_TIMEOUT_MS, background: true });
    await response.body?.cancel();
    peerTold = response.ok;
    if (!response.ok) problem = problemFrom(FleetError.of('PEER_REFUSED', 'The other machine did not confirm the removal.', { detail: `${response.status}` }));
  } catch (error) {
    problem = problemFrom(error);
  }
  await revoke(machineId);
  recordFleetEvent({
    kind: 'machine.unlinked', machineId,
    text: peerTold ? `Removed the link with ${link.localName ?? link.card.name}` : `Removed the link with ${link.localName ?? link.card.name}; it did not hear about it`,
    ...(problem ? { problem } : {}),
  });
  return { peerTold, ...(problem ? { problem } : {}) };
}

/** The other machine removed the link: remove it here too. */
export async function acceptUnlinkNotice(link: FleetLinkRecord): Promise<void> {
  const removed = await revoke(link.machineId);
  if (removed) recordFleetEvent({ kind: 'machine.unlinked', machineId: link.machineId, text: `${link.localName ?? link.card.name} removed the link` });
}
