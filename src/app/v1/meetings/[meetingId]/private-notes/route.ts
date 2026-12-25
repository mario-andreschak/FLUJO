import { randomUUID } from 'crypto';
import { NextRequest, NextResponse } from 'next/server';

import { withWorkspaceRoute } from '@/app/api/_workspace';
import { meetingEventBus } from '@/backend/services/meetings/MeetingEventBus';
import { readMeetingEvents } from '@/backend/services/meetings/eventLog';
import { getMeeting, isPersonaScopedMeeting } from '@/backend/services/meetings/store';
import type { MeetingNote } from '@/shared/types/meeting';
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
  const meeting = await getMeeting(meetingId);
  if (!meeting) return NextResponse.json({ error: 'Meeting not found.' }, { status: 404 });
  const notLocal = isPersonaScopedMeeting(meeting) ? assertLocalRequest(request, { strictLoopback: true }) : null;
  if (notLocal) return notLocal;
  const notes = (await readMeetingEvents(meetingId)).flatMap((event): MeetingNote[] =>
    event.type === 'private-note' ? [{ id: event.eventId, content: event.content, at: event.timestamp }] : []);
  return NextResponse.json({ notes });
}

async function POST_handler(
  request: NextRequest,
  { params }: { params: Promise<{ meetingId: string }> },
) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const { meetingId } = await params;
  try {
    if (!(await getMeeting(meetingId))) {
      return NextResponse.json({ error: 'Meeting not found.' }, { status: 404 });
    }
    const jsonBody = await readJsonBody(request);
    if (!jsonBody.ok) return jsonBody.response;
    const body = jsonBody.value as { content?: unknown };
    const content = typeof body.content === 'string' ? body.content.trim() : '';
    if (!content) return NextResponse.json({ error: 'Write something for the note.' }, { status: 400 });
    const event = await meetingEventBus.emit(meetingId, {
      type: 'private-note',
      audience: [],
      content,
      eventId: `${meetingId}:private-note:${randomUUID()}`,
    });
    return NextResponse.json({ event }, { status: 201 });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not save private note.';
    const status = /unsafe|invalid json/i.test(message) ? 400 : 500;
    return NextResponse.json({ error: status === 400 ? message : 'Could not save private note.' }, { status });
  }
}

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
