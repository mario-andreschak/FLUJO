import { readJsonBody } from '@/utils/http/jsonBody';
import { assertLocalRequest, assertOwnerWriteRequest } from '@/utils/http/localRequest';
import { FleetError, fleetStatus, problemFrom } from './errors';
import { linkedWorkRouteRefusal } from './fleetCaller';
import { startFleetPower } from './power';

/** Shared answers of the accounts and machines routes (`/api/fleet/accounts/**`, `/api/fleet/machines/**`). */

export const NO_STORE = { 'Cache-Control': 'no-store' };
const MAX_BODY = 64_000;

export function fleetAnswer(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: NO_STORE });
}

/** A failure as `{error: FleetProblem}` with the problem's own status. */
export function fleetFailure(error: unknown): Response {
  return fleetAnswer({ error: problemFrom(error) }, fleetStatus(error));
}

/** Reading: this machine, or the owner's sign-in gate. Returns a refusal or null; the route checks the lock next. */
export function guardRead(request: Request): Response | null {
  const notLocal = assertLocalRequest(request, { strictLoopback: true, ownerGate: true });
  if (notLocal) return notLocal;
  startFleetPower();
  return null;
}

/** Changing: the owner's own page (same origin, JSON, `X-Flujo-Owner-Action: 1`), never work a linked machine started. Returns a refusal or null; the route checks the lock next. */
export function guardWrite(request: Request): Response | null {
  const denied = assertOwnerWriteRequest(request);
  if (denied) return denied;
  const refusal = linkedWorkRouteRefusal();
  if (refusal) return fleetFailure(FleetError.of('SCOPE_DENIED', refusal));
  startFleetPower();
  return null;
}

export async function readBody(request: Request): Promise<{ ok: true; value: unknown } | { ok: false; response: Response }> {
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY) {
    return { ok: false, response: fleetAnswer({ error: { code: 'INVALID_REQUEST', message: 'The request is too large.', at: new Date().toISOString() } }, 413) };
  }
  const body = await readJsonBody(request);
  return body.ok ? { ok: true, value: body.value } : { ok: false, response: body.response };
}
