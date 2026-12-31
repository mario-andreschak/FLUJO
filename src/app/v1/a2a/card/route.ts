import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { buildLocalAgentCard } from '@/backend/services/a2a';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { requestOrigin } from '@/utils/http/requestOrigin';

export const dynamic = 'force-dynamic';

async function GET_handler(request: NextRequest) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const url = new URL(request.url);
  const agentRef = url.searchParams.get('agent') ?? undefined;
  try {
    const card = await buildLocalAgentCard(requestOrigin(request), { agentRef });
    return NextResponse.json(card, { status: 200, headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'A2A agent not found.';
    return NextResponse.json({ error: message }, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }
}

export const GET = withWorkspaceRoute(GET_handler);
