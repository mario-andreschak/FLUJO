import { NextRequest, NextResponse } from 'next/server';

// FLUJO_INSTALLATION_WIDE_ROUTE: whether this installation told about its one telemetry heartbeat.
import { noticeWasShown, wasNoticeShown } from '@/backend/services/telemetry';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';

export const dynamic = 'force-dynamic';

/** Whether the person has been told about the daily signal. Before that nothing is sent. */
export async function GET(request: NextRequest) {
  const refused = assertLocalRequest(request) ?? await assertUnlocked();
  return refused ?? NextResponse.json({ told: await wasNoticeShown() });
}

export async function POST(request: NextRequest) {
  const refused = assertLocalRequest(request) ?? await assertUnlocked();
  if (refused) return refused;
  await noticeWasShown();
  return NextResponse.json({ told: true });
}
