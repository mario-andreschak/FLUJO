import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { listA2APeers, otherAddress, registerA2APeer } from '@/backend/services/a2a';
import { linkedA2AWorkRefusal } from '@/backend/services/a2a/access';
import type { RegisterA2APeerInput } from '@/shared/types/a2a';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertLocalRequest, assertOwnerWriteRequest } from '@/utils/http/localRequest';

export const dynamic = 'force-dynamic';

async function GET_handler(request: NextRequest) {
  const linkedRefusal = linkedA2AWorkRefusal();
  if (linkedRefusal) return NextResponse.json({ error: linkedRefusal }, { status: 403 });
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const locked = await assertUnlocked();
  if (locked) return locked;
  const peers = await listA2APeers();
  return NextResponse.json({ peers }, { headers: { 'Cache-Control': 'no-store' } });
}

async function POST_handler(request: NextRequest) {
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
  try {
    const peer = await registerA2APeer(body.value as RegisterA2APeerInput);
    return NextResponse.json({ peer }, { status: 201, headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'The outside agent could not be connected.', ...otherAddress(error) },
      { status: 400 },
    );
  }
}

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
