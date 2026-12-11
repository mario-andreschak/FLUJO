import { NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { loadUltrateam, pauseUltrateam, resumeUltrateam, stopUltrateam, stopUltrateamMember, viewUltrateam } from '@/backend/services/ultrateam';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { readJsonBody } from '@/utils/http/jsonBody';

export const runtime = 'nodejs';

type Params = { params: Promise<{ teamId: string }> };
const TEAM_ID = /^team-[a-z0-9]+-[a-f0-9]{8}$/;

async function admit(request: Request, { params }: Params): Promise<{ teamId: string } | NextResponse> {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const { teamId } = await params;
  if (!TEAM_ID.test(teamId ?? '')) return NextResponse.json({ error: 'Invalid teamId' }, { status: 400 });
  return { teamId };
}

/** One team as its card shows it (#1706). */
async function GET_handler(request: Request, context: Params) {
  const admitted = await admit(request, context);
  if (admitted instanceof NextResponse) return admitted;
  const record = await loadUltrateam(admitted.teamId);
  if (!record) return NextResponse.json({ error: 'There is no such team.' }, { status: 404 });
  return NextResponse.json({ team: await viewUltrateam(record) }, { headers: { 'Cache-Control': 'no-store' } });
}

/**
 * The team card's buttons: `{"action":"pause"}`, `"resume"`, `"stop"`, or
 * `{"action":"stop-member","member":"<name>"}`.
 */
async function PATCH_handler(request: Request, context: Params) {
  const admitted = await admit(request, context);
  if (admitted instanceof NextResponse) return admitted;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const action = body.value?.action;
  const member = typeof body.value?.member === 'string' ? body.value.member : '';
  const record = await loadUltrateam(admitted.teamId);
  if (!record) return NextResponse.json({ error: 'There is no such team.' }, { status: 404 });
  let changed;
  if (action === 'pause') changed = await pauseUltrateam(admitted.teamId, 'person');
  else if (action === 'resume') changed = await resumeUltrateam(admitted.teamId);
  else if (action === 'stop') changed = await stopUltrateam(admitted.teamId);
  else if (action === 'stop-member') {
    if (!record.members.some((candidate) => candidate.name === member)) return NextResponse.json({ error: 'The team has no such member.' }, { status: 404 });
    changed = await stopUltrateamMember(admitted.teamId, member);
  } else {
    return NextResponse.json({ error: 'Send JSON with "action": "pause", "resume", "stop" or "stop-member" (with "member").' }, { status: 400 });
  }
  return NextResponse.json({ team: await viewUltrateam(changed ?? record) });
}

export const GET = withWorkspaceRoute(GET_handler);
export const PATCH = withWorkspaceRoute(PATCH_handler);
