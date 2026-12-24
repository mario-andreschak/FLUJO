import { NextRequest, NextResponse } from 'next/server';

import { withWorkspaceRoute } from '@/app/api/_workspace';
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
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to load meeting.';
    const status = /unsafe|invalid/i.test(message) ? 400 : 500;
    return NextResponse.json({ error: status === 400 ? message : 'Failed to load meeting.' }, { status });
  }
  const body = (await readJsonBodyOr(request, {})) as { reason?: unknown } | null;
  const reason = typeof body?.reason === 'string' && body.reason.trim() ? body.reason.trim() : undefined;
  try {
    const meeting = await meetingEngine.cancel(meetingId, reason);
    return NextResponse.json({ meeting: await meetingForApi(meeting) });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to cancel meeting.';
    const status = message.includes('not found') ? 404 : /unsafe|invalid/i.test(message) ? 400 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}

export const POST = withWorkspaceRoute(POST_handler);
