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
import { assertLocalRequest } from '@/utils/http/localRequest';
import { readJsonBodyOr } from '@/utils/http/jsonBody';

export const dynamic = 'force-dynamic';

async function POST_handler(
  request: NextRequest,
  { params }: { params: Promise<{ meetingId: string }> },
) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const { meetingId } = await params;
  try {
    const stored = await getMeeting(meetingId);
    if (!stored) return NextResponse.json({ error: 'Meeting not found.' }, { status: 404 });
    if (isPersonaScopedMeeting(stored)) {
      const notLocal = assertLocalRequest(request, { strictLoopback: true });
      if (notLocal) return notLocal;
    }

    const body = (await readJsonBodyOr(request, {})) as {
      direction?: unknown;
      addRounds?: unknown;
      maxRounds?: unknown;
    } | null;
    const direction = typeof body?.direction === 'string' && body.direction.trim() ? body.direction.trim() : undefined;
    if (direction && direction.length > 12_000) {
      return NextResponse.json(
        { error: 'Continuation prompt must be at most 12,000 characters.' },
        { status: 400 },
      );
    }
    const maxRounds =
      typeof body?.maxRounds === 'number' && Number.isSafeInteger(body.maxRounds) && body.maxRounds >= 1
        ? body.maxRounds
        : undefined;
    const addRounds =
      typeof body?.addRounds === 'number' && Number.isSafeInteger(body.addRounds) && body.addRounds >= 1
        ? body.addRounds
        : undefined;

    const meeting = await meetingEngine.resume(meetingId, direction, { maxRounds, addRounds });
    return NextResponse.json({ meeting: await meetingForApi(meeting) });
  } catch (error) {
    const refused = refusedMeetingAction(error);
    if (refused) return refused;
    const message = error instanceof Error ? error.message : 'Failed to continue meeting.';
    const status = message.includes('not found')
      ? 404
      : /not finished|no participants|already/i.test(message)
        ? 409
        : /unsafe|invalid/i.test(message)
          ? 400
          : 500;
    return NextResponse.json({ error: message }, { status });
  }
}

export const POST = withWorkspaceRoute(POST_handler);
