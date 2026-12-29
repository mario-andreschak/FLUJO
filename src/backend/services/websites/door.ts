import { NextResponse } from 'next/server';
import { isWorkerMode } from '@/backend/services/workspace/workerMode';
import { isOnlyOpened, isRequestHostAllowed, otherWebsiteOf } from '@/utils/http/localRequest';
import { areKeysInUse, isWebsiteAllowed, noteTurnedAway } from './index';

/** Lets the page that asks read the answer, and no other page. */
function readableBy(request: Request): Record<string, string> {
  const origin = request.headers.get('origin');
  return { Vary: 'Origin', ...(origin && { 'Access-Control-Allow-Origin': origin, 'Access-Control-Expose-Headers': '*' }) };
}

/** Goes on to the AI and agent addresses, or gives the answer that is there already. */
export function letIn(request: Request, answer = NextResponse.next()): NextResponse {
  Object.entries(readableBy(request)).forEach(([name, value]) => answer.headers.set(name, value));
  return answer;
}

const turnAway = (error: string): NextResponse =>
  NextResponse.json({ error }, { status: 403, headers: { 'Cache-Control': 'no-store' } });

/** The answer to a link or a picture, and to another website that may not use the AI and agent addresses; null for everybody else. */
export async function turnAwayWebsite(request: Request, hasKey: boolean): Promise<NextResponse | null> {
  if (hasKey) return null;
  const website = otherWebsiteOf(request);
  if (isOnlyOpened(request) && (!website || request.headers.get('sec-fetch-site') === 'none')) {
    return turnAway('Only opening this address starts no agent, because a link in a mail or a picture in a chat could do that too. Send the request from a program, or write in a chat.');
  }
  if (!website) return null;
  if (await areKeysInUse()) return turnAway('A website needs a key of this FLUJO. Send it as "Authorization: Bearer <key>".');
  if (await isWebsiteAllowed(website)) return null;
  noteTurnedAway(website);
  return turnAway('This website may not use FLUJO. Whoever uses this FLUJO can allow it in Settings, under "Websites that may use FLUJO".');
}

/** A browser asks first whether a page may send its request. The request itself is looked at again. */
export async function answerBrowserQuestion(request: Request): Promise<NextResponse> {
  if (!isWorkerMode() && !isRequestHostAllowed(request.headers.get('host'))) return new NextResponse(null, { status: 403 });
  const wantsToSend = request.headers.get('access-control-request-headers') ?? '';
  const hasKey = /(?:^|,)\s*authorization\s*(?:,|$)/i.test(wantsToSend) && await areKeysInUse();
  return await turnAwayWebsite(request, hasKey) ?? new NextResponse(null, {
    status: 204,
    headers: {
      ...readableBy(request),
      'Access-Control-Allow-Methods': request.headers.get('access-control-request-method') ?? 'GET, POST',
      'Access-Control-Allow-Headers': wantsToSend,
    },
  });
}
