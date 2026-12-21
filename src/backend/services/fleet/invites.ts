import { randomBytes, randomUUID } from 'node:crypto';
import { createLogger } from '@/utils/logger';
import { FLEET_SCOPES, OWN_DEVICE_SCOPES, type FleetInvite, type FleetScope } from '@/shared/types/fleet';
import { FleetError } from './errors';
import { base32, fromBase64Url, hmacSha256, sameText, sha256Hex, toBase64Url } from './encoding';
import { fingerprint, fleetAddress, getThisMachine, isMachineId } from './identity';
import { openFleetSecret, sealFleetSecret } from './sealing';
import { inFleetQueue, readFleetFile, writeFleetFile } from './store';

const log = createLogger('backend/services/fleet/invites');

/**
 * One-time invites (docs/features/fleet.md, "Pairing"). A code is 128 random bits in base32; it lives 15 minutes, is
 * used once, and at most 10 are open (the oldest is dropped, never the new one refused). The code itself is kept
 * sealed, because both sides prove knowledge of it with an HMAC instead of sending it. A used, expired or dropped
 * code moves to `closed` before the pairing answers, so a restart never accepts it again; join codes given by the
 * FLUJO that created this cloud machine (`FLUJO_FLEET_JOIN`) are remembered by their hash for good.
 */

const INVITES_FILE = 'invites.json';
const INVITE_LINK_PREFIX = 'flujo-fleet:1:';
export const INVITE_TTL_MINUTES = 15;
export const JOIN_TTL_MINUTES = 30;
const MAX_OPEN_INVITES = 10;
/** How long a closed code is kept (sealed) so a late use answers "already used" or "expired" instead of "invalid". */
const CLOSED_EXPLAIN_MS = 24 * 60 * 60_000;
const CLOSED_KEEP_MS = 30 * 24 * 60 * 60_000;

type InviteKind = 'invite' | 'join';

interface OpenInvite {
  id: string;
  kind: InviteKind;
  sealedCode: string;
  codeHash: string;
  createdAt: string;
  expiresAt: string;
  scopes?: FleetScope[];
}

interface ClosedInvite {
  kind: InviteKind;
  codeHash: string;
  closedAt: string;
  reason: 'used' | 'expired' | 'dropped';
  sealedCode?: string;
}

interface InvitesFile {
  version: 1;
  open: OpenInvite[];
  closed: ClosedInvite[];
}

const EMPTY: InvitesFile = { version: 1, open: [], closed: [] };

function parseInvites(value: unknown): InvitesFile | null {
  if (!value || typeof value !== 'object') return null;
  const file = value as Partial<InvitesFile>;
  if (file.version !== 1 || !Array.isArray(file.open) || !Array.isArray(file.closed)) return null;
  return file as InvitesFile;
}

export interface InviteLinkContent {
  machineId: string;
  code: string;
  address?: string;
}

export function inviteLinkFor(content: InviteLinkContent): string {
  return `${INVITE_LINK_PREFIX}${toBase64Url(Buffer.from(JSON.stringify(content), 'utf8'))}`;
}

