import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { refusedMeetingAction } from '@/app/v1/meetings/_access';
import { meetingForApi } from '@/backend/execution/meeting/participantTargets';
import { meetingEngine } from '@/backend/execution/meeting';
import {
  getMeeting,
  isPersonaScopedMeeting,
} from '@/backend/services/meetings/store';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBodyOr } from '@/utils/http/jsonBody';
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
  if (isPersonaScopedMeeting(stored)) {
    const notLocal = assertLocalRequest(request, { strictLoopback: true });
    if (notLocal) return notLocal;
  }

  const body = (await readJsonBodyOr(request, {})) as {
    maxRounds?: unknown;
    includeHost?: unknown;
    direction?: unknown;
    autoResume?: unknown;
  } | null;

  try {
    const promoted = await meetingEngine.promoteConsultToMeeting(meetingId, {
      ...(typeof body?.maxRounds === 'number' && Number.isSafeInteger(body.maxRounds) ? { maxRounds: body.maxRounds } : {}),
      ...(typeof body?.includeHost === 'boolean' ? { includeHost: body.includeHost } : {}),
      ...(typeof body?.direction === 'string' ? { direction: body.direction } : {}),
      ...(typeof body?.autoResume === 'boolean' ? { autoResume: body.autoResume } : {}),
    });
    return NextResponse.json({ meeting: await meetingForApi(promoted) });
  } catch (error) {
    const refused = refusedMeetingAction(error);
    if (refused) return refused;
    const message = error instanceof Error ? error.message : 'Failed to promote consult to meeting.';
    const status = /not found/i.test(message) ? 404 : /wait for|add at least/i.test(message) ? 409 : 400;
    return NextResponse.json({ error: message }, { status });
  }
}

export const POST = withWorkspaceRoute(POST_handler);
