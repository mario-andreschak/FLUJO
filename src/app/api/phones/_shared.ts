import { NextResponse } from 'next/server';
import { linkedMachineCaller } from '@/backend/services/fleet/fleetCaller';
import { assertLocalRequest } from '@/utils/http/localRequest';

/** A phone belongs to a person who opened FLUJO themselves, never to a linked machine. */
export function refusedForPhones(request: Request): Response | null {
  const refused = assertLocalRequest(request);
  if (refused) return refused;
  return linkedMachineCaller() ? NextResponse.json({ error: 'Linked machines have no phones here.' }, { status: 403 }) : null;
}
