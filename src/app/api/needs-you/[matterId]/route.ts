import { withWorkspaceRoute } from '@/app/api/_workspace';
import { POST as answerHumanTask } from '@/app/api/human-tasks/[requestId]/route';
import { POST as answerConversation } from '@/app/v1/chat/conversations/[conversationId]/respond/route';
import type { PendingInput } from '@/backend/execution/flow/pendingInputState';
import type { SharedState } from '@/backend/execution/flow/types';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { listCollectionItems } from '@/utils/storage/backend';
import { NextRequest } from 'next/server';

type Context = { params: Promise<{ matterId: string }> };
type MatterBody = Record<string, unknown>;

function conversationBody(input: PendingInput, body: MatterBody): MatterBody | undefined {
  const action = typeof body.action === 'string' ? body.action : '';
  if (input.kind === 'question') {
    if (action === 'answer') {
      return { action: 'question-answer', questionId: input.id, answers: body.answers };
    }
    if (action === 'decline') {
      return { action: 'question-decline', questionId: input.id };
    }
    return undefined;
  }
  if (input.kind === 'form') {
    const mapped = {
      submit: 'elicitation-submit',
      done: 'elicitation-done',
      decline: 'elicitation-decline',
      cancel: 'elicitation-cancel',
    }[action];
    if (!mapped) return undefined;
    return {
      action: mapped,
      elicitationId: input.id,
      ...(mapped === 'elicitation-submit' ? { content: body.content } : {}),
    };
  }
  if (action !== 'approve' && action !== 'reject') return undefined;
  return { action, toolCallId: input.id };
}

function forwardedRequest(request: Request, pathname: string, body: MatterBody): NextRequest {
  const sourceUrl = new URL(request.url);
  const url = new URL(pathname, sourceUrl);
  url.search = sourceUrl.search;
  const headers = new Headers(request.headers);
  headers.set('content-type', 'application/json');
  headers.delete('content-length');
  return new NextRequest(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}

async function POST_handler(request: Request, { params }: Context) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;

  const parsed = await readJsonBody(request);
  if (!parsed.ok) return parsed.response;
  if (!parsed.value || typeof parsed.value !== 'object' || Array.isArray(parsed.value)) {
    return Response.json({ error: 'Send a JSON object with an action.' }, { status: 400 });
  }
  const body = parsed.value as MatterBody;
  const { matterId } = await params;
  const states = await listCollectionItems<SharedState>('conversations');
  const state = states.find(candidate =>
    candidate.pendingInputs?.some(input => input.id === matterId)
    || candidate.pendingInputAnswers?.some(answer => answer.inputId === matterId)
    || candidate.humanTask?.requestId === matterId
    || candidate.humanTaskLog?.some(record => record.requestId === matterId));
  if (!state) return Response.json({ error: 'This item is no longer waiting.' }, { status: 404 });

  const input = state.pendingInputs?.find(candidate => candidate.id === matterId)
    ?? state.pendingInputAnswers?.find(answer => answer.inputId === matterId)?.input;
  if (input) {
    const forwardedBody = conversationBody(input, body);
    if (!forwardedBody) {
      return Response.json({ error: 'That action is not available for this item.' }, { status: 400 });
    }
    const conversationId = state.conversationId;
    if (!conversationId) return Response.json({ error: 'This item has no conversation.' }, { status: 409 });
    return answerConversation(
      forwardedRequest(
        request,
        `/v1/chat/conversations/${encodeURIComponent(conversationId)}/respond`,
        forwardedBody,
      ),
      { params: Promise.resolve({ conversationId }) },
    );
  }

  return answerHumanTask(
    forwardedRequest(
      request,
      `/api/human-tasks/${encodeURIComponent(matterId)}`,
      { ...body, ...(state.conversationId ? { conversationId: state.conversationId } : {}) },
    ),
    { params: Promise.resolve({ requestId: matterId }) },
  );
}

export const POST = withWorkspaceRoute(POST_handler);
