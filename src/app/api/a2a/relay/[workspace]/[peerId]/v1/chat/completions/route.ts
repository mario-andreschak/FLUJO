import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertA2ARelayToken, handleA2ARelayChatCompletion } from '@/backend/services/a2a';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ workspace: string; peerId: string }> };

async function POST_handler(request: NextRequest, { params }: Params) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const { workspace, peerId } = await params;
  let peer;
  try {
    peer = await assertA2ARelayToken(request, workspace, peerId);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Forbidden.' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  if (!body.value || typeof body.value !== 'object' || Array.isArray(body.value)) {
    return NextResponse.json({ error: { message: 'Expected JSON object.' } }, { status: 400 });
  }
  try {
    return await handleA2ARelayChatCompletion(
      peer,
      body.value as Record<string, unknown>,
      request.signal,
    );
  } catch (error) {
    return NextResponse.json(
      {
        error: {
          message: error instanceof Error ? error.message : 'A2A peer failed.',
          type: 'a2a_peer_error',
        },
      },
      { status: 502, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}

export const POST = withWorkspaceRoute(POST_handler);