/** Reads a pasted invite link; surrounding spaces and quotes are ignored. */
export function parseInviteLink(text: string): InviteLinkContent {
  const trimmed = text.trim().replace(/^["'<]+|["'>]+$/g, '');
  const invalid = () => FleetError.of('INVITE_INVALID', 'This is not a FLUJO invite link.', {
    action: 'Copy the whole link from "Invite a machine" on the other FLUJO. It starts with flujo-fleet:1:',
  });
  if (!trimmed.startsWith(INVITE_LINK_PREFIX)) throw invalid();
  let content: Partial<InviteLinkContent>;
  try {
    content = JSON.parse(fromBase64Url(trimmed.slice(INVITE_LINK_PREFIX.length)).toString('utf8'));
  } catch {
    throw invalid();
  }
  if (!content || !isMachineId(content.machineId) || typeof content.code !== 'string' || !/^[a-z2-7]{26}$/.test(content.code)) throw invalid();
  if (content.address !== undefined) {
    const address = typeof content.address === 'string' ? fleetAddress(content.address) : null;
    if (!address) throw invalid();
    return { machineId: content.machineId, code: content.code, address };
  }
  return { machineId: content.machineId, code: content.code };
}

export function pairProof(code: string, cardJson: string, otherMachineId: string): string {
  return toBase64Url(hmacSha256(code, `flujo-fleet-pair:v1\n${cardJson}\n${otherMachineId}`));
}

function newCode(): string {
  return base32(randomBytes(16));
}

function tidy(file: InvitesFile, now: number): InvitesFile {
  const open: OpenInvite[] = [];
  const closed = [...file.closed];
  for (const invite of file.open) {
    if (Date.parse(invite.expiresAt) > now) open.push(invite);
    else closed.push({ kind: invite.kind, codeHash: invite.codeHash, closedAt: new Date(now).toISOString(), reason: 'expired', sealedCode: invite.sealedCode });
  }
  return {
    version: 1,
    open,
    closed: closed
      .filter(entry => entry.kind === 'join' || now - Date.parse(entry.closedAt) < CLOSED_KEEP_MS)
      .map(entry => (entry.sealedCode && now - Date.parse(entry.closedAt) >= CLOSED_EXPLAIN_MS
        ? { kind: entry.kind, codeHash: entry.codeHash, closedAt: entry.closedAt, reason: entry.reason }
        : entry)),
  };
}

function validScopes(scopes: FleetScope[] | undefined): FleetScope[] | undefined {
  if (scopes === undefined) return undefined;
  if (!Array.isArray(scopes) || scopes.some(scope => !(FLEET_SCOPES as readonly string[]).includes(scope))) {
    throw FleetError.of('INVALID_REQUEST', `Scopes are a list of: ${FLEET_SCOPES.join(', ')}.`);
  }
  return [...new Set(scopes)];
}

/** A new invite for another machine to link with this one. */
export async function createInvite(options: { address?: string; ttlMinutes?: number; scopes?: FleetScope[] } = {}): Promise<FleetInvite> {
  const { card } = await getThisMachine();
  const scopes = validScopes(options.scopes);
  const ttl = Math.min(60, Math.max(1, Math.round(options.ttlMinutes ?? INVITE_TTL_MINUTES)));
  let address: string | undefined;
  if (options.address !== undefined && options.address.trim() !== '') {
    const checked = fleetAddress(options.address);
    if (!checked) {
      throw FleetError.of('INVALID_REQUEST', 'An invite address is an https address (or http on this computer or the home network).', { detail: options.address });
    }
    address = checked;
  } else {
    address = card.addresses[0];
  }
  const code = newCode();
  const now = Date.now();
  const invite: OpenInvite = {
    id: randomUUID(),
    kind: 'invite',
    sealedCode: await sealFleetSecret(code),
    codeHash: sha256Hex(code),
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + ttl * 60_000).toISOString(),
    ...(scopes ? { scopes } : {}),
  };
  await inFleetQueue(INVITES_FILE, async () => {
    const file = tidy((await readFleetFile(INVITES_FILE, parseInvites)) ?? EMPTY, now);
    const invites = file.open.filter(entry => entry.kind === 'invite');
    const dropped = invites.slice(0, Math.max(0, invites.length - (MAX_OPEN_INVITES - 1)));
    file.open = [...file.open.filter(entry => !dropped.includes(entry)), invite];
    file.closed.push(...dropped.map(entry => ({
      kind: entry.kind, codeHash: entry.codeHash, closedAt: new Date(now).toISOString(), reason: 'dropped' as const, sealedCode: entry.sealedCode,
    })));
    await writeFleetFile(INVITES_FILE, file);
  });
  return {
    code,
    inviteLink: inviteLinkFor({ machineId: card.machineId, code, ...(address ? { address } : {}) }),
    fingerprint: fingerprint(card.publicKey),
    expiresAt: invite.expiresAt,
  };
}

/**
 * Registers `FLUJO_FLEET_JOIN` (an invite link from the FLUJO that created this cloud machine) as an open invite. It
 * stays valid 30 minutes from the first boot that saw it, across restarts, and is used once.
 */
export async function registerJoinInvite(env: Readonly<Record<string, string | undefined>> = process.env, now = Date.now()): Promise<'registered' | 'known' | 'none'> {
  const raw = env.FLUJO_FLEET_JOIN?.trim();
  if (!raw) return 'none';
  let code: string;
  try {
    code = parseInviteLink(raw).code;
  } catch {
    log.warn('FLUJO_FLEET_JOIN is not a FLUJO invite link; the creating FLUJO cannot link this machine automatically.');
    return 'none';
  }
  const codeHash = sha256Hex(code);
  const sealedCode = await sealFleetSecret(code);
  return inFleetQueue(INVITES_FILE, async () => {
    const file = tidy((await readFleetFile(INVITES_FILE, parseInvites)) ?? EMPTY, now);
    if (file.open.some(entry => entry.codeHash === codeHash) || file.closed.some(entry => entry.codeHash === codeHash)) return 'known';
    file.open.push({
      id: randomUUID(), kind: 'join', sealedCode, codeHash,
      createdAt: new Date(now).toISOString(), expiresAt: new Date(now + JOIN_TTL_MINUTES * 60_000).toISOString(),
    });
    await writeFleetFile(INVITES_FILE, file);
    return 'registered';
  });
}

export interface AcceptedInvite {
  code: string;
  kind: InviteKind;
  scopes?: FleetScope[];
}

/**
 * Finds the open invite whose code made `proof` and burns it before returning, so it can never be used twice, not
 * even after a restart. `expected(code)` computes the proof the caller should have sent with that code.
 */
export async function acceptInviteProof(proof: string, expected: (code: string) => string, now = Date.now()): Promise<AcceptedInvite> {
  return inFleetQueue(INVITES_FILE, async () => {
    const stored = (await readFleetFile(INVITES_FILE, parseInvites)) ?? EMPTY;
    const file = tidy(stored, now);
    for (const invite of file.open) {
      const code = await openFleetSecret(invite.sealedCode);
      if (!sameText(expected(code), proof)) continue;
      file.open = file.open.filter(entry => entry !== invite);
      file.closed.push({ kind: invite.kind, codeHash: invite.codeHash, closedAt: new Date(now).toISOString(), reason: 'used', sealedCode: invite.sealedCode });
      await writeFleetFile(INVITES_FILE, file);
      return { code, kind: invite.kind, ...(invite.scopes ? { scopes: invite.scopes } : {}) };
    }
    if (file.open.length !== stored.open.length) await writeFleetFile(INVITES_FILE, file);
    for (const closed of file.closed) {
      if (!closed.sealedCode) continue;
      const code = await openFleetSecret(closed.sealedCode).catch(() => null);
      if (code === null || !sameText(expected(code), proof)) continue;
      if (closed.reason === 'used') {
        throw FleetError.of('INVITE_USED', 'This invite was already used.', { action: 'Create a new invite on the other machine.' });
      }
      throw FleetError.of('INVITE_EXPIRED', 'This invite has expired.', {
        detail: closed.reason === 'dropped' ? 'More than ten invites were open, so the oldest ones were closed.' : undefined,
        action: 'Create a new invite on the other machine. Invites work for 15 minutes.',
      });
    }
    throw FleetError.of('INVITE_INVALID', 'This invite does not match any invite of this machine.', {
      action: 'Copy the whole link from "Invite a machine" on the other FLUJO, or create a new one.',
    });
  });
}

/** Open invites, for tests and diagnostics (codes stay sealed). */
export async function openInviteCount(now = Date.now()): Promise<number> {
  const file = (await readFleetFile(INVITES_FILE, parseInvites)) ?? EMPTY;
  return tidy(file, now).open.length;
}

export const DEFAULT_INVITE_SCOPES: readonly FleetScope[] = OWN_DEVICE_SCOPES;
