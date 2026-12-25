import { NextResponse } from 'next/server';
import { isWorkerMode } from '@/backend/services/workspace/workerMode';
import { isRequestHostAllowed, otherWebsiteOf } from '@/utils/http/localRequest';
import { areKeysInUse, isWebsiteAllowed, noteTurnedAway } from './index';

/** Lets the page that asks read the answer, and no other page. */
function readableBy(request: Request): Record<string, string> {
  const origin = request.headers.get('origin');
  return { Vary: 'Origin', ...(origin && { 'Access-Control-Allow-Origin': origin, 'Access-Control-Expose-Headers': '*' }) };
}

/** Goes on to the AI and agent addresses. */
export const letIn = (request: Request): NextResponse => NextResponse.next({ headers: readableBy(request) });

/** The answer to another website that may not use the AI and agent addresses; null when it may, and for everybody else. */
export async function turnAwayWebsite(request: Request, { hasKey, byBrowser }: { hasKey: boolean; byBrowser?: boolean }): Promise<NextResponse | null> {
  const website = otherWebsiteOf(request, byBrowser);
  if (!website || hasKey || await isWebsiteAllowed(website)) return null;
  noteTurnedAway(website);
  return NextResponse.json(
    { error: 'This website may not use FLUJO. Whoever uses this FLUJO can allow it in Settings, under "Websites that may use FLUJO".' },
    { status: 403, headers: { 'Cache-Control': 'no-store' } },
  );
}

/** A browser asks first whether a page may send its request. The request itself is looked at again. */
export async function answerBrowserQuestion(request: Request): Promise<NextResponse> {
  if (!isWorkerMode() && !isRequestHostAllowed(request.headers.get('host'))) return new NextResponse(null, { status: 403 });
  const wantsToSend = request.headers.get('access-control-request-headers') ?? '';
  const hasKey = /(?:^|,)\s*authorization\s*(?:,|$)/i.test(wantsToSend) && await areKeysInUse();
  return await turnAwayWebsite(request, { hasKey }) ?? new NextResponse(null, {
    status: 204,
    headers: {
      ...readableBy(request),
      'Access-Control-Allow-Methods': request.headers.get('access-control-request-method') ?? 'GET, POST',
      'Access-Control-Allow-Headers': wantsToSend,
    },
  });
}
