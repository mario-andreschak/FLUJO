import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { FleetError } from './errors';
import { isFleetLoopbackRequest } from './internalAuth';
import { readFleetState, updateFleetState } from './stateFile';
import { fleetProblemResponse } from './wire';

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

function bearerOf(request: Request): string {
  return /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1] ?? '';
}

/** Throws SCOPE_DENIED unless the request carries a relay token issued for `machineId`. */
export async function assertRelayToken(request: Request, machineId: string): Promise<void> {
  const token = bearerOf(request);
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

/** The relay routes "use here" points models and tool servers at; the captured part is the machine they reach. */
const RELAY_ROUTE = /^\/api\/fleet\/machines\/([^/]+)\/(?:v1\/models|v1\/chat\/completions|mcp\/[^/]+)$/;
const MACHINE_ID = /^m_[a-z2-7]{26}$/;

export type FleetRelayCheck =
  | { kind: 'none' }
  | { kind: 'relay'; machineId: string }
  | { kind: 'refused'; response: Response };

/**
 * For `src/proxy.ts` and the handler boundary (`src/app/api/_workspace.ts`): a call to a relay route that carries a
 * relay token is FLUJO calling itself for a model or tool server "use here" made. It is admitted on its token alone
 * (owner sign-in and multi-user accounts do not apply to it), only from this computer, and only while the token is
 * still kept. `none` leaves every other request to the usual checks.
 */
export async function checkFleetRelayRequest(request: Request): Promise<FleetRelayCheck> {
  let pathname: string;
  try {
    pathname = new URL(request.url).pathname;
  } catch {
    return { kind: 'none' };
  }
  const machineId = RELAY_ROUTE.exec(pathname)?.[1];
  if (!machineId || !bearerOf(request).startsWith(PREFIX)) return { kind: 'none' };
  try {
    if (!MACHINE_ID.test(machineId)) throw FleetError.of('INVALID_REQUEST', 'That is not a machine id.', { detail: machineId.slice(0, 80) });
    if (!isFleetLoopbackRequest(request)) {
      throw FleetError.of('SCOPE_DENIED', 'This relay only answers FLUJO itself, on this computer.', {
        action: 'Pick the machine\'s model or tool server inside FLUJO instead of calling the relay from outside.',
      });
    }
    await assertRelayToken(request, machineId);
    return { kind: 'relay', machineId };
  } catch (error) {
    return { kind: 'refused', response: fleetProblemResponse(error) };
  }
}
