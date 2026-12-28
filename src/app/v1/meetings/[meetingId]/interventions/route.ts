import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { withWorkspaceRoute } from '@/app/api/_workspace';
import { refusedMeetingAction } from '@/app/v1/meetings/_access';
import { sendMessage } from '@/backend/execution/flow/chatMessages';
import { meetingEngine } from '@/backend/execution/meeting';
import { currentStarter } from '@/backend/services/accounts/context';
import { whoseWorkNow } from '@/backend/services/accounts/whoseWork';
import { getMeeting, isPersonaScopedMeeting } from '@/backend/services/meetings/store';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { readJsonBody } from '@/utils/http/jsonBody';

export const dynamic = 'force-dynamic';

const Words = z.string().trim().min(1);

/** What a person asks of a meeting beside a message. One that has ended goes on with it. */
const Wish = z.union([
  z.object({ motion: z.object({ kind: z.enum(['finish', 'cancel', 'followup']), proposal: z.string().optional() }) }),
  z.object({ group: z.object({ participantIds: z.array(Words).min(2), topic: Words, maxRounds: z.number().int().min(1).optional() }) }),
]);

async function POST_handler(
  request: NextRequest,
  { params }: { params: Promise<{ meetingId: string }> },
) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const { meetingId } = await params;
  try {
    const meeting = await getMeeting(meetingId);
    if (!meeting) return NextResponse.json({ error: 'Meeting not found.' }, { status: 404 });
    if (isPersonaScopedMeeting(meeting)) {
      const notLocal = assertLocalRequest(request, { strictLoopback: true });
      if (notLocal) return notLocal;
    }
    const jsonBody = await readJsonBody(request);
    if (!jsonBody.ok) return jsonBody.response;
    const wish = Wish.safeParse(jsonBody.value);
    if (wish.success) {
      await meetingEngine.hear(meetingId, wish.data);
      return NextResponse.json({ accepted: true }, { status: 202 });
    }
    const body = jsonBody.value as { content?: unknown };
    const content = typeof body.content === 'string' ? body.content.trim() : '';
    if (!content) return NextResponse.json({ error: 'Write a message for the participants.' }, { status: 400 });
    if (meetingEngine.worksForSomebodyElse(meeting, whoseWorkNow())) {
      await sendMessage(meetingId, { clientId: crypto.randomUUID(), text: content, when: 'now' }, currentStarter());
      return NextResponse.json({ accepted: true }, { status: 202 });
    }
    const event = await meetingEngine.messageParticipants(meetingId, content);
    return NextResponse.json({ event }, { status: 202 });
  } catch (error) {
    const refused = refusedMeetingAction(error);
    if (refused) return refused;
    const message = error instanceof Error ? error.message : 'Could not message meeting participants.';
    const status = /not found/i.test(message)
      ? 404
      : /only a live meeting/i.test(message)
        ? 409
        : /unsafe|invalid json/i.test(message)
          ? 400
          : 500;
    return NextResponse.json({
      error: status === 500 ? 'Could not message meeting participants.' : message,
    }, { status });
  }
}

export const POST = withWorkspaceRoute(POST_handler);
