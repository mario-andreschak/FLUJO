import { withWorkspaceRoute } from '@/app/api/_workspace';
import { tellShownSetups } from '@/backend/execution/flow/chatSetup/tellSetup';
import { mayStartHostProgram } from '@/backend/services/accounts/hostAccess';
import { permissionsView, setAtLeast, takePermissionBack } from '@/backend/services/approvals/permissions';
import { LEVELS_TO_CHOOSE } from '@/shared/types/approval';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { refusal } from '@/shared/refusal';

export const runtime = 'nodejs';

const refused = async (request: Request) => assertLocalRequest(request) ?? await assertUnlocked();
const askedFor = (request: Request) => new URL(request.url).searchParams;
const answer = async (request: Request) =>
  Response.json(await permissionsView(askedFor(request).get('chat') ?? undefined), { headers: { 'Cache-Control': 'no-store' } });

/** What this person allowed for good with "Always allow here", with `?chat=` what of it counts there, and how often this computer asks at least. */
async function GET_handler(request: Request) {
  return await refused(request) ?? answer(request);
}

/** Takes one permission back: `?id=`. */
async function DELETE_handler(request: Request) {
  const answered = await refused(request);
  if (answered) return answered;
  const id = askedFor(request).get('id');
  if (!id) return Response.json({ error: 'The id of the permission is needed.' }, { status: 400 });
  await takePermissionBack(id);
  return answer(request);
}

/** How often this computer asks at least, whatever a chat says. */
async function PUT_handler(request: Request) {
  const answered = await refused(request);
  if (answered) return answered;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const wanted = (body.value as { atLeast?: unknown } | null)?.atLeast;
  const atLeast = LEVELS_TO_CHOOSE.find((level) => level === wanted);
  if (!atLeast) return Response.json({ error: `atLeast must be one of: ${LEVELS_TO_CHOOSE.join(', ')}` }, { status: 400 });
  if (!await mayStartHostProgram()) return Response.json(refusal('ADMIN_REQUIRED', 'Only an admin can change how often this computer asks.'), { status: 403 });
  await setAtLeast(atLeast);
  await tellShownSetups();
  return answer(request);
}

export const GET = withWorkspaceRoute(GET_handler);
export const DELETE = withWorkspaceRoute(DELETE_handler);
export const PUT = withWorkspaceRoute(PUT_handler);
