import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { FleetError } from './errors';
import { readFleetState, updateFleetState } from './stateFile';

/**
 * Tokens that a model or tool server created by "use here" sends to this FLUJO's relay routes
 * (`/api/fleet/machines/[machineId]/v1/*` and `/mcp/[server]`). Only hashes are kept; each token works for one
 * machine. The model or tool server keeps its token encrypted like any key.
 */

const STATE = 'relay';
const PREFIX = 'flujo-fleet-relay-';

interface RelayState {
  tokens: Array<{ hash: string; machineId: string; createdAt: string }>;
}

const EMPTY: RelayState = { tokens: [] };

const hashOf = (token: string) => createHash('sha256').update(token).digest('hex');

export async function issueRelayToken(machineId: string): Promise<string> {
  const token = PREFIX + randomBytes(32).toString('base64url');
  await updateFleetState<RelayState, void>(STATE, EMPTY, state => ({
    state: { tokens: [...state.tokens, { hash: hashOf(token), machineId, createdAt: new Date().toISOString() }] },
    result: undefined,
  }));
  return token;
}

/** Throws SCOPE_DENIED unless the request carries a relay token issued for `machineId`. */
export async function assertRelayToken(request: Request, machineId: string): Promise<void> {
  const header = request.headers.get('authorization') ?? '';
  const token = /^Bearer\s+(\S+)$/i.exec(header)?.[1] ?? '';
  if (token.startsWith(PREFIX)) {
    const hash = Buffer.from(hashOf(token), 'hex');
    const { tokens } = await readFleetState<RelayState>(STATE, EMPTY);
    if (tokens.some(entry => entry.machineId === machineId && timingSafeEqual(Buffer.from(entry.hash, 'hex'), hash))) return;
  }
  throw FleetError.of('SCOPE_DENIED', 'This relay only answers models and tool servers that Fleet set up.', {
    action: 'Use the machine\'s model or tool server again from the Fleet page.',
  });
}

/** Forgets every relay token of a machine, e.g. after it was unlinked. */
export async function forgetRelayTokens(machineId: string): Promise<void> {
  await updateFleetState<RelayState, void>(STATE, EMPTY, state => ({
    state: { tokens: state.tokens.filter(entry => entry.machineId !== machineId) },
    result: undefined,
  }));
}
