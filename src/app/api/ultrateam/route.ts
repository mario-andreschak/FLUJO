import { NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { listChatUltrateams, listUltrateams, viewUltrateam } from '@/backend/services/ultrateam';
import type { UltrateamView } from '@/shared/types/ultrateam';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { createLogger } from '@/utils/logger';

export const runtime = 'nodejs';

const log = createLogger('app/api/ultrateam/route');
const CONVERSATION_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The Ultrateams of one chat (`?conversationId=`), or of the whole workspace,
 * as their cards show them (#1706): members, the board's columns, messages.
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

export const GET = withWorkspaceRoute(GET_handler);
