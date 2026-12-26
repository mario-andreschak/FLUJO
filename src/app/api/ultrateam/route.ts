import { NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { listChatUltrateams, listUltrateams, startUltrateamTeam, viewUltrateam } from '@/backend/services/ultrateam';
import { answerUltrateamError } from './_answer';
import type { UltrateamView } from '@/shared/types/ultrateam';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { readJsonBody } from '@/utils/http/jsonBody';
import { createLogger } from '@/utils/logger';

export const runtime = 'nodejs';

const log = createLogger('app/api/ultrateam/route');
const CONVERSATION_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The Ultrateams of one chat (`?conversationId=`), or of the whole workspace,
 * as their cards show them (#1706): members and the board's columns. What they write is under `/{teamId}/events`.
 */
async function GET_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const conversationId = new URL(request.url).searchParams.get('conversationId');
  if (conversationId !== null && !CONVERSATION_ID.test(conversationId)) {
    return NextResponse.json({ error: 'Invalid conversationId' }, { status: 400 });
  }
  const records = conversationId ? await listChatUltrateams(conversationId) : await listUltrateams();
  const teams: UltrateamView[] = [];
  for (const record of records) {
    try { teams.push(await viewUltrateam(record)); }
    catch (error) { log.warn('Could not read a team\'s board; it is left out of this answer', { teamId: record.teamId, error }); }
  }
  return NextResponse.json({ teams }, { headers: { 'Cache-Control': 'no-store' } });
}

/**
 * Starts a team without a chat command (#1889): `{goal, members[{name, role, model?, effort?, machineId?,
 * instructions?}], checklist?, title?, conversationId?}` → `{teamId, conversationId}`. Without a
 * `conversationId` the team gets a chat of its own.
 */
async function POST_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  try {
    return NextResponse.json(await startUltrateamTeam(body.value), { status: 201 });
  } catch (error) {
    return answerUltrateamError(error, 'Starting the team');
  }
}

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
