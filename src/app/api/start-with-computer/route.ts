import { NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { startWithComputer } from '@/backend/launcher';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertLocalRequest } from '@/utils/http/localRequest';

export const runtime = 'nodejs';

/** Whether FLUJO starts together with this computer. `null` where only the person can see to that. */
async function GET_handler(request: Request) {
  const refused = await assertUnlocked() ?? assertLocalRequest(request);
  return refused ?? NextResponse.json({ starts: await startWithComputer() });
}

async function PUT_handler(request: Request) {
  const refused = await assertUnlocked() ?? assertLocalRequest(request);
  if (refused) return refused;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const { starts } = body.value;
  if (typeof starts !== 'boolean') return NextResponse.json({ error: '"starts" must be true or false.' }, { status: 400 });
  return NextResponse.json({ starts: await startWithComputer(starts) });
}

export const GET = withWorkspaceRoute(GET_handler);
export const PUT = withWorkspaceRoute(PUT_handler);
