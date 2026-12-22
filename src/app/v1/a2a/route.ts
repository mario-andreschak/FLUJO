import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { buildLocalAgentCard, handleA2AJsonRpc } from '@/backend/services/a2a';
import { currentAccountPrincipal } from '@/backend/services/accounts/context';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { checkChatRateLimit } from '@/utils/http/chatRateLimit';
import { linkedMachineCaller } from '@/backend/services/fleet/fleetCaller';
import { readJsonBody } from '@/utils/http/jsonBody';

export const dynamic = 'force-dynamic';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': '*',
  'Cache-Control': 'no-store',
};

async function OPTIONS_handler(_request: NextRequest) {
  return new NextResponse(null, { status: 204, headers: corsHeaders });
}

async function GET_handler(request: NextRequest) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const url = new URL(request.url);
  const agentRef = url.searchParams.get('agent') ?? undefined;
  try {
    const card = await buildLocalAgentCard(url.origin, { agentRef });
    return NextResponse.json(card, { status: 200, headers: corsHeaders });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'A2A agent not found.';
    return NextResponse.json({ error: message }, { status: 404, headers: corsHeaders });
  }
}

export function callerIdForA2ARequest(request: NextRequest): string {
  const fleetCaller = linkedMachineCaller();
  if (fleetCaller) return `fleet:${fleetCaller}`;
  const principal = currentAccountPrincipal();
  if (principal) return `account:${principal.userId}`;
  const authorization = request.headers.get('authorization')?.trim();
  if (authorization) {
    return `bearer:${createHash('sha256').update(authorization).digest('hex')}`;
  }
  return 'local-owner';
}

async function POST_handler(request: NextRequest) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;

  const rate = checkChatRateLimit(request.headers.get('x-forwarded-for'));
  if (rate !== 'allowed') {
    return NextResponse.json(
      {
        jsonrpc: '2.0',
        id: null,
        error: {
          code: -32029,
          message: 'Rate limit exceeded. Retry later.',
        },
      },
      { status: 429, headers: { ...corsHeaders, 'Retry-After': '60' } },
    );
  }

  const parsed = await readJsonBody(request);
  if (!parsed.ok) {
    return NextResponse.json(
      {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error: invalid JSON payload.' },
      },
      { status: 400, headers: corsHeaders },
    );
  }

  const url = new URL(request.url);
  const agentRef = url.searchParams.get('agent') ?? undefined;
  const outcome = await handleA2AJsonRpc(parsed.value, {
    origin: url.origin,
    callerId: callerIdForA2ARequest(request),
    agentRef,
    signal: request.signal,
  });

  if (outcome.kind === 'sse') {
    return new Response(outcome.stream, {
      status: 200,
      headers: {
        ...corsHeaders,
        'Content-Type': 'text/event-stream; charset=utf-8',
        Connection: 'keep-alive',
      },
    });
  }

  return NextResponse.json(outcome.body, { status: outcome.status, headers: corsHeaders });
}

export const OPTIONS = withWorkspaceRoute(OPTIONS_handler);
export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
