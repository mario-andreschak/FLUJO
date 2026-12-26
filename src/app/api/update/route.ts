import { after, NextRequest, NextResponse } from 'next/server';
import { goBack, lookForNewest, renew, sayLater, sayNew, startAnew, stopFetching, versionNews } from '@/backend/services/newVersions';
import { RenewalFailure } from '@/backend/services/newVersions/programs';
import type { VersionAction } from '@/shared/types/newVersions';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBodyOr } from '@/utils/http/jsonBody';
import { assertLocalRequest } from '@/utils/http/localRequest';

// FLUJO_INSTALLATION_WIDE_ROUTE: the versions of the FLUJO installation itself.

export const dynamic = 'force-dynamic';

const ACTIONS: Record<VersionAction, (on: boolean) => Promise<unknown>> = {
  look: lookForNewest,
  renew,
  stop: stopFetching,
  later: sayLater,
  back: () => goBack(after),
  say: sayNew,
  startAgain: () => startAnew(after),
};

/** GET /api/update: what runs, what is newer, and how renewing it goes. It never asks anyone outside. */
export async function GET(request: NextRequest) {
  const refused = assertLocalRequest(request) ?? await assertUnlocked();
  return refused ?? NextResponse.json(await versionNews());
}

/** POST /api/update { action, on? }: looks now, renews, stops fetching, waits a week, goes back a version, starts the same one again, or turns the notices on or off. */
export async function POST(request: NextRequest) {
  const refused = assertLocalRequest(request) ?? await assertUnlocked();
  if (refused) return refused;
  const { action, on } = await readJsonBodyOr(request, {}) as { action?: string; on?: boolean };
  if (!action || !Object.hasOwn(ACTIONS, action)) return NextResponse.json({ error: `Unknown action: ${action}` }, { status: 400 });
  try {
    await ACTIONS[action as VersionAction](on === true);
  } catch (error) {
    const { reason, message } = RenewalFailure.from(error);
    return NextResponse.json({ error: message, code: reason }, { status: 503 });
  }
  return NextResponse.json(await versionNews());
}
