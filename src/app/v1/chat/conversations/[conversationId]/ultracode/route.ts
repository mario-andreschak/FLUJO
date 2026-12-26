import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { loadChatUltracode, setChatUltracodeMode } from '@/backend/services/ultracode/chatUltracode';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { readJsonBody } from '@/utils/http/jsonBody';

type Params = { params: Promise<{ conversationId: string }> };

async function admit(request: NextRequest, { params }: Params): Promise<{ conversationId: string } | NextResponse> {
  const locked = await assertUnlocked({ openai: true, toRead: request.method === 'GET' });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const { conversationId } = await params;
  if (!conversationId || !/^[A-Za-z0-9_-]{1,64}$/.test(conversationId)) {
    return NextResponse.json({ error: 'Invalid conversationId' }, { status: 400 });
  }
  return { conversationId };
}

/** Whether `/ultracode on` keeps workflows on for this chat (#1706). */
async function GET_handler(request: NextRequest, context: Params) {
  const admitted = await admit(request, context);
  if (admitted instanceof NextResponse) return admitted;
  const record = await loadChatUltracode(admitted.conversationId);
  return NextResponse.json({ mode: record?.mode ?? 'off' });
}

/** `{ "mode": "on" }` or `{ "mode": "off" }`; it applies from the chat's next turn. */
async function PUT_handler(request: NextRequest, context: Params) {
  const admitted = await admit(request, context);
  if (admitted instanceof NextResponse) return admitted;
  const jsonBody = await readJsonBody(request);
  if (!jsonBody.ok) return jsonBody.response;
  const mode = (jsonBody.value as { mode?: unknown } | null)?.mode;
  if (mode !== 'on' && mode !== 'off') return NextResponse.json({ error: 'Send { "mode": "on" } or { "mode": "off" }.' }, { status: 400 });
  const record = await setChatUltracodeMode(admitted.conversationId, mode);
  return NextResponse.json({ mode: record.mode });
}

export const GET = withWorkspaceRoute(GET_handler);
export const PUT = withWorkspaceRoute(PUT_handler);
