import { NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { readFleetPrincipal } from '@/backend/services/fleet/internalAuth';
import { answerMemberBoard } from '@/backend/services/ultrateam/memberBoard';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { readJsonBody } from '@/utils/http/jsonBody';

export const runtime = 'nodejs';

type Params = { params: Promise<{ teamId: string; member: string }> };
const TEAM_ID = /^team-[a-z0-9]+-[a-f0-9]{8}$/;
const MEMBER = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,47}$/;

/**
 * The board tools of one member that runs on another machine (#1889), as MCP JSON-RPC (`initialize`, `tools/list`,
 * `tools/call`). Only the linked machine the member runs on may call it, through the fleet link.
 */
async function POST_handler(request: Request, { params }: Params) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const { teamId, member } = await params;
  if (!TEAM_ID.test(teamId ?? '') || !MEMBER.test(member ?? '')) return NextResponse.json({ error: 'Invalid teamId or member' }, { status: 400 });
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const answer = await answerMemberBoard(await readFleetPrincipal(request), teamId, member, body.value);
  return NextResponse.json(answer.body, { status: answer.status, headers: { 'Cache-Control': 'no-store' } });
}

export const POST = withWorkspaceRoute(POST_handler);
