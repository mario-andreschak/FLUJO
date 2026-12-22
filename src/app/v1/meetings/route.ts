import { NextRequest, NextResponse } from 'next/server';

import { withWorkspaceRoute } from '@/app/api/_workspace';
import { participantsDenied, refusedMeetingAction } from '@/app/v1/meetings/_access';
import { meetingForApi } from '@/backend/execution/meeting/participantTargets';
import { meetingEngine } from '@/backend/execution/meeting';
import {
  listMeetings,
  isPersonaScopedMeeting,
  summarizeMeeting,
} from '@/backend/services/meetings/store';
import type { CreateMeetingInput } from '@/shared/types/meeting';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { createLogger } from '@/utils/logger';
import { readJsonBody } from '@/utils/http/jsonBody';

const log = createLogger('app/v1/meetings/route');
export const dynamic = 'force-dynamic';

async function GET_handler(request: NextRequest) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  try {
    const meetings = await listMeetings();
    const hasPersonaMeetings = meetings.some(isPersonaScopedMeeting);
    let visible = meetings;
    if (hasPersonaMeetings) {
      const notLocal = assertLocalRequest(request, { strictLoopback: true });
      if (notLocal) {
        visible = meetings.filter(meeting => !isPersonaScopedMeeting(meeting));
      }
    }
    const originConversationId = request.nextUrl?.searchParams?.get('originConversationId')
      ?? new URL(request.url, 'http://localhost').searchParams.get('originConversationId');
    if (originConversationId) {
      visible = visible.filter((meeting) => meeting.origin?.conversationId === originConversationId);
      await Promise.all(visible
        .filter((meeting) => (meeting.mirroredSeq ?? -1) < meeting.lastEventSeq)
        .map((meeting) => meetingEngine.bringAnswersToChat(meeting.id)));
    }
    return NextResponse.json(visible.map(summarizeMeeting));
  } catch (error) {
    log.error('Failed to list meetings', error);
    return NextResponse.json({ error: 'Failed to list meetings.' }, { status: 500 });
  }
}

async function POST_handler(request: NextRequest) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const jsonBody = await readJsonBody(request);
  if (!jsonBody.ok) return jsonBody.response;
  const input: CreateMeetingInput = jsonBody.value as CreateMeetingInput;
  // Persona identity is a trusted local execution target, not part of the
  // remotely compatible meeting surface. Keep legacy Flow-only meeting calls
  // unchanged while preventing a remote body from selecting a Persona.
  const denied = await participantsDenied(request, input?.participants);
  if (denied) return denied;
  try {
    const meeting = await meetingEngine.create(input);
    return NextResponse.json(await meetingForApi(meeting), { status: 201 });
  } catch (error) {
    const refused = refusedMeetingAction(error);
    if (refused) return refused;
    const message = error instanceof Error ? error.message : 'Invalid meeting configuration.';
    const duplicate = /already exists/i.test(message);
    const invalid = error instanceof TypeError || /(?:requires|must|invalid|unsafe|unsupported|duplicate|not found|has no|cannot be)/i.test(message);
    if (!duplicate && !invalid) log.error('Failed to persist meeting', error);
    return NextResponse.json(
      { error: duplicate || invalid ? message : 'Failed to create meeting.' },
      { status: duplicate ? 409 : invalid ? 400 : 500 },
    );
  }
}

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
