import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { listConversationWorkflowRuns, startWorkflowRun } from '@/backend/execution/flow/ultracode/workflowEngine';
import { getWorkflowCommand } from '@/backend/services/ultracode/workflowCommands';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { readJsonBody } from '@/utils/http/jsonBody';
import { refusalOf } from '@/shared/refusal';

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

/** The chat's workflow runs, newest first (#1706): phases, helpers, tokens, status. */
async function GET_handler(request: NextRequest, context: Params) {
  const admitted = await admit(request, context);
  if (admitted instanceof NextResponse) return admitted;
  return NextResponse.json({ runs: await listConversationWorkflowRuns(admitted.conversationId) });
}

/** Run a saved workflow command in this chat: `{ "command": "review", "args": "the rest of the message" }`. */
async function POST_handler(request: NextRequest, context: Params) {
  const admitted = await admit(request, context);
  if (admitted instanceof NextResponse) return admitted;
  const jsonBody = await readJsonBody(request);
  if (!jsonBody.ok) return jsonBody.response;
  const body = jsonBody.value as { command?: unknown; args?: unknown } | null;
  const command = await getWorkflowCommand(body?.command);
  if (!command) return NextResponse.json({ error: 'There is no saved workflow with that name.' }, { status: 404 });
  const started = await startWorkflowRun({
    conversationId: admitted.conversationId,
    script: command.script,
    args: typeof body?.args === 'string' ? body.args : body?.args ?? '',
  });
  if (!started.ok) return NextResponse.json(refusalOf(started), { status: 409 });
  return NextResponse.json({ run: started.run }, { status: 201 });
}

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
