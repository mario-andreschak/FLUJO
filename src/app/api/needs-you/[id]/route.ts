import { withWorkspaceRoute } from '@/app/api/_workspace';
import { touchConversationsInIndex } from '@/backend/execution/flow/conversationIndex';
import type { PendingInputAnswer } from '@/backend/execution/flow/pendingInputs';
import { answerMatter } from '@/backend/services/pendingInputs/openMatters';
import type { AnsweredMatter, MatterAnswer } from '@/shared/types/chatPage';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { createLogger } from '@/utils/logger';

const log = createLogger('app/api/needs-you/[id]/route');

const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function answerOf(body: unknown): MatterAnswer | undefined {
  if (!isObject(body) || typeof body.action !== 'string') return undefined;
  const { action, answers, content, digest, reason, value } = body;
  if (answers !== undefined && !(Array.isArray(answers) && answers.every((picked) => Array.isArray(picked) && picked.every((label) => typeof label === 'string')))) return undefined;
  if (content !== undefined && !isObject(content)) return undefined;
  return {
    action,
    answers: answers as MatterAnswer['answers'],
    content,
    ...(typeof digest === 'string' ? { digest } : {}),
    ...(typeof reason === 'string' ? { reason } : {}),
    value,
  };
}

/** The answer given before. What a person wrote into a form is not kept with the chat. */
function earlierAnswer({ action, value }: PendingInputAnswer, now: MatterAnswer): MatterAnswer {
  if (action === 'accept') return { action: now.action === 'done' ? 'done' : 'submit' };
  return { action, ...(value === undefined ? {} : { answers: value as MatterAnswer['answers'] }) };
}

const answered = (answer: MatterAnswer) => Response.json({ at: { matters: touchConversationsInIndex([]) }, answer } satisfies AnsweredMatter);

/**
 * POST /api/needs-you/{id}
 *
 * Answers one open matter with one of its `actions`:
 *   question: { "action": "answer", "answers": [["A"]] } or "decline"
 *   form:     { "action": "submit", "content": {...} }, "done" (a link), "decline" or "cancel"
 *   approval: "approve", "always" (allow it here from now on, where it is one of the `actions`),
 *             or "reject" with an optional { "reason" }: a word to the AI
 *   task:     "approve" | "submit" with { "digest", "value"? }, or "reject" | "decline"
 * The answer is saved before this replies; the chat goes on by itself. The first answer
 * counts and is the one in the reply. `at` says from which version of the list it is in.
 */
async function POST_handler(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const answer = answerOf(body.value);
  if (!answer) return Response.json({ error: 'Send a JSON object with an action and its answer.' }, { status: 400 });
  const { id } = await params;
  try {
    const result = await answerMatter(id, answer, assertLocalRequest(request, { strictLoopback: true }) === null);
    if (!result) return Response.json({ error: 'This action does not fit what is asked.' }, { status: 400 });
    if ('task' in result) {
      const { task } = result;
      return task.kind === 'refused'
        ? Response.json({ error: task.error, ...(task.fieldErrors ? { fieldErrors: task.fieldErrors } : {}) }, { status: task.status })
        : answered(answer);
    }
    const { input } = result;
    if (input.outcome === 'refused') return Response.json({ error: input.error }, { status: input.status });
    if (input.outcome === 'not_waiting') return Response.json({ error: 'Nothing waits for this answer any more.' }, { status: 404 });
    return answered(input.repeat && input.answer ? earlierAnswer(input.answer, answer) : answer);
  } catch (error) {
    log.error('Could not take an answer', { id, error });
    return Response.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export const POST = withWorkspaceRoute(POST_handler);
