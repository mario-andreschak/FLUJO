import { NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { noteUse } from '@/backend/services/phones';
import { personNow } from '@/backend/services/phones/whoHears';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { refusedForPhones } from '../_shared';

export const runtime = 'nodejs';

/** A window says that somebody uses it, or that they left it. Phones wait with their messages meanwhile. */
async function POST_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const refused = refusedForPhones(request);
  if (refused) return refused;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const { window, agoMs, left, cleared } = body.value;
  if (typeof window !== 'string' || window.length > 64 || typeof agoMs !== 'number' || !(agoMs >= 0) || typeof left !== 'boolean'
    || (cleared !== undefined && typeof cleared !== 'string')) {
    return NextResponse.json({ error: 'Say which window it is, how long ago it was used, and whether it was left.' }, { status: 400 });
  }
  noteUse(personNow(), window, { agoMs, left, cleared });
  return new Response(null, { status: 204 });
}

export const POST = withWorkspaceRoute(POST_handler);
