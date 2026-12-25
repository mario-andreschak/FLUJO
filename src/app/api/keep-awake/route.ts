import { NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { readKeepAwake, saveKeepAwake } from '@/backend/services/stayAwake';
import { isKeepAwake } from '@/shared/keepAwake';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { createLogger } from '@/utils/logger';

export const runtime = 'nodejs';

const log = createLogger('app/api/keep-awake/route');

/** When this computer is kept from falling asleep while agents work. */
async function GET_handler(request: Request) {
  const refused = await assertUnlocked() ?? assertLocalRequest(request);
  return refused ?? NextResponse.json(await readKeepAwake());
}

async function PUT_handler(request: Request) {
  const refused = await assertUnlocked() ?? assertLocalRequest(request);
  if (refused) return refused;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const choice: unknown = body.value.keepAwake;
  if (!isKeepAwake(choice)) return NextResponse.json({ error: 'Choose "plugged-in", "always" or "never".' }, { status: 400 });
  try {
    return NextResponse.json(await saveKeepAwake(choice));
  } catch (error) {
    log.error('Could not save when this computer stays awake', error);
    return NextResponse.json({ error: 'save-failed' }, { status: 500 });
  }
}

export const GET = withWorkspaceRoute(GET_handler);
export const PUT = withWorkspaceRoute(PUT_handler);
