import { NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { tryPhone } from '@/backend/services/phones';
import { personNow } from '@/backend/services/phones/whoHears';
import { refusedForPhones } from '../../_shared';

export const runtime = 'nodejs';

/** Sends one message to a phone, so that the person sees whether it arrives. */
async function POST_handler(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const refused = await refusedForPhones(request);
  if (refused) return refused;
  const handed = await tryPhone((await params).id, personNow());
  return handed ? NextResponse.json({ state: handed.state }) : NextResponse.json({ state: 'gone' }, { status: 404 });
}

export const POST = withWorkspaceRoute(POST_handler);
