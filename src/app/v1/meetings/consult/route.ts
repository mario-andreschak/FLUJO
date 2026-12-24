import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { participantsDenied, refusedMeetingAction } from '@/app/v1/meetings/_access';
import { meetingEngine } from '@/backend/execution/meeting';
import { meetingForApi } from '@/backend/execution/meeting/participantTargets';
import { MEETING_ORIGIN_LIMITS } from '@/backend/services/meetings/store';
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
  leftOutMessageIds?: string[];
  ask?: string;
  participants: CreateMeetingParticipantInput[];
  ultrateam?: UltrateamStartRequest;
  ultracode?: 'off' | 'on';
  autoStart?: boolean;
}

/** The longest text each optional field takes. */
const TEXT_LIMITS = { id: 256, ...MEETING_ORIGIN_LIMITS } as const;

function textProblem(input: ConsultRequestBody): string | undefined {
  for (const [field, limit] of Object.entries(TEXT_LIMITS)) {
    const value: unknown = input[field as keyof typeof TEXT_LIMITS];
    if (value === undefined || value === null) continue;
    if (typeof value !== 'string' || value.length > limit) return `${field} is a text of at most ${limit} characters.`;
    if (field === 'id' && !value.trim()) return 'id is empty. Leave it out to get a new one.';
  }
  return undefined;
}

/** How many messages one second opinion can leave out. */
const MAX_LEFT_OUT_MESSAGES = 1000;

/** A list that cannot be read is refused, never skipped: its messages would go out. */
function leftOutProblem(ids: unknown): string | undefined {
  const limit = MEETING_ORIGIN_LIMITS.upToMessageId;
  if (ids === undefined) return undefined;
  if (Array.isArray(ids) && ids.length <= MAX_LEFT_OUT_MESSAGES
    && ids.every((id) => typeof id === 'string' && id.length > 0 && id.length <= limit)) return undefined;
  return `leftOutMessageIds is a list of at most ${MAX_LEFT_OUT_MESSAGES} message ids, each a text of 1 to ${limit} characters.`;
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
  const problem = textProblem(input) ?? leftOutProblem(input.leftOutMessageIds);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  if (!Array.isArray(input.participants) || input.participants.length === 0) {
    return NextResponse.json({ error: 'Select at least one participant for a second opinion.' }, { status: 400 });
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
