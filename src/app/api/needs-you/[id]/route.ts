import { withWorkspaceRoute } from '@/app/api/_workspace';
import { ConversationLogReadPressureError } from '@/backend/execution/flow/conversationLogReadAdmission';
import { positionsAfter } from '@/backend/execution/flow/positionsAfter';
import { answerMatter, chatOfMatter, type MatterAnswer } from '@/backend/services/pendingInputs/openMatters';
import type { AnsweredMatter } from '@/shared/types/chatPage';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { createLogger } from '@/utils/logger';

const log = createLogger('app/api/needs-you/[id]/route');

const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function answerOf(body: unknown): MatterAnswer | undefined {
  if (!isObject(body) || typeof body.action !== 'string') return undefined;
  const { action, answers, content, digest, value, idempotencyKey } = body;
  if (answers !== undefined && !(Array.isArray(answers) && answers.every((picked) => Array.isArray(picked) && picked.every((label) => typeof label === 'string')))) return undefined;
  if (content !== undefined && !isObject(content)) return undefined;
  return {
    action,
    answers: answers as MatterAnswer['answers'],
    content: content as MatterAnswer['content'],
    human: {
      ...(typeof digest === 'string' ? { digest } : {}),
      ...(value !== undefined ? { value } : {}),
      ...(typeof idempotencyKey === 'string' ? { idempotencyKey } : {}),
    },
  };
}

function answerValue(value: unknown): Pick<AnsweredMatter['answer'], 'answers' | 'content'> {
  if (Array.isArray(value)) return { answers: value as string[][] };
  return isObject(value) ? { content: value } : {};
}

/**
 * POST /api/needs-you/{id}
 *
 * Answers one open matter with one of its `actions`:
 *   question: { "action": "answer", "answers": [["A"]] } or "decline"
 *   form:     { "action": "submit", "content": {...} }, "done" (a link), "decline" or "cancel"
 *   approval: "approve" or "reject"
 *   task:     "approve" | "submit" with { "digest", "value"? }, or "reject" | "decline"
 * The answer is saved before this replies; the chat goes on by itself. The first answer
 * counts, and answering again gives it back.
 */
async function POST_handler(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request, { strictLoopback: true });
  if (notLocal) return notLocal;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const answer = answerOf(body.value);
  if (!answer) return Response.json({ error: 'Send a JSON object with an action and its answer.' }, { status: 400 });
  const { id } = await params;
  try {
    const result = await answerMatter(id, answer, true);
    if (!result) return Response.json({ error: 'This action does not fit what is asked.' }, { status: 400 });
    if ('task' in result) {
      const { task } = result;
      return task.kind === 'refused'
        ? Response.json({ error: task.error, ...(task.fieldErrors ? { fieldErrors: task.fieldErrors } : {}) }, { status: task.status })
        : Response.json({ at: await positionsAfter([chatOfMatter(id)], true), answer: { action: task.receipt.outcome } });
    }
    const { input } = result;
    if (input.outcome === 'refused') return Response.json({ error: input.error }, { status: input.status });
    if (input.outcome === 'not_waiting') return Response.json({ error: 'This item is no longer waiting.' }, { status: 404 });
    return Response.json({
      at: await positionsAfter([chatOfMatter(id)], true),
      answer: { action: input.answer?.action ?? answer.action, ...answerValue(input.answer?.value) },
    });
  } catch (error) {
    if (error instanceof ConversationLogReadPressureError) throw error;
    log.error('Could not take an answer', { id, error });
    return Response.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export const POST = withWorkspaceRoute(POST_handler);
