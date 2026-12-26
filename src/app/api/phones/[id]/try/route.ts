import { NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { tryPhone } from '@/backend/services/phones';
import { personNow } from '@/backend/services/phones/whoHears';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { refusedForPhones } from '../../_shared';

export const runtime = 'nodejs';

/** Sends one message to a phone, so that the person sees whether it arrives. */
async function POST_handler(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const refused = refusedForPhones(request);
  if (refused) return refused;
  const handed = await tryPhone((await params).id, personNow());
  return NextResponse.json({ state: handed?.state ?? 'gone' });
}

export const POST = withWorkspaceRoute(POST_handler);
