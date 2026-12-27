import { NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { loadUltrateam, pageUltrateamEvents, readEventsLimit } from '@/backend/services/ultrateam';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { answerUltrateamError } from '../../_answer';
import { refusal } from '@/shared/refusal';

export const runtime = 'nodejs';

type Params = { params: Promise<{ teamId: string }> };
const TEAM_ID = /^team-[a-z0-9]+-[a-f0-9]{8}$/;

/**
 * A team's whole board history, page by page (#1870): `?after=<cursor>&limit=<n>` (1 to 1000, default 200).
 * Answers `{events, cursor, more}`; give `cursor` as `after` for the next page.
 */
async function GET_handler(request: Request, { params }: Params) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const { teamId } = await params;
  if (!TEAM_ID.test(teamId ?? '')) return NextResponse.json({ error: 'Invalid teamId' }, { status: 400 });
  if (!await loadUltrateam(teamId)) return NextResponse.json(refusal('team-gone', 'There is no such team.'), { status: 404 });
  const query = new URL(request.url).searchParams;
  try {
    const page = await pageUltrateamEvents(teamId, { after: query.get('after'), limit: readEventsLimit(query.get('limit')) });
    return NextResponse.json(page, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return answerUltrateamError(error, 'Reading the team\'s history');
  }
}

export const GET = withWorkspaceRoute(GET_handler);
