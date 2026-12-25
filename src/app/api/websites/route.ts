import { NextResponse, type NextRequest } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { allowWebsite, readWebsites, takeWebsiteBack } from '@/backend/services/websites';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertLocalRequest } from '@/utils/http/localRequest';

export const runtime = 'nodejs';

/** A website as browsers name it: `https://example.com`, with the port when it has one of its own. */
const isWebsite = (value: unknown): value is string => typeof value === 'string' && /^[a-z][a-z\d+.-]*:\/\/[^\s/?#@*]+$/.test(value);

/** Which other websites may use the AI and agent addresses of this FLUJO, and which ones asked last. */
async function GET_handler(request: NextRequest) {
  const refused = await assertUnlocked() ?? assertLocalRequest(request);
  return refused ?? NextResponse.json(await readWebsites());
}

async function POST_handler(request: NextRequest) {
  const refused = await assertUnlocked() ?? assertLocalRequest(request);
  if (refused) return refused;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const { website } = body.value;
  if (!isWebsite(website)) return NextResponse.json({ error: 'Name the website like "https://example.com".' }, { status: 400 });
  return NextResponse.json(await allowWebsite(website));
}

async function DELETE_handler(request: NextRequest) {
  const refused = await assertUnlocked() ?? assertLocalRequest(request);
  return refused ?? NextResponse.json(await takeWebsiteBack(request.nextUrl.searchParams.get('website') ?? ''));
}

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
export const DELETE = withWorkspaceRoute(DELETE_handler);
