import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertA2ARelayToken, buildA2ARelayModelsResponse } from '@/backend/services/a2a';
import { assertUnlocked } from '@/utils/encryption/lockGate';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ workspace: string; peerId: string }> };

async function GET_handler(request: NextRequest, { params }: Params) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const { workspace, peerId } = await params;
  try {
    const peer = await assertA2ARelayToken(request, workspace, peerId);
    return buildA2ARelayModelsResponse(peer);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Forbidden.' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}

export const GET = withWorkspaceRoute(GET_handler);
