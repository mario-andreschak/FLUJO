import { withWorkspaceRoute } from '@/app/api/_workspace';
import { checkFleetRequest, fileFleetRequest, FleetRequestError, readFleetRequest } from '@/backend/services/factory/fleetControl';
import { FleetSettingsError, readFleetSettings, resolveFleetsConfig, saveFleetSettings } from '@/backend/services/factory/fleetsConfig';
import type { FactoryFleetSettingsInput } from '@/shared/types/factoryFleets';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertLocalRequest, assertOwnerWriteRequest } from '@/utils/http/localRequest';

const NO_STORE = { 'Cache-Control': 'no-store' };
const MAX_BODY = 32_000;

const failure = (error: unknown): Response => {
  if (error instanceof FleetRequestError) return Response.json({ error: { code: error.code, message: error.message } }, { status: error.status, headers: NO_STORE });
  if (error instanceof FleetSettingsError) return Response.json({ error: { code: 'INVALID_FIELD', field: error.field, message: error.message } }, { status: 400, headers: NO_STORE });
  const code = error instanceof Error && error.message === 'FACTORY_CONFIG_INVALID' ? 'FACTORY_CONFIG_INVALID' : 'FACTORY_UNAVAILABLE';
  return Response.json({ error: { code, message: code === 'FACTORY_CONFIG_INVALID' ? 'The fleet connection is not valid; set it up again.' : 'The fleet server does not answer.' } },
    { status: 503, headers: NO_STORE });
};

async function bodyOf(request: Request): Promise<{ ok: true; value: unknown } | { ok: false; response: Response }> {
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY) {
    return { ok: false, response: Response.json({ error: { code: 'BODY_TOO_LARGE', message: 'At most 32 KB.' } }, { status: 413, headers: NO_STORE }) };
  }
  const body = await readJsonBody(request);
  return body.ok ? { ok: true, value: body.value }
    : { ok: false, response: Response.json({ error: { code: 'INVALID_JSON', message: 'Send one JSON object.' } }, { status: 400, headers: NO_STORE }) };
}

/**
 * The swarm fleets' connection and controls (#1817), for the Waves FACTORY view. Owner only, and the fleet server's
 * tokens never reach the browser.
 *   GET  ?settings                  the connection (address, whether tokens are set, who requests are filed as, policies)
 *   GET  ?fleet=<name>&request=<id> where a filed change stands (waiting, queued, running, retry, done, failed, refused)
 *   POST { fleet, kind, ...fields } files a change through the control door (FACTORY FLEET_OPERATOR.md)
 *   PUT  { url, viewerToken?, controlToken?, by?, policies? }  saves the connection (tokens encrypted)
 * Reading: loopback or the owner's sign-in gate, as the view itself. Changing: assertOwnerWriteRequest (same-origin
 * page of this FLUJO, on the machine or through the gate).
 */
async function GET_handler(request: Request): Promise<Response> {
  const notLocal = assertLocalRequest(request, { strictLoopback: true, ownerGate: true });
  if (notLocal) return notLocal;
  const locked = await assertUnlocked();
  if (locked) return locked;
  const query = new URL(request.url).searchParams;
  try {
    if (query.has('settings')) return Response.json(await readFleetSettings(), { headers: NO_STORE });
    const fleet = query.get('fleet'), id = query.get('request');
    if (fleet && id) return Response.json({ request: await readFleetRequest(await resolveFleetsConfig(), fleet, id) }, { headers: NO_STORE });
    return Response.json({ error: { code: 'INVALID_REQUEST', message: 'Ask for ?settings or ?fleet=<name>&request=<id>.' } }, { status: 400, headers: NO_STORE });
  } catch (error) {
    return failure(error);
  }
}

async function POST_handler(request: Request): Promise<Response> {
  const denied = assertOwnerWriteRequest(request);
  if (denied) return denied;
  const locked = await assertUnlocked();
  if (locked) return locked;
  const body = await bodyOf(request);
  if (!body.ok) return body.response;
  try {
    const checked = checkFleetRequest(body.value);
    const filed = await fileFleetRequest(await resolveFleetsConfig(), checked);
    return Response.json({ fleet: checked.fleet, request: filed }, { status: 202, headers: NO_STORE });
  } catch (error) {
    return failure(error);
  }
}

async function PUT_handler(request: Request): Promise<Response> {
  const denied = assertOwnerWriteRequest(request);
  if (denied) return denied;
  const locked = await assertUnlocked();
  if (locked) return locked;
  const body = await bodyOf(request);
  if (!body.ok) return body.response;
  try {
    return Response.json(await saveFleetSettings(body.value as FactoryFleetSettingsInput), { headers: NO_STORE });
  } catch (error) {
    return failure(error);
  }
}

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
export const PUT = withWorkspaceRoute(PUT_handler);
