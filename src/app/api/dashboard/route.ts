import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { changeDashboard, changeIn, readDashboard } from '@/backend/services/dashboard';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertLocalRequest } from '@/utils/http/localRequest';

const headers = { 'Cache-Control': 'no-store' };

/** GET /api/dashboard: the views of apps the person who asks keeps on the dashboard. */
async function GET_handler(request: NextRequest) {
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const locked = await assertUnlocked();
  if (locked) return locked;
  return NextResponse.json(await readDashboard(), { headers });
}

/** PATCH /api/dashboard: what one window changed. The answer is the dashboard as it is now. Whoever may look at the workspace has one. */
async function PATCH_handler(request: NextRequest) {
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const locked = await assertUnlocked();
  if (locked) return locked;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const change = changeIn(body.value);
  if (!change) return NextResponse.json({ error: 'This is no change of a dashboard.' }, { status: 400, headers });
  return NextResponse.json(await changeDashboard(change), { headers });
}

export const GET = withWorkspaceRoute(GET_handler);
export const PATCH = withWorkspaceRoute(PATCH_handler);
