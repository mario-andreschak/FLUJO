import { NextRequest, NextResponse } from 'next/server';

import { withWorkspaceRoute } from '@/app/api/_workspace';
import { meetingEngine } from '@/backend/execution/meeting';
import {
  listMeetings,
  isPersonaScopedMeeting,
  sanitizeMeetingForApi,
  summarizeMeeting,
} from '@/backend/services/meetings/store';
import { loadConversationStateReadOnly } from '@/backend/execution/flow/loadConversationState';
import { isPersonaOwnedConversationState } from '@/backend/execution/flow/personaConversationOwnership';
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
    return NextResponse.json(visible.map(summarizeMeeting));
  } catch (error) {
    log.error('Failed to list meetings', error);
    return NextResponse.json({ error: 'Failed to list meetings.' }, { status: 500 });
  }
}

/** A participant that starts from a chat repeats what is in it, so the caller must be allowed to read that chat. */
async function mayReadChatsToCopy(request: NextRequest, input: CreateMeetingInput): Promise<NextResponse | null> {
  if (!Array.isArray(input?.participants)) return null;
  for (const participant of input.participants) {
    if (typeof participant?.conversationId !== 'string') continue;
    const chat = await loadConversationStateReadOnly(participant.conversationId, undefined, { throwOnReadError: true });
    if (!chat) continue;
    const notLocal = assertLocalRequest(request, { strictLoopback: isPersonaOwnedConversationState(chat) });
    if (notLocal) return notLocal;
  }
  return null;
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
  if (
    Array.isArray(input?.participants)
    && input.participants.some((participant) =>
      participant !== null
      && typeof participant === 'object'
      && 'personaId' in participant)
  ) {
    const notLocal = assertLocalRequest(request, { strictLoopback: true });
    if (notLocal) return notLocal;
  }
  try {
    const mayNotRead = await mayReadChatsToCopy(request, input);
    if (mayNotRead) return mayNotRead;
    const meeting = await meetingEngine.create(input);
    return NextResponse.json(sanitizeMeetingForApi(meeting), { status: 201 });
  } catch (error) {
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
