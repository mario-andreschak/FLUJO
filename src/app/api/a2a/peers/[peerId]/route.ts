import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { A2APeerNotFoundError, deleteA2APeer, getA2APeer, otherAddress, refreshA2APeer } from '@/backend/services/a2a';
import { linkedA2AWorkRefusal } from '@/backend/services/a2a/access';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertLocalRequest, assertOwnerWriteRequest } from '@/utils/http/localRequest';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ peerId: string }> };

async function GET_handler(request: NextRequest, { params }: Params) {
  const linkedRefusal = linkedA2AWorkRefusal();
  if (linkedRefusal) return NextResponse.json({ error: linkedRefusal }, { status: 403 });
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const locked = await assertUnlocked();
  if (locked) return locked;
  const { peerId } = await params;
  const peer = await getA2APeer(peerId);
  if (!peer) return NextResponse.json({ error: 'This outside agent is not connected to FLUJO.' }, { status: 404 });
  return NextResponse.json({ peer }, { headers: { 'Cache-Control': 'no-store' } });
}

async function PATCH_handler(request: NextRequest, { params }: Params) {
  const linkedRefusal = linkedA2AWorkRefusal();
  if (linkedRefusal) return NextResponse.json({ error: linkedRefusal }, { status: 403 });
  const notLocal = assertOwnerWriteRequest(request);
  if (notLocal) return notLocal;
  const locked = await assertUnlocked();
  if (locked) return locked;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const { peerId } = await params;
  const updates =
    body.value && typeof body.value === 'object' && !Array.isArray(body.value)
      ? (body.value as Parameters<typeof refreshA2APeer>[1])
      : {};
  try {
    const peer = await refreshA2APeer(peerId, updates);
    return NextResponse.json({ peer }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'The outside agent could not be checked.';
    return NextResponse.json({ error: msg, ...otherAddress(error) }, { status: error instanceof A2APeerNotFoundError ? 404 : 400 });
  }
}

async function DELETE_handler(request: NextRequest, { params }: Params) {
  const linkedRefusal = linkedA2AWorkRefusal();
  if (linkedRefusal) return NextResponse.json({ error: linkedRefusal }, { status: 403 });
  const notLocal = assertOwnerWriteRequest(request);
  if (notLocal) return notLocal;
  const locked = await assertUnlocked();
  if (locked) return locked;
  const { peerId } = await params;
  try {
    const removed = await deleteA2APeer(peerId);
    if (!removed) return NextResponse.json({ error: 'This outside agent is not connected to FLUJO.' }, { status: 404 });
    return NextResponse.json({ deleted: true, ...removed }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'The outside agent could not be removed.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export const GET = withWorkspaceRoute(GET_handler);
export const PATCH = withWorkspaceRoute(PATCH_handler);
export const DELETE = withWorkspaceRoute(DELETE_handler);
