import { NextResponse } from 'next/server';

import { withWorkspaceRoute } from '@/app/api/_workspace';
import { meetingForApi } from '@/backend/execution/meeting/participantTargets';
import { meetingEngine } from '@/backend/execution/meeting';
import { readMeetingEvents } from '@/backend/services/meetings/eventLog';
import {
  getMeeting,
  isPersonaScopedMeeting,
  saveMeeting,
} from '@/backend/services/meetings/store';
import { withMeetingControlLock } from '@/backend/services/meetings/controlLock';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { createLogger } from '@/utils/logger';

const log = createLogger('app/v1/meetings/[meetingId]/route');
export const dynamic = 'force-dynamic';

async function GET_handler(
  request: Request,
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
    if (!await meetingEngine.reconcileInterrupted(meetingId)) {
      return NextResponse.json({ error: 'Meeting not found.' }, { status: 404 });
    }
    if (new URL(request.url).searchParams.get('events') === 'none') {
      const meeting = await getMeeting(meetingId);
      return meeting ? NextResponse.json({ meeting: await meetingForApi(meeting) }) : NextResponse.json({ error: 'Meeting not found.' }, { status: 404 });
    }
    const detail = await withMeetingControlLock(meetingId, async () => {
      // Re-read only after acquiring the same lock used by Persona retirement
      // and anonymization. A reconciliation result obtained before deletion is
      // never allowed to overwrite the authoritative scrubbed snapshot.
      let meeting = await getMeeting(meetingId);
      if (!meeting) return null;
      const events = await readMeetingEvents(meetingId);
      // The event append is intentionally durable before the projection save. A
      // GET racing that tiny window must not return `running` beside a terminal
      // event (the browser would then subscribe beyond the terminal cursor and
      // wait forever). Treat the latest lifecycle event as authoritative and
      // repair the snapshot when needed.
      const lifecycle = [...events].reverse().find((event) =>
        event.type === 'meeting:started'
        || event.type === 'meeting:resumed'
        || event.type === 'meeting:completed'
        || event.type === 'meeting:cancelled'
        || event.type === 'meeting:error');
      if (
        lifecycle
        && (
          lifecycle.type === 'meeting:completed'
          || lifecycle.type === 'meeting:cancelled'
          || lifecycle.type === 'meeting:error'
        )
        && meeting.lastEventSeq < lifecycle.seq
      ) {
        meeting.status = lifecycle.type === 'meeting:completed'
          ? 'completed'
          : lifecycle.type === 'meeting:cancelled'
            ? 'cancelled'
            : 'error';
        meeting.phase = 'completed';
        meeting.completedAt = lifecycle.timestamp;
        meeting.lastEventSeq = lifecycle.seq;
        if (lifecycle.type === 'meeting:error') meeting.error = lifecycle.error;
        for (const participant of meeting.participants) {
          if (participant.status === 'running' || participant.status === 'waiting') participant.status = 'idle';
        }
        meeting = await saveMeeting(meeting);
      }
      return { meeting, events };
    });
    if (!detail) return NextResponse.json({ error: 'Meeting not found.' }, { status: 404 });
    // Recheck the authoritative marker as well as the optimistic pre-reconcile
    // snapshot. This preserves the strict boundary if a legacy record is
    // repaired or retired while the request is in progress.
    if (isPersonaScopedMeeting(detail.meeting)) {
      const notLocal = assertLocalRequest(request, { strictLoopback: true });
      if (notLocal) return notLocal;
    }
    return NextResponse.json({
      meeting: await meetingForApi(detail.meeting),
      events: detail.events,
    });
  } catch (error) {
    log.error('Failed to load meeting', { meetingId, error });
    const invalid = error instanceof Error && /unsafe|invalid/i.test(error.message);
    return NextResponse.json(
      { error: invalid ? 'Invalid meeting id.' : 'Failed to load meeting.' },
      { status: invalid ? 400 : 500 },
    );
  }
}

/** `{ "putAway": true }` takes the line of a finished second opinion out of its chat; the answers stay. */
async function PATCH_handler(
  request: Request,
  { params }: { params: Promise<{ meetingId: string }> },
) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  if ((body.value as { putAway?: unknown } | null)?.putAway !== true) {
    return NextResponse.json({ error: 'Expected { "putAway": true }.' }, { status: 400 });
  }
  const { meetingId } = await params;
  return withMeetingControlLock(meetingId, async () => {
    const meeting = await getMeeting(meetingId);
    if (!meeting?.origin) return NextResponse.json({ error: 'There is no second opinion with this id.' }, { status: 404 });
    const notLocal = isPersonaScopedMeeting(meeting) ? assertLocalRequest(request, { strictLoopback: true }) : null;
    if (notLocal) return notLocal;
    await saveMeeting({ ...meeting, origin: { ...meeting.origin, putAway: true } });
    return NextResponse.json({ putAway: true });
  });
}

export const GET = withWorkspaceRoute(GET_handler);
export const PATCH = withWorkspaceRoute(PATCH_handler);
