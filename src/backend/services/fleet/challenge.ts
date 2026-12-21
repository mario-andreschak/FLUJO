import type { FleetChallengedCard, FleetRouteChallengeAnswer } from '@/shared/types/fleet';
import { fleetAddress, getThisMachine, isValidCard, signAsThisMachine, verifySignature } from './identity';

/**
 * The address check (docs/features/fleet.md, "Routes between machines"): `GET /api/fleet/protocol/card?challenge=
 * <nonce>&address=<origin>` answers the card plus a signature by the machine's key over the nonce and the address
 * the caller used, so a caller knows which machine answers at an address before it sends anything that matters.
 */

const NONCE = /^[A-Za-z0-9_-]{16,64}$/;
const MAX_ADDRESS = 512;

export function routeChallengeText(nonce: string, address: string): string {
  return ['flujo-fleet-route:v1', nonce, address].join('\n');
}

/** This machine's card, with the challenge answered when the query asks for one. */
export async function challengedCard(url: URL): Promise<FleetChallengedCard> {
  const signed = await getThisMachine();
  const nonce = url.searchParams.get('challenge');
  const rawAddress = url.searchParams.get('address');
  if (!nonce || !NONCE.test(nonce) || !rawAddress || rawAddress.length > MAX_ADDRESS) return signed;
  const address = fleetAddress(rawAddress);
  if (!address) return signed;
  const challenge: FleetRouteChallengeAnswer = { nonce, address, signature: await signAsThisMachine(routeChallengeText(nonce, address)) };
  return { ...signed, challenge };
}

export type ChallengeVerdict =
  | { ok: true; card: FleetChallengedCard['card'] }
  | { ok: false; reason: 'not-a-card' | 'other-machine' | 'no-proof'; detail: string };

/** Checks an answer to the challenge `nonce` sent to `address` against the key the caller expects. */
export function checkChallengeAnswer(answer: unknown, expected: { machineId: string; publicKey: string }, nonce: string, address: string): ChallengeVerdict {
  const value = answer as Partial<FleetChallengedCard> | null;
  if (!value || typeof value !== 'object' || !isValidCard(value.card, value.signature)) {
    return { ok: false, reason: 'not-a-card', detail: `${address} did not answer with a fleet card.` };
  }
  const card = value.card;
  if (card.machineId !== expected.machineId || card.publicKey !== expected.publicKey) {
    return { ok: false, reason: 'other-machine', detail: `${address} answers as ${card.name} (${card.machineId}), not ${expected.machineId}.` };
  }
  const challenge = value.challenge;
  if (!challenge || challenge.nonce !== nonce || challenge.address !== address
    || !verifySignature(expected.publicKey, routeChallengeText(nonce, address), challenge.signature)) {
    return { ok: false, reason: 'no-proof', detail: `${address} showed the right card but did not prove it holds that machine's key.` };
  }
  return { ok: true, card };
}
