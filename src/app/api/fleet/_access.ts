import { linkedWorkRouteRefusal } from '@/backend/services/fleet/fleetCaller';
import { checkFleetPrincipal } from '@/backend/services/fleet/internalAuth';
import { FleetError } from '@/backend/services/fleet/errors';
import { fleetProblemResponse } from '@/backend/services/fleet/wire';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertLocalRequest, assertOwnerWriteRequest } from '@/utils/http/localRequest';

/**
 * Who may use the owner routes under `/api/fleet/*` (not the peer protocol): this FLUJO's own page (on the machine,
 * or through the owner's sign-in gate for reads), or a linked machine whose link allows the path (its loopback call
 * carries the fleet pass; scopes were checked by `checkFleetPrincipal`). Writes from the page need
 * `Content-Type: application/json` and `X-Flujo-Owner-Action: 1`, like every owner change. Work a linked machine started
 * here (an agent run, a team turn, a tool it dispatched) never reaches them: they act with this machine's links.
 */

export const NO_STORE = { 'cache-control': 'no-store' };
const MAX_BODY_BYTES = 64 * 1024;

function linkedWorkDenied(): Response | null {
  const refusal = linkedWorkRouteRefusal();
  return refusal ? fleetProblemResponse(FleetError.of('SCOPE_DENIED', refusal)) : null;
}

export async function fleetReadDenied(request: Request): Promise<Response | null> {
  const fleet = await checkFleetPrincipal(request);
  if (fleet.kind === 'refused') return fleet.response;
  if (fleet.kind === 'fleet') return null;
  return linkedWorkDenied() ?? assertLocalRequest(request, { strictLoopback: true, ownerGate: true });
}

export async function fleetWriteDenied(request: Request): Promise<Response | null> {
  const fleet = await checkFleetPrincipal(request);
  if (fleet.kind === 'refused') return fleet.response;
  if (fleet.kind === 'fleet') return null;
  return linkedWorkDenied() ?? assertOwnerWriteRequest(request);
}

export function fleetAnswer(value: unknown, status = 200): Response {
  return Response.json(value, { status, headers: NO_STORE });
}

export function fleetFailure(error: unknown): Response {
  return fleetProblemResponse(error);
}

/** The JSON object a write sent (an empty body reads as `{}`), or the answer to send back. */
export async function fleetBody(request: Request): Promise<{ ok: true; value: Record<string, unknown> } | { ok: false; response: Response }> {
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) {
    return { ok: false, response: fleetFailure(FleetError.of('INVALID_REQUEST', 'The request is larger than 64 KB.')) };
  }
  if (request.headers.get('content-length') === '0') return { ok: true, value: {} };
  const body = await readJsonBody(request);
  if (!body.ok) return { ok: false, response: fleetFailure(FleetError.of('INVALID_REQUEST', 'Send one JSON object.')) };
  const value: unknown = body.value ?? {};
  if (typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, response: fleetFailure(FleetError.of('INVALID_REQUEST', 'Send one JSON object.')) };
  }
  return { ok: true, value: value as Record<string, unknown> };
}
