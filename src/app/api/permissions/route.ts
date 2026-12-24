import { withWorkspaceRoute } from '@/app/api/_workspace';
import { mayStartHostProgram } from '@/backend/services/accounts/hostAccess';
import { permissionsView, setAtLeast, takePermissionBack } from '@/backend/services/approvals/permissions';
import { APPROVAL_LEVELS } from '@/shared/types/approval';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertLocalRequest } from '@/utils/http/localRequest';

export const runtime = 'nodejs';

const refusal = async (request: Request) => assertLocalRequest(request) ?? await assertUnlocked();
const answer = async () => Response.json(await permissionsView(), { headers: { 'Cache-Control': 'no-store' } });

/** What this person allowed for good with "Always allow here", and how often this computer asks at least. */
async function GET_handler(request: Request) {
  return await refusal(request) ?? answer();
}

/** Takes one permission back: `?id=`. */
async function DELETE_handler(request: Request) {
  const refused = await refusal(request);
  if (refused) return refused;
  const id = new URL(request.url).searchParams.get('id');
  if (!id) return Response.json({ error: 'The id of the permission is needed.' }, { status: 400 });
  await takePermissionBack(id);
  return answer();
}

/** How often this computer asks at least, whatever a chat says. */
async function PUT_handler(request: Request) {
  const refused = await refusal(request);
  if (refused) return refused;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const wanted = (body.value as { atLeast?: unknown } | null)?.atLeast;
  const atLeast = APPROVAL_LEVELS.find((level) => level === wanted);
  if (!atLeast) return Response.json({ error: `atLeast must be one of: ${APPROVAL_LEVELS.join(', ')}` }, { status: 400 });
  if (!await mayStartHostProgram()) return Response.json({ error: 'Only an admin can change how often this computer asks.' }, { status: 403 });
  await setAtLeast(atLeast);
  return answer();
}

export const GET = withWorkspaceRoute(GET_handler);
export const DELETE = withWorkspaceRoute(DELETE_handler);
export const PUT = withWorkspaceRoute(PUT_handler);
