import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { participantsDenied, refusedMeetingAction } from '@/app/v1/meetings/_access';
import { meetingEngine } from '@/backend/execution/meeting';
import { meetingForApi } from '@/backend/execution/meeting/participantTargets';
import { UltrateamActionError } from '@/backend/services/ultrateam/teamErrors';
import type { CreateMeetingParticipantInput } from '@/shared/types/meeting';
import type { UltrateamStartRequest } from '@/shared/types/ultrateam';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { createLogger } from '@/utils/logger';

const log = createLogger('app/v1/meetings/consult/route');
export const dynamic = 'force-dynamic';

interface ConsultRequestBody {
  id?: string;
  conversationId: string;
  upToMessageId?: string;
  ask?: string;
  /** Who is asked; left out, FLUJO picks the best AI beside the one that answers in the chat. */
  participants?: CreateMeetingParticipantInput[];
  ultrateam?: UltrateamStartRequest;
  ultracode?: 'off' | 'on';
  autoStart?: boolean;
}

function textProblem(input: ConsultRequestBody): string | undefined {
  for (const field of ['id', 'upToMessageId', 'ask'] as const) {
    const value: unknown = input[field];
    if (value !== undefined && value !== null && typeof value !== 'string') return `${field} is a text.`;
  }
  return typeof input.id === 'string' && !input.id.trim() ? 'id is empty. Leave it out to get a new one.' : undefined;
}

/** The status for an error whose words the person can act on; undefined for one that says nothing to them. */
function statusOf(error: unknown): number | undefined {
  const message = error instanceof Error ? error.message : '';
  if (/^Meeting already exists/i.test(message) || /already in use/i.test(message)) return 409;
  if (/not found/i.test(message)) return 404;
  if (/(?:requires|is required|must|invalid|unsafe|unsupported|duplicate|has no|has multiple|not linked|select|was not started|is not ready|is disabled|is pending deletion)/i.test(message)) return 400;
  return error instanceof UltrateamActionError ? error.status : undefined;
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
  const problem = textProblem(input);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  if (input.participants !== undefined && (!Array.isArray(input.participants) || input.participants.length === 0)) {
    return NextResponse.json({ error: 'Choose at least one AI or agent, or leave participants out.' }, { status: 400 });
  }
  const denied = await participantsDenied(request, input.participants);
  if (denied) return denied;

  try {
    const meeting = await meetingEngine.createConsult(input);
    return NextResponse.json({ meeting: await meetingForApi(meeting) }, { status: 201 });
  } catch (error) {
    const refused = refusedMeetingAction(error);
    if (refused) return refused;
    const status = statusOf(error);
    if (!status) log.error('Failed to start consult', error);
    return NextResponse.json({ error: status ? (error as Error).message : 'Failed to start consult.' }, { status: status ?? 500 });
  }
}

export const POST = withWorkspaceRoute(POST_handler);
