import { NextResponse, type NextRequest } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { monthSpending, seeMonthAmount, setMonthAmount } from '@/backend/services/statistics/monthAmount';
import { mayLookAfterWorkspace } from '@/backend/services/statistics/viewer';
import type { MonthAmount } from '@/shared/types/monthAmount';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { isTimeZone } from '@/utils/shared/timeZone';

export const dynamic = 'force-dynamic';

const zoneOf = (value: unknown): string => (typeof value === 'string' && isTimeZone(value) ? value : 'UTC');

const answer = async (timeZone: string) => NextResponse.json(
  await monthSpending(timeZone, await mayLookAfterWorkspace()), { headers: { 'Cache-Control': 'private, no-store' } });

/** What AI services said was spent this month, and the amount after which FLUJO tells the person. `timeZone`: of the person. */
async function GET_handler(request: NextRequest) {
  const refused = assertLocalRequest(request) ?? await assertUnlocked();
  return refused ?? answer(zoneOf(new URL(request.url).searchParams.get('timeZone')));
}

/** `{ usd, timeZone, pausesAutomations? }` sets the amount, `{ usd: null }` takes it away, `{ isSeen: true }` closes the note. */
async function PUT_handler(request: NextRequest) {
  const refused = assertLocalRequest(request) ?? await assertUnlocked();
  if (refused) return refused;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const { usd, isSeen, pausesAutomations, timeZone } = (body.value ?? {}) as { [Key in keyof MonthAmount | 'isSeen']?: unknown };
  if (isSeen === true) await seeMonthAmount();
  else if (usd === null) await setMonthAmount(undefined);
  else if (typeof usd === 'number' && Number.isFinite(usd) && usd > 0) {
    await setMonthAmount({ usd, timeZone: zoneOf(timeZone), ...(pausesAutomations === true ? { pausesAutomations } : {}) });
  } else return NextResponse.json({ error: 'usd must be a number above 0, or null for none.' }, { status: 400 });
  return answer(zoneOf(timeZone));
}

export const GET = withWorkspaceRoute(GET_handler);
export const PUT = withWorkspaceRoute(PUT_handler);
