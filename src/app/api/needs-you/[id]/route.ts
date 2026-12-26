import { withWorkspaceRoute } from '@/app/api/_workspace';
import type { PendingInputAnswer } from '@/backend/execution/flow/pendingInputs';
import type { HumanTaskReceipt } from '@/backend/execution/flow/humanTask';
import { positionsAfter } from '@/backend/execution/flow/positionsAfter';
import { matterViewer } from '@/app/api/needs-you/_viewer';
import { answerThere } from '@/backend/services/fleet/askForMatters';
import { isFleetError } from '@/backend/services/fleet/errors';
import { linkedMachineAtWork } from '@/backend/services/fleet/fleetCaller';
import { getThisMachine } from '@/backend/services/fleet/identity';
import { getLink, linkName } from '@/backend/services/fleet/links';
import { fleetProblemResponse } from '@/backend/services/fleet/wire';
import { answerMatter, chatOfMatter } from '@/backend/services/pendingInputs/openMatters';
import { machineInId, type AnsweredMatter, type MatterAnswer } from '@/shared/types/chatPage';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { createLogger } from '@/utils/logger';
import { refusal, refusalOf } from '@/shared/refusal';

const log = createLogger('app/api/needs-you/[id]/route');

const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function answerOf(body: unknown): MatterAnswer | undefined {
  if (!isObject(body) || typeof body.action !== 'string') return undefined;
  const { action, answers, content, digest, id, reason, value } = body;
  if (answers !== undefined && !(Array.isArray(answers) && answers.every((picked) => Array.isArray(picked) && picked.every((label) => typeof label === 'string')))) return undefined;
  if (content !== undefined && !isObject(content)) return undefined;
  return {
    action,
    answers: answers as MatterAnswer['answers'],
    content,
    ...(typeof digest === 'string' ? { digest } : {}),
    ...(typeof id === 'string' ? { id } : {}),
    ...(typeof reason === 'string' ? { reason } : {}),
    value,
  };
}

const ACTION_OF: Partial<Record<HumanTaskReceipt['outcome'], string>> = { approved: 'approve', submitted: 'submit', rejected: 'reject', declined: 'decline' };

/** The answer given before. What a person wrote into a form is not kept with the chat. */
function earlierAnswer({ action, value }: PendingInputAnswer, now: MatterAnswer): MatterAnswer {
  if (action === 'accept') return { action: now.action === 'done' ? 'done' : 'submit' };
  return { action, ...(value === undefined ? {} : { answers: value as MatterAnswer['answers'] }) };
}

const answered = async (id: string, answer: MatterAnswer, more: Pick<AnsweredMatter, 'by' | 'changed'> = {}, status = 200) =>
  Response.json({ at: await positionsAfter([chatOfMatter(id)]), answer, ...more } satisfies AnsweredMatter, { status });

/** Where the answer that counts was given, for the person who answers now: nothing when it was the same machine. */
async function answererOf(answeredOn: string | undefined): Promise<string | undefined> {
  if (answeredOn === linkedMachineAtWork()) return undefined;
  if (answeredOn === undefined) return (await getThisMachine()).card.name;
  const link = await getLink(answeredOn, { includeRevoked: true });
  return link ? linkName(link) : undefined;
}

async function answerOnMachine(machineId: string, id: string, answer: MatterAnswer): Promise<Response> {
  const reply = await answerThere(machineId, id.slice(machineId.length + 1), answer);
  if (!(reply instanceof Response)) return answered(id, reply, {}, 202);
  const body = await reply.json();
  return reply.ok ? answered(id, body.answer, { by: body.by, changed: body.changed }) : Response.json(body, { status: reply.status });
}

/**
 * POST /api/needs-you/{id}
 *
 * Answers one open matter with one of its `actions`:
 *   question: { "action": "answer", "answers": [["A"]] } or "decline"
 *   form:     { "action": "submit", "content": {...} }, "done" (a link), "decline" or "cancel"
 *   approval: "approve", "always" (allow it here from now on, where it is one of the `actions`),
 *             or "reject" with an optional { "reason" }: a word to the AI
 *   decision: "retry" (the work that ended goes on) or "put-away" (it stays as it is), with an
 *             optional { "id" } you make: the same answer sent again then changes nothing
 *   missing:  "replace" with { "value": the id of one of its `others` }, "bring-back" (while it is in
 *             "Recently deleted") or "let-rest" (what needs it stays as it is and nothing asks about it).
 *             The reply to "replace" names in `changed` what works with the other one now; "put-back" undoes that.
 *             When it is a person who may not run things here any more: "take-over" lets the automations go on
 *             with the rights of whoever answers
 *   task:     "approve" | "submit" with { "digest", "value"? }, or "reject" | "decline"
 * The answer is saved before this replies; the chat goes on by itself. The first answer
 * counts and is the one in the reply; `by` names the machine it was given on, when that is
 * another one. `at` says from which version of the list it is in. What waits on a linked
 * machine is answered there; a machine that sleeps wakes up for it. When that machine cannot take
 * it now, the answer is kept here (202) and goes there as soon as the machine is back.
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
    const viewer = await matterViewer(request);
    const machineId = machineInId(id);
    if (machineId) {
      if (!viewer.machines) return Response.json({ error: 'Only the person who may use the linked machines from here can answer this.' }, { status: 403 });
      return await answerOnMachine(machineId, id, answer);
    }
    const result = await answerMatter(id, answer, viewer.personas);
    if (!result) return Response.json({ error: 'This action does not fit what is asked.' }, { status: 400 });
    if ('task' in result) {
      const { task } = result;
      const earlier = task.kind === 'refused' ? task.earlier : undefined;
      if (earlier) return answered(id, { action: ACTION_OF[earlier.outcome] ?? answer.action }, { by: await answererOf(earlier.answeredOn) });
      return task.kind === 'refused'
        ? Response.json({ ...refusalOf(task), ...(task.fieldErrors ? { fieldErrors: task.fieldErrors } : {}) }, { status: task.status })
        : answered(id, answer, { by: task.repeat ? await answererOf(task.receipt.answeredOn) : undefined });
    }
    const { input } = result;
    if (input.outcome === 'refused') return Response.json(refusalOf(input), { status: input.status });
    if (input.outcome === 'not_waiting') return Response.json(refusal('answered-already', 'Nothing waits for this answer any more.'), { status: 404 });
    return input.repeat && input.answer
      ? answered(id, earlierAnswer(input.answer, answer), { by: await answererOf(input.answer.answeredOn) })
      : answered(id, answer, { changed: input.changed });
  } catch (error) {
    if (isFleetError(error)) return fleetProblemResponse(error);
    log.error('Could not take an answer', { id, error });
    return Response.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export const POST = withWorkspaceRoute(POST_handler);
