import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { closeOtherChatsLine, loadConversationMarks } from '@/backend/execution/flow/conversationMarks';
import { startBringingIn } from '@/backend/services/otherChats';
import { appsWithChats, otherChatsHere } from '@/backend/services/otherChats/here';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { isDiskFull } from '@/utils/transientFileRetry';
import { isRecord } from '@/shared/utils/records';
import { refusal } from '@/shared/refusal';

const NO_STORE = { 'Cache-Control': 'private, no-store' };

/**
 * GET /api/chat-imports/here: the chats of Claude Code and Codex on the computer FLUJO runs on, the newest first.
 * With `isReading` there may be more; ask again. `?apps=1` only says which of the apps have chats here,
 * and opens no file; it names none to a person who used or closed the line about them.
 */
async function GET_handler(request: NextRequest) {
  const refused = await assertUnlocked() ?? assertLocalRequest(request);
  if (refused) return refused;
  const onlyApps = request.nextUrl.searchParams.has('apps');
  if (!onlyApps) return NextResponse.json(await otherChatsHere(), { headers: NO_STORE });
  const { otherChatsLine } = await loadConversationMarks();
  return NextResponse.json({ apps: otherChatsLine === 'gone' ? [] : await appsWithChats() }, { headers: NO_STORE });
}

/** DELETE /api/chat-imports/here: the line on the start page about these chats is gone for the person who asks. */
async function DELETE_handler(request: NextRequest) {
  const refused = await assertUnlocked() ?? assertLocalRequest(request);
  if (refused) return refused;
  await closeOtherChatsLine();
  return new NextResponse(null, { status: 204, headers: NO_STORE });
}

/** POST /api/chat-imports/here with { chats: [{ id, title }] }: brings these in. Only ids of the list are known. */
async function POST_handler(request: NextRequest) {
  const refused = await assertUnlocked() ?? assertLocalRequest(request);
  if (refused) return refused;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const wanted: unknown[] = Array.isArray(body.value.chats) ? body.value.chats : [];
  const chats = wanted.filter(isRecord).flatMap(({ id, title }) => typeof id === 'string' ? [{ id, title: typeof title === 'string' ? title : '' }] : []);
  if (chats.length === 0) return NextResponse.json(refusal('choose-something', 'Choose at least one chat.'), { status: 400, headers: NO_STORE });
  try {
    return NextResponse.json({ import: await startBringingIn({ chats }) }, { status: 202, headers: NO_STORE });
  } catch (error) {
    if (!isDiskFull(error)) throw error;
    return NextResponse.json({ error: 'There is not enough free space on the disk.' }, { status: 507, headers: NO_STORE });
  }
}

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
export const DELETE = withWorkspaceRoute(DELETE_handler);
