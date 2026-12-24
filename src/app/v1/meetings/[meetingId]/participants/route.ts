import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { participantsDenied, refusedMeetingAction } from '@/app/v1/meetings/_access';
import { meetingForApi } from '@/backend/execution/meeting/participantTargets';
import { meetingEngine } from '@/backend/execution/meeting';
import {
  getMeeting,
  isPersonaScopedMeeting,
} from '@/backend/services/meetings/store';
import type { CreateMeetingParticipantInput } from '@/shared/types/meeting';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertLocalRequest } from '@/utils/http/localRequest';

export const dynamic = 'force-dynamic';

async function POST_handler(
  request: NextRequest,
  { params }: { params: Promise<{ meetingId: string }> },
) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const { meetingId } = await params;
  const stored = await getMeeting(meetingId);
  if (!stored) return NextResponse.json({ error: 'Meeting not found.' }, { status: 404 });

  const jsonBody = await readJsonBody(request);
  if (!jsonBody.ok) return jsonBody.response;
  if (!jsonBody.value || typeof jsonBody.value !== 'object' || Array.isArray(jsonBody.value)) {
    return NextResponse.json({ error: 'Expected a participant JSON object.' }, { status: 400 });
  }
  const participant = jsonBody.value as CreateMeetingParticipantInput;
  if (isPersonaScopedMeeting(stored)) {
    const notLocal = assertLocalRequest(request, { strictLoopback: true });
    if (notLocal) return notLocal;
  }
  const denied = await participantsDenied(request, participant);
  if (denied) return denied;

  try {
    const updated = await meetingEngine.addParticipant(meetingId, participant);
    return NextResponse.json({ meeting: await meetingForApi(updated) }, { status: 201 });
  } catch (error) {
    const refused = refusedMeetingAction(error);
    if (refused) return refused;
    const message = error instanceof Error ? error.message : 'Failed to add participant.';
    const status = /not found/i.test(message)
      ? 404
      : /wait for the current|already in use|duplicate|at most/i.test(message)
        ? 409
        : 400;
    return NextResponse.json({ error: message }, { status });
  }
}

export const POST = withWorkspaceRoute(POST_handler);
