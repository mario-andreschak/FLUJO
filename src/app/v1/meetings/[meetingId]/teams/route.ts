import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { refusedMeetingAction } from '@/app/v1/meetings/_access';
import { meetingForApi } from '@/backend/execution/meeting/participantTargets';
import { meetingEngine } from '@/backend/execution/meeting';
import {
  getMeeting,
  isPersonaScopedMeeting,
} from '@/backend/services/meetings/store';
import { listMeetingUltrateams, viewUltrateam } from '@/backend/services/ultrateam';
import type { UltrateamStartRequest } from '@/shared/types/ultrateam';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertLocalRequest } from '@/utils/http/localRequest';

export const dynamic = 'force-dynamic';

async function GET_handler(
  request: NextRequest,
  { params }: { params: Promise<{ meetingId: string }> },
) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const { meetingId } = await params;
  const stored = await getMeeting(meetingId);
  if (!stored) return NextResponse.json({ error: 'Meeting not found.' }, { status: 404 });
  if (isPersonaScopedMeeting(stored)) {
    const notLocal = assertLocalRequest(request, { strictLoopback: true });
    if (notLocal) return notLocal;
  }
  const records = await listMeetingUltrateams(meetingId);
  const teams = await Promise.all(records.map((record) => viewUltrateam(record)));
  return NextResponse.json({ teams });
}

async function POST_handler(
  request: NextRequest,
  { params }: { params: Promise<{ meetingId: string }> },
) {
  const notLocal = assertLocalRequest(request, { strictLoopback: true });
  if (notLocal) return notLocal;
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const { meetingId } = await params;
  const stored = await getMeeting(meetingId);
  if (!stored) return NextResponse.json({ error: 'Meeting not found.' }, { status: 404 });

  const jsonBody = await readJsonBody(request);
  if (!jsonBody.ok) return jsonBody.response;
  if (!jsonBody.value || typeof jsonBody.value !== 'object' || Array.isArray(jsonBody.value)) {
    return NextResponse.json({ error: 'Expected an Ultrateam start request object.' }, { status: 400 });
  }

  try {
    const { meeting, teamId } = await meetingEngine.commissionTeam(
      meetingId,
      jsonBody.value as UltrateamStartRequest,
    );
    return NextResponse.json({ teamId, meeting: await meetingForApi(meeting) }, { status: 201 });
  } catch (error) {
    const refused = refusedMeetingAction(error);
    if (refused) return refused;
    const message = error instanceof Error ? error.message : 'Failed to commission Ultrateam.';
    const status = /not found|no such/i.test(message) ? 404 : /no ai|already/i.test(message) ? 409 : 400;
    return NextResponse.json({ error: message }, { status });
  }
}

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
