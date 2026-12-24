import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { A2APeerNotFoundError, invokeA2APeer } from '@/backend/services/a2a';
import { linkedA2AWorkRefusal } from '@/backend/services/a2a/access';
import type { A2AInvokeRequest } from '@/shared/types/a2a';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertOwnerWriteRequest } from '@/utils/http/localRequest';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ peerId: string }> };

async function POST_handler(request: NextRequest, { params }: Params) {
  const linkedRefusal = linkedA2AWorkRefusal();
  if (linkedRefusal) return NextResponse.json({ error: linkedRefusal }, { status: 403 });
  const notLocal = assertOwnerWriteRequest(request);
  if (notLocal) return notLocal;
  const locked = await assertUnlocked();
  if (locked) return locked;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  if (!body.value || typeof body.value !== 'object' || Array.isArray(body.value)) {
    return NextResponse.json({ error: 'Expected a JSON object.' }, { status: 400 });
  }
  const { peerId } = await params;
  try {
    const result = await invokeA2APeer(peerId, body.value as A2AInvokeRequest, {
      signal: request.signal,
    });
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'The outside agent did not answer.';
    return NextResponse.json({ error: msg }, { status: error instanceof A2APeerNotFoundError ? 404 : 502 });
  }
}

export const POST = withWorkspaceRoute(POST_handler);
