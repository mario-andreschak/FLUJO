import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { meetingEngine } from '@/backend/execution/meeting';
import { sanitizeMeetingForApi } from '@/backend/services/meetings/store';
import type { CreateMeetingParticipantInput } from '@/shared/types/meeting';
import type { UltrateamStartRequest } from '@/shared/types/ultrateam';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertLocalRequest } from '@/utils/http/localRequest';

export const dynamic = 'force-dynamic';

interface ConsultRequestBody {
  id?: string;
  conversationId: string;
  upToMessageId?: string;
  ask?: string;
  participants: CreateMeetingParticipantInput[];
  ultrateam?: UltrateamStartRequest;
  ultracode?: 'off' | 'on';
  autoStart?: boolean;
}

async function POST_handler(request: NextRequest) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const jsonBody = await readJsonBody(request);
  if (!jsonBody.ok) return jsonBody.response;
  if (!jsonBody.value || typeof jsonBody.value !== 'object' || Array.isArray(jsonBody.value)) {
    return NextResponse.json({ error: 'Expected a JSON object.' }, { status: 400 });
  }
  const input = jsonBody.value as ConsultRequestBody;
  if (typeof input.conversationId !== 'string' || !input.conversationId.trim()) {
    return NextResponse.json({ error: 'conversationId is required.' }, { status: 400 });
  }
  if (!Array.isArray(input.participants) || input.participants.length === 0) {
    return NextResponse.json({ error: 'Select at least one participant for a second opinion.' }, { status: 400 });
  }
  if (
    input.participants.some(
      (p) => p !== null && typeof p === 'object' && ('personaId' in p || 'fleet' in p || 'a2a' in p),
    )
  ) {
    const notLocal = assertLocalRequest(request, { strictLoopback: true });
    if (notLocal) return notLocal;
  }

  try {
    const meeting = await meetingEngine.createConsult(input);
    return NextResponse.json({ meeting: sanitizeMeetingForApi(meeting) }, { status: 201 });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to start consult.';
    const notFound = /not found/i.test(message);
    const invalid =
      /(?:requires|must|invalid|unsafe|unsupported|duplicate|has no|not linked|select|was not started)/i.test(message);
    return NextResponse.json(
      { error: message },
      { status: notFound ? 404 : invalid ? 400 : 500 },
    );
  }
}

export const POST = withWorkspaceRoute(POST_handler);
