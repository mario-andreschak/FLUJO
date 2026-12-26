import { NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { fleetProblem } from '@/backend/services/fleet/errors';
import { readFleetPrincipal } from '@/backend/services/fleet/internalAuth';
import { cancelServedTurn, checkRemoteTurnRequest, serveRemoteTurn } from '@/backend/services/ultrateam/remoteMembers';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { readJsonBody } from '@/utils/http/jsonBody';
import { refusalOf } from '@/shared/refusal';

export const runtime = 'nodejs';

const TEAM_ID = /^team-[a-z0-9]+-[a-f0-9]{8}$/;
const MEMBER = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,47}$/;

function onlyLinkedMachines() {
  const problem = fleetProblem('SCOPE_DENIED', 'Only a connected FLUJO can run a team member\'s turn here.', {
    action: 'Connect the two machines on the page Machines, then give the member this machine again.',
  });
  return NextResponse.json({ error: problem.message, problem }, { status: 403 });
}

/**
 * Runs one turn of a member of another machine's team on this machine, with this machine's AIs and logins (#1889).
 * The answer streams one JSON line at a time: `started`, `alive` every 15 seconds, then `result`.
 */
async function POST_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const principal = await readFleetPrincipal(request);
  if (!principal) return onlyLinkedMachines();
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const checked = checkRemoteTurnRequest(body.value);
  if (!checked.ok) return NextResponse.json(refusalOf(checked), { status: 400 });
  return new Response(serveRemoteTurn(principal.peerId, checked.request, request.signal), {
    headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' },
  });
}

/** Stops the turn this machine runs for a member of the calling machine's team: `?teamId=&member=`. */
async function DELETE_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const principal = await readFleetPrincipal(request);
  if (!principal) return onlyLinkedMachines();
  const query = new URL(request.url).searchParams;
  const teamId = query.get('teamId') ?? '';
  const member = query.get('member') ?? '';
  if (!TEAM_ID.test(teamId) || !MEMBER.test(member)) return NextResponse.json({ error: 'Give teamId and member.' }, { status: 400 });
  return NextResponse.json({ stopped: cancelServedTurn(principal.peerId, teamId, member) });
}

export const POST = withWorkspaceRoute(POST_handler);
export const DELETE = withWorkspaceRoute(DELETE_handler);
