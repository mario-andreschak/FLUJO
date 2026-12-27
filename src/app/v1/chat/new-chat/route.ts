import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { rememberChoices } from '@/backend/execution/flow/chatSetup/lastChoices';
import { setupOfNewChat } from '@/backend/execution/flow/chatSetup/newChat';
import { requestedChoices } from '@/backend/execution/flow/chatSetup/requestedSetup';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertLocalRequest } from '@/utils/http/localRequest';

const refusal = async (request: NextRequest) => await assertUnlocked({ openai: true }) ?? assertLocalRequest(request);

async function answerWith(request: NextRequest, chosen: Parameters<typeof setupOfNewChat>[0]) {
  const mayUseMemory = assertLocalRequest(request, { strictLoopback: true }) === null;
  return NextResponse.json(await setupOfNewChat(chosen, { mayUseMemory }), { headers: { 'Cache-Control': 'no-store' } });
}

/** What a new chat of this person begins with. Who may only look here is asked nothing else by the pages. */
async function GET_handler(request: NextRequest) {
  return await refusal(request) ?? answerWith(request, {});
}

/** The same for what they chose there already: `{ answerer?, folder? }`. */
async function POST_handler(request: NextRequest) {
  const refused = await refusal(request);
  if (refused) return refused;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const chosen = requestedChoices(body.value);
  if (!chosen) return NextResponse.json({ error: 'These choices cannot be read.' }, { status: 400 });
  return answerWith(request, chosen);
}

/** The next new chat of this person begins with the AI for new chats again, not with who answered their last one. */
async function DELETE_handler(request: NextRequest) {
  const refused = await refusal(request);
  if (refused) return refused;
  await rememberChoices({ answerer: undefined });
  return new NextResponse(null, { status: 204 });
}

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
export const DELETE = withWorkspaceRoute(DELETE_handler);
